"""The catch-all link handler: validates, guards fairness, offers formats."""

from __future__ import annotations

import logging

from aiogram import F, Router
from aiogram.types import Message

from app.core.context import AppContext
from app.ui import texts
from app.ui.keyboards import format_menu
from app.utils.fmt import extract_urls

log = logging.getLogger(__name__)
router = Router(name="download")


async def offer_formats(message: Message, ctx: AppContext, url: str) -> bool:
    """Run the fairness guards and show the format menu.

    Returns ``True`` when the menu was offered. Reused by deep links
    (``/start <url>``) so a front door such as Telegram Serverless can hand a
    request over with a single click.
    """
    user = message.from_user
    if user is None:
        return False

    if not ctx.settings.is_allowed(user.id):
        await message.answer("🔒 This bot is private right now.")
        return False

    ctx.store.touch_user(user.id, user.full_name)

    cooldown = ctx.cooldown_left(user.id)
    if cooldown:
        await message.answer(texts.COOLDOWN.format(seconds=cooldown))
        return False

    if ctx.active_job_for(user.id) is not None:
        await message.answer(texts.BUSY)
        return False

    if ctx.store.quota_left(user.id, ctx.settings.daily_quota_per_user) <= 0:
        await message.answer(texts.QUOTA_DONE.format(limit=ctx.settings.daily_quota_per_user))
        return False

    request = ctx.add_pending(url, user.id, message.chat.id)
    ctx.mark_request(user.id)
    await message.answer(
        texts.LINK_ACCEPTED.format(url=url[:120]),
        reply_markup=format_menu(request.id),
        disable_web_page_preview=True,
    )
    log.info("menu offered to user=%s url=%s", user.id, url[:90])
    return True


@router.message(F.text)
async def on_message(message: Message, ctx: AppContext) -> None:
    text = (message.text or "").strip()

    if text.startswith("/"):
        await message.answer("🤖 I don't know that command.\n\nTry /help to see what I can do.")
        return

    urls = extract_urls(text)
    if not urls:
        await message.answer(texts.NEED_LINK, disable_web_page_preview=True)
        return

    await offer_formats(message, ctx, urls[0])
