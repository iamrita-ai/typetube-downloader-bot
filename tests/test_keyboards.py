"""Callback payloads must stay tiny — Telegram caps them at 64 bytes."""

from __future__ import annotations

from app.ui.keyboards import (
    cancel_menu,
    format_menu,
    main_menu,
    owner_panel,
    parse_callback,
)


def test_parse_callback():
    assert parse_callback("pick|abc|video|720p") == ("pick", ["abc", "video", "720p"])
    assert parse_callback("menu|help") == ("menu", ["help"])
    assert parse_callback("") == ("", [])


def _all_data(markup) -> list[str]:
    return [button.callback_data for row in markup.inline_keyboard for button in row]


def test_every_callback_fits_in_64_bytes():
    markups = [main_menu(), format_menu("a" * 10), cancel_menu("b" * 12), owner_panel()]
    for markup in markups:
        for data in _all_data(markup):
            assert data is not None
            assert len(data.encode()) <= 64, data


def test_format_menu_offers_video_and_audio():
    data = _all_data(format_menu("rid"))
    assert any("|audio|" in item for item in data)
    assert any("|video|" in item for item in data)
    assert any("720p" in item for item in data)
