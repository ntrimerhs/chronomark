"""Frames as images, produced at the edge, read by the model.

The local pipeline cut frames with ffmpeg, ran OCR on this box and kept the
JPEGs on a 2 vCPU disk. Cloudflare Media Transformations can hand back the same
frame for any second of a video that already answers on `media.0digital.xyz`:

    https://<zone>/cdn-cgi/media/mode=frame,time=30s,width=960/<public mp4 url>

Measured from this box: one frame in 0.97s, eight in parallel in 1.30s, about
120 KB each, and different seconds really do return different pictures. So the
screen can be indexed at upload time and attached to an answer at question time
without decoding anything here.
"""

import hashlib
import os
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests

ZONE = (os.getenv("MEDIA_TRANSFORM_ZONE") or "").strip()
ORIGIN = (os.getenv("MEDIA_PUBLIC_ORIGIN") or "").strip().rstrip("/")

# One frame every twenty seconds describes a lecture well: a slide stays up
# longer than that, and the code the student will ask about is on screen for
# the length of the example. The cap keeps a three hour recording bounded.
STEP_SECONDS = int(os.getenv("FRAME_STEP_SECONDS", "15") or "15")
MAX_FRAMES = int(os.getenv("FRAME_MAX_COUNT", "60") or "60")
# A two-column slide at 960px turns bullet text into grey noise. At 1600 the
# model reads the code blocks it used to drop entirely.
WIDTH = int(os.getenv("FRAME_WIDTH", "1600") or "1600")
WORKERS = int(os.getenv("FRAME_WORKERS", "8") or "8")
READ_WORKERS = int(os.getenv("FRAME_READ_WORKERS", "6") or "6")
TIMEOUT = int(os.getenv("FRAME_TIMEOUT", "60") or "60")
LOCAL_TIMEOUT = int(os.getenv("FRAME_LOCAL_TIMEOUT", "3600") or "3600")

# Media Transformations answers "Input media must be less than 10m" (9401) for
# anything longer, which is shorter than one lecture. Past this length the
# frames are cut here instead of asked for at the edge.
EDGE_MAX_SECONDS = int(os.getenv("FRAME_EDGE_MAX_SECONDS", "600") or "600")


def configured() -> bool:
    return bool(ZONE and ORIGIN)


def local_ready() -> bool:
    """True when ffmpeg is here, which is all the local cut needs."""
    return bool(shutil.which("ffmpeg"))



def frame_url(file_key: str, seconds: float) -> str:
    key = str(file_key or "").lstrip("/")
    return (
        f"https://{ZONE}/cdn-cgi/media/mode=frame,time={int(max(0, seconds))}s,"
        f"width={WIDTH}/{ORIGIN}/{key}"
    )


def fetch(file_key: str, seconds: float) -> bytes | None:
    """The frame at that second, as JPEG bytes, or None if the edge refuses."""
    try:
        response = requests.get(frame_url(file_key, seconds), timeout=TIMEOUT)
        if response.status_code != 200 or not response.content:
            print(f"[Frames] {seconds}s: HTTP {response.status_code}")
            return None
        return response.content
    except Exception as error:  # noqa: BLE001 - a missing frame is not fatal
        print(f"[Frames] {seconds}s failed: {error}")
        return None


def timeline(duration: float) -> list[float]:
    """The seconds worth sampling for a recording of this length.

    Fifteen seconds is right for a short clip and wasteful for an hour: when the
    recording would need more than MAX_FRAMES pictures, the step stretches so the
    whole thing is covered. Sampling only the first fifteen minutes of a lecture
    indexed its introduction and nothing else, which is exactly the part a
    student does not need repeated.
    """
    if not duration or duration <= 0:
        return []
    step = float(STEP_SECONDS)
    if duration / step > MAX_FRAMES:
        step = duration / MAX_FRAMES
    times = []
    second = 0.0
    while second < duration and len(times) < MAX_FRAMES:
        times.append(round(second, 2))
        second += step
    return times


def sample(file_key: str, duration: float) -> list[tuple[float, bytes]]:
    """Fetch the timeline in parallel and drop the frames that repeat.

    A slide that stays up for two minutes would otherwise cost four reads and
    return the same four lines; identical bytes are the cheapest dedupe there
    is, and the first second it appeared is the one worth citing.
    """
    times = timeline(duration)
    if not times or not configured():
        return []

    with ThreadPoolExecutor(max_workers=min(WORKERS, len(times))) as pool:
        pictures = list(pool.map(lambda moment: fetch(file_key, moment), times))

    kept = _distinct(times, pictures)
    print(
        f"[Frames] {len(kept)} distinct frames of {len(times)} sampled "
        f"every {STEP_SECONDS}s"
    )
    return kept


