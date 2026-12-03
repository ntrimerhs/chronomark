"""What is on screen, read by an API instead of a frame pipeline.

The local path (ffmpeg → JPEGs → tesseract → CLIP) cost the server CPU, disk and
a second decode of every video, and it only ever produced text for the slides it
happened to sample. Sending the recording to Gemini and asking for a timestamped
log of what appears gives the same text, with the code and the diagrams described,
and this box does nothing but move bytes.

Two rules keep it honest and cheap:
- the log is text with timestamps, so it is indexed exactly like a transcript and
  every claim stays checkable by clicking the second;
- nothing runs unless GEMINI_API_KEY is set, and any failure leaves the video
  answering from its transcript, as before.
"""

import base64
import difflib
import hashlib
import json
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor

import requests

import frame_index

API = "https://generativelanguage.googleapis.com"
MODEL = os.getenv("GEMINI_VIDEO_MODEL", "gemini-flash-latest")
MAX_LOG_ENTRIES = int(os.getenv("SCREEN_LOG_MAX_ENTRIES", "400") or "400")
UPLOAD_TIMEOUT = 1800
# A whole lecture read in one request is a single long generation: Gemini watches
# six minutes of video before it writes the first line. Reading the same upload
# in parallel windows costs one more request and answers in the time of the
# slowest window instead of the sum of them.
SLICE_SECONDS = int(os.getenv("SCREEN_SLICE_SECONDS", "90") or "90")
SLICE_WORKERS = int(os.getenv("SCREEN_WORKERS", "4") or "4")

PROMPT = (
    "This is a recorded lecture. List every distinct thing shown on screen, in "
    "order, from the start to the end of the video: slides, the editor, code, "
    "terminals, diagrams, tables, browser windows. When code or text appears, "
    "transcribe it VERBATIM in the 'verbatim' field, keeping quotes, punctuation "
    "and indentation exactly as shown. If you are not sure what a frame shows, "
    "leave the entry out rather than guessing. Reply with a JSON array only, no "
    "prose: "
    '[{"t": "MM:SS", "kind": "slide|editor|console|diagram|table|browser|other", '
    '"text": "what the screen shows, one sentence", "verbatim": "exact text, or empty"}]'
)


SLICE_PROMPT = (
    "This is one excerpt of a recorded lecture, starting at __START__. List every "
    "distinct thing shown on screen inside this excerpt only, in order: slides, "
    "the editor, code, terminals, diagrams, tables, browser windows. When code or "
    "text appears, transcribe it VERBATIM in the 'verbatim' field, keeping quotes, "
    "punctuation and indentation exactly as shown. If you are not sure what a "
    "frame shows, leave the entry out rather than guessing. Give the timestamps "
    "relative to the start of this excerpt, the first one at 00:00. Reply with a "
    'JSON array only, no prose: [{"t": "MM:SS", "kind": '
    '"slide|editor|console|diagram|table|browser|other", "text": "what the screen '
    'shows, one sentence", "verbatim": "exact text, or empty"}]'
)


def _key() -> str:
    return (os.getenv("GEMINI_API_KEY") or "").strip()


def configured() -> bool:
    return bool(_key())


def _open_upload(size: int, mime: str = "video/mp4") -> str:
    response = requests.post(
        f"{API}/upload/v1beta/files?key={_key()}",
        headers={
            "X-Goog-Upload-Protocol": "resumable",
            "X-Goog-Upload-Command": "start",
            "X-Goog-Upload-Header-Content-Length": str(size),
            "X-Goog-Upload-Header-Content-Type": mime,
            "Content-Type": "application/json",
        },
        data=json.dumps({"file": {"display_name": "lecture.mp4"}}),
        timeout=120,
    )
    url = response.headers.get("x-goog-upload-url")
    if not url:
        raise RuntimeError(f"upload start failed: {response.text[:200]}")
    return url


