"""MTProto uploads, for files the Bot API cannot carry.

The public Bot API refuses bot uploads above **50 MB**. Two ways around it:

1. a self-hosted ``telegram-bot-api`` server (see ``services/uploader.py``), or
2. **MTProto** — the protocol the Telegram apps themselves speak, where the
   limit is **2000 MB per file**. That is what this module does, with Pyrogram
   and the same ``MT_API_ID`` / ``MT_API_HASH`` pair the cited Docker projects use.

It cannot run inside Telegram Serverless: MTProto needs raw sockets, a filesystem
and a long-lived process, and a V8 isolate has none of them. It runs in this
worker (Docker / VPS / Render), and the Serverless bot reaches it through the
small ``POST /relay`` endpoint in ``app/main.py`` — one HTTP call, no sockets on
the bot's side.

Enable it with::

    MT_API_ID=1234567
    MT_API_HASH=0123456789abcdef0123456789abcdef
    RELAY_SECRET=<a long random string>

and ``pip install pyrogram``. Nothing else changes: without those variables the
module reports ``available() == False`` and the worker keeps using the Bot API.
"""

from __future__ import annotations

import asyncio
import logging
import os
import tempfile
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlparse

log = logging.getLogger(__name__)

MB = 1024 * 1024
MT_UPLOAD_LIMIT = 2000 * MB
# Pyrogram refuses (and Telegram rejects) junk; keep the download bounded.
CHUNK = 256 * 1024
ALLOWED_SCHEMES = {"http", "https"}


class MtprotoUnavailable(RuntimeError):
    """Raised when MTProto was asked to work without being configured."""


@dataclass(slots=True)
class MtprotoResult:
    """What actually reached the chat."""

    message_id: int
    bytes: int
    seconds: float
    method: str = "mtproto"


