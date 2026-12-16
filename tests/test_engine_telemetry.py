"""Owner-only engine telemetry: which method worked, and instant failure alerts."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.config import Settings
from app.core.context import AppContext
from app.core.types import DownloadError, EngineError, Job, MediaKind, MediaResult, Progress
from app.engines.base import BaseEngine
from app.services.pipeline import Pipeline
from app.services.store import Store
from app.ui.owner_texts import engine_matrix


class Bot:
    def __init__(self) -> None:
        self.sent: list[tuple[int, str]] = []

    async def send_message(self, chat_id, text, **kwargs):
        self.sent.append((chat_id, text))

    async def close(self):
        return None


class Engine(BaseEngine):
    def __init__(self, name: str, *, fail: bool = False, available: bool = True, detail: str = "") -> None:
        self.name = name
        self._fail = fail
        self._available = available
        self._detail = detail

    @property
    def available(self) -> bool:
        return self._available

    @property
    def detail(self) -> str:
        return self._detail

    async def download(self, url, *, kind, quality, out_dir, on_progress, **kwargs):
        await on_progress(Progress(percent=1))
        if self._fail:
            raise EngineError(f"{self.name} exploded", engine=self.name)
        target = Path(out_dir) / "f.mp4"
        target.write_bytes(b"x" * 16)
        return MediaResult(path=target, kind=MediaKind.VIDEO, title="t", engine=self.name)


def _job() -> Job:
    return Job(id="job-1", user_id=1, chat_id=1, url="https://x", kind=MediaKind.VIDEO, quality="720p")


async def _noop(_: Progress) -> None:
    return None


# ------------------------------------------------------------------- the store
def test_record_engine_tracks_success_and_streaks(tmp_path):
    store = Store(tmp_path / "s.json")
    store.record_engine("typetube", ok=True)
    store.record_engine("typetube", ok=False, error="429")
    store.record_engine("typetube", ok=False, error="500")

    record = store.engine_snapshot()["typetube"]
    assert record["ok"] == 1
    assert record["fail"] == 2
    assert record["consecutive_fail"] == 2
    assert record["last_error"] == "500"

    store.record_engine("typetube", ok=True)
    assert store.engine_snapshot()["typetube"]["consecutive_fail"] == 0


def test_engine_stats_survive_a_restart(tmp_path):
    path = tmp_path / "s.json"
    Store(path).record_engine("yt-dlp", ok=True)
    assert Store(path).engine_snapshot()["yt-dlp"]["ok"] == 1


# ----------------------------------------------------------------- the pipeline
async def test_pipeline_reports_every_attempt_to_the_observer(tmp_path):
    seen: list[tuple[str, bool]] = []

    async def observer(engine: str, ok: bool, error: str, job: Job) -> None:
        seen.append((engine, ok))

    pipeline = Pipeline(
        [Engine("typetube", fail=True), Engine("typetube-node"), Engine("yt-dlp")], observer=observer
    )
    result = await pipeline.run(_job(), tmp_path, _noop, max_bytes=10**9, max_duration=999)

    assert result.engine == "typetube-node"
    assert seen == [("typetube", False), ("typetube-node", True)]


async def test_observer_sees_a_full_chain_failure(tmp_path):
    seen: list[tuple[str, bool]] = []

    async def observer(engine, ok, error, job):
        seen.append((engine, ok))

    pipeline = Pipeline([Engine("typetube", fail=True), Engine("yt-dlp", fail=True)], observer=observer)
    with pytest.raises(DownloadError) as exc:
        await pipeline.run(_job(), tmp_path, _noop, max_bytes=10**9, max_duration=999)

    assert exc.value.all_failed is True
    assert seen == [("typetube", False), ("yt-dlp", False)]


async def test_broken_observer_never_breaks_a_download(tmp_path):
    async def observer(*_args, **_kwargs):
        raise RuntimeError("telemetry down")

    pipeline = Pipeline([Engine("typetube")], observer=observer)
    result = await pipeline.run(_job(), tmp_path, _noop, max_bytes=10**9, max_duration=999)
    assert result.engine == "typetube"


# ------------------------------------------------------ instant owner escalation
def _settings(tmp_path: Path, **over) -> Settings:
    return Settings(
        bot_token="1:t",
        owner_id=999,
        mode="polling",
        work_dir=tmp_path,
        engine_alert_threshold=over.get("threshold", 3),
        engine_alert_cooldown=over.get("cooldown", 900),
    )


def _ctx(tmp_path: Path, **over):
    bot = Bot()
    ctx = AppContext(_settings(tmp_path, **over), bot)
    return ctx, bot


async def test_alert_fires_only_after_the_threshold(tmp_path):
    ctx, bot = _ctx(tmp_path, threshold=3)
    for _ in range(2):
        await ctx.on_engine_result("typetube", False, "429", _job())
    assert bot.sent == []

    await ctx.on_engine_result("typetube", False, "429", _job())
    assert len(bot.sent) == 1
    chat_id, text = bot.sent[0]
    assert chat_id == 999
    assert "ENGINE DEGRADED" in text
    assert "typetube" in text


async def test_alert_is_rate_limited_by_cooldown(tmp_path):
    ctx, bot = _ctx(tmp_path, threshold=1, cooldown=900)
    await ctx.on_engine_result("typetube", False, "boom", _job())
    await ctx.on_engine_result("typetube", False, "boom", _job())
    assert len(bot.sent) == 1  # second failure silenced by the cooldown


async def test_recovery_resets_the_streak(tmp_path):
    ctx, bot = _ctx(tmp_path, threshold=2)
    await ctx.on_engine_result("typetube", False, "x", _job())
    await ctx.on_engine_result("typetube", True, "", _job())
    await ctx.on_engine_result("typetube", False, "x", _job())
    assert bot.sent == []
    assert ctx.store.engine_snapshot()["typetube"]["consecutive_fail"] == 1


async def test_engine_chain_order_is_documented_by_the_context(tmp_path):
    ctx, _ = _ctx(tmp_path)
    names = ctx.engine_names
    assert names == ["typetube", "typetube-node", "yt-dlp"]
    assert set(ctx.engine_health()) == set(names)
    # the chain only contains engines that are usable right now
    assert set(ctx.engine_chain()) <= set(names)


async def test_engine_chain_excludes_unavailable_engines(tmp_path):
    """The reported chain must match what the pipeline will really try."""
    ctx, _ = _ctx(tmp_path)
    ctx.pipeline = Pipeline(
        [
            Engine("typetube", available=False),
            Engine("typetube-node", available=False, detail="auth rejected"),
            Engine("yt-dlp"),
        ]
    )
    assert ctx.engine_chain() == ["yt-dlp"]


def test_matrix_marks_unavailable_engines(tmp_path):
    text = engine_matrix(
        health={"typetube": True, "typetube-node": False},
        details={"typetube": "key ok", "typetube-node": "npm deps missing"},
        stats={"typetube": {"ok": 3, "fail": 0, "consecutive_fail": 0}},
        chain=["typetube"],
    )
    assert "🟢" in text and "🔴" in text
    assert "npm deps missing" in text
    assert "Chain" in text
