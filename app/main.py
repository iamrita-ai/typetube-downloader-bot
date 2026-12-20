"""Entry point: one process, two modes.

* ``MODE=webhook`` (production on Render / a VPS): aiohttp serves the Telegram
  webhook plus ``/healthz`` and a small landing page. Cold starts are instant
  because Telegram pushes updates to us.
* ``MODE=polling`` (Termux / local development): classic long polling, no public
  URL needed.

Run with::

    python -m app               # respects MODE
    MODE=polling python -m app  # force long polling
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import secrets
import signal
import time
from typing import Any

from aiogram import Bot, Dispatcher
from aiogram.client.default import DefaultBotProperties
from aiogram.client.session.aiohttp import AiohttpSession
from aiogram.client.telegram import TelegramAPIServer
from aiogram.enums import ParseMode
from aiogram.fsm.storage.memory import MemoryStorage
from aiogram.webhook.aiohttp_server import SimpleRequestHandler
from aiohttp import web

from app import __version__
from app.config import MB, Settings, get_settings
from app.core.context import AppContext
from app.core.logging_conf import alert_queue, setup_logging
from app.handlers import setup_routers
from app.services.mtproto_uploader import uploader_from_env
from app.ui.owner_texts import crash

log = logging.getLogger(__name__)

# Background relay uploads must be kept referenced or the loop may collect them.
_relay_tasks: set[asyncio.Task] = set()

LANDING_HTML = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{name} · online</title>
<style>
 :root{{color-scheme:dark}}
 body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f14;
      color:#e6edf3;font:16px/1.6 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}}
 .card{{max-width:34rem;padding:2.5rem;border:1px solid #1f2a37;border-radius:1.25rem;
       background:radial-gradient(1200px 200px at 50% -10%,rgba(56,189,248,.15),transparent)}}
 h1{{margin:0 0 .25rem;font-size:1.6rem}}
 .pill{{display:inline-flex;gap:.5rem;align-items:center;padding:.25rem .75rem;border-radius:999px;
       background:#0f2b1d;color:#4ade80;font-size:.8rem;font-weight:600;letter-spacing:.02em}}
 ul{{padding-left:1.1rem;color:#9fb0c0}}
 code{{background:#111a24;padding:.1rem .35rem;border-radius:.35rem;color:#7dd3fc}}
 footer{{margin-top:1.5rem;color:#5f7386;font-size:.85rem}}
</style></head>
<body><div class="card">
 <span class="pill">● online</span>
 <h1>{name}</h1>
 <p>Serverless-friendly Telegram media downloader — 18+ platforms, dual engine,
    live ETA progress.</p>
 <ul>
   <li>Telegram webhook · <code>{webhook}</code></li>
   <li>Health probe · <code>{health}</code></li>
   <li>Version · <code>v{version}</code></li>
 </ul>
 <footer>This page is informational only. The bot itself lives in Telegram.</footer>
</div></body></html>
"""


# ---------------------------------------------------------------- bot plumbing
def build_bot(settings: Settings) -> Bot:
    session = AiohttpSession(
        api=TelegramAPIServer.from_base(settings.bot_api_base_url),
        # Generous: a 2 GB upload to a local Bot API server can take minutes.
        timeout=3600,
    )
    return Bot(
        token=settings.token,
        session=session,
        default=DefaultBotProperties(parse_mode=ParseMode.HTML),
    )


def build_dispatcher(ctx: AppContext) -> Dispatcher:
    dp = Dispatcher(storage=MemoryStorage(), ctx=ctx)
    setup_routers(dp)
    return dp


