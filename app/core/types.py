"""Domain types shared by engines, UI and handlers."""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path


class MediaKind(str, Enum):
    VIDEO = "video"
    AUDIO = "audio"
    IMAGE = "image"


class Stage(str, Enum):
    RESOLVING = "resolving"
    DOWNLOADING = "downloading"
    CONVERTING = "converting"
    UPLOADING = "uploading"
    DONE = "done"

    @property
    def label(self) -> str:
        return {
            Stage.RESOLVING: "Resolving",
            Stage.DOWNLOADING: "Downloading",
            Stage.CONVERTING: "Converting",
            Stage.UPLOADING: "Uploading",
            Stage.DONE: "Done",
        }[self]

    @property
    def emoji(self) -> str:
        return {
            Stage.RESOLVING: "🔎",
            Stage.DOWNLOADING: "📥",
            Stage.CONVERTING: "🎛️",
            Stage.UPLOADING: "📤",
            Stage.DONE: "✅",
        }[self]


@dataclass(slots=True)
class Progress:
    """One measurable step of a job.

    ``total``/``percent``/``speed``/``eta`` are optional because not every
    engine reports every value at every moment.
    """

    stage: Stage = Stage.DOWNLOADING
    downloaded: int = 0
    total: int | None = None
    speed: float | None = None
    percent: float | None = None
    eta: float | None = None
    note: str | None = None

    def resolved_percent(self) -> float | None:
        if self.percent is not None:
            return max(0.0, min(100.0, float(self.percent)))
        if self.total:
            return max(0.0, min(100.0, self.downloaded * 100.0 / self.total))
        return None

    def resolved_eta(self) -> float | None:
        if self.eta is not None:
            return max(0.0, float(self.eta))
        if self.total and self.speed and self.speed > 1:
            remaining = max(0, self.total - self.downloaded)
            return remaining / self.speed
        return None

    def resolved_speed(self) -> float | None:
        return self.speed if self.speed and self.speed > 0 else None


@dataclass(slots=True)
class MediaResult:
    """A finished artefact on disk."""

    path: Path
    kind: MediaKind
    title: str
    engine: str
    source_url: str = ""
    uploader: str = ""
    duration: int = 0
    width: int = 0
    height: int = 0
    thumb: Path | None = None
    thumb_url: str = ""
    extra_files: list[Path] = field(default_factory=list)

    @property
    def size(self) -> int:
        try:
            return self.path.stat().st_size
        except OSError:
            return 0

    @property
    def ext(self) -> str:
        return self.path.suffix.lstrip(".").lower() or "bin"


@dataclass(slots=True)
class Job:
    """A single user request, from link to delivered file."""

    id: str
    user_id: int
    chat_id: int
    url: str
    kind: MediaKind = MediaKind.VIDEO
    quality: str = "720p"
    created_at: float = field(default_factory=time.time)
    cancelled: bool = False
    stage: Stage = Stage.RESOLVING
    engine: str = "-"
    bytes_downloaded: int = 0
    error: str = ""

    @property
    def age(self) -> float:
        return time.time() - self.created_at

    def cancel(self) -> None:
        self.cancelled = True


class EngineError(RuntimeError):
    """An engine failed; ``retry_with_fallback`` decides the next step."""

    def __init__(self, message: str, *, engine: str, retry_with_fallback: bool = True) -> None:
        super().__init__(message)
        self.engine = engine
        self.retry_with_fallback = retry_with_fallback


class PolicyError(RuntimeError):
    """A request was refused on purpose; falling back would not help."""


class FileTooLarge(PolicyError):
    def __init__(self, size: int, limit: int) -> None:
        super().__init__(f"file too large: {size} > {limit} bytes")
        self.size = size
        self.limit = limit


class MediaTooLong(PolicyError):
    def __init__(self, duration: int, limit: int) -> None:
        super().__init__(f"media too long: {duration}s > {limit}s")
        self.duration = duration
        self.limit = limit


class CancelledByUser(PolicyError):
    def __init__(self) -> None:
        super().__init__("cancelled by user")


class DownloadError(RuntimeError):
    """Every engine failed. The message is owner-only detail."""

    def __init__(
        self,
        message: str,
        *,
        attempts: list[str] | None = None,
        all_failed: bool = False,
    ) -> None:
        super().__init__(message)
        self.attempts = attempts or []
        self.all_failed = all_failed