def _distinct(times: list[float], pictures: list) -> list[tuple[float, bytes]]:
    kept = []
    seen = set()
    for moment, picture in zip(times, pictures):
        if not picture:
            continue
        digest = hashlib.md5(picture).hexdigest()
        if digest in seen:
            continue
        seen.add(digest)
        kept.append((moment, picture))
    return kept


def sample_local(
    file_key: str, duration: float, directory, on_step=None
) -> list[tuple[float, bytes]]:
    """The same frames, cut on this box, for the recordings the edge refuses.

    Ten minutes is the edge's ceiling and a lecture is longer, so for those the
    object is read once with ffmpeg and the timeline is written out as JPEGs. One
    pass beats one seek per picture: seeking a remote file means fetching it
    again from the beginning for every frame.

    The pictures are read into memory and the files removed: they are an
    intermediate, and a two hour lecture at sixty frames is not worth keeping.
    """
    times = timeline(duration)
    if not times:
        return []
    if not local_ready():
        print("[Frames] no ffmpeg here, and the edge would not cut this one")
        return []

    from services import r2_service

    target = Path(directory)
    target.mkdir(parents=True, exist_ok=True)
    for stale in target.glob("frame-*.jpg"):
        stale.unlink(missing_ok=True)

    step = times[1] - times[0] if len(times) > 1 else float(STEP_SECONDS)
    try:
        url = r2_service.generate_presigned_download_url(file_key, expires_in=LOCAL_TIMEOUT)
    except Exception as error:  # noqa: BLE001 - no signed URL, no frames
        print(f"[Frames] no signed URL for {file_key}: {error}")
        return []

    command = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        url,
        "-vf",
        f"fps={1.0 / step:.6f},scale={WIDTH}:-2",
        "-q:v",
        "3",
        str(target / "frame-%04d.jpg"),
    ]
    if on_step:
        on_step("cutting_frames")
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=LOCAL_TIMEOUT)
    except subprocess.TimeoutExpired:
        print(f"[Frames] local cut timed out after {LOCAL_TIMEOUT}s")
        return []
    if result.returncode != 0:
        print(f"[Frames] local cut failed: {(result.stderr or '').strip()[:200]}")
        return []

    pictures = []
    for index in range(len(times)):
        path = target / f"frame-{index + 1:04d}.jpg"
        try:
            pictures.append(path.read_bytes())
            path.unlink(missing_ok=True)
        except OSError:
            pictures.append(None)

    kept = _distinct(times, pictures)
    print(
        f"[Frames] {len(kept)} distinct frames of {len(times)} cut locally "
        f"every {step:.0f}s"
    )
    return kept



def data_url(picture: bytes) -> str:
    import base64

    return f"data:image/jpeg;base64,{base64.b64encode(picture).decode('ascii')}"


# ---------------------------------------------------------------------------
# The words on the frame, as characters.
#
# A vision model describes a slide well and transcribes it badly: it tidies a
# line that wraps, drops the punctuation it finds redundant, and completes a
# statement that is cut off at the bottom of the screen. Document AI returns
# what is in the pixels and nothing else, so the two reads split the work: the
# model says what the frame is, the OCR says exactly what it says. Measured on
# 1600px lecture slides: 1.0-1.7s per frame, Greek and code both verbatim.
#
# The processor is the same one documents.py uses for handouts, and so is the
# cached service-account token: one credential, one place that refreshes it.
# ---------------------------------------------------------------------------

# A slide that explains a concept puts the examples in a column on the right,
# which is the tail of the text, so a tight cap chopped the code and kept the
# bullet list. Two and a half thousand characters covers a two-column slide.
OCR_MAX_CHARS = int(os.getenv("FRAME_OCR_MAX_CHARS", "2600") or "2600")
OCR_TIMEOUT = int(os.getenv("FRAME_OCR_TIMEOUT", "90") or "90")
OCR_ATTEMPTS = int(os.getenv("FRAME_OCR_ATTEMPTS", "2") or "2")


def ocr_configured() -> bool:
    """True only when a Document AI processor and its credentials are in place."""
    try:
        import documents
    except Exception:  # noqa: BLE001 - no OCR module, no OCR
        return False
    try:
        return documents.documentai_available()
    except Exception:  # noqa: BLE001 - a broken credential path is not fatal
        return False


