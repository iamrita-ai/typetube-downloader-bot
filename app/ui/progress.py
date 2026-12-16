"""The progress / ETA card.

Design goals
------------
* One single message is edited in place — no spam, ever.
* Every edit is **delayed** (``PROGRESS_INTERVAL``, minimum 3s). Telegram
  flood-waits are the number one way downloader bots get rate-limited, so the
  card is intentionally lazy: it always shows the newest snapshot, but never
  more than one edit per interval.
* Motion comes from three cheap sources: a rotating GIF (``PROGRESS_MODE=
  animation``), the braille spinner, and the stepped circular gauge.
"""

from __future__ import annotations

import asyncio
import html
import logging
import time
from pathlib import Path
from typing import Any

from aiogram import Bot
from aiogram.exceptions import TelegramBadRequest, TelegramRetryAfter
from aiogram.types import FSInputFile, InlineKeyboardMarkup, Message

from app.core.types import Job, Progress, Stage
from app.ui.texts import PROGRESS_HINT, PROGRESS_TITLE
from app.utils.fmt import (
    circle_gauge,
    human_bytes,
    human_duration,
    human_speed,
    progress_bar,
    shorten,
    spinner,
)

log = logging.getLogger(__name__)

ASSETS_DIR = Path(__file__).resolve().parent.parent.parent / "assets"
ANIMATION_FILES = {
    Stage.DOWNLOADING: "eta_download.gif",
    Stage.UPLOADING: "eta_upload.gif",
    Stage.RESOLVING: "eta_download.gif",
    Stage.CONVERTING: "eta_upload.gif",
    Stage.DONE: "eta_upload.gif",
}


def render_card(job: Job, progress: Progress, *, frame: int = 0, part: tuple[int, int] | None = None) -> str:
    """Build the HTML body of the status card."""
    stage = progress.stage
    percent = progress.resolved_percent()
    eta = progress.resolved_eta()
    speed = progress.resolved_speed()

    head = f"{stage.emoji} <b>{PROGRESS_TITLE.get(stage.value, stage.label)}…</b>"
    lines = [head]

    if part and part[1] > 1:
        lines.append(f"🧩 Part <b>{part[0]}</b> of <b>{part[1]}</b>")

    gauge = circle_gauge(percent, animate=frame)
    bar = progress_bar(percent, 16, animate=frame)
    pct = f"{percent:.1f}%" if percent is not None else "--%"
    lines.append(f"{spinner(frame)} {gauge} <code>{bar}</code> <b>{pct}</b>")

    # Volume line: "24.61 MB of 52.10 MB"
    if progress.total:
        lines.append(
            f"📦 <b>{human_bytes(progress.downloaded)}</b> of "
            f"<b>{human_bytes(progress.total)}</b>"
        )
    elif progress.downloaded:
        lines.append(f"📦 <b>{human_bytes(progress.downloaded)}</b> received")

    meta: list[str] = []
    if stage is Stage.DOWNLOADING:
        meta.append(f"⚡ {human_speed(speed)}")
    meta.append(f"⏳ ETA <b>{human_duration(eta)}</b>")
    lines.append("   ".join(meta))

    if progress.note:
        lines.append(f"\n<i>{html.escape(progress.note, quote=False)}</i>")

    title = shorten(job.url, 46)
    lines.append(f"\n<blockquote>🔗 {html.escape(title, quote=False)}</blockquote>")
    lines.append(f"<i>⟳ refreshing {PROGRESS_HINT}</i>")
    return "\n".join(lines)


