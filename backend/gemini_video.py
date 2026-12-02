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

import json
import os
import re
import time

import requests

API = "https://generativelanguage.googleapis.com"
MODEL = os.getenv("GEMINI_VIDEO_MODEL", "gemini-flash-latest")
MAX_LOG_ENTRIES = int(os.getenv("SCREEN_LOG_MAX_ENTRIES", "400") or "400")
UPLOAD_TIMEOUT = 1800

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


def screen_log(chunks, size: int, duration: float = 0.0) -> list[dict]:
    """Upload a video stream and return its screen log, oldest first."""
    if not configured():
        return []
    upload_url = _open_upload(size)
    info = _finish_upload(upload_url, chunks, size)
    name = info["name"]
    try:
        _wait_active(name)
        response = requests.post(
            f"{API}/v1beta/models/{MODEL}:generateContent?key={_key()}",
            headers={"Content-Type": "application/json"},
            json={
                "contents": [
                    {
                        "parts": [
                            {"file_data": {"file_uri": info["uri"], "mime_type": "video/mp4"}},
                            {"text": PROMPT},
                        ]
                    }
                ],
                "generationConfig": {"temperature": 0.1, "maxOutputTokens": 4096},
            },
            timeout=900,
        )
        payload = response.json()
        usage = payload.get("usageMetadata") or {}
        try:
            raw = payload["candidates"][0]["content"]["parts"][0]["text"]
        except (KeyError, IndexError):
            print(f"[Screen] no log returned: {str(payload)[:200]}")
            return []
        entries = _parse(raw)[:MAX_LOG_ENTRIES]
        print(
            f"[Screen] {len(entries)} entries, {usage.get('promptTokenCount', 0)} video tokens, "
            f"{usage.get('totalTokenCount', 0)} total"
        )
        return entries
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
