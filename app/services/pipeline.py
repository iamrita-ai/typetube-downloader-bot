"""Engine orchestration with automatic fallback.

Order:

1. **TypeTube** — Python SDK, needs ``TYPETUBE_API_KEY`` (fastest, HiFi audio)
2. **typetube-node** — JavaScript SDK on the public cluster, **no API key**
3. **yt-dlp** — the universal safety net (1000+ sites)

A failure is only fatal when *every* engine failed, or when an engine reported a
policy rejection (file too large, clip too long, user cancelled) that another
engine cannot fix. The full attempt trail is returned to the owner only.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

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
    """Runs the engines in order and records what happened to each one.

    ``observer`` (optional) receives ``(engine_name, ok, error, job)`` after every
    attempt, which is how :class:`app.core.context.AppContext` keeps per-engine
    statistics and raises instant "engine degraded" alerts for the owner.
    """

    def __init__(self, engines: list[BaseEngine], observer: Any | None = None) -> None:
        self._engines = engines
        self._observer = observer
        self.attempts: list[str] = []

    async def _observe(self, engine: str, ok: bool, error: str, job: Job) -> None:
        if self._observer is None:
            return
        try:
            await self._observer(engine, ok, error, job)
        except Exception:  # pragma: no cover - telemetry must never break a job
            log.debug("pipeline observer failed", exc_info=True)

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
                await self._observe(engine.name, True, "", job)
                return result
            except PolicyError as exc:
                # Not an engine fault: the request itself was refused.
                attempts.append(f"{engine.name}: policy {type(exc).__name__}")
                self.attempts = attempts
                await self._observe(engine.name, True, "", job)
                raise
            except EngineError as exc:
                attempts.append(f"{engine.name}: {exc}")
                job.error = str(exc)
                log.warning("[%s] engine %s failed: %s", job.id, engine.name, exc)
                await self._observe(engine.name, False, str(exc), job)
                if not exc.retry_with_fallback:
                    self.attempts = attempts
                    raise DownloadError(str(exc), attempts=attempts) from exc
            except Exception as exc:  # unexpected engine bug
                attempts.append(f"{engine.name}: unexpected {type(exc).__name__}: {exc}")
                log.exception("[%s] engine %s crashed", job.id, engine.name)
                await self._observe(engine.name, False, f"{type(exc).__name__}: {exc}", job)

            if index + 1 < len(usable):
                await on_progress(
                    Progress(stage=Stage.RESOLVING, note=f"{engine.name} unavailable, switching engine")
                )

        self.attempts = attempts
        raise DownloadError(
            f"all engines failed ({len(usable)} tried)",
            attempts=attempts,
            all_failed=True,
        )
