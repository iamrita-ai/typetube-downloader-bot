# syntax=docker/dockerfile:1
# ---------------------------------------------------------------------------
#  TypeTube Downloader Bot — production image
#    * ffmpeg/ffprobe  -> muxing, thumbnails, lossless splitting
#    * node 18+        -> secondary engine (bridge/typetube_node, typetube SDK)
# ---------------------------------------------------------------------------
FROM python:3.12-slim AS base

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    NODE_NO_WARNINGS=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ffmpeg ca-certificates curl tini nodejs npm \
    && rm -rf /var/lib/apt/lists/* \
    && node --version

WORKDIR /app

# ---- python deps (own layer: they change least often) ----
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# ---- node bridge deps (own layer, reproducible via the lockfile) ----
COPY bridge/typetube_node/package.json bridge/typetube_node/package-lock.json ./bridge/typetube_node/
RUN cd bridge/typetube_node \
    && (npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund)

# ---- application ----
COPY app ./app
COPY assets ./assets
COPY bridge ./bridge

# Non-root runtime user; the work dir is the only writable place.
RUN useradd --create-home --uid 10001 bot \
    && mkdir -p /tmp/typetube-work \
    && chown -R bot:bot /app /tmp/typetube-work
USER bot

ENV HOST=0.0.0.0 \
    PORT=8080 \
    MODE=webhook \
    WORK_DIR=/tmp/typetube-work \
    FFMPEG_PATH=ffmpeg \
    FFPROBE_PATH=ffprobe \
    TYPETUBE_NODE_BIN=node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${PORT}/healthz" || exit 1

# tini reaps the ffmpeg / node children we spawn
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["python", "-m", "app"]
