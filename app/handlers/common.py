"""Static screens: /start, /help, /about, /settings, /id, /ping, /cancel."""

from __future__ import annotations

import logging

from aiogram import F, Router
from aiogram.filters import Command, CommandStart
from aiogram.types import CallbackQuery, Message

from app.core.context import AppContext
from app.ui import texts
from app.ui.keyboards import back_button, main_menu, parse_callback, settings_menu
from app.utils.fmt import extract_urls

log = logging.getLogger(__name__)
router = Router(name="common")


def _menu_text(kind: str, quality: str) -> str:
    return texts.SETTINGS.format(kind=kind.capitalize(), quality=quality)


@router.message(CommandStart())
async def cmd_start(message: Message, ctx: AppContext) -> None:
    ctx.store.touch_user(message.from_user.id, message.from_user.full_name)

    # Deep link: t.me/<bot>?start=<url>  -> jump straight to the format menu.
    parts = (message.text or "").split(maxsplit=1)
    if len(parts) == 2:
        linked = extract_urls(parts[1])
        if linked:
            from app.handlers.download import offer_formats  # local import avoids a cycle

            if await offer_formats(message, ctx, linked[0]):
                return

    await message.answer(texts.WELCOME, reply_markup=main_menu(), disable_web_page_preview=True)


@router.message(Command("help"))
async def cmd_help(message: Message, ctx: AppContext) -> None:
    await message.answer(
        texts.HELP.format(bot=texts.BOT_NAME, limit=f"{ctx.settings.max_upload_mb} MB"),
        reply_markup=back_button(),
        disable_web_page_preview=True,
    )


@router.message(Command("about"))
async def cmd_about(message: Message) -> None:
    await message.answer(texts.ABOUT, reply_markup=back_button(), disable_web_page_preview=True)


@router.message(Command("id"))
async def cmd_id(message: Message) -> None:
    await message.answer(
        f"🪪 Your Telegram id: <code>{message.from_user.id}</code>\n"
        f"💬 Chat id: <code>{message.chat.id}</code>"
    )


@router.message(Command("ping"))
async def cmd_ping(message: Message) -> None:
    await message.answer("🏓 Pong — the bot is awake.")


@router.message(Command("settings"))
async def cmd_settings(message: Message, ctx: AppContext) -> None:
    prefs = ctx.store.get_prefs(message.from_user.id)
    await message.answer(
        _menu_text(prefs["kind"], prefs["quality"]),
        reply_markup=settings_menu(prefs["kind"], prefs["quality"]),
    )


@router.message(Command("cancel"))
async def cmd_cancel(message: Message, ctx: AppContext) -> None:
    job = ctx.active_job_for(message.from_user.id)
    if job is None:
        await message.answer(texts.NOTHING_TO_CANCEL)
        return
    job.cancel()
    await message.answer(texts.CANCELLED)


@router.message(Command("privacy"))
async def cmd_privacy(message: Message) -> None:
    await message.answer(
        "🔐 <b>Privacy</b>\n\n"
        "• Links you send are only used to fetch the file you asked for.\n"
        "• Files live in a temporary workspace and are deleted the moment they "
        "are delivered.\n"
        "• Nothing is logged to a database beyond an anonymous download counter.\n"
        "• No media, no history, no resale — ever."
    )


# --------------------------------------------------------------------- callbacks
@router.callback_query(F.data.startswith("menu|"))
async def on_menu(callback: CallbackQuery, ctx: AppContext) -> None:
    action, _ = parse_callback(callback.data or "")
    target = (callback.data or "").split("|", 1)[-1]
    mapping = {
        "help": (texts.HELP.format(bot=texts.BOT_NAME, limit=f"{ctx.settings.max_upload_mb} MB"), back_button()),
        "about": (texts.ABOUT, back_button()),
        "start": (texts.WELCOME, main_menu()),
        "again": (texts.NEED_LINK, None),
    }
    if target == "settings":
        prefs = ctx.store.get_prefs(callback.from_user.id)
        await callback.message.edit_text(
            _menu_text(prefs["kind"], prefs["quality"]),
            reply_markup=settings_menu(prefs["kind"], prefs["quality"]),
        )
        await callback.answer()
        return

    text, markup = mapping.get(target, (texts.WELCOME, main_menu()))
    try:
        await callback.message.edit_text(text, reply_markup=markup, disable_web_page_preview=True)
    except Exception:  # message may be identical / too old
        await callback.message.answer(text, reply_markup=markup, disable_web_page_preview=True)
    await callback.answer()


@router.callback_query(F.data.startswith("pref|"))
async def on_pref(callback: CallbackQuery, ctx: AppContext) -> None:
    _, args = parse_callback(callback.data or "")
    if len(args) != 2:
        await callback.answer()
        return
    field, value = args
    if field == "kind" and value in {"video", "audio"}:
        prefs = ctx.store.set_prefs(callback.from_user.id, kind=value)
    elif field == "quality" and value in {"1080p", "720p", "480p"}:
        prefs = ctx.store.set_prefs(callback.from_user.id, quality=value)
    else:
        await callback.answer("Unknown setting", show_alert=False)
        return
    await callback.message.edit_text(
        _menu_text(prefs["kind"], prefs["quality"]),
        reply_markup=settings_menu(prefs["kind"], prefs["quality"]),
    )
    await callback.answer("Saved ✅")
