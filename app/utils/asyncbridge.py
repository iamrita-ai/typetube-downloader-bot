"""Bridge callback styles across threads / loops.

Resolvers hand us progress callbacks that may be:
  * synchronous or ``async def``,
  * invoked from the event-loop thread (TypeTube async client) or from a
    worker thread (yt-dlp hooks, ``asyncio.to_thread``).

:class:`CallbackBridge` normalises all four combinations into ``await``able
delivery on the main loop, without ever blocking the caller.
"""

from __future__ import annotations

import asyncio
import inspect
import logging
import threading
from collections.abc import Awaitable, Callable
from typing import Any

log = logging.getLogger(__name__)

CoroCallback = Callable[[Any], Awaitable[None]]


class CallbackBridge:
    """Thread- and loop-safe dispatcher for a single async callback."""

    def __init__(self, callback: CoroCallback, loop: asyncio.AbstractEventLoop) -> None:
        self._callback = callback
        self._loop = loop
        self._loop_thread = threading.get_ident()

    def emit(self, payload: Any) -> None:
        """Schedule ``callback(payload)``; never raises, never blocks."""
        try:
            if threading.get_ident() == self._loop_thread and self._loop.is_running():
                self._loop.create_task(self._safe_call(payload))
            else:
                asyncio.run_coroutine_threadsafe(self._safe_call(payload), self._loop)
        except RuntimeError:  # loop already closed - job is gone anyway
            log.debug("progress bridge dropped a payload: loop closed")

    async def _safe_call(self, payload: Any) -> None:
        try:
            await self._callback(payload)
        except asyncio.CancelledError:  # pragma: no cover
            raise
        except Exception:  # pragma: no cover - UI must never kill a download
            log.debug("progress callback raised", exc_info=True)


def ensure_async(func: Callable[..., Any]) -> Callable[..., Awaitable[Any]]:
    """Wrap a maybe-sync function so it can always be awaited."""

    if inspect.iscoroutinefunction(func):
        return func  # type: ignore[return-value]

    async def _wrapper(*args: Any, **kwargs: Any) -> Any:
        result = func(*args, **kwargs)
        if inspect.isawaitable(result):
            return await result
        return result

    return _wrapper
