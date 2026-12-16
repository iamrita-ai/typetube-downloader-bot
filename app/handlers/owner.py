"""Owner-only console: /owner, /stats, /jobs, /logs, /quota, /broadcast.

Every answer here is backend information, so the very first thing each handler
does is verify ``from_user.id == OWNER_ID``. A non-owner gets a polite refusal
and nothing else.
"""

from __future__ import annotations

import asyncio
import html
import logging

from aiogram import F, Router
from aiogram.filters import Command
from aiogram.types import CallbackQuery, Message

from app.core.context import AppContext
from app.core.logging_conf import recent_logs
from app.ui import texts
from app.ui.keyboards import owner_panel
from app.ui.owner_texts import engine_matrix, job_table, log_tail, stats

log = logging.getLogger(__name__)
router = Router(name="owner")


def _is_owner(message: Message, ctx: AppContext) -> bool:
    return message.from_user is not None and message.from_user.id == ctx.settings.owner_id


def _matrix(ctx: AppContext) -> str:
    """Owner-only view: which engine works, which doesn't, and why."""
    return engine_matrix(
        health=ctx.engine_health(),
        details=ctx.engine_details(),
        stats=ctx.store.engine_snapshot(),
        chain=ctx.engine_chain(),
        threshold=ctx.settings.engine_alert_threshold,
    )


async def _stats_text(ctx: AppContext) -> str:
    import time

    quota = await ctx.typetube.quota() if ctx.typetube.available else None
    return stats(
        uptime=time.time() - ctx.started_at,
        settings=ctx.settings.describe(),
        store=ctx.store.snapshot(),
        active_jobs=len(ctx.jobs),
        disk_free=ctx.disk_free(),
        engine_health=ctx.engine_health(),
        quota=quota,
        engine_stats=ctx.store.engine_snapshot(),
        engine_chain=ctx.engine_chain(),
        engine_threshold=ctx.settings.engine_alert_threshold,
    )


@router.message(Command("owner"))
async def cmd_owner(message: Message, ctx: AppContext) -> None:
    if not _is_owner(message, ctx):
        await message.answer(texts.OWNER_ONLY)
        return
    await message.answer(
        "🛠 <b>Owner console</b>\n\nBackend data, logs and traffic live here only.",
        reply_markup=owner_panel(),
    )


@router.message(Command("stats"))
async def cmd_stats(message: Message, ctx: AppContext) -> None:
    if not _is_owner(message, ctx):
        await message.answer(texts.OWNER_ONLY)
        return
    await message.answer(await _stats_text(ctx), disable_web_page_preview=True)


@router.message(Command("engines"))
async def cmd_engines(message: Message, ctx: AppContext) -> None:
    """Which download method works right now — owner only."""
    if not _is_owner(message, ctx):
        await message.answer(texts.OWNER_ONLY)
        return
    await message.answer(_matrix(ctx), disable_web_page_preview=True)


@router.message(Command("jobs"))
async def cmd_jobs(message: Message, ctx: AppContext) -> None:
    if not _is_owner(message, ctx):
        await message.answer(texts.OWNER_ONLY)
        return
    await message.answer(job_table(list(ctx.jobs.values())))


@router.message(Command("logs"))
async def cmd_logs(message: Message, ctx: AppContext) -> None:
    if not _is_owner(message, ctx):
        await message.answer(texts.OWNER_ONLY)
        return
    await message.answer(log_tail(recent_logs(60)), disable_web_page_preview=True)


@router.message(Command("quota"))
async def cmd_quota(message: Message, ctx: AppContext) -> None:
    if not _is_owner(message, ctx):
        await message.answer(texts.OWNER_ONLY)
        return
    if not ctx.typetube.available:
        await message.answer(
            "🔑 TypeTube engine is disabled.\n\n"
            "Set <code>TYPETUBE_API_KEY</code> (from @TypeTubeBot) to enable it. "
            "yt-dlp is handling everything in the meantime."
        )
        return
    info = await ctx.typetube.quota()
    body = "\n".join(f"{html.escape(str(k))} · <code>{html.escape(str(v))}</code>" for k, v in info.items())
    await message.answer(f"🔑 <b>TypeTube quota</b>\n\n{body or 'no data'}")


@router.message(Command("broadcast"))
async def cmd_broadcast(message: Message, ctx: AppContext) -> None:
    if not _is_owner(message, ctx):
        await message.answer(texts.OWNER_ONLY)
        return
    payload = (message.text or "").partition(" ")[2].strip()
    if not payload:
        await message.answer("Usage: <code>/broadcast your message</code>")
        return
    sent, failed = 0, 0
    for user_id in ctx.store.all_user_ids():
        try:
            await ctx.bot.send_message(user_id, payload, disable_web_page_preview=True)
            sent += 1
        except Exception:
            failed += 1
        await asyncio.sleep(0.05)
    await message.answer(f"📣 Broadcast finished · sent <b>{sent}</b> · failed <b>{failed}</b>")


@router.callback_query(F.data.startswith("own|"))
async def on_owner_panel(callback: CallbackQuery, ctx: AppContext) -> None:
    if callback.from_user.id != ctx.settings.owner_id:
        await callback.answer(texts.OWNER_ONLY, show_alert=True)
        return
    action = (callback.data or "").split("|", 1)[-1]
    if action == "stats":
        body = await _stats_text(ctx)
    elif action == "engines":
        body = _matrix(ctx)
    elif action == "jobs":
        body = job_table(list(ctx.jobs.values()))
    elif action == "logs":
        body = log_tail(recent_logs(40))
    elif action == "quota":
        info = await ctx.typetube.quota() if ctx.typetube.available else {"status": "disabled"}
        body = "🔑 <b>Quota</b>\n\n" + "\n".join(f"{k} · <code>{v}</code>" for k, v in info.items())
    else:
        body = "Unknown panel."
    try:
        await callback.message.edit_text(body, reply_markup=owner_panel(), disable_web_page_preview=True)
    except Exception:
        await callback.message.answer(body, disable_web_page_preview=True)
    await callback.answer()
