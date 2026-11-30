# ChronoMark backend: FastAPI + ffmpeg, with Qdrant Cloud and Cloudflare R2
# reached over the network from backend/.env (nothing vector- or video-related
# is stored in the image or on the container's disk beyond derived artifacts).
#
# Python 3.12 (wheels for torch/transformers are the most reliable here) with
# ffmpeg from apt, plus curl+unzip for the Deno install script below.
# python:3.12-slim ships neither.

FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    # Model caches (MiniLM, CLIP) live in a named volume, not in the image,
    # so they survive rebuilds and are downloaded exactly once.
    HF_HOME=/cache/huggingface

# graphviz: `dot` draws the diagrams an answer asks for (a DFA, a tree, a
# dependency graph) from the DOT text the model writes. Layout by hand is the
# part that never looks right; this is 4 MB for a solved problem.
# catdoc: reads the binary Word 97 (.doc) and PowerPoint 97 (.ppt) formats that
# python-docx and python-pptx cannot open.
# libreoffice: turns a Word file or a deck into a PDF, which is the only way the
# viewer can show it looking like the file. Writer and Impress only, no Base, no
# Calc, no Java: the filters that matter for the two formats we accept.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ffmpeg curl unzip ca-certificates graphviz catdoc \
        libreoffice-writer libreoffice-impress \
        fonts-dejavu-core fonts-liberation \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Deno: the JS runtime yt-dlp needs to solve YouTube's n challenge. Without
# it every download degrades to storyboard images ("Requested format is not
# available"). DENO_INSTALL=/usr/local puts the binary in /usr/local/bin,
# which is already on PATH (the default $HOME/.deno location is NOT).
RUN curl -fsSL https://deno.land/install.sh | DENO_INSTALL=/usr/local sh \
    && deno --version

COPY requirements.txt ./

# torch first, pinned to CPU wheels: on Linux the plain `pip install torch`
# pulls the CUDA build with all the NVIDIA libraries, which is several GB
# the backend never uses. Installing it first means the `torch` line in
# requirements.txt is then already satisfied.
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --index-url https://download.pytorch.org/whl/cpu torch torchvision \
    && pip install -r requirements.txt

# The code last: any edit rebuilds this thin layer in seconds.
COPY . .

# Nothing here needs root: uvicorn, ffmpeg and yt-dlp all parse files a stranger
# uploaded, so they should not run as the account that can rewrite the image's
# own files. The entrypoint starts as root only long enough to give the app user
# the mounted directories, then drops the privileges for the actual process.
RUN useradd --uid 10001 --create-home --shell /usr/sbin/nologin chronomark \
    && mkdir -p /app/state \
    && chown -R chronomark:chronomark /app \
    && chmod +x /app/entrypoint.sh
ENTRYPOINT ["/app/entrypoint.sh"]

# The app can take a while to answer the first request (model warmup at
# startup), so the healthcheck gets a long grace period.
HEALTHCHECK --interval=30s --timeout=5s --start-period=180s --retries=5 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/openapi.json', timeout=4)" || exit 1

EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
