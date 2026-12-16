"""Settings guards: the bot must refuse to boot in a broken configuration."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.config import Settings


def _settings(**overrides):
    base = {
        "bot_token": "1:abc",
        "owner_id": 7,
        "mode": "polling",
    }
    return Settings(**{**base, **overrides})


def test_progress_interval_is_clamped_for_safety():
    assert _settings(progress_interval=0.5).progress_interval == 3.0
    assert _settings(progress_interval=99999).progress_interval == 120.0


def test_webhook_mode_requires_public_url():
    with pytest.raises(ValidationError):
        _settings(mode="webhook", public_base_url="")


def test_webhook_url_is_composed():
    s = _settings(mode="webhook", public_base_url="https://bot.example.com/")
    assert s.webhook_url == "https://bot.example.com/webhook"


def test_webhook_secret_is_generated_when_missing():
    s = _settings(mode="webhook", public_base_url="https://bot.example.com")
    assert len(s.webhook_secret) > 20


def test_upload_limit_is_capped_at_two_gigabytes():
    assert _settings(max_upload_mb=99999).max_upload_mb == 2000


def test_allowlist_parsing():
    assert _settings().allowed_ids is None
    assert _settings(allowed_users="1, 2 ,3").allowed_ids == {1, 2, 3}


def test_owner_always_allowed():
    s = _settings(owner_id=99, allowed_users="1,2")
    assert s.is_allowed(99)
    assert s.is_allowed(1)
    assert not s.is_allowed(5)


def test_secrets_never_leak_through_describe():
    s = _settings(typetube_api_key="super-secret-key")
    described = str(s.describe())
    assert "super-secret-key" not in described
    assert "1:abc" not in described