class StatusMessage:
    """A self-throttling live message bound to one job."""

    def __init__(
        self,
        bot: Bot,
        chat_id: int,
        *,
        interval: float = 9.0,
        mode: str = "text",
        animation_path: Path | None = None,
    ) -> None:
        self._bot = bot
        self._chat_id = chat_id
        self._interval = max(3.0, float(interval))
        self._mode = mode
        self._animation_path: Path | None = self._resolve_animation(mode, animation_path)

        self.message: Message | None = None
        self._lock = asyncio.Lock()
        self._progress = Progress()
        self._job: Job | None = None
        self._part: tuple[int, int] | None = None
        self._frame = 0
        self._last_edit = 0.0
        self._edits = 0
        self._wake = asyncio.Event()
        self._closed = False
        self._task: asyncio.Task[None] | None = None
        self._markup: InlineKeyboardMarkup | None = None

    # ------------------------------------------------------------------ setup
    @staticmethod
    def _resolve_animation(mode: str, override: Path | None) -> Path | None:
        if mode != "animation":
            return None
        candidate = override or ASSETS_DIR / "eta_download.gif"
        return candidate if candidate.exists() else None

    def set_markup(self, markup: InlineKeyboardMarkup | None) -> None:
        self._markup = markup

    async def start(self, job: Job, text: str, markup: InlineKeyboardMarkup | None = None) -> None:
        """Send the card and begin the throttled refresh loop."""
        self._job = job
        self._markup = markup or self._markup
        if self._mode == "animation" and self._animation_path is not None:
            self.message = await self._bot.send_animation(
                chat_id=self._chat_id,
                animation=FSInputFile(str(self._animation_path)),
                caption=text,
                reply_markup=self._markup,
            )
            self._mode = "animation"
        else:
            self.message = await self._bot.send_message(
                chat_id=self._chat_id,
                text=text,
                reply_markup=self._markup,
                disable_web_page_preview=True,
            )
            self._mode = "text"
        self._last_edit = time.monotonic()
        self._task = asyncio.create_task(self._loop(), name=f"status-{job.id}")

    # ------------------------------------------------------------------ input
    def push(self, progress: Progress, *, part: tuple[int, int] | None = None) -> None:
        """Record the latest snapshot; the loop decides when to publish it."""
        self._progress = progress
        if part is not None:
            self._part = part
        self._wake.set()

    def bind_job(self, job: Job) -> None:
        self._job = job

    # ------------------------------------------------------------------- loop
    async def _loop(self) -> None:
        try:
            while not self._closed:
                try:
                    await asyncio.wait_for(self._wake.wait(), timeout=self._interval)
                except asyncio.TimeoutError:
                    pass
                self._wake.clear()
                if self._closed:
                    break
                elapsed = time.monotonic() - self._last_edit
                if elapsed < self._interval:
                    # Still too soon: sleep the remainder, then publish.
                    await asyncio.sleep(self._interval - elapsed)
                await self._publish()
        except asyncio.CancelledError:  # pragma: no cover
            raise
        except Exception:  # pragma: no cover - UI must never kill a job
            log.debug("status loop died", exc_info=True)

    async def _publish(self) -> None:
        if self._closed or self.message is None or self._job is None:
            return
        self._frame += 1
        body = render_card(self._job, self._progress, frame=self._frame, part=self._part)
        await self._edit(body)

    async def _edit(self, body: str, markup: InlineKeyboardMarkup | None = None) -> None:
        if self.message is None:
            return
        async with self._lock:
            for _ in range(2):
                try:
                    if self._mode == "animation":
                        await self._bot.edit_message_caption(
                            chat_id=self._chat_id,
                            message_id=self.message.message_id,
                            caption=body,
                            reply_markup=markup if markup is not None else self._markup,
                        )
                    else:
                        await self._bot.edit_message_text(
                            chat_id=self._chat_id,
                            message_id=self.message.message_id,
                            text=body,
                            reply_markup=markup if markup is not None else self._markup,
                            disable_web_page_preview=True,
                        )
                    self._last_edit = time.monotonic()
                    self._edits += 1
                    return
                except TelegramRetryAfter as exc:
                    # Telegram asked us to back off — obey, then retry once.
                    log.warning("flood wait %ss on status edit", exc.retry_after)
                    await asyncio.sleep(min(exc.retry_after, 30))
                except TelegramBadRequest as exc:
                    if "not modified" in str(exc).lower():
                        return
                    log.debug("status edit rejected: %s", exc)
                    return
                except Exception:  # pragma: no cover
                    log.debug("status edit failed", exc_info=True)
                    return

    # ------------------------------------------------------------------ output
    async def final(self, text: str, markup: InlineKeyboardMarkup | None = None) -> None:
        """Replace the card with a final line and stop the loop."""
        self._closed = True
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):  # pragma: no cover
                pass
        if self.message is None:
            return
        self._mode_before = self._mode
        try:
            if self._mode == "animation":
                await self._bot.edit_message_caption(
                    chat_id=self._chat_id,
                    message_id=self.message.message_id,
                    caption=text,
                    reply_markup=markup,
                )
            else:
                await self._bot.edit_message_text(
                    chat_id=self._chat_id,
                    message_id=self.message.message_id,
                    text=text,
                    reply_markup=markup,
                    disable_web_page_preview=True,
                )
        except Exception:  # pragma: no cover - message may be too old
            log.debug("final edit skipped", exc_info=True)

    async def close(self) -> None:
        self._closed = True
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):  # pragma: no cover
                pass
            self._task = None

    @property
    def edits(self) -> int:
        return self._edits


class FakeStatus:
    """Test double so the pipeline can be exercised without Telegram."""

    def __init__(self) -> None:
        self.events: list[Any] = []
        self.texts: list[str] = []

    def push(self, progress: Progress, **_: Any) -> None:
        self.events.append(progress)

    async def start(self, *_: Any, **__: Any) -> None:
        return None

    async def final(self, text: str, **_: Any) -> None:
        self.texts.append(text)

    async def close(self) -> None:
        return None
