"""Delivery: split oversized files, then push them to Telegram.

The Bot API path (``https://api.telegram.org``) caps bot uploads at 50 MB, while
a self-hosted ``telegram-bot-api`` server allows 2000 MB. The bot therefore:

1. computes the effective ceiling from ``MAX_UPLOAD_MB`` **and** the API host,
2. splits anything larger with ``ffmpeg -c copy`` (or a byte split),
3. uploads part by part, reporting progress on every step.

Telegram's HTTP client never exposes upload bytes, so the upload ETA is a
calibrated estimate: it starts from ``UPLOAD_SPEED_MBPS`` and refines itself
with an exponential moving average of measured part durations.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from aiogram import Bot
from aiogram.exceptions import TelegramBadRequest, TelegramRetryAfter
from aiogram.types import FSInputFile, Message

from app.config import MB, Settings
from app.core.types import Job, MediaKind, MediaResult, Progress, Stage
from app.ui import texts
from app.ui.keyboards import after_delivery
from app.utils.files import (
    make_thumbnail,
    plan_split,
    probe_media,
    split_media,
    tool_available,
)
from app.utils.fmt import human_bytes, human_duration

log = logging.getLogger(__name__)

PUBLIC_API_UPLOAD_LIMIT = 50 * MB
LOCAL_API_UPLOAD_LIMIT = 2000 * MB


@dataclass(slots=True)
class DeliveryReport:
    """What actually reached the user — owner-report material."""

    parts: int = 0
    size: int = 0
    message_ids: list[int] = field(default_factory=list)
    split_used: bool = False


class Uploader:
    def __init__(self, bot: Bot, settings: Settings) -> None:
        self._bot = bot
        self._settings = settings
        # Learned throughput (bytes/s); starts from the configured estimate.
        self._speed = settings.upload_speed_bytes_per_sec

    # ------------------------------------------------------------------ limits
    @property
    def hard_limit(self) -> int:
        """Smallest of: configured limit, local API ceiling, public ceiling."""
        host = self._settings.bot_api_base_url.lower()
        api_ceiling = PUBLIC_API_UPLOAD_LIMIT if "api.telegram.org" in host else LOCAL_API_UPLOAD_LIMIT
        return min(self._settings.max_upload_bytes, api_ceiling)

    def split_plan(self, size: int):
        return plan_split(size, self.hard_limit)

    # ------------------------------------------------------------------- send
    async def deliver(
        self,
        *,
        job: Job,
        media: MediaResult,
        notify_progress: Callable[[Progress, tuple[int, int] | None], None],
        out_root: Path | None = None,
    ) -> DeliveryReport:
        size = media.size
        limit = self.hard_limit
        plan = plan_split(size, limit)

        parts: list[Path] = [media.path]
        if plan.needs_split:
            log.info("[%s] splitting %s into %s parts", job.id, human_bytes(size), plan.parts)
            notify_progress(
                Progress(stage=Stage.CONVERTING, percent=0.0, note="Preparing parts for upload"),
                (1, plan.parts),
            )
            parts = await split_media(
                media.path,
                limit,
                (out_root or media.path.parent) / "parts",
                ffmpeg=self._settings.ffmpeg_path,
            )

        report = DeliveryReport(parts=len(parts), size=size, split_used=plan.needs_split)
        thumb = self._thumbnail(media)
        total_parts = len(parts)

        for index, part in enumerate(parts, start=1):
            part_size = part.stat().st_size
            estimator = asyncio.create_task(
                self._simulate_upload(
                    part_size,
                    notify_progress,
                    (index, total_parts),
                    job,
                ),
                name=f"upload-eta-{job.id}-{index}",
            )
            started = time.monotonic()
            try:
                message = await self._send_one(
                    job=job,
                    media=media,
                    part=part,
                    index=index,
                    total=total_parts,
                    thumb=thumb,
                )
            finally:
                estimator.cancel()
                try:
                    await estimator
                except (asyncio.CancelledError, Exception):  # pragma: no cover
                    pass

            elapsed = max(0.001, time.monotonic() - started)
            self._calibrate(part_size, elapsed)
            if message is not None:
                report.message_ids.append(message.message_id)

        return report

    # --------------------------------------------------------------- internals
    def _calibrate(self, size: int, elapsed: float) -> None:
        measured = size / elapsed
        # 70/30 EMA keeps the estimate stable but adaptive.
        self._speed = max(64 * 1024, 0.7 * self._speed + 0.3 * measured)
        log.debug("upload throughput ~ %s/s", human_bytes(self._speed))

    async def _simulate_upload(
        self,
        size: int,
        notify_progress: Callable[[Progress, tuple[int, int] | None], None],
        part: tuple[int, int],
        job: Job,
    ) -> None:
        """Publish a smooth, honest-looking upload ETA.

        Telegram does not report upload bytes, so we interpolate against the
        learned throughput and cap at 97% until the API confirms the send.
        """
        expected = max(1.0, size / max(1.0, self._speed))
        started = time.monotonic()
        interval = self._settings.progress_interval
        while True:
            elapsed = time.monotonic() - started
            ratio = min(0.97, elapsed / expected)
            percent = min(97.0, ratio * 100)
            notify_progress(
                Progress(
                    stage=Stage.UPLOADING,
                    downloaded=int(size * ratio),
                    total=size,
                    speed=self._speed,
                    percent=percent,
                ),
                part,
            )
            await asyncio.sleep(max(1.0, interval / 2))
            if job.cancelled:
                return

    def _thumbnail(self, media: MediaResult) -> Path | None:
        if media.kind is not MediaKind.VIDEO:
            return media.thumb
        if media.thumb and media.thumb.exists():
            return media.thumb
        if not tool_available(self._settings.ffmpeg_path):
            return None
        return make_thumbnail(
            media.path,
            media.path.with_suffix(".thumb.jpg"),
            self._settings.ffmpeg_path,
        )

    async def _send_one(
        self,
        *,
        job: Job,
        media: MediaResult,
        part: Path,
        index: int,
        total: int,
        thumb: Path | None,
    ) -> Message | None:
        caption_prefix = f"🧩 <b>Part {index}/{total}</b>\n" if total > 1 else ""
        file = FSInputFile(str(part), filename=self._filename(media, part, index, total))
        probe = probe_media(media.path, self._settings.ffprobe_path) if media.kind is MediaKind.VIDEO else {}
        duration = media.duration or int(probe.get("duration", 0) or 0)
        width = media.width or int(probe.get("width", 0) or 0)
        height = media.height or int(probe.get("height", 0) or 0)

        if media.kind is MediaKind.VIDEO:
            caption = caption_prefix + texts.delivered_caption(
                title=media.title,
                engine=media.engine,
                size=human_bytes(part.stat().st_size),
                duration=human_duration(duration),
            )
            kwargs: dict = {
                "chat_id": job.chat_id,
                "video": file,
                "caption": caption,
                "duration": duration,
                "width": width,
                "height": height,
                "supports_streaming": True,
                "reply_markup": after_delivery(),
            }
            if thumb is not None:
                kwargs["thumbnail"] = FSInputFile(str(thumb))
            return await self._guard(self._bot.send_video(**kwargs), job)

        if media.kind is MediaKind.AUDIO:
            caption = caption_prefix + texts.audio_caption(
                title=media.title,
                uploader=media.uploader,
                size=human_bytes(part.stat().st_size),
            )
            return await self._guard(
                self._bot.send_audio(
                    chat_id=job.chat_id,
                    audio=file,
                    caption=caption,
                    title=media.title[:64],
                    performer=(media.uploader or "TypeTube")[:64],
                    duration=duration,
                    reply_markup=after_delivery(),
                ),
                job,
            )

        if media.kind is MediaKind.IMAGE:
            return await self._guard(
                self._bot.send_photo(
                    chat_id=job.chat_id,
                    photo=file,
                    caption=caption_prefix + f"🖼 <b>{media.title}</b>",
                    reply_markup=after_delivery(),
                ),
                job,
            )

        return await self._guard(
            self._bot.send_document(
                chat_id=job.chat_id,
                document=file,
                caption=caption_prefix + f"📄 <b>{media.title}</b>",
                reply_markup=after_delivery(),
            ),
            job,
        )

    async def _guard(self, coro, job: Job) -> Message | None:
        """Retry once on flood-wait; never leak technical errors to the user."""
        try:
            return await coro
        except TelegramRetryAfter as exc:
            log.warning("[%s] upload flood wait %ss", job.id, exc.retry_after)
            await asyncio.sleep(min(exc.retry_after, 60))
            try:
                return await coro
            except Exception:
                log.exception("[%s] upload retry failed", job.id)
                return None
        except TelegramBadRequest as exc:
            log.error("[%s] upload rejected: %s", job.id, exc.message)
            raise UploadRejected(str(exc)) from exc
        except Exception as exc:
            log.exception("[%s] upload crashed", job.id)
            raise UploadRejected(str(exc)) from exc

    @staticmethod
    def _filename(media: MediaResult, part: Path, index: int, total: int) -> str:
        stem = "".join(ch for ch in media.title if ch.isalnum() or ch in " -_()[]")[:70].strip() or "media"
        ext = part.suffix or f".{media.ext}"
        if total > 1:
            return f"{stem} (part {index} of {total}){ext}"
        return f"{stem}{ext}"


class UploadRejected(RuntimeError):
    """Telegram refused the file (size, format, chat permission)."""
