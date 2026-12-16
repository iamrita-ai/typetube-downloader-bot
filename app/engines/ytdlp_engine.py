"""Fallback engine: yt-dlp (1000+ sites).

yt-dlp is synchronous, so the whole download runs in a worker thread while its
progress hooks hop back onto the event loop through :class:`CallbackBridge`.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from pathlib import Path
from typing import Any

from app.core.types import (
    CancelledByUser,
    EngineError,
    FileTooLarge,
    MediaKind,
    MediaResult,
    MediaTooLong,
    PolicyError,
    Progress,
    Stage,
)
from app.engines.base import BaseEngine, ProgressCallback
from app.utils.asyncbridge import CallbackBridge
from app.utils.files import file_size, tool_available

log = logging.getLogger(__name__)

QUALITY_HEIGHTS = {
    "2160p": 2160,
    "1440p": 1440,
    "1080p": 1080,
    "720p": 720,
    "480p": 480,
    "360p": 360,
}


class _Abort(Exception):
    """Raised inside a yt-dlp hook to stop a job mid-flight."""


class YtDlpEngine(BaseEngine):
    name = "yt-dlp"

    def __init__(
        self,
        *,
        ffmpeg_path: str = "ffmpeg",
        cookies_file: str = "",
        proxy: str = "",
        enabled: bool = True,
    ) -> None:
        self._ffmpeg = ffmpeg_path
        self._cookies = cookies_file
        self._proxy = proxy
        self._enabled = enabled

    @property
    def detail(self) -> str:
        if not self._enabled:
            return "disabled (ENABLE_YTDLP_FALLBACK=false)"
        try:
            import yt_dlp
        except ImportError:
            return "not installed - pip install yt-dlp"
        version = getattr(getattr(yt_dlp, "version", None), "__version__", "?")
        return f"ready · yt-dlp {version}"

    @property
    def available(self) -> bool:
        if not self._enabled:
            return False
        try:
            import yt_dlp  # noqa: F401
        except ImportError:  # pragma: no cover
            return False
        return True

    # ------------------------------------------------------------------ api
    async def download(
        self,
        url: str,
        *,
        kind: MediaKind,
        quality: str,
        out_dir: Path,
        on_progress: ProgressCallback,
        should_cancel: Callable[[], bool] | None = None,
        max_bytes: int | None = None,
        max_duration: int | None = None,
    ) -> MediaResult:
        if not self.available:
            raise EngineError("yt-dlp is not installed", engine=self.name)

        bridge = CallbackBridge(on_progress, asyncio.get_running_loop())
        return await asyncio.to_thread(
            self._blocking_download,
            url, kind, quality, out_dir, bridge, should_cancel, max_bytes, max_duration,
        )

    # -------------------------------------------------------------- internal
    def _base_opts(self) -> dict[str, Any]:
        opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "noprogress": True,
            "noplaylist": True,
            "nocheckcertificate": True,
            "socket_timeout": 25,
            "retries": 3,
            "fragment_retries": 3,
            "concurrent_fragment_downloads": 4,
            "ignoreerrors": False,
            "restrictfilenames": False,
            "windowsfilenames": True,
            "cachedir": False,
        }
        if tool_available(self._ffmpeg):
            opts["ffmpeg_location"] = self._ffmpeg
        if self._cookies:
            opts["cookiefile"] = self._cookies
        if self._proxy:
            opts["proxy"] = self._proxy
        return opts

    def _format_selector(self, kind: MediaKind, quality: str) -> dict[str, Any]:
        if kind is MediaKind.AUDIO:
            return {
                "format": "bestaudio[ext=m4a]/bestaudio/best",
                "postprocessors": [
                    {"key": "FFmpegExtractAudio", "preferredcodec": "m4a", "preferredquality": "0"}
                ],
            }
        height = QUALITY_HEIGHTS.get(quality)
        if height is None:
            selector = "bv*+ba/b"
        else:
            selector = (
                f"bv*[height<={height}][ext=mp4]+ba[ext=m4a]/"
                f"bv*[height<={height}]+ba/b[height<={height}]/b"
            )
        return {"format": selector, "merge_output_format": "mp4"}

    def _blocking_download(
        self,
        url: str,
        kind: MediaKind,
        quality: str,
        out_dir: Path,
        bridge: CallbackBridge,
        should_cancel: Callable[[], bool] | None,
        max_bytes: int | None,
        max_duration: int | None,
    ) -> MediaResult:
        try:
            import yt_dlp
        except ImportError as exc:  # pragma: no cover
            raise EngineError("yt-dlp import failed", engine=self.name) from exc

        opts = self._base_opts()
        opts.update(self._format_selector(kind, quality))
        opts["outtmpl"] = {"default": str(out_dir / "%(title).120B [%(id)s].%(ext)s")}
        opts["progress_hooks"] = [self._hook_factory(bridge, should_cancel, max_bytes)]

        try:
            with yt_dlp.YoutubeDL(opts) as downloader:
                # Pass 1 - metadata only: fail fast on duration/size limits and
                # learn the exact byte total so the first ETA is accurate.
                info = downloader.extract_info(url, download=False)
                if info and info.get("_type") == "playlist":
                    entries = [e for e in (info.get("entries") or []) if e]
                    if not entries:
                        raise EngineError("playlist empty", engine=self.name)
                    info = entries[0]

                duration = int(info.get("duration") or 0)
                if max_duration and duration > max_duration:
                    raise MediaTooLong(duration, max_duration)
                expected = int(info.get("filesize") or info.get("filesize_approx") or 0)
                if max_bytes and expected and expected > max_bytes:
                    raise FileTooLarge(expected, max_bytes)

                bridge.emit(Progress(stage=Stage.DOWNLOADING, downloaded=0, total=expected or None))

                # Pass 2 - the real download.
                downloader.download([url])
        except (EngineError, PolicyError):
            raise
        except _Abort as exc:
            reason = str(exc) or "aborted"
            if reason.startswith("cancelled"):
                raise CancelledByUser() from exc
            if reason.startswith("file too large"):
                raise FileTooLarge(file_size(out_dir), max_bytes or 0) from exc
            raise EngineError(reason, engine=self.name, retry_with_fallback=False) from exc
        except Exception as exc:
            raise EngineError(f"{type(exc).__name__}: {exc}", engine=self.name) from exc

        produced = self._pick_output(out_dir)
        if produced is None:
            raise EngineError("yt-dlp produced no file", engine=self.name)

        size = file_size(produced)
        if max_bytes and size > max_bytes:
            produced.unlink(missing_ok=True)
            raise FileTooLarge(size, max_bytes)

        thumb = ""
        thumbs = info.get("thumbnails") or []
        if thumbs:
            thumb = str(thumbs[-1].get("url") or "")
        elif info.get("thumbnail"):
            thumb = str(info["thumbnail"])

        return MediaResult(
            path=produced,
            kind=kind,
            title=str(info.get("title") or produced.stem)[:180],
            engine=self.name,
            source_url=url,
            uploader=str(info.get("uploader") or info.get("channel") or "")[:120],
            duration=duration,
            width=int(info.get("width") or 0),
            height=int(info.get("height") or 0),
            thumb_url=thumb,
        )

    def _hook_factory(
        self,
        bridge: CallbackBridge,
        should_cancel: Callable[[], bool] | None,
        max_bytes: int | None,
    ) -> Callable[[dict[str, Any]], None]:
        def _hook(data: dict[str, Any]) -> None:
            if should_cancel and should_cancel():
                raise _Abort("cancelled by user")

            status = data.get("status")
            if status == "downloading":
                total = data.get("total_bytes") or data.get("total_bytes_estimate")
                if max_bytes and total and total > max_bytes:
                    raise _Abort(f"file too large ({total} > {max_bytes} bytes)")
                bridge.emit(
                    Progress(
                        stage=Stage.DOWNLOADING,
                        downloaded=int(data.get("downloaded_bytes") or 0),
                        total=int(total) if total else None,
                        speed=float(data["speed"]) if data.get("speed") else None,
                    )
                )
            elif status == "finished":
                bridge.emit(Progress(stage=Stage.CONVERTING, percent=100.0))

        return _hook

    @staticmethod
    def _pick_output(out_dir: Path) -> Path | None:
        skip = {".part", ".ytdl", ".temp"}
        files = [p for p in out_dir.rglob("*") if p.is_file() and p.suffix not in skip]
        if not files:
            return None
        return max(files, key=lambda p: p.stat().st_mtime)
