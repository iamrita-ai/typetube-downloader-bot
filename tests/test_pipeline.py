"""Fallback behaviour: TypeTube first, yt-dlp when it breaks."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.core.types import (
    EngineError,
    FileTooLarge,
    Job,
    MediaKind,
    MediaResult,
    Progress,
)
from app.engines.base import BaseEngine
from app.services.pipeline import Pipeline


class FakeEngine(BaseEngine):
    def __init__(self, name: str, *, fail: Exception | None = None, available: bool = True) -> None:
        self.name = name
        self._fail = fail
        self._available = available
        self.calls = 0

    @property
    def available(self) -> bool:
        return self._available

    async def download(self, url, *, kind, quality, out_dir, on_progress, **kwargs):
        self.calls += 1
        await on_progress(Progress())
        if self._fail:
            raise self._fail
        target = Path(out_dir) / "out.mp4"
        target.write_bytes(b"x" * 32)
        return MediaResult(path=target, kind=MediaKind.VIDEO, title="t", engine=self.name)


def _job() -> Job:
    return Job(id="j1", user_id=1, chat_id=1, url="https://x", kind=MediaKind.VIDEO, quality="720p")


async def _noop(_: Progress) -> None:
    return None


async def test_primary_engine_wins(tmp_path):
    primary = FakeEngine("typetube")
    fallback = FakeEngine("yt-dlp")
    pipeline = Pipeline([primary, fallback])
    result = await pipeline.run(_job(), tmp_path, _noop, max_bytes=10**9, max_duration=999)
    assert result.engine == "typetube"
    assert fallback.calls == 0


async def test_falls_back_when_primary_fails(tmp_path):
    primary = FakeEngine("typetube", fail=EngineError("boom", engine="typetube"))
    fallback = FakeEngine("yt-dlp")
    pipeline = Pipeline([primary, fallback])
    result = await pipeline.run(_job(), tmp_path, _noop, max_bytes=10**9, max_duration=999)
    assert result.engine == "yt-dlp"
    assert primary.calls == 1 and fallback.calls == 1


async def test_unavailable_engine_is_skipped(tmp_path):
    pipeline = Pipeline([FakeEngine("typetube", available=False), FakeEngine("yt-dlp")])
    result = await pipeline.run(_job(), tmp_path, _noop, max_bytes=10**9, max_duration=999)
    assert result.engine == "yt-dlp"


async def test_policy_error_does_not_fall_back(tmp_path):
    primary = FakeEngine("typetube", fail=FileTooLarge(2 * 1024**3, 50 * 1024**2))
    fallback = FakeEngine("yt-dlp")
    pipeline = Pipeline([primary, fallback])
    with pytest.raises(FileTooLarge):
        await pipeline.run(_job(), tmp_path, _noop, max_bytes=10**9, max_duration=999)
    assert fallback.calls == 0


async def test_no_engines_at_all(tmp_path):
    from app.core.types import DownloadError

    pipeline = Pipeline([])
    with pytest.raises(DownloadError):
        await pipeline.run(_job(), tmp_path, _noop, max_bytes=10**9, max_duration=999)
