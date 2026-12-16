"""Format selection, cancellation and menu dismissal."""

from __future__ import annotations

import logging

from aiogram import F, Router
from aiogram.types import CallbackQuery

from app.core.context import AppContext
from app.core.types import MediaKind
from app.services.jobs import JobRunner
from app.ui import texts
from app.ui.keyboards import parse_callback

log = logging.getLogger(__name__)
router = Router(name="callbacks")

ALLOWED_QUALITIES = {"best", "2160p", "1440p", "1080p", "720p", "480p", "360p"}


@router.callback_query(F.data.startswith("pick|"))
async def on_pick(callback: CallbackQuery, ctx: AppContext) -> None:
    _, args = parse_callback(callback.data or "")
    if len(args) != 3:
        await callback.answer("Malformed request", show_alert=False)
        return
    request_id, kind_raw, quality = args

    request = ctx.get_pending(request_id)
    if request is None:
        await callback.answer(texts.JOB_GONE, show_alert=True)
        await _safe_edit(callback, texts.JOB_GONE)
        return

    if request.user_id != callback.from_user.id:
        await callback.answer("This menu belongs to someone else.", show_alert=True)
        return

    if ctx.active_job_for(callback.from_user.id) is not None:
        await callback.answer(texts.BUSY, show_alert=True)
        return

    if quality not in ALLOWED_QUALITIES:
        quality = "720p"
    kind = MediaKind.AUDIO if kind_raw == "audio" else MediaKind.VIDEO
    if kind is MediaKind.AUDIO:
        quality = "best"

    ctx.drop_pending(request_id)
    runner = JobRunner(ctx)
    job = await runner.start(
        chat_id=callback.message.chat.id,
        user_id=callback.from_user.id,
        url=request.url,
        kind=kind,
        quality=quality,
    )
    label = "🎵 Audio" if kind is MediaKind.AUDIO else f"🎬 Video {quality}"
    await _safe_edit(callback, f"🚀 <b>Queued</b> · {label}\n<i>job {job.id}</i>")
    await callback.answer("Starting…")


@router.callback_query(F.data.startswith("stop|"))
async def on_stop(callback: CallbackQuery, ctx: AppContext) -> None:
    _, args = parse_callback(callback.data or "")
    job_id = args[0] if args else ""
    job = ctx.get_job(job_id)
    if job is None:
        await callback.answer(texts.NOTHING_TO_CANCEL, show_alert=True)
        return
    if job.user_id != callback.from_user.id and callback.from_user.id != ctx.settings.owner_id:
        await callback.answer("Not your job.", show_alert=True)
        return
    job.cancel()
    await callback.answer(texts.CANCELLED.replace("<b>", "").replace("</b>", ""), show_alert=True)


@router.callback_query(F.data.startswith("drop|"))
async def on_drop(callback: CallbackQuery, ctx: AppContext) -> None:
    _, args = parse_callback(callback.data or "")
    if args:
        ctx.drop_pending(args[0])
    try:
        await callback.message.delete()
    except Exception:
        await _safe_edit(callback, "✖️ Closed.")
    await callback.answer()


async def _safe_edit(callback: CallbackQuery, text: str) -> None:
    try:
        await callback.message.edit_text(text, disable_web_page_preview=True)
    except Exception:
        pass