def _mime(image_bytes: bytes) -> str:
    if image_bytes[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if image_bytes[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if image_bytes[:4] == b"RIFF" and image_bytes[8:12] == b"WEBP":
        return "image/webp"
    return "image/jpeg"


def ocr(image_bytes: bytes) -> str:
    """Every character visible in the frame, read by Document AI, or "".

    Returns plain text with the line breaks kept, because a line break in a
    Python example is a statement and its indentation is the block. Empty when
    there is no OCR configured, when the frame is blank, or when the processor
    refuses: a frame that cannot be read is not a failed upload.
    """
    if not image_bytes:
        return ""

    import base64

    import documents

    if not documents.documentai_available():
        return ""

    url = (
        f"https://{documents.DOCUMENT_AI_LOCATION}-documentai.googleapis.com/v1/"
        f"projects/{documents.documentai_project()}/locations/"
        f"{documents.DOCUMENT_AI_LOCATION}/processors/"
        f"{documents.DOCUMENT_AI_PROCESSOR}:process"
    )
    payload = {
        "rawDocument": {
            "content": base64.b64encode(image_bytes).decode("ascii"),
            "mimeType": _mime(image_bytes),
        }
    }

    for attempt in range(1, max(1, OCR_ATTEMPTS) + 1):
        try:
            response = requests.post(
                url,
                headers={
                    "Authorization": f"Bearer {documents.documentai_token()}",
                    "Content-Type": "application/json",
                },
                json=payload,
                timeout=OCR_TIMEOUT,
            )
            if response.status_code == 401 and attempt < OCR_ATTEMPTS:
                # The cached token expired between the check and the call.
                documents.forget_documentai_token()
                continue
            if response.status_code != 200:
                print(f"[OCR] HTTP {response.status_code}: {response.text[:200]}")
                return ""
            text = (response.json().get("document") or {}).get("text") or ""
            cleaned = _tidy_text(text)
            if not _useful(cleaned):
                return ""
            return cleaned[:OCR_MAX_CHARS]
        except Exception as error:  # noqa: BLE001 - one unreadable frame is fine
            print(f"[OCR] attempt {attempt} failed: {error}")
    return ""


def _tidy_text(text: str) -> str:
    """Line breaks kept (they are code), runs of blank lines dropped."""
    lines = []
    for line in str(text or "").replace("\r\n", "\n").replace("\x0c", "\n").split("\n"):
        line = line.rstrip()
        if not line.strip() and (not lines or not lines[-1].strip()):
            continue
        lines.append(line)
    while lines and not lines[-1].strip():
        lines.pop()
    return "\n".join(lines).strip()


# A frame caught mid-transition, or a screenshot of a mostly empty editor, comes
# back as one or two stray characters: "0", "D", "1000". Indexed as a slide line
# that is worse than no OCR at all, because it reads as a fact about the screen.
OCR_MIN_CHARS = int(os.getenv("FRAME_OCR_MIN_CHARS", "8") or "8")


def _useful(text: str) -> bool:
    """False for the OCR of a frame that had next to nothing to read."""
    return sum(1 for char in text if char.isalnum()) >= OCR_MIN_CHARS


def read(file_key: str, frames: list[tuple[float, bytes]]) -> list[tuple[float, str]]:
    """What each frame says, read by OCR only, one frame per call.

    Kept for the case where the vision model is unavailable: the words on the
    slide are still the thing a citation needs. gemini_video.read_frames asks
    the model for the same characters first, and falls back to this.
    """
    if not frames:
        return []

    def one(item):
        moment, picture = item
        return moment, ocr(picture)

    results = []
    with ThreadPoolExecutor(max_workers=min(READ_WORKERS, len(frames))) as pool:
        for moment, text in pool.map(one, frames):
            if text:
                results.append((moment, text))
    return results


def frames_at(file_key: str, seconds_list) -> list[tuple[float, str]]:
    """The frames at these exact seconds, as data URLs, for an answer."""
    wanted = []
    for moment in seconds_list:
        if isinstance(moment, (int, float)) and moment >= 0:
            wanted.append(float(moment))
    if not wanted or not configured():
        return []

    with ThreadPoolExecutor(max_workers=min(WORKERS, len(wanted))) as pool:
        pictures = list(pool.map(lambda moment: fetch(file_key, moment), wanted))

    out = []
    for moment, picture in zip(wanted, pictures):
        if picture:
            out.append((moment, data_url(picture)))
    return out