class MtprotoUploader:
    """Download a URL, upload it over MTProto, up to 2000 MB.

    The class is deliberately free of aiogram and of this project's pipeline:
    it can be imported (and tested) without pyrogram installed, because the
    client is imported lazily inside :meth:`_client`.
    """

    def __init__(
        self,
        api_id: int = 0,
        api_hash: str = "",
        bot_token: str = "",
        max_mb: int = 2000,
    ) -> None:
        self.api_id = int(api_id or 0)
        self.api_hash = str(api_hash or "")
        self.bot_token = str(bot_token or "")
        self.max_bytes = max(1, min(int(max_mb or 2000), 2000)) * MB

    # ------------------------------------------------------------------ state
    @property
    def available(self) -> bool:
        """True only when every credential MTProto needs is present."""
        return bool(self.api_id > 0 and self.api_hash and self.bot_token)

    def available_reason(self) -> str:
        """A one-line explanation for ``/diag``-style output."""
        if self.api_id <= 0:
            return "MT_API_ID is missing"
        if not self.api_hash:
            return "MT_API_HASH is missing"
        if not self.bot_token:
            return "BOT_TOKEN is missing"
        try:
            import pyrogram  # noqa: F401  (optional dependency)
        except Exception:  # pragma: no cover - depends on the environment
            return "pyrogram is not installed (pip install pyrogram)"
        return "ready"

    # ------------------------------------------------------------------ entry
    async def send_url(
        self,
        chat_id: int,
        url: str,
        caption: str = "",
        filename: str | None = None,
        kind: str = "video",
        progress: Callable[[int, int], Awaitable[None] | None] | None = None,
    ) -> MtprotoResult:
        """Download ``url`` and upload it over MTProto.

        Args:
            chat_id: destination chat.
            url: direct media URL (must be http/https).
            caption: HTML caption, parsed by Telegram.
            filename: name to show in the chat; guessed from the URL otherwise.
            kind: ``video``, ``audio`` or ``document`` — which method to use.
            progress: optional callback ``(done, total)``, called per chunk.
        """
        if not self.available:
            raise MtprotoUnavailable(self.available_reason())
        parsed = urlparse(url)
        if parsed.scheme not in ALLOWED_SCHEMES or not parsed.netloc:
            raise ValueError("relay accepts http(s) URLs only")

        started = asyncio.get_event_loop().time()
        name = filename or self._guess_name(parsed.path)
        suffix = Path(name).suffix or ".bin"

        with tempfile.TemporaryDirectory(prefix="typetube-mt-") as workdir:
            target = Path(workdir) / f"upload{suffix}"
            size = await self.download(url, target, progress=progress)
            message_id = await self.send_file(chat_id, target, caption, name, kind)
            return MtprotoResult(
                message_id=message_id,
                bytes=size,
                seconds=asyncio.get_event_loop().time() - started,
                method=kind,
            )

    # --------------------------------------------------------------- download
    async def download(
        self,
        url: str,
        target: Path,
        progress: Callable[[int, int], Awaitable[None] | None] | None = None,
    ) -> int:
        """Stream ``url`` to ``target``, refusing anything over ``max_bytes``."""
        import aiohttp

        timeout = aiohttp.ClientTimeout(total=None, sock_read=120)
        done = 0
        async with (
            aiohttp.ClientSession(timeout=timeout) as session,
            session.get(url, allow_redirects=True) as response,
        ):
            if response.status >= 400:
                raise RuntimeError(f"download HTTP {response.status}")
            total = int(response.headers.get("content-length") or 0)
            if total and total > self.max_bytes:
                raise ValueError(f"file is {total // MB} MB, over the {self.max_bytes // MB} MB MTProto cap")
            with target.open("wb") as handle:
                async for chunk in response.content.iter_chunked(CHUNK):
                    done += len(chunk)
                    if done > self.max_bytes:
                        raise ValueError(f"file grew past the {self.max_bytes // MB} MB MTProto cap")
                    handle.write(chunk)
                    if progress is not None:
                        maybe = progress(done, total or done)
                        if asyncio.iscoroutine(maybe):
                            await maybe
        if done == 0:
            raise RuntimeError("download produced no bytes")
        return done

    # ----------------------------------------------------------------- upload
    async def send_file(
        self,
        chat_id: int,
        path: Path,
        caption: str,
        filename: str,
        kind: str = "video",
    ) -> int:
        """Upload one local file over MTProto and return the message id."""
        client = await self._client()
        try:
            send = {
                "video": client.send_video,
                "audio": client.send_audio,
                "photo": client.send_photo,
            }.get(kind, client.send_document)
            message = await send(
                chat_id=chat_id,
                **({"video": path} if kind == "video" else
                   {"audio": path} if kind == "audio" else
                   {"photo": path} if kind == "photo" else
                   {"document": path}),
                caption=caption or None,
                file_name=filename,
                supports_streaming=kind == "video",
            )
            return int(getattr(message, "id", 0) or 0)
        finally:
            await self._stop()

    # ----------------------------------------------------------------- client
    async def _client(self):  # pragma: no cover - needs pyrogram + network
        try:
            from pyrogram import Client
        except Exception as error:  # pragma: no cover
            raise MtprotoUnavailable(f"pyrogram is not installed: {error}") from error
        client = Client(
            name="typetube-mtproto",
            api_id=self.api_id,
            api_hash=self.api_hash,
            bot_token=self.bot_token,
            in_memory=True,
            no_updates=True,
        )
        await client.start()
        self._active = client
        return client

    async def _stop(self) -> None:  # pragma: no cover - needs pyrogram
        client = getattr(self, "_active", None)
        self._active = None
        if client is not None:
            try:
                await client.stop()
            except Exception:
                log.debug("mtproto client did not stop cleanly", exc_info=True)

    # ------------------------------------------------------------------ utils
    @staticmethod
    def _guess_name(path: str) -> str:
        name = os.path.basename(path or "").strip() or "file.bin"
        return name[:80]


def uploader_from_env(bot_token: str = "") -> MtprotoUploader:
    """Build an uploader from ``MT_API_ID`` / ``MT_API_HASH`` / ``MT_MAX_MB``."""
    token = bot_token or os.environ.get("BOT_TOKEN", "")
    try:
        api_id = int(os.environ.get("MT_API_ID", "0") or 0)
    except ValueError:
        api_id = 0
    try:
        max_mb = int(os.environ.get("MT_MAX_MB", "2000") or 2000)
    except ValueError:
        max_mb = 2000
    return MtprotoUploader(
        api_id=api_id,
        api_hash=os.environ.get("MT_API_HASH", ""),
        bot_token=token,
        max_mb=max_mb,
    )


__all__ = [
    "MtprotoUploader",
    "MtprotoResult",
    "MtprotoUnavailable",
    "uploader_from_env",
    "MT_UPLOAD_LIMIT",
]
