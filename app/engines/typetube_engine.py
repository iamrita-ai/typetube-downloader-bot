"""Primary engine: the TypeTube SDK (18 platforms, zero dependencies).

Docs: https://github.com/PlayeonX/TypeTube-Py
Key:  message @TypeTubeBot -> free API key

Everything here is defensive: the SDK is versioned independently, so we read
attributes with ``getattr`` fallbacks and treat any exception as "fall back to
yt-dlp" instead of crashing the job.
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

log = logging.getLogger(__name__)

_AUDIO_EXT = {".m4a", ".mp3", ".opus", ".webm", ".aac", ".flac", ".ogg"}


def _first_attr(obj: Any, names: tuple[str, ...], default: Any = None) -> Any:
    for name in names:
        value = getattr(obj, name, None)
        if value not in (None, ""):
            return value
    return default


def _map_progress(raw: Any, stage: Stage) -> Progress:
    """Translate an SDK progress object into our :class:`Progress`."""
    if isinstance(raw, Progress):
        return raw
    downloaded = _first_attr(raw, ("downloaded_bytes", "downloaded", "bytes_done"), 0) or 0
    total = _first_attr(raw, ("total_bytes", "total", "size", "bytes_total"))
    percent = _first_attr(raw, ("percent", "percentage", "progress"))
    speed = _first_attr(raw, ("speed_bps", "speed", "bytes_per_second"))
    return Progress(
        stage=stage,
        downloaded=int(downloaded or 0),
        total=int(total) if total else None,
        speed=float(speed) if speed else None,
        percent=float(percent) if percent is not None else None,
    )


class TypeTubeEngine(BaseEngine):
    name = "typetube"

    def __init__(
        self,
        api_key: str | None,
        *,
        transport: str = "rpc",
        timeout_ms: int = 30_000,
    ) -> None:
        self._api_key = api_key
        self._transport = transport
        self._timeout_ms = timeout_ms
        self._client: Any = None
        self._lock = asyncio.Lock()

    @property
    def available(self) -> bool:
        return bool(self._api_key)

    @property
    def detail(self) -> str:
        if not self._api_key:
            return "no API key (TYPETUBE_API_KEY) - get one free from @TypeTubeBot"
        return f"key configured · transport {self._transport}"

    async def _get_client(self) -> Any:
        async with self._lock:
            if self._client is None:
                from typetube import AsyncTypeTubeClient  # imported lazily

                self._client = AsyncTypeTubeClient(
                    api_key=self._api_key,
                    transport=self._transport,
                    timeout_ms=self._timeout_ms,
                    auto_refresh_token=True,
                    auto_reconnect=True,
                    retry_on_429=True,
                )
                await self._client.__aenter__()
                log.info("TypeTube client connected (transport=%s)", self._transport)
            return self._client

    async def close(self) -> None:
        client, self._client = self._client, None
        if client is not None:
            try:
                await client.__aexit__(None, None, None)
            except Exception:  # pragma: no cover
                log.debug("TypeTube close failed", exc_info=True)

    async def quota(self) -> dict[str, Any]:
        """Owner-panel helper: remaining plan quota."""
        if not self.available:
            return {}
        try:
            client = await self._get_client()
            info = await client.quota()
            return dict(vars(info)) if hasattr(info, "__dict__") else {"raw": str(info)}
        except Exception as exc:  # pragma: no cover - network dependent
            return {"error": str(exc)[:120]}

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
            raise EngineError("TypeTube API key not configured", engine=self.name)

        client = await self._get_client()
        bridge = CallbackBridge(on_progress, asyncio.get_running_loop())

        def hook(raw: Any) -> None:
            if should_cancel and should_cancel():
                raise CancelledByUser()
            bridge.emit(_map_progress(raw, Stage.DOWNLOADING))

        try:
            resolved = await client.resolve(url)
        except Exception as exc:
            raise EngineError(f"resolve failed: {exc}", engine=self.name) from exc

        duration = int(_first_attr(resolved, ("duration", "duration_seconds", "length"), 0) or 0)
        if max_duration and duration and duration > max_duration:
            raise MediaTooLong(duration, max_duration)

        title = str(_first_attr(resolved, ("title", "name"), "media"))[:180]
        ext = "m4a" if kind is MediaKind.AUDIO else "mp4"
        target = out_dir / f"audio.{ext}" if kind is MediaKind.AUDIO else out_dir / f"video.{ext}"

        try:
            if kind is MediaKind.AUDIO:
                await resolved.download_audio(output=str(target), on_progress=hook)
            else:
                downloader = getattr(resolved, "download_media", None) or getattr(resolved, "download_video", None)
                if downloader is None:
                    raise EngineError("SDK exposes no video downloader", engine=self.name)
                try:
                    await downloader(output=str(target), quality=quality, on_progress=hook)
                except TypeError:
                    # Older SDK signature without a quality kwarg.
                    await downloader(output=str(target), on_progress=hook)
        except (EngineError, PolicyError):
            raise
        except Exception as exc:
            raise EngineError(f"download failed: {exc}", engine=self.name) from exc

        produced = _locate(target, out_dir)
        if produced is None:
            raise EngineError("engine reported success but produced no file", engine=self.name)

        size = produced.stat().st_size
        if max_bytes and size > max_bytes:
            produced.unlink(missing_ok=True)
            raise FileTooLarge(size, max_bytes)

        thumb_url = _first_attr(resolved, ("thumbnail", "thumbnail_url"), "")
        return MediaResult(
            path=produced,
            kind=MediaKind.AUDIO if produced.suffix.lower() in _AUDIO_EXT else kind,
            title=title,
            engine=self.name,
            source_url=url,
            uploader=str(_first_attr(resolved, ("author", "uploader", "artist", "channel"), ""))[:120],
            duration=duration,
            thumb_url=str(thumb_url) if thumb_url else "",
        )


def _locate(target: Path, out_dir: Path) -> Path | None:
    """The SDK may write a different container; take whatever landed."""
    if target.exists() and target.stat().st_size > 0:
        return target
    candidates = [p for p in out_dir.rglob("*") if p.is_file() and p.suffix != ".part"]
    if not candidates:
        return None
    return max(candidates, key=lambda p: p.stat().st_size)
