# syntax=docker/dockerfile:1
# ---------------------------------------------------------------------------
#  TypeTube Downloader Bot — production image
#  Includes ffmpeg/ffprobe (needed for muxing, thumbnails and splitting).
# ---------------------------------------------------------------------------
FROM python:3.12-slim AS base

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# ffmpeg = muxing + thumbnails + lossless splitting
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl tini \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# ---- dependencies first (max layer cache) ----
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# ---- application ----
COPY app ./app
COPY assets ./assets

# Non-root runtime user; Render mounts nothing here, so this is enough.
RUN useradd --create-home --uid 10001 bot \
    && mkdir -p /tmp/typetube-work \
    && chown -R bot:bot /app /tmp/typetube-work
USER bot

ENV HOST=0.0.0.0 \
    PORT=8080 \
    MODE=webhook \
    WORK_DIR=/tmp/typetube-work \
    FFMPEG_PATH=ffmpeg \
    FFPROBE_PATH=ffprobe

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${PORT}/healthz" || exit 1

# tini reaps the ffmpeg children we spawn
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["python", "-m", "app"]