# -------------------------------------------------------------------- web layer
def build_web_app(settings: Settings, bot: Bot, dp: Dispatcher, ctx: AppContext) -> web.Application:
    app = web.Application()

    if settings.mode == "webhook":
        SimpleRequestHandler(
            dispatcher=dp,
            bot=bot,
            secret_token=settings.webhook_secret or None,
        ).register(app, path=settings.webhook_path)

    async def health(_: web.Request) -> web.Response:
        return web.json_response(
            {
                "status": "ok",
                "version": __version__,
                "mode": settings.mode,
                "uptime_seconds": int(time.time() - ctx.started_at),
                "active_jobs": len(ctx.jobs),
                "engines": ctx.engine_health(),
                "mtproto": settings.mtproto_ready,
            }
        )

    async def landing(_: web.Request) -> web.Response:
        return web.Response(
            text=LANDING_HTML.format(
                name="TypeTube Downloader",
                version=__version__,
                webhook=settings.webhook_path,
                health=settings.health_path,
            ),
            content_type="text/html",
        )

    async def relay(request: web.Request) -> web.Response:
        """POST /relay — MTProto upload for files a Serverless isolate cannot carry.

        The Telegram Serverless bot has no sockets, so it cannot speak MTProto
        itself. It hands the direct media URL to this endpoint instead; the worker
        downloads it and uploads it over MTProto (Pyrogram), up to 2000 MB.
        Authenticated with ``X-Relay-Secret``; disabled unless RELAY_SECRET is set.
        """
        secret = settings.relay_secret.get_secret_value() if settings.relay_secret else ""
        if not secret:
            return web.json_response({"ok": False, "error": "relay is disabled"}, status=404)
        if not secrets.compare_digest(request.headers.get("x-relay-secret", ""), secret):
            return web.json_response({"ok": False, "error": "forbidden"}, status=403)

        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "invalid json"}, status=400)

        url = str(payload.get("url") or "")
        try:
            chat_id = int(payload.get("chat_id") or 0)
        except (TypeError, ValueError):
            chat_id = 0
        if not url.startswith(("http://", "https://")) or chat_id == 0:
            return web.json_response({"ok": False, "error": "url and chat_id are required"}, status=400)

        uploader = uploader_from_env(settings.bot_token.get_secret_value())
        if settings.mt_api_id:
            uploader.api_id = settings.mt_api_id
        if settings.mt_api_hash:
            uploader.api_hash = settings.mt_api_hash.get_secret_value()
        uploader.max_bytes = settings.mt_max_mb * MB
        if not uploader.available:
            return web.json_response({"ok": False, "error": uploader.available_reason()}, status=503)

        async def run() -> None:
            try:
                result = await uploader.send_url(
                    chat_id=chat_id,
                    url=url,
                    caption=str(payload.get("caption") or ""),
                    filename=payload.get("filename") or None,
                    kind=str(payload.get("kind") or "document"),
                )
                log.info("relay: %s bytes in %.1fs", result.bytes, result.seconds)
            except Exception:
                log.exception("relay upload failed")

        task = asyncio.create_task(run())
        _relay_tasks.add(task)
        task.add_done_callback(_relay_tasks.discard)
        return web.json_response(
            {"ok": True, "queued": True, "max_mb": settings.mt_max_mb},
            status=202,
        )

    async def relay_health(request: web.Request) -> web.Response:
        """GET /relay/health — can this worker actually carry a 2000 MB upload?

        Answers the one question the Serverless bot cannot answer alone: is the
        MTProto transport live, and how big a file will it take. Same secret as
        ``POST /relay``; no secret leaks in the reply.
        """
        secret = settings.relay_secret.get_secret_value() if settings.relay_secret else ""
        if not secret:
            return web.json_response({"ok": False, "error": "relay is disabled"}, status=404)
        if not secrets.compare_digest(request.headers.get("x-relay-secret", ""), secret):
            return web.json_response({"ok": False, "error": "forbidden"}, status=403)

        uploader = uploader_from_env(settings.bot_token.get_secret_value())
        if settings.mt_api_id:
            uploader.api_id = settings.mt_api_id
        if settings.mt_api_hash:
            uploader.api_hash = settings.mt_api_hash.get_secret_value()
        uploader.max_bytes = settings.mt_max_mb * MB
        return web.json_response(
            {
                "ok": True,
                "mtproto": uploader.available,
                "reason": None if uploader.available else uploader.available_reason(),
                "max_mb": settings.mt_max_mb,
            }
        )

    app.router.add_get("/", landing)
    app.router.add_get(settings.health_path, health)
    app.router.add_get("/health", health)
    app.router.add_get("/relay/health", relay_health)
    app.router.add_post("/relay", relay)
    return app


