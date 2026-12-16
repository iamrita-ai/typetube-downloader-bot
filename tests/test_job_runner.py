"""End-to-end lifecycle test with a fake bot — no network, no Telegram.

Proves the important contract: a successful job delivers, reports to the owner,
cleans its workspace and unregisters itself; a failing job tells the user
something friendly and the owner the full truth.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.config import Settings
from app.core.context import AppContext
from app.core.types import (
    CancelledByUser,
    DownloadError,
    Job,
    MediaKind,
    MediaResult,
    Progress,
)
from app.engines.base import BaseEngine
from app.services.jobs import JobRunner
from app.services.pipeline import Pipeline
from app.services.uploader import DeliveryReport
from app.ui.progress import FakeStatus


class DummyBot:
    def __init__(self) -> None:
        self.messages: list[tuple[int, str]] = []

    async def send_message(self, chat_id: int, text: str, **_: object):
        self.messages.append((chat_id, text))
        return None

    async def close(self) -> None:
        return None


class ScriptedEngine(BaseEngine):
    def __init__(self, name: str, *, fail: Exception | None = None) -> None:
        self.name = name
        self._fail = fail

    @property
    def available(self) -> bool:
        return True

    async def download(self, url, *, kind, quality, out_dir, on_progress, **kwargs):
        await on_progress(Progress(percent=50.0))
        should_cancel = kwargs.get("should_cancel")
        if should_cancel and should_cancel():
            raise CancelledByUser()
        if self._fail:
            raise self._fail
        target = Path(out_dir) / "movie.mp4"
        target.write_bytes(b"0" * 2048)
        return MediaResult(
            path=target,
            kind=MediaKind.VIDEO,
            title="Test clip",
            engine=self.name,
            duration=42,
        )


class StubUploader:
    def __init__(self, *, explode: bool = False) -> None:
        self.explode = explode
        self.reports = 0

    async def deliver(self, *, job, media, notify_progress, out_root=None):
        if self.explode:
            from app.services.uploader import UploadRejected

            raise UploadRejected("Request Entity Too Large")
        notify_progress(Progress(percent=100.0), (1, 1))
        self.reports += 1
        return DeliveryReport(parts=1, size=media.size, message_ids=[7])


class RecordingRunner(JobRunner):
    """Swap the live card for a recorder."""

    def __init__(self, ctx: AppContext) -> None:
        super().__init__(ctx)
        self.status = FakeStatus()

    def status_message(self, chat_id: int, job: Job) -> FakeStatus:  # type: ignore[override]
        return self.status


def _settings(tmp_path: Path) -> Settings:
    return Settings(
        bot_token="1:test",
        owner_id=999,
        mode="polling",
        work_dir=tmp_path,
        max_upload_mb=50,
        progress_interval=9,
        owner_notify_errors=True,
        daily_quota_per_user=5,
        per_user_cooldown_seconds=0,
    )


def _context(tmp_path: Path, *, engine: BaseEngine, uploader: StubUploader):
    settings = _settings(tmp_path)
    bot = DummyBot()
    ctx = AppContext(settings, bot)
    ctx.pipeline = Pipeline([engine])
    ctx.uploader = uploader  # type: ignore[assignment]
    return ctx, bot


async def test_successful_job_delivers_and_reports(tmp_path):
    ctx, bot = _context(tmp_path, engine=ScriptedEngine("typetube"), uploader=StubUploader())
    runner = RecordingRunner(ctx)

    job = await runner.start(
        chat_id=1, user_id=5, url="https://x/y", kind=MediaKind.VIDEO, quality="720p"
    )
    await ctx.tasks[job.id]

    assert "Delivered" in runner.status.texts[-1]
    assert job.cancelled is False
    assert list(ctx.jobs) == []                       # unregistered
    assert not (tmp_path / job.id).exists()           # workspace cleaned
    assert ctx.store.snapshot()["stats"]["ok"] == 1
    owner_texts = [text for _, text in bot.messages]
    assert any("JOB STARTED" in text for text in owner_texts)
    assert any("JOB DONE" in text for text in owner_texts)


async def test_failure_shows_friendly_text_and_full_owner_trail(tmp_path):
    failing = ScriptedEngine("typetube", fail=DownloadError("boom"))
    ctx, bot = _context(tmp_path, engine=failing, uploader=StubUploader())
    runner = RecordingRunner(ctx)

    job = await runner.start(
        chat_id=1, user_id=5, url="https://x/y", kind=MediaKind.AUDIO, quality="best"
    )
    await ctx.tasks[job.id]

    user_text = runner.status.texts[-1]
    assert "didn't work" in user_text
    assert "boom" not in user_text                    # no backend leak to the user

    owner_blob = "\n".join(text for _, text in bot.messages)
    # A single-engine pipeline means the whole chain died -> critical banner.
    assert "ALL ENGINES FAILED" in owner_blob
    assert "typetube" in owner_blob
    assert ctx.store.snapshot()["stats"]["failed"] == 1


async def test_upload_rejection_is_reported_not_crashed(tmp_path):
    ctx, bot = _context(
        tmp_path, engine=ScriptedEngine("yt-dlp"), uploader=StubUploader(explode=True)
    )
    runner = RecordingRunner(ctx)
    job = await runner.start(
        chat_id=1, user_id=5, url="https://x/y", kind=MediaKind.VIDEO, quality="480p"
    )
    await ctx.tasks[job.id]

    assert "didn't work" in runner.status.texts[-1]
    blob = "\n".join(text for _, text in bot.messages)
    assert "JOB FAILED" in blob or "ALL ENGINES FAILED" in blob
    assert "JOB DONE" not in blob
    assert list(ctx.jobs) == []


async def test_cancel_mid_flight(tmp_path):
    ctx, _ = _context(tmp_path, engine=ScriptedEngine("yt-dlp"), uploader=StubUploader())
    runner = RecordingRunner(ctx)
    job = await runner.start(
        chat_id=1, user_id=5, url="https://x/y", kind=MediaKind.VIDEO, quality="360p"
    )
    job.cancel()
    await ctx.tasks[job.id]
    assert job.cancelled is True
    assert "Delivered" not in runner.status.texts[-1]


@pytest.mark.parametrize("kind", [MediaKind.VIDEO, MediaKind.AUDIO])
async def test_quota_is_consumed(tmp_path, kind):
    ctx, _ = _context(tmp_path, engine=ScriptedEngine("yt-dlp"), uploader=StubUploader())
    runner = RecordingRunner(ctx)
    before = ctx.store.quota_left(77, 5)
    job = await runner.start(
        chat_id=1, user_id=77, url="https://x/y", kind=kind, quality="best"
    )
    await ctx.tasks[job.id]
    assert ctx.store.quota_left(77, 5) == before - 1
