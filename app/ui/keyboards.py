"""Inline keyboards and their compact callback payloads.

Callback data must stay under 64 bytes, so we never put URLs inside it: the
request is stored server-side and referenced by a short id.
"""

from __future__ import annotations

from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup
from aiogram.utils.keyboard import InlineKeyboardBuilder

VIDEO_QUALITIES: tuple[tuple[str, str], ...] = (
    ("1440p", "2K"),
    ("1080p", "1080p"),
    ("720p", "720p"),
    ("480p", "480p"),
    ("360p", "360p"),
)


def main_menu() -> InlineKeyboardMarkup:
    builder = InlineKeyboardBuilder()
    builder.button(text="📖 How to use", callback_data="menu|help")
    builder.button(text="⚙️ Settings", callback_data="menu|settings")
    builder.button(text="ℹ️ About", callback_data="menu|about")
    builder.adjust(1, 2)
    return builder.as_markup()


def format_menu(request_id: str) -> InlineKeyboardMarkup:
    """Format chooser: one row of video qualities plus audio / auto / close."""
    builder = InlineKeyboardBuilder()
    for quality, label in VIDEO_QUALITIES[:3]:
        builder.button(text=f"🎬 {label}", callback_data=f"pick|{request_id}|video|{quality}")
    for quality, label in VIDEO_QUALITIES[3:]:
        builder.button(text=f"🎬 {label}", callback_data=f"pick|{request_id}|video|{quality}")
    builder.button(text="🎵 Audio (M4A)", callback_data=f"pick|{request_id}|audio|best")
    builder.button(text="✨ Auto (best)", callback_data=f"pick|{request_id}|video|best")
    builder.button(text="✖️ Close", callback_data=f"drop|{request_id}")
    builder.adjust(3, 2, 1, 1)
    return builder.as_markup()


def cancel_menu(job_id: str) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [InlineKeyboardButton(text="✖️ Cancel download", callback_data=f"stop|{job_id}")]
        ]
    )


def after_delivery() -> InlineKeyboardMarkup:
    builder = InlineKeyboardBuilder()
    builder.button(text="🔁 Another link", callback_data="menu|again")
    builder.button(text="📖 Help", callback_data="menu|help")
    builder.adjust(2)
    return builder.as_markup()


def back_button(target: str = "menu|start") -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[[InlineKeyboardButton(text="⬅️ Back", callback_data=target)]]
    )


def settings_menu(kind: str, quality: str) -> InlineKeyboardMarkup:
    builder = InlineKeyboardBuilder()
    builder.button(
        text=f"{'✅' if kind == 'video' else '▫️'} Video",
        callback_data="pref|kind|video",
    )
    builder.button(
        text=f"{'✅' if kind == 'audio' else '▫️'} Audio",
        callback_data="pref|kind|audio",
    )
    for value, label in (("1080p", "1080p"), ("720p", "720p"), ("480p", "480p")):
        builder.button(
            text=f"{'✅' if quality == value else '▫️'} {label}",
            callback_data=f"pref|quality|{value}",
        )
    builder.button(text="⬅️ Back", callback_data="menu|start")
    builder.adjust(2, 3, 1)
    return builder.as_markup()


def owner_panel() -> InlineKeyboardMarkup:
    builder = InlineKeyboardBuilder()
    builder.button(text="📊 Stats", callback_data="own|stats")
    builder.button(text="🧩 Engines", callback_data="own|engines")
    builder.button(text="🧵 Jobs", callback_data="own|jobs")
    builder.button(text="📜 Logs", callback_data="own|logs")
    builder.button(text="🔑 Quota", callback_data="own|quota")
    builder.adjust(2, 2, 1)
    return builder.as_markup()


def parse_callback(data: str) -> tuple[str, list[str]]:
    """``"pick|abc|video|720p"`` -> ``("pick", ["abc", "video", "720p"])``."""
    parts = (data or "").split("|")
    action, args = parts[0], parts[1:]
    return action, args
