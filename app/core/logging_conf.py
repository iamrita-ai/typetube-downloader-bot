"""Logging plus the owner-only telemetry bridge.

Two extra handlers on top of the console:

* :class:`RingBufferHandler` keeps the last N records in memory so ``/logs``
  can show them without touching a filesystem (Render's disk is ephemeral).
* :class:`OwnerAlertHandler` pushes ``ERROR``+ records into an asyncio queue
  that a DM task drains into the owner's chat.

Regular users never see any of this: handlers only ever send friendly text.
"""

from __future__ import annotations

import asyncio
import logging
import sys
import time
from collections import deque
from typing import Any

LOG_BUFFER: deque[logging.LogRecord] = deque(maxlen=400)
_ALERT_QUEUE: asyncio.Queue[dict[str, Any]] | None = None


class RingBufferHandler(logging.Handler):
    """In-memory recent-log store used by the /logs owner command."""

    def emit(self, record: logging.LogRecord) -> None:
        try:
            LOG_BUFFER.append(record)
        except Exception:  # pragma: no cover - logging must never raise
            pass


class OwnerAlertHandler(logging.Handler):
    """Forward WARNING+ (and all crashes) to the owner's DM."""

    def __init__(self, level: int = logging.ERROR) -> None:
        super().__init__(level=level)

    def emit(self, record: logging.LogRecord) -> None:
        global _ALERT_QUEUE
        if _ALERT_QUEUE is None:
            return
        try:
            payload = {
                "level": record.levelname,
                "logger": record.name,
                "message": record.getMessage(),
                "time": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(record.created)),
                "exc": None,
            }
            if record.exc_info:
                payload["exc"] = logging.Formatter().formatException(record.exc_info)
            _ALERT_QUEUE.put_nowait(payload)
        except Exception:  # pragma: no cover
            pass


class _Formatter(logging.Formatter):
    """Readable single-line console format."""

    def format(self, record: logging.LogRecord) -> str:
        record.short = record.name.rsplit(".", 1)[-1]
        return super().format(record)


def alert_queue() -> asyncio.Queue[dict[str, Any]]:
    """Lazily create the alert queue on the running loop."""
    global _ALERT_QUEUE
    if _ALERT_QUEUE is None:
        _ALERT_QUEUE = asyncio.Queue(maxsize=200)
    return _ALERT_QUEUE


def setup_logging(level: str = "INFO", *, owner_alerts: bool = True) -> None:
    root = logging.getLogger()
    root.setLevel(getattr(logging, level.upper(), logging.INFO))

    for handler in list(root.handlers):
        root.removeHandler(handler)

    stream = logging.StreamHandler(sys.stdout)
    stream.setFormatter(
        _Formatter("%(asctime)s %(levelname)-8s %(short)-14s %(message)s", "%H:%M:%S")
    )
    # Render/Termux friendly: no colour codes, always flush.
    root.addHandler(stream)
    root.addHandler(RingBufferHandler())

    if owner_alerts:
        root.addHandler(OwnerAlertHandler(logging.ERROR))

    for noisy in ("aiogram.event", "aiohttp.access", "asyncio", "urllib3"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


def recent_logs(limit: int = 40) -> list[logging.LogRecord]:
    return list(LOG_BUFFER)[-limit:]
