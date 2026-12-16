"""Application container: one object wired into every handler.

Holds the engines, the delivery service, in-memory job/request registries and the
per-user fairness guards (cooldown, daily quota, one job at a time).
"""

from __future__ import annotations

import asyncio
import logging
import shutil
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from aiogram import Bot

from app.config import Settings
from app.core.types import Job
from app.engines.typetube_engine import TypeTubeEngine
from app.engines.ytdlp_engine import YtDlpEngine
from app.services.pipeline import Pipeline
from app.services.store import Store
from app.services.uploader import Uploader

log = logging.getLogger(__name__)

PENDING_TTL = 600.0  # seconds a format menu stays valid


@dataclass(slots=True)
class PendingRequest:
    """A resolved-but-not-yet-started download, referenced by a short id."""

    id: str
    url: str
    user_id: int
    chat_id: int
    created_at: float = field(default_factory=time.time)
    title: str = ""
    duration: int = 0

    @property
    def expired(self) -> bool:
        return (time.time() - self.created_at) > PENDING_TTL


class AppContext:
    def __init__(self, settings: Settings, bot: Bot) -> None:
        self.settings = settings
        self.bot = bot

        self.store = Store(settings.work_dir / "store.json")
        self.typetube = TypeTubeEngine(
            settings.typetube_key,
            transport=settings.typetube_transport,
        )
        self.ytdlp = YtDlpEngine(
            ffmpeg_path=settings.ffmpeg_path,
            cookies_file=settings.ytdlp_cookies_file,
            proxy=settings.ytdlp_proxy,
            enabled=settings.enable_ytdlp_fallback,
        )
        engines = [self.typetube] if self.typetube.available else []
        if self.ytdlp.available:
            engines.append(self.ytdlp)
        self.pipeline = Pipeline(engines)
        self.uploader = Uploader(bot, settings)

        self.semaphore = asyncio.Semaphore(settings.max_concurrent_downloads)
        self.jobs: dict[str, Job] = {}
        self.tasks: dict[str, asyncio.Task[Any]] = {}
        self.pending: dict[str, PendingRequest] = {}
        self._last_request: dict[int, float] = {}
        self.started_at = time.time()
        self.delivered_bytes = 0

    # ------------------------------------------------------------------ pending
    def add_pending(self, url: str, user_id: int, chat_id: int) -> PendingRequest:
        self._prune_pending()
        request = PendingRequest(
            id=uuid.uuid4().hex[:10],
            url=url,
            user_id=user_id,
            chat_id=chat_id,
        )
        self.pending[request.id] = request
        return request

    def get_pending(self, request_id: str) -> PendingRequest | None:
        request = self.pending.get(request_id)
        if request is None or request.expired:
            self.pending.pop(request_id, None)
            return None
        return request

    def drop_pending(self, request_id: str) -> None:
        self.pending.pop(request_id, None)

    def _prune_pending(self) -> None:
        for key in [k for k, v in self.pending.items() if v.expired]:
            self.pending.pop(key, None)

    # ---------------------------------------------------------------- fairness
    def cooldown_left(self, user_id: int) -> int:
        if user_id == self.settings.owner_id:
            return 0
        last = self._last_request.get(user_id, 0.0)
        remaining = self.settings.per_user_cooldown_seconds - (time.time() - last)
        return max(0, int(remaining))

    def mark_request(self, user_id: int) -> None:
        self._last_request[user_id] = time.time()

    def active_job_for(self, user_id: int) -> Job | None:
        for job in self.jobs.values():
            if job.user_id == user_id:
                return job
        return None

    def register(self, job: Job, task: asyncio.Task[Any]) -> None:
        self.jobs[job.id] = job
        self.tasks[job.id] = task

    def unregister(self, job_id: str) -> None:
        self.jobs.pop(job_id, None)
        self.tasks.pop(job_id, None)

    def get_job(self, job_id: str) -> Job | None:
        return self.jobs.get(job_id)

    # -------------------------------------------------------------------- owner
    async def notify_owner(self, text: str) -> None:
        """Backend reporting channel. Silent failure: never affects a job."""
        try:
            await self.bot.send_message(
                self.settings.owner_id,
                text,
                disable_web_page_preview=True,
            )
        except Exception:
            log.debug("owner notification failed", exc_info=True)

    def engine_health(self) -> dict[str, bool]:
        return {
            "typetube": self.typetube.available,
            "yt-dlp": self.ytdlp.available,
        }

    def disk_free(self) -> str:
        try:
            usage = shutil.disk_usage(self.settings.work_dir)
            return f"{usage.free / (1024**3):.2f} GB"
        except OSError:
            return "unknown"

    # ------------------------------------------------------------------ teardown
    async def shutdown(self) -> None:
        for task in list(self.tasks.values()):
            task.cancel()
        for job in list(self.jobs.values()):
            job.cancel()
        await self.typetube.close()
        log.info("context shut down")
