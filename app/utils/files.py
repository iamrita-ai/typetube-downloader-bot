"""Filesystem helpers: per-job workspaces, probing, thumbnails and splitting.

Render's disk is ephemeral and small, so every job gets its own directory that
is removed the moment the upload finishes (success or failure).
"""

from __future__ import annotations

import asyncio
import logging
import math
import shutil
import subprocess
import uuid
from dataclasses import dataclass
from pathlib import Path

log = logging.getLogger(__name__)

VIDEO_EXT = {".mp4", ".mkv", ".webm", ".mov", ".m4v", ".avi", ".flv", ".ts"}
AUDIO_EXT = {".m4a", ".mp3", ".opus", ".flac", ".wav", ".aac", ".ogg", ".oga"}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp"}


@dataclass(slots=True)
class SplitPlan:
    """How a file that exceeds the upload ceiling gets chopped up."""

    parts: int
    part_bytes: int

    @property
    def needs_split(self) -> bool:
        return self.parts > 1


def plan_split(size: int, limit: int) -> SplitPlan:
    """Decide how many parts a ``size``-byte file needs for a ``limit`` ceiling.

    Kept pure so it is trivially unit-testable.
    """
    if size <= 0 or limit <= 0:
        return SplitPlan(parts=1, part_bytes=max(size, 0))
    if size <= limit:
        return SplitPlan(parts=1, part_bytes=size)
    # 95% of the ceiling leaves room for multipart protocol overhead.
    safe_limit = int(limit * 0.95)
    parts = math.ceil(size / safe_limit)
    return SplitPlan(parts=parts, part_bytes=math.ceil(size / parts))


def file_size(path: Path) -> int:
    try:
        return path.stat().st_size
    except OSError:
        return 0


def is_media_ext(path: Path) -> bool:
    return path.suffix.lower() in VIDEO_EXT | AUDIO_EXT


def tool_available(tool: str) -> bool:
    if not tool:
        return False
    resolved = shutil.which(tool) or (tool if Path(tool).exists() else None)
    return resolved is not None


class Workspace:
    """A per-job scratch directory, always cleaned up."""

    def __init__(self, root: Path, job_id: str) -> None:
        self.path = Path(root) / job_id
        self.path.mkdir(parents=True, exist_ok=True)

    def __enter__(self) -> Path:
        return self.path

    def __exit__(self, *exc_info: object) -> None:
        self.cleanup()

    def cleanup(self) -> None:
        shutil.rmtree(self.path, ignore_errors=True)

    def newest_file(self) -> Path | None:
        files = [p for p in self.path.rglob("*") if p.is_file() and p.suffix != ".part"]
        if not files:
            return None
        return max(files, key=lambda p: p.stat().st_mtime)


def new_job_id() -> str:
    return uuid.uuid4().hex[:12]


def probe_media(path: Path, ffprobe: str = "ffprobe") -> dict[str, float]:
    """Best-effort ffprobe: duration / width / height. Never raises."""
    if not tool_available(ffprobe):
        return {}
    cmd = [
        ffprobe, "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=width,height:format=duration",
        "-of", "default=noprint_wrappers=1", str(path),
    ]
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=25).stdout
    except (OSError, subprocess.SubprocessError):
        return {}
    data: dict[str, float] = {}
    for line in out.splitlines():
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip()
        if key in {"width", "height", "duration"}:
            try:
                data[key] = float(value)
            except ValueError:
                continue
    return data


def make_thumbnail(video: Path, out: Path, ffmpeg: str = "ffmpeg", at: int = 2) -> Path | None:
    """Grab a JPEG frame for the video's Telegram preview."""
    if not tool_available(ffmpeg):
        return None
    cmd = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
        "-ss", str(at), "-i", str(video), "-frames:v", "1",
        "-vf", "scale=320:-2", str(out),
    ]
    try:
        subprocess.run(cmd, capture_output=True, timeout=45, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    return out if out.exists() and out.stat().st_size > 0 else None


async def split_media(
    path: Path,
    limit: int,
    out_dir: Path,
    *,
    ffmpeg: str = "ffmpeg",
) -> list[Path]:
    """Split an oversized file into Telegram-friendly parts.

    Media containers are cut with ``ffmpeg -c copy`` (fast, lossless, keeps the
    parts playable). Anything else falls back to a raw byte split with
    ``.partNN`` suffixes plus a ``.zip``-style note in the caption.
    """
    plan = plan_split(file_size(path), limit)
    if not plan.needs_split:
        return [path]

    out_dir.mkdir(parents=True, exist_ok=True)
    ext = path.suffix or ".bin"

    if is_media_ext(path) and tool_available(ffmpeg):
        duration = probe_media(path, ffmpeg.replace("ffmpeg", "ffprobe")).get("duration", 0)
        if duration > 0:
            segment_time = max(5, int(duration / plan.parts))
            pattern = str(out_dir / f"{path.stem}.part%03d{ext}")
            cmd = [
                ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
                "-i", str(path), "-c", "copy", "-map", "0",
                "-f", "segment", "-segment_time", str(segment_time),
                "-reset_timestamps", "1", "-avoid_negative_ts", "1",
                pattern,
            ]
            code = await asyncio.to_thread(
                lambda: subprocess.run(cmd, capture_output=True, timeout=1800).returncode
            )
            parts = sorted(out_dir.glob(f"{path.stem}.part*{ext}"))
            if code == 0 and len(parts) > 1 and max(file_size(p) for p in parts) <= limit:
                return parts
            for broken in parts:
                broken.unlink(missing_ok=True)
            log.warning("ffmpeg split unusable, falling back to byte split")

    return await asyncio.to_thread(_byte_split, path, plan.part_bytes, out_dir)


def _byte_split(path: Path, chunk: int, out_dir: Path) -> list[Path]:
    """Raw chunking: last-resort split that works for any file type."""
    out_dir.mkdir(parents=True, exist_ok=True)
    parts: list[Path] = []
    with path.open("rb") as src:
        index = 1
        while True:
            block = src.read(chunk)
            if not block:
                break
            part = out_dir / f"{path.stem}.part{index:03d}{path.suffix}"
            part.write_bytes(block)
            parts.append(part)
            index += 1
    return parts
