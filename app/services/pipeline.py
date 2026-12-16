"""Engine orchestration with automatic fallback.

Order: TypeTube (when an API key is configured) -> yt-dlp.

A failure is only fatal when *every* engine failed, or when an engine reported a
policy rejection (file too large, clip too long, user cancelled) that another
engine cannot fix. The full attempt trail is returned to the owner only.
"""

from __future__ import annotations

import logging
from pathlib import Path

from app.core.types import (
    DownloadError,
    EngineError,
    Job,
    MediaResult,
    PolicyError,
    Progress,
    Stage,
)
from app.engines.base import BaseEngine, ProgressCallback

log = logging.getLogger(__name__)


class Pipeline:
    def __init__(self, engines: list[BaseEngine]) -> None:
        self._engines = engines
        self.attempts: list[str] = []

    @property
    def engines(self) -> list[BaseEngine]:
        return list(self._engines)

    async def run(
        self,
        job: Job,
        out_dir: Path,
        on_progress: ProgressCallback,
        *,
        max_bytes: int,
        max_duration: int,
    ) -> MediaResult:
        attempts: list[str] = []
        usable = [engine for engine in self._engines if engine.available]
        if not usable:
            raise DownloadError("no download engine is available", attempts=["none configured"])

        for index, engine in enumerate(usable):
            job.engine = engine.name
            log.info("[%s] trying engine=%s kind=%s quality=%s", job.id, engine.name, job.kind.value, job.quality)
            try:
                result = await engine.download(
                    job.url,
                    kind=job.kind,
                    quality=job.quality,
                    out_dir=out_dir,
                    on_progress=on_progress,
                    should_cancel=lambda: job.cancelled,
                    max_bytes=max_bytes,
                    max_duration=max_duration,
                )
                attempts.append(f"{engine.name}: ok ({result.size} bytes)")
                self.attempts = attempts
                return result
            except PolicyError:
                self.attempts = attempts
                raise
            except EngineError as exc:
                attempts.append(f"{engine.name}: {exc}")
                job.error = str(exc)
                log.warning("[%s] engine %s failed: %s", job.id, engine.name, exc)
                if not exc.retry_with_fallback:
                    self.attempts = attempts
                    raise DownloadError(str(exc), attempts=attempts) from exc
            except Exception as exc:  # unexpected engine bug
                attempts.append(f"{engine.name}: unexpected {type(exc).__name__}: {exc}")
                log.exception("[%s] engine %s crashed", job.id, engine.name)

            if index + 1 < len(usable):
                await on_progress(
                    Progress(stage=Stage.RESOLVING, note=f"{engine.name} unavailable, switching engine")
                )

        self.attempts = attempts
        raise DownloadError("all engines failed", attempts=attempts)
