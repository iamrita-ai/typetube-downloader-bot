"""MTProto relay: the honest 2 GB path, and what it does without credentials."""

from __future__ import annotations

import pytest

from app.config import Settings
from app.services.mtproto_uploader import (
    MT_UPLOAD_LIMIT,
    MtprotoUnavailable,
    MtprotoUploader,
    uploader_from_env,
)


def test_protocol_ceiling_is_two_gigabytes() -> None:
    assert MT_UPLOAD_LIMIT == 2000 * 1024 * 1024


def test_uploader_is_off_without_credentials() -> None:
    uploader = MtprotoUploader()
    assert uploader.available is False
    assert "MT_API_ID" in uploader.available_reason()


def test_uploader_needs_all_three_credentials() -> None:
    assert MtprotoUploader(api_id=0, api_hash="h", bot_token="t").available is False
    assert MtprotoUploader(api_id=1, api_hash="", bot_token="t").available is False
    assert MtprotoUploader(api_id=1, api_hash="h", bot_token="").available is False


def test_max_size_is_clamped_to_the_protocol_limit() -> None:
    assert MtprotoUploader(api_id=1, api_hash="h", bot_token="t", max_mb=99999).max_bytes == MT_UPLOAD_LIMIT
    assert MtprotoUploader(api_id=1, api_hash="h", bot_token="t", max_mb=1).max_bytes == 1024 * 1024


@pytest.mark.asyncio
async def test_send_url_refuses_without_credentials() -> None:
    with pytest.raises(MtprotoUnavailable):
        await MtprotoUploader().send_url(chat_id=1, url="https://example.com/a.mp4")


def test_env_builder_reads_the_documented_variables(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MT_API_ID", "12345")
    monkeypatch.setenv("MT_API_HASH", "abcdef")
    monkeypatch.setenv("MT_MAX_MB", "1500")
    uploader = uploader_from_env(bot_token="123:token")
    assert uploader.api_id == 12345
    assert uploader.api_hash == "abcdef"
    assert uploader.max_bytes == 1500 * 1024 * 1024


def test_settings_expose_mtproto_readiness() -> None:
    off = Settings(bot_token="1:a", owner_id=1, mode="polling")
    assert off.mtproto_ready is False
    assert off.mt_max_mb == 2000
    on = Settings(bot_token="1:a", owner_id=1, mode="polling", mt_api_id=42, mt_api_hash="x")
    assert on.mtproto_ready is True


def test_settings_clamp_mt_max_mb() -> None:
    settings = Settings(bot_token="1:a", owner_id=1, mode="polling", mt_max_mb=99999)
    assert settings.mt_max_mb == 2000
