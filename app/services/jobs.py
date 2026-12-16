"""The download lifecycle: resolve -> fetch -> deliver -> report -> clean up.

This is the only place that knows the full order of operations. Handlers just
call :meth:`JobRunner.start` and forget about it.
"""

from __future__ import annotations

import asyncio
import logging
import time

from aiogram.exceptions import TelegramBadRequest

from app.core.context import AppContext
from app.core.types import (
    CancelledByUser,
    DownloadError,
    FileTooLarge,
    Job,
    MediaKind,
    MediaTooLong,
    PolicyError,
    Progress,
    Stage,
)
from app.services.uploader import UploadRejected
from app.ui import texts
from app.ui.keyboards import cancel_menu
from app.ui.owner_texts import job_failed, job_finished, job_started
from app.ui.progress import StatusMessage
from app.utils.files import Workspace, new_job_id
from app.utils.fmt import human_bytes, human_duration

log = logging.getLogger(__name__)


class JobRunner:
    def __init__(self, ctx: AppContext) -> None:
        self._ctx = ctx

    # ------------------------------------------------------------------- start
    async def start(
        self,
        *,
        chat_id: int,
        user_id: int,
        url: str,
        kind: MediaKind,
        quality: str,
    ) -> Job:
        """Create the job, spawn its task and return immediately."""
        settings = self._ctx.settings
        job = Job(
            id=new_job_id(),
            user_id=user_id,
            chat_id=chat_id,
            url=url,
            kind=kind,
            quality=quality,
            stage=Stage.RESOLVING,
        )
        task = asyncio.create_task(
            self._run(job),
            name=f"job-{job.id}",
        )
        self._ctx.register(job, task)
        self._ctx.store.consume_quota(user_id)
        log.info(
            "[%s] queued by user=%s kind=%s quality=%s",
            job.id, user_id, kind.value, quality,
        )
        if settings.owner_notify_errors:
            await self._ctx.notify_owner(
                job_started(job, self._ctx.store.quota_left(user_id, settings.daily_quota_per_user))
            )
        return job

    def status_message(self, chat_id: int, job: Job) -> StatusMessage:
        return StatusMessage(
            self._ctx.bot,
            chat_id,
            interval=self._ctx.settings.progress_interval,
            mode=self._ctx.settings.progress_mode,
        )

    # --------------------------------------------------------------------- run
    async def _run(self, job: Job) -> None:
        ctx = self._ctx
        settings = ctx.settings
        started = time.monotonic()

        status = self.status_message(job.chat_id, job)
        try:
            await status.start(
                job,
                texts.RESOLVING_TEXT.format(url=job.url[:80]),
                markup=cancel_menu(job.id),
            )
        except TelegramBadRequest:
            log.exception("[%s] could not send the status card", job.id)
            ctx.unregister(job.id)
            return

        workspace = Workspace(settings.work_dir, job.id)
        reporter = self._reporter(status, job)
        try:
            async with ctx.semaphore:
                media = await ctx.pipeline.run(
                    job,
                    workspace.path,
                    reporter,
                    max_bytes=settings.max_upload_bytes,
                    max_duration=settings.max_duration_seconds,
                )
                job.stage = Stage.UPLOADING
                status.push(Progress(stage=Stage.UPLOADING, percent=0.0))

                report = await ctx.uploader.deliver(
                    job=job,
                    media=media,
                    notify_progress=lambda prog, part: status.push(prog, part=part),
                    out_root=workspace.path,
                )

            elapsed = time.monotonic() - started
            ctx.delivered_bytes += report.size
            ctx.store.record_job(ok=True, size=report.size, user_id=job.user_id)

            job.stage = Stage.DONE
            await status.final(
                "✅ <b>Delivered</b>\n"
                f"🎬 {media.title[:90]}\n"
                f"📦 {human_bytes(report.size)}"
                + (f" · 🧩 {report.parts} parts" if report.parts > 1 else "")
                + f"\n⏱ finished in {human_duration(elapsed)}",
            )
            log.info(
                "[%s] done engine=%s size=%s parts=%s elapsed=%.1fs",
                job.id, media.engine, human_bytes(report.size), report.parts, elapsed,
            )
            if settings.owner_notify_errors:
                await ctx.notify_owner(
                    job_finished(
                        job,
                        size=report.size,
                        parts=report.parts,
                        engine=media.engine,
                        elapsed=elapsed,
                    )
                )
        except asyncio.CancelledError:
            job.cancel()
            await self._fail(status, job, texts.CANCELLED)
            raise
        except CancelledByUser:
            await self._fail(status, job, texts.CANCELLED)
        except FileTooLarge as exc:
            ctx.store.record_job(ok=False, user_id=job.user_id)
            await self._fail(
                status,
                job,
                texts.TOO_LARGE.format(
                    size=human_bytes(exc.size),
                    limit=human_bytes(exc.limit),
                ),
            )
            await self._report_failure(job, [str(exc)])
        except MediaTooLong as exc:
            ctx.store.record_job(ok=False, user_id=job.user_id)
            await self._fail(
                status,
                job,
                texts.TOO_LONG.format(limit=human_duration(exc.limit)),
            )
            await self._report_failure(job, [str(exc)])
        except (DownloadError, UploadRejected, PolicyError) as exc:
            attempts = getattr(exc, "attempts", []) or [str(exc)]
            all_failed = bool(getattr(exc, "all_failed", False))
            ctx.store.record_job(ok=False, user_id=job.user_id)
            log.warning("[%s] failed (all_failed=%s): %s", job.id, all_failed, exc)
            await self._fail(status, job, texts.GENERIC_ERROR)
            await self._report_failure(job, attempts, all_failed=all_failed)
        except Exception as exc:  # last-resort safety net
            ctx.store.record_job(ok=False, user_id=job.user_id)
            log.exception("[%s] unexpected crash", job.id)
            await self._fail(status, job, texts.GENERIC_ERROR)
            await self._report_failure(job, [f"unexpected {type(exc).__name__}: {exc}"])
        finally:
            await status.close()
            workspace.cleanup()
            ctx.unregister(job.id)

    # ----------------------------------------------------------------- helpers
    def _reporter(self, status: StatusMessage, job: Job):
        async def report(progress: Progress) -> None:
            job.stage = progress.stage
            if progress.downloaded:
                job.bytes_downloaded = progress.downloaded
            status.push(progress)

        return report

    async def _fail(self, status: StatusMessage, job: Job, text: str) -> None:
        job.stage = Stage.DONE
        await status.final(text)

    async def _report_failure(self, job: Job, attempts: list[str], *, all_failed: bool = False) -> None:
        """Instant owner DM. ``all_failed`` marks a full-chain outage (major)."""
        if not self._ctx.settings.owner_notify_errors:
            return
        await self._ctx.notify_owner(
            job_failed(
                job,
                attempts=attempts,
                error=job.error or "see attempts",
                all_failed=all_failed,
            )
        )
