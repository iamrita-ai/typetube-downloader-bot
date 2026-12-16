"""Engine contract shared by TypeTube and yt-dlp."""

from __future__ import annotations

import abc
from collections.abc import Awaitable, Callable
from pathlib import Path

from app.core.types import MediaKind, MediaResult, Progress

ProgressCallback = Callable[[Progress], Awaitable[None]]


class BaseEngine(abc.ABC):
    """A concrete media source.

    ``available`` lets the pipeline skip engines that are not configured
    (e.g. TypeTube without an API key) instead of failing at request time.
    """

    name: str = "engine"

    @property
    @abc.abstractmethod
    def available(self) -> bool:
        """True when this engine can be used right now."""

    @abc.abstractmethod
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
        """Resolve and fetch ``url`` into ``out_dir``.

        Raises :class:`app.core.types.EngineError` on failure.
        """

    @property
    def detail(self) -> str:
        """Why the engine is unavailable, for the owner-only panel."""
        return ""

    async def close(self) -> None:
        """Release network resources (no-op by default)."""
        return None