# ---------------------------------------------------------------- owner alerts
async def owner_alert_worker(ctx: AppContext) -> None:
    """Drain ERROR+ records into the owner's DM, deduplicated."""
    queue = alert_queue()
    seen: dict[str, float] = {}
    while True:
        payload: dict[str, Any] = await queue.get()
        key = f"{payload['logger']}|{payload['message'][:80]}"
        now = time.time()
        if now - seen.get(key, 0) < 300:  # one alert per 5 minutes per signature
            continue
        seen[key] = now
        try:
            await ctx.bot.send_message(
                ctx.settings.owner_id,
                crash(
                    payload["level"],
                    payload["logger"],
                    payload["message"],
                    payload.get("exc"),
                    payload["time"],
                ),
                disable_web_page_preview=True,
            )
        except Exception:
            log.debug("could not deliver owner alert", exc_info=True)
        await asyncio.sleep(0.5)


# ------------------------------------------------------------------ run modes
async def run_polling(settings: Settings, bot: Bot, dp: Dispatcher) -> None:
    log.info("starting in POLLING mode")
    await bot.delete_webhook(drop_pending_updates=True)
    await bot.set_my_commands(
        [
            ("start", "Welcome screen"),
            ("help", "How to use the bot"),
            ("settings", "Default format"),
            ("cancel", "Stop the running download"),
            ("about", "About this bot"),
            ("privacy", "Privacy note"),
            ("id", "Show my Telegram id"),
        ]
    )
    await dp.start_polling(bot, allowed_updates=dp.resolve_used_update_types())


async def run_webhook(settings: Settings, bot: Bot, dp: Dispatcher, ctx: AppContext) -> None:
    log.info("starting in WEBHOOK mode on %s:%s", settings.host, settings.port)
    app = build_web_app(settings, bot, dp, ctx)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, settings.host, settings.port)
    await site.start()

    if settings.set_webhook:
        await bot.set_webhook(
            url=settings.webhook_url,
            secret_token=settings.webhook_secret or None,
            allowed_updates=dp.resolve_used_update_types(),
            drop_pending_updates=True,
            max_connections=40,
        )
        log.info("webhook registered at %s", settings.webhook_url)
    else:
        # Hybrid mode: another component (e.g. a Telegram Serverless front door)
        # owns the webhook and forwards raw updates to us. We only serve.
        log.info("SET_WEBHOOK=false - serving %s without registering it", settings.webhook_path)

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        with contextlib.suppress(NotImplementedError, RuntimeError):
            loop.add_signal_handler(sig, stop.set)

    try:
        await stop.wait()
    finally:
        log.info("shutting down…")
        if settings.set_webhook:
            with contextlib.suppress(Exception):
                await bot.delete_webhook(drop_pending_updates=False)
        await runner.cleanup()


async def main() -> None:
    settings = get_settings()
    setup_logging(settings.log_level, owner_alerts=settings.owner_notify_errors)
    settings.work_dir.mkdir(parents=True, exist_ok=True)

    log.info("TypeTube Downloader v%s booting", __version__)
    for key, value in settings.describe().items():
        log.info("  %-18s %s", key, value)

    bot = build_bot(settings)
    ctx = AppContext(settings, bot)
    dp = build_dispatcher(ctx)

    alert_task = asyncio.create_task(owner_alert_worker(ctx), name="owner-alerts")
    try:
        if settings.mode == "polling":
            await run_polling(settings, bot, dp)
        else:
            await run_webhook(settings, bot, dp, ctx)
    finally:
        alert_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await alert_task
        await ctx.shutdown()
        await bot.session.close()
        log.info("goodbye")


def run() -> None:
    with contextlib.suppress(KeyboardInterrupt):
        asyncio.run(main())


if __name__ == "__main__":
    run()