def _finish_upload(upload_url: str, chunks, size: int) -> dict:
    """Stream the bytes up without ever holding the file locally."""
    response = requests.post(
        upload_url,
        headers={
            "X-Goog-Upload-Command": "upload, finalize",
            "X-Goog-Upload-Offset": "0",
        },
        data=_ChunkReader(chunks, size),
        timeout=UPLOAD_TIMEOUT,
    )
    if not response.ok:
        raise RuntimeError(f"upload refused ({response.status_code}): {response.text[:200]}")
    try:
        file_info = (response.json() or {}).get("file", {})
    except ValueError:
        raise RuntimeError(f"upload returned no JSON: {response.text[:200]}")
    if not file_info.get("name"):
        raise RuntimeError(f"upload failed: {response.text[:200]}")
    return file_info


def _wait_active(name: str, timeout: float = 600.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        info = requests.get(f"{API}/v1beta/{name}?key={_key()}", timeout=60).json()
        if info.get("state") == "ACTIVE":
            return info
        if info.get("state") == "FAILED":
            raise RuntimeError("Gemini could not process this recording")
        time.sleep(3)
    raise RuntimeError("Gemini took too long to process this recording")


def _delete_file(name: str) -> None:
    try:
        requests.delete(f"{API}/v1beta/{name}?key={_key()}", timeout=30)
    except Exception as error:  # noqa: BLE001 - cleanup is best effort
        print(f"[Screen] could not delete {name}: {error}")


def _seconds(stamp: str, fallback: float = 0.0) -> float:
    parts = [part for part in str(stamp or "").replace(".", ":").split(":") if part.strip()]
    try:
        numbers = [int(part) for part in parts]
    except ValueError:
        return fallback
    if len(numbers) == 3:
        return numbers[0] * 3600 + numbers[1] * 60 + numbers[2]
    if len(numbers) == 2:
        return numbers[0] * 60 + numbers[1]
    if len(numbers) == 1:
        return float(numbers[0])
    return fallback


def _parse(raw: str) -> list[dict]:
    text = str(raw or "").strip()
    fenced = re.match(r"^```(?:json)?\s*(.*?)```$", text, re.S)
    if fenced:
        text = fenced.group(1).strip()
    start = text.find("[")
    end = text.rfind("]")
    if start < 0 or end <= start:
        return []
    try:
        entries = json.loads(text[start : end + 1])
    except ValueError:
        return []
    return [entry for entry in entries if isinstance(entry, dict) and entry.get("text")]


def _ask(info: dict, prompt: str, start: float = 0.0, end: float = 0.0) -> list[dict]:
    """One request against an uploaded file, optionally over a time window."""
    part = {
        "file_data": {"file_uri": info["uri"], "mime_type": "video/mp4"},
    }
    if end > start:
        # Gemini reads only this stretch of the upload; the timestamps it returns
        # are relative to it, and the caller shifts them back.
        part["video_metadata"] = {
            "start_offset": f"{int(start)}s",
            "end_offset": f"{int(end)}s",
        }
    response = requests.post(
        f"{API}/v1beta/models/{MODEL}:generateContent?key={_key()}",
        headers={"Content-Type": "application/json"},
        json={
            "contents": [{"parts": [part, {"text": prompt}]}],
            "generationConfig": {"temperature": 0.1, "maxOutputTokens": 4096},
        },
        timeout=900,
    )
    try:
        payload = response.json()
    except ValueError:
        print(f"[Screen] unreadable reply: {response.text[:200]}")
        return []
    usage = payload.get("usageMetadata") or {}
    try:
        raw = payload["candidates"][0]["content"]["parts"][0]["text"]
    except (KeyError, IndexError):
        print(f"[Screen] no log returned: {str(payload)[:200]}")
        return []
    entries = _parse(raw)
    if usage:
        print(
            f"[Screen] window {_mmss(start)}-{_mmss(end) or 'end'}: {len(entries)} entries, "
            f"{usage.get('promptTokenCount', 0)} video tokens"
        )
    return entries


def screen_log(chunks, size: int, duration: float = 0.0) -> list[dict]:
    """Upload a video stream once and read its screen log, in parallel windows."""
    if not configured():
        return []
    upload_url = _open_upload(size)
    info = _finish_upload(upload_url, chunks, size)
    name = info["name"]
    try:
        _wait_active(name)
        windows = []
        if duration and duration > SLICE_SECONDS:
            start = 0.0
            while start < duration:
                windows.append((start, min(start + SLICE_SECONDS, duration)))
                start += SLICE_SECONDS
        if not windows:
            entries = _ask(info, PROMPT)
            print(
                f"[Screen] {len(entries)} entries from one request"
            )
            return entries[:MAX_LOG_ENTRIES]

        def one(window):
            start, end = window
            # Not str.format: the prompt is mostly JSON braces.
            prompt = SLICE_PROMPT.replace("__START__", _mmss(start))
            return start, _ask(info, prompt, start, end)

        entries = []
        with ThreadPoolExecutor(max_workers=min(SLICE_WORKERS, len(windows))) as pool:
            for start, found in pool.map(one, windows):
                for entry in found:
                    # The window answers in its own clock: put it back on the
                    # video's clock before anything else looks at it.
                    entry = dict(entry)
                    entry["t"] = _mmss(_seconds(entry.get("t")) + start)
                    entries.append(entry)
        entries.sort(key=lambda item: _seconds(item.get("t")))
        print(
            f"[Screen] {len(entries)} entries from {len(windows)} window(s) "
            f"of {SLICE_SECONDS}s in parallel"
        )
        return entries[:MAX_LOG_ENTRIES]
    finally:
        _delete_file(name)


def screen_segments(entries: list[dict], duration: float = 0.0) -> list[dict]:
    """Turn the log into segments the index already understands."""
    ordered = []
    for entry in entries:
        moment = _seconds(entry.get("t"))
        text = (entry.get("text") or "").strip()
        verbatim = (entry.get("verbatim") or "").strip()
        if not text:
            continue
        kind = entry.get("kind") or "other"
        line = f"[{_mmss(moment)}] Οθόνη / on screen ({kind}): {text}"
        if verbatim:
            line += f"\nShown: {verbatim[:1200]}"
        ordered.append({"start": moment, "text": line})

    ordered.sort(key=lambda item: item["start"])
    segments = []
    for index, item in enumerate(ordered):
        following = ordered[index + 1]["start"] if index + 1 < len(ordered) else duration
        end = following if following and following > item["start"] else item["start"] + 30
        segments.append({"timestamp": [item["start"], end], "text": item["text"]})
    return segments


def _mmss(seconds: float) -> str:
    total = max(0, int(float(seconds or 0)))
    return f"{total // 60}:{total % 60:02d}"


# ---------------------------------------------------------------------------
# One frame at a time, read twice.
#
# Asking a model to describe a slide and to transcribe it in the same breath
# produced neither: the description drifted into a summary of the bullet points
# and the "verbatim" field arrived tidied, with a wrapped line joined and a code
# example silently completed. The two jobs are separate skills, so they get
# separate readers. Gemini says what the screen is, in one or two sentences and
# in the language of the lecture; Document AI says exactly what is written on
# it, character for character. The segment carries both, and the answer can
# therefore quote the code without inventing it.
#
# A slide stays up for minutes, so the same screen comes back from frame after
# frame. What identifies a screen here is its text, not its pixels: a cursor
# that moved two pixels changes the JPEG and changes nothing on the slide. A
# repeat folds into the segment before it and extends the moment it was visible
# for; a slide that returns after another one gets its own segment, because a
# citation should land where the reader saw it.
# ---------------------------------------------------------------------------

FRAME_PROMPT = (
    "Read the text in this image.\n\n"
    "Output ONLY that text, exactly as it appears, preserving line breaks and "
    "indentation. Include code verbatim with its punctuation.\n\n"
    "Do not describe the image. Do not explain what you are doing. Do not add "
    "commentary, notes, translations or quotation marks. If there is no text, "
    "output nothing at all."
)
FRAME_WORKERS = int(os.getenv("FRAME_READ_WORKERS", "6") or "6")
# How long a screen is assumed to have stayed up when nothing follows it: the
# last slide of a recording has no next frame to hand it an end.
FRAME_SPAN = int(os.getenv("FRAME_SEGMENT_SPAN", "45") or "45")

# Filled by describe(): the frame pass is the only place that pays for images,
# so the totals are what the cost measurement reads.
FRAME_USAGE = {"images": 0, "prompt_tokens": 0, "output_tokens": 0}


def read_text(image_bytes: bytes) -> str:
    """Every character visible in the frame, read by the vision model, or "".

    The words are what an answer needs: speech never contains on-screen code (a
    lecturer says "print of message", not `print(message)`), so a frame that is
    described instead of transcribed leaves the example to be invented. Line
    breaks and indentation are kept, because a line break in a Python example is
    a statement and its indentation is the block.

    The same prompt the local ffmpeg pass used, on the same pictures, which is
    why its answers and this one look alike.
    """
    if not _key() or not image_bytes:
        return ""

    body = {
        "contents": [
            {
                "parts": [
                    {
                        "inline_data": {
                            "mime_type": "image/jpeg",
                            "data": base64.b64encode(image_bytes).decode("ascii"),
                        }
                    },
                    {"text": FRAME_PROMPT},
                ]
            }
        ],
        # Thinking on a still costs four seconds and four hundred tokens to
        # arrive at the same characters. Reading a screen is not a reasoning task.
        "generationConfig": {
            "temperature": 0,
            "maxOutputTokens": 2000,
            "thinkingConfig": {"thinkingBudget": 0},
        },
    }
    try:
        response = requests.post(
            f"{API}/v1beta/models/{MODEL}:generateContent?key={_key()}",
            headers={"Content-Type": "application/json"},
            json=body,
            timeout=120,
        )
    except Exception as error:  # noqa: BLE001 - a frame that fails still has its OCR
        print(f"[Frames] read failed: {error}")
        return ""

    try:
        payload = response.json()
    except ValueError:
        print(f"[Frames] read returned no JSON: {response.text[:160]}")
        return ""
    if response.status_code != 200:
        print(f"[Frames] read HTTP {response.status_code}: {str(payload)[:160]}")
        return ""

    usage = payload.get("usageMetadata") or {}
    if usage:
        FRAME_USAGE["images"] += 1
        FRAME_USAGE["prompt_tokens"] += int(usage.get("promptTokenCount") or 0)
        FRAME_USAGE["output_tokens"] += int(
            (usage.get("candidatesTokenCount") or 0) + (usage.get("thoughtsTokenCount") or 0)
        )
    try:
        text = payload["candidates"][0]["content"]["parts"][0]["text"]
    except (KeyError, IndexError, TypeError):
        return ""
    return frame_index._tidy_text(str(text or ""))


def read_frames(frames) -> list[dict]:
    """Every frame, as the text that was on it.

    ``frames`` is [(seconds, JPEG bytes)] in chronological order. The vision
    model reads the words; Document AI reads the same image when it returns
    nothing, because a slide in a language or a font the model mangles is still
    worth having. Both are verbatim readers, so the segment is the screen's own
    text and nothing else, which is what the older local pass indexed.
    """
    if not frames:
        return []

    def one(item):
        moment, picture = item
        return float(moment), read_text(picture) or frame_index.ocr(picture)

    entries = []
    with ThreadPoolExecutor(max_workers=min(FRAME_WORKERS, len(frames))) as pool:
        for moment, body in pool.map(one, frames):
            if not body.strip():
                continue
            entries.append(
                {
                    "seconds": moment,
                    "body": body,
                    "text": f"[{_mmss(moment)}] Οθόνη:\n{body}",
                }
            )
    entries.sort(key=lambda entry: entry["seconds"])
    return entries


def _screen_key(entry: dict) -> str:
    """Identity of a screen: the words on it, normalised.

    Two frames of the same slide read back almost, not exactly, the same words,
    so the key is the letters and digits only. A slide whose second reading is
    identical keeps the first moment it appeared, which is the one to cite.
    """
    cleaned = re.sub(r"\s+", " ", str(entry.get("body") or "").lower()).strip()
    cleaned = re.sub(r"[^\w\u0370-\u03ff ]+", "", cleaned)
    return hashlib.sha1(cleaned.encode("utf-8")).hexdigest()


# Two frames of the same slide rarely read back byte for byte: an underline
# drawn on the slide, a cursor, one character picked up on one frame and missed
# on the next. An identical hash therefore merges only the easy pairs, which is
# how a single slide became seventeen segments. Above this share of shared text
# it is the same screen and the second frame only extends the first.
SCREEN_SIMILARITY = float(os.getenv("FRAME_SCREEN_SIMILARITY", "0.85") or "0.85")


def _screen_text(entry: dict) -> str:
    return re.sub(r"\s+", " ", str(entry.get("body") or "").lower()).strip()[:1500]


def _same_screen(left: dict, right: dict) -> bool:
    if left["key"] == right["key"]:
        return True
    if left["key"] and right["key"] and left["chars"] < 40 and right["chars"] < 40:
        # Two short readings that are not identical are different screens; the
        # similarity of a dozen characters is noise.
        return False
    return difflib.SequenceMatcher(None, left["norm"], right["norm"]).ratio() >= SCREEN_SIMILARITY


def screen_segments_from_frames(frames, duration: float = 0.0) -> list[dict]:
    """The whole screen pass: read the frames, fold the repeats, cut segments."""
    before = dict(FRAME_USAGE)
    entries = read_frames(frames)
    if not entries:
        return []

    kept = []
    for entry in entries:
        norm = _screen_text(entry)
        candidate = {
            "seconds": entry["seconds"],
            "text": entry["text"],
            "key": _screen_key(entry),
            "norm": norm,
            "chars": len(norm),
        }
        if kept and _same_screen(kept[-1], candidate):
            # The same screen, later. Extend the moment it was visible for, and
            # keep the fuller reading of the two: a frame caught while the slide
            # was fading in reads half the text.
            if candidate["chars"] > kept[-1]["chars"] + 40:
                kept[-1]["text"] = candidate["text"]
                kept[-1]["norm"] = candidate["norm"]
                kept[-1]["chars"] = candidate["chars"]
                kept[-1]["key"] = candidate["key"]
            continue
        kept.append(candidate)

    segments = []
    for index, item in enumerate(kept):
        following = kept[index + 1]["seconds"] if index + 1 < len(kept) else duration
        end = following if following and following > item["seconds"] else item["seconds"] + FRAME_SPAN
        segments.append({"timestamp": [item["seconds"], end], "text": item["text"]})

    print(
        f"[Frames] {len(segments)} distinct screens of {len(frames)} frames; "
        f"{FRAME_USAGE['images'] - before['images']} frames read, "
        f"{FRAME_USAGE['prompt_tokens'] - before['prompt_tokens']} tokens in, "
        f"{FRAME_USAGE['output_tokens'] - before['output_tokens']} out"
    )
    return segments
MAX_UPLOAD_BYTES = int(os.getenv('SCREEN_LOG_MAX_BYTES', str(3 * 1024 ** 3)) or str(3 * 1024 ** 3))
class _ChunkReader:
    """A file-like view of a stream, so requests sends a Content-Length.

    Without a length requests switches to chunked transfer, which the resumable
    endpoint answers with an error page rather than a file.
    """

    def __init__(self, chunks, size):
        self._chunks = iter(chunks)
        self._size = int(size)
        self._buffer = b""
        self._done = False

    def __len__(self):
        return self._size

    def read(self, amount=-1):
        if amount is None or amount < 0:
            while not self._done:
                self._fill()
            out, self._buffer = self._buffer, b""
            return out
        while len(self._buffer) < amount and not self._done:
            self._fill()
        out, self._buffer = self._buffer[:amount], self._buffer[amount:]
        return out

    def _fill(self):
        try:
            self._buffer += next(self._chunks)
        except StopIteration:
            self._done = True
