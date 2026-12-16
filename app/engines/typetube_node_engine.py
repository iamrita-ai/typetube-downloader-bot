"""Secondary engine: the JavaScript ``typetube`` SDK — no API key required.

Repo: https://github.com/botstelegram7-cmyk/typetube  ·  npm: ``typetube``

Why it exists: the keyed TypeTube engine is the fastest path, but a key can be
missing, expired or rate-limited. The public cluster grants access per IP with no
signup, so this engine keeps downloads working when the primary one can't.

It is JavaScript-only with no CLI, so we spawn one short-lived ``node`` process per
job and speak NDJSON with it (see ``bridge/typetube_node/index.mjs``). The bridge
reports real ``downloadedBytes`` / ``totalBytes`` / ``speedBps``, so the ETA card
shows byte-accurate progress — identical to the primary engine.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import shutil
from collections import deque
from collections.abc import Callable
from pathlib import Path
from typing import Any

from app.core.types import (
    CancelledByUser,
    EngineError,
    FileTooLarge,
    MediaKind,
    MediaResult,
    MediaTooLong,
    Progress,
    Stage,
)
from app.engines.base import BaseEngine, ProgressCallback
from app.utils.files import file_size, probe_media

log = logging.getLogger(__name__)

QUALITY_MAP = {
    "best": "highest",
    "2160p": "2160p",
    "1440p": "1440p",
    "1080p": "1080p",
    "720p": "720p",
    "480p": "480p",
    "360p": "360p",
}
POLICY_TOO_LARGE = 2
POLICY_TOO_LONG = 2
CANCELLED_CODE = 3


def map_event_progress(event: dict[str, Any]) -> Progress | None:
    """Translate one bridge event into our :class:`Progress` (pure, testable)."""
    if event.get("type") != "progress":
        return None
    stage = Stage.CONVERTING if event.get("stage") in {"muxing", "merging"} else Stage.DOWNLOADING
    total = event.get("total") or None
    return Progress(
        stage=stage,
        downloaded=int(event.get("downloaded") or 0),
        total=int(total) if total else None,
        speed=float(event["speed"]) if event.get("speed") else None,
        percent=float(event["percent"]) if event.get("percent") is not None else None,
    )


class TypeTubeNodeEngine(BaseEngine):
    name = "typetube-node"

    def __init__(
        self,
        bridge_dir: Path,
        *,
        node_bin: str = "node",
        timeout: float = 900.0,
        ffmpeg_path: str = "ffmpeg",
        enabled: bool = True,
        api_key: str | None = None,
        allow_keyless: bool = False,
        workers_audio: int = 4,
        workers_video: int = 6,
    ) -> None:
        self._bridge_dir = Path(bridge_dir)
        self._node = node_bin
        self._timeout = timeout
        self._ffmpeg = ffmpeg_path
        self._enabled = enabled
        self._workers = {"audio": workers_audio, "video": workers_video}
        self._api_key = api_key
        self._allow_keyless = allow_keyless
        # None = not probed yet, True/False = boot probe verdict.
        self._probe_ok: bool | None = None
        self._probe_auth: bool | None = None
        self._probe_reason = ""

    # ------------------------------------------------------------------ state
    @property
    def _bridge(self) -> Path:
        return self._bridge_dir / "index.mjs"

    @property
    def _sdk_installed(self) -> bool:
        return (self._bridge_dir / "node_modules" / "typetube").is_dir()

    @property
    def _node_binary(self) -> str | None:
        return shutil.which(self._node) or (self._node if Path(self._node).exists() else None)

    @property
    def available(self) -> bool:
        if self._probe_ok is False:
            return False
        return self._enabled and bool(self._node_binary) and self._bridge.is_file() and self._sdk_installed

    @property
    def detail(self) -> str:
        if not self._enabled:
            return "disabled (ENABLE_TYPETUBE_NODE=false)"
        if not self._node_binary:
            return f"node not found ({self._node}) - install Node.js 18+"
        if not self._bridge.is_file():
            return f"bridge missing: {self._bridge}"
        if not self._sdk_installed:
            return "npm deps missing - run: npm install --omit=dev --prefix bridge/typetube_node"
        if self._probe_ok is False:
            return (
                "auth rejected at boot"
                + (f" ({self._probe_reason[:50]})" if self._probe_reason else "")
                + " - set TYPETUBE_NODE_API_KEY or TYPETUBE_NODE_KEYLESS=true"
            )
        if self._probe_ok is True:
            if self._probe_auth is False:
                return f"keyless forced (probe: {self._probe_reason[:80]})"
            return "boot probe ok" + (" · keyless" if not self._api_key else " · keyed")
        return "public cluster" + ("" if self._api_key else " (no key - will probe at boot)")

    # ----------------------------------------------------------------- probe
    async def probe(self, timeout: float = 30.0) -> tuple[bool, str]:
        """Ask the bridge whether it can authenticate right now.

        Runs once at boot. Without it, a keyless environment would pay one
        failed resolve + auth round trip on *every* job before falling back.
        """
        if not self._enabled or not self._node_binary or not self._bridge.is_file() or not self._sdk_installed:
            self._probe_ok = False
            self._probe_reason = self.detail
            return False, self._probe_reason

        payload = {"probe": True}
        if self._api_key:
            payload["apiKey"] = self._api_key

        try:
            process = await asyncio.create_subprocess_exec(
                str(self._node_binary),
                str(self._bridge),
                json.dumps(payload),
                cwd=str(self._bridge_dir),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
                env=self._environment(),
            )
            stdout, _ = await asyncio.wait_for(process.communicate(), timeout=timeout)
        except (TimeoutError, asyncio.TimeoutError):
            self._probe_ok = False
            self._probe_reason = f"probe timed out after {timeout:.0f}s"
            return False, self._probe_reason
        except OSError as exc:
            self._probe_ok = False
            self._probe_reason = f"could not start node: {exc}"
            return False, self._probe_reason

        verdict = {}
        for line in stdout.decode("utf-8", "replace").splitlines():
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            if event.get("type") == "probe":
                verdict = event
                break

        auth_ok = bool(verdict.get("auth"))
        self._probe_auth = auth_ok
        self._probe_ok = bool(auth_ok or self._allow_keyless)
        self._probe_reason = "" if auth_ok else str(verdict.get("reason") or "no verdict")
        if not auth_ok and self._allow_keyless:
            self._probe_reason = f"keyless forced (probe said: {self._probe_reason[:80]})"
        log.info(
            "typetube-node probe: auth=%s ping=%s reason=%s",
            auth_ok, verdict.get("ping"), self._probe_reason or "-",
        )
        return bool(auth_ok), self._probe_reason

    # ------------------------------------------------------------------- api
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
        if not self.available:
            raise EngineError(f"unavailable: {self.detail}", engine=self.name)

        out_path = out_dir / ("audio.m4a" if kind is MediaKind.AUDIO else "video.mp4")
        payload = {
            "url": url,
            "kind": "audio" if kind is MediaKind.AUDIO else "video",
            "quality": QUALITY_MAP.get(quality, "1080p"),
            "output": str(out_path),
            "workers": self._workers["audio" if kind is MediaKind.AUDIO else "video"],
            "ffmpegPath": self._ffmpeg,
            "maxBytes": max_bytes,
            "maxDuration": max_duration,
        }
        if self._api_key:
            payload["apiKey"] = self._api_key

        process = await asyncio.create_subprocess_exec(
            str(self._node_binary),
            str(self._bridge),
            json.dumps(payload),
            cwd=str(self._bridge_dir),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=self._environment(),
        )

        stderr_tail: deque[str] = deque(maxlen=25)
        stderr_task = asyncio.create_task(self._drain(process.stderr, stderr_tail))
        watcher = asyncio.create_task(self._cancel_watcher(process, should_cancel))

        try:
            meta, done = await asyncio.wait_for(
                self._consume(process, on_progress, max_bytes, max_duration),
                timeout=self._timeout,
            )
        except TimeoutError as exc:
            await self._kill(process)
            raise EngineError(f"timed out after {self._timeout:.0f}s", engine=self.name) from exc
        finally:
            for task in (watcher, stderr_task):
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task

        produced = self._locate(done.get("output"), out_path, out_dir)
        if produced is None:
            tail = " | ".join(list(stderr_tail)[-4:])
            raise EngineError(f"produced no file{': ' + tail if tail else ''}", engine=self.name)

        size = file_size(produced)
        if max_bytes and size > max_bytes:
            produced.unlink(missing_ok=True)
            raise FileTooLarge(size, max_bytes)

        duration = int(done.get("duration") or meta.get("duration") or 0)
        probe = probe_media(produced, "ffprobe") if kind is MediaKind.VIDEO else {}
        return MediaResult(
            path=produced,
            kind=kind,
            title=str(done.get("title") or meta.get("title") or produced.stem)[:180],
            engine=self.name,
            source_url=url,
            uploader=str(done.get("uploader") or meta.get("uploader") or "")[:120],
            duration=duration,
            width=int(probe.get("width") or 0),
            height=int(probe.get("height") or 0),
            thumb_url=str(meta.get("thumbnail") or ""),
        )

    # --------------------------------------------------------------- internals
    async def _consume(
        self,
        process: asyncio.subprocess.Process,
        on_progress: ProgressCallback,
        max_bytes: int | None,
        max_duration: int | None,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        """Read NDJSON events until the bridge exits."""
        meta: dict[str, Any] = {}
        done: dict[str, Any] = {}
        failure: dict[str, Any] | None = None
        assert process.stdout is not None

        while True:
            raw = await process.stdout.readline()
            if not raw:
                break
            line = raw.decode("utf-8", "replace").strip()
            if not line:
                continue
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                log.debug("bridge emitted non-JSON: %s", line[:200])
                continue

            kind = event.get("type")
            if kind == "progress":
                mapped = map_event_progress(event)
                if mapped is not None:
                    await on_progress(mapped)
            elif kind == "meta":
                meta = event
                duration = int(event.get("duration") or 0)
                if max_duration and duration > max_duration:
                    await self._kill(process)
                    raise MediaTooLong(duration, max_duration)
            elif kind == "done":
                done = event
            elif kind == "error":
                failure = event
            # heartbeat events keep the pipe warm; nothing to do

        code = await process.wait()
        if failure is not None or code != 0:
            raise self._translate_failure(failure or {}, code, max_bytes)
        if not done:
            raise EngineError(f"bridge exited {code} without a result", engine=self.name)
        return meta, done

    def _translate_failure(
        self,
        event: dict[str, Any],
        code: int,
        max_bytes: int | None,
    ) -> Exception:
        message = str(event.get("message") or "bridge failed")[:400]
        policy = event.get("policy")
        if code == CANCELLED_CODE:
            return CancelledByUser()
        if policy == "too_large" or "file too large" in message:
            return FileTooLarge(self._parse_size(message) or 0, max_bytes or 0)
        if policy == "too_long" or "too long" in message:
            return MediaTooLong(self._parse_size(message) or 0, 0)
        return EngineError(message, engine=self.name)

    @staticmethod
    def _parse_size(message: str) -> int:
        """Pull the byte count out of 'file too large: 123 bytes'."""
        for token in message.replace(":", " ").split():
            if token.isdigit() and len(token) > 3:
                return int(token)
        return 0

    async def _cancel_watcher(
        self,
        process: asyncio.subprocess.Process,
        should_cancel: Callable[[], bool] | None,
    ) -> None:
        """Poll the job's cancel flag; the bridge has no control channel."""
        if should_cancel is None:
            return
        while process.returncode is None:
            if should_cancel():
                log.info("cancel requested - terminating typetube-node bridge")
                await self._kill(process)
                return
            await asyncio.sleep(1.0)

    @staticmethod
    async def _drain(stream: asyncio.StreamReader | None, sink: deque[str]) -> None:
        if stream is None:
            return
        while True:
            line = await stream.readline()
            if not line:
                return
            text = line.decode("utf-8", "replace").strip()
            if text:
                sink.append(text)
                log.debug("bridge stderr: %s", text[:300])

    @staticmethod
    async def _kill(process: asyncio.subprocess.Process) -> None:
        if process.returncode is not None:
            return
        with contextlib.suppress(ProcessLookupError):
            process.terminate()
        try:
            await asyncio.wait_for(process.wait(), timeout=5)
        except (TimeoutError, asyncio.TimeoutError):
            with contextlib.suppress(ProcessLookupError):
                process.kill()
            with contextlib.suppress(Exception):
                await process.wait()

    @staticmethod
    def _locate(reported: str | None, expected: Path, out_dir: Path) -> Path | None:
        if reported:
            candidate = Path(reported)
            if candidate.is_file() and candidate.stat().st_size > 0:
                return candidate
        if expected.is_file() and expected.stat().st_size > 0:
            return expected
        files = [p for p in out_dir.rglob("*") if p.is_file() and p.suffix != ".part"]
        return max(files, key=lambda p: p.stat().st_size) if files else None

    @staticmethod
    def _environment() -> dict[str, str]:
        env = {**os.environ}
        env.setdefault("NODE_NO_WARNINGS", "1")
        return env
