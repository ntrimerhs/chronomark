"""Test doubles for the heavy stack the API imports at import time.

`main` pulls in ffmpeg, torch, transformers, qdrant and openai at module level,
because the running app genuinely needs them. The tests here do not: they check
routing, the media signature, the storage helpers and the diagram sanitiser, and
none of those touch a model or a decoder.

Installing that stack in CI would turn a ten second job into a two gigabyte
download for no coverage, so the modules are replaced with doubles before the
app is imported. A `MagicMock` answers any attribute, which is exactly what an
`from x import a, b, c` needs, and the code inside them never runs.

Anything the tests actually exercise (auth_guard, the sanitiser, the signature
helpers) is left alone: a double there would be testing the double.
"""

import sys
from unittest.mock import MagicMock

# Third-party, or ours, but all of them drag in a model runtime or a media
# pipeline at import time.
STUBBED = (
    "ffmpeg",
    "torch",
    "transformers",
    "openai",
    "qdrant_client",
    "qdrant_client.models",
    "qdrant_client.http",
    "qdrant_client.http.models",
    "video_processing",
    "cloudflare_media",
    "cloudflare_stream",
    "whisper",
    "bert",
    "qdrant_store",
    "llama",
    "documents",
)

for name in STUBBED:
    sys.modules.setdefault(name, MagicMock())
