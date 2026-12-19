"""Typed, validated application settings.

Everything the bot needs is read from the environment (or a local ``.env``).
Nothing here ever logs a secret: tokens are wrapped in ``SecretStr``.
"""

from __future__ import annotations

import secrets
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

MB = 1024 * 1024


class Settings(BaseSettings):
    """Runtime configuration for the bot."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    # ---------------------------------------------------------------- telegram
    bot_token: SecretStr = Field(..., description="Bot token from @BotFather")
    owner_id: int = Field(..., description="Numeric Telegram id of the owner")
    bot_api_base_url: str = "https://api.telegram.org"

    # ----------------------------------------------------------------- runtime
    mode: Literal["webhook", "polling"] = "webhook"
    public_base_url: str = ""
    webhook_path: str = "/webhook"
    webhook_secret: str = ""
    set_webhook: bool = True
    host: str = "0.0.0.0"
    port: int = 8080
    health_path: str = "/healthz"
    log_level: str = "INFO"

    # ----------------------------------------------------------------- engines
    typetube_api_key: SecretStr | None = None
    typetube_transport: Literal["rpc", "rest"] = "rpc"

    # Secondary engine: the JavaScript typetube SDK (no API key, public cluster)
    enable_typetube_node: bool = True
    typetube_node_dir: str = ""
    typetube_node_bin: str = "node"
    typetube_node_timeout: float = 900.0
    # typetube@4 requires a key; it may be the same key as the primary engine.
    typetube_node_api_key: SecretStr | None = None
    # Force attempts even when the boot probe finds no working credentials.
    typetube_node_keyless: bool = False

    # Third engine: yt-dlp (1000+ sites)
    enable_ytdlp_fallback: bool = True
    ytdlp_cookies_file: str = ""
    ytdlp_proxy: str = ""

    # ------------------------------------------------------------ mtproto relay
    #  MTProto lifts the ceiling from 50 MB (Bot API) to 2000 MB per file, but it
    #  needs raw sockets and a long-lived process — so it lives here, in the
    #  worker, and the Serverless bot calls POST /relay when a file is too big for
    #  an isolate. Leave the credentials empty to keep it off.
    mt_api_id: int = 0
    mt_api_hash: SecretStr | None = None
    mt_max_mb: int = 2000
    relay_secret: SecretStr | None = None

    # ------------------------------------------------------------------ limits
    max_upload_mb: int = 2000
    max_duration_seconds: int = 7200
    max_concurrent_downloads: int = 3
    per_user_cooldown_seconds: int = 15
    daily_quota_per_user: int = 25
    allowed_users: str = ""

    # ---------------------------------------------------------------- progress
    progress_interval: float = 9.0
    progress_mode: Literal["text", "animation"] = "text"
    upload_speed_mbps: float = 1.5

    # ------------------------------------------------------------------- media
    work_dir: Path = Path("/tmp/typetube-work")
    ffmpeg_path: str = "ffmpeg"
    ffprobe_path: str = "ffprobe"

    # ------------------------------------------------------------------- owner
    owner_notify_errors: bool = True
    engine_alert_threshold: int = 3      # consecutive failures before a DM
    engine_alert_cooldown: int = 900     # seconds between repeat alerts per engine
    notify_engine_state: bool = True     # DM when an engine changes availability

    # -------------------------------------------------------------- validation
    @field_validator("progress_interval")
    @classmethod
    def _clamp_interval(cls, value: float) -> float:
        """Never hammer Telegram: clamp the edit interval to >= 3s."""
        return max(3.0, min(float(value), 120.0))

    @field_validator("max_upload_mb")
    @classmethod
    def _clamp_upload(cls, value: int) -> int:
        return max(1, min(int(value), 2000))

    @field_validator("mt_max_mb")
    @classmethod
    def _clamp_mt_upload(cls, value: int) -> int:
        """MTProto's own protocol ceiling: 2000 MB, never more."""
        return max(1, min(int(value), 2000))

    @property
    def mtproto_ready(self) -> bool:
        """Are all three MTProto credentials present?"""
        return bool(self.mt_api_id > 0 and self.mt_api_hash and self.bot_token)

    @field_validator("webhook_path", "health_path")
    @classmethod
    def _ensure_leading_slash(cls, value: str) -> str:
        return value if value.startswith("/") else f"/{value}"

    @model_validator(mode="after")
    def _validate_runtime(self) -> Settings:
        if self.mode == "webhook" and not self.public_base_url:
            raise ValueError(
                "PUBLIC_BASE_URL is required when MODE=webhook "
                "(use MODE=polling for Termux / local development)."
            )
        if self.mode == "webhook":
            self.public_base_url = self.public_base_url.rstrip("/")
            if not self.webhook_secret:
                self.webhook_secret = secrets.token_urlsafe(32)
        return self

    # ---------------------------------------------------------------- helpers
    @property
    def token(self) -> str:
        """Plain bot token, for the Telegram client only."""
        return self.bot_token.get_secret_value()

    @property
    def typetube_key(self) -> str | None:
        if self.typetube_api_key is None:
            return None
        value = self.typetube_api_key.get_secret_value().strip()
        return value or None

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * MB

    @property
    def webhook_url(self) -> str:
        return f"{self.public_base_url}{self.webhook_path}"

    @property
    def allowed_ids(self) -> set[int] | None:
        """``None`` means public bot; otherwise a whitelist."""
        ids = {int(part) for part in self.allowed_users.replace(" ", "").split(",") if part}
        return ids or None

    @property
    def node_sdk_key(self) -> str | None:
        """Key for the Node engine: its own, else the shared TypeTube key."""
        for holder in (self.typetube_node_api_key, self.typetube_api_key):
            if holder is not None:
                value = holder.get_secret_value().strip()
                if value:
                    return value
        return None

    @property
    def node_bridge_dir(self) -> Path:
        """Directory holding the Node bridge (``index.mjs`` + node_modules)."""
        if self.typetube_node_dir:
            return Path(self.typetube_node_dir).expanduser()
        return Path(__file__).resolve().parent.parent / "bridge" / "typetube_node"

    @property
    def upload_speed_bytes_per_sec(self) -> float:
        return max(0.05, self.upload_speed_mbps) * MB

    def is_allowed(self, user_id: int) -> bool:
        allow = self.allowed_ids
        return user_id == self.owner_id or allow is None or user_id in allow

    def describe(self) -> dict[str, object]:
        """Secret-free snapshot, safe for the owner panel and log lines."""
        return {
            "mode": self.mode,
            "set_webhook": self.set_webhook,
            "public_base_url": self.public_base_url or "-",
            "bot_api_base_url": self.bot_api_base_url,
            "max_upload_mb": self.max_upload_mb,
            "progress_interval": self.progress_interval,
            "progress_mode": self.progress_mode,
            "typetube": "configured" if self.typetube_key else "no key (skipped)",
            "typetube_node": (
                "key" if self.node_sdk_key else ("keyless-forced" if self.typetube_node_keyless else "no key")
            )
            if self.enable_typetube_node
            else "disabled",
            "ytdlp_fallback": self.enable_ytdlp_fallback,
            "concurrency": self.max_concurrent_downloads,
            "work_dir": str(self.work_dir),
        }


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Cached settings singleton (import-safe, test friendly)."""
    return Settings()  # type: ignore[call-arg]
