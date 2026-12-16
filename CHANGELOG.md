# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] — 2026-12-16

### Added
- Dual-engine pipeline: TypeTube SDK first, transparent **yt-dlp** fallback with a
  per-attempt audit trail.
- Live **ETA card**: circular gauge, block bar, percentage, `done MB of total MB`,
  speed and countdown — one message, edited in place.
- Anti-flood delay (`PROGRESS_INTERVAL`, default 9 s, clamped 3–120 s) plus automatic
  `TelegramRetryAfter` obedience.
- Animated ETA mode: bundled blue/green spinner GIFs with a live-edited caption.
- Uploads up to **2 GB** with a self-hosted Bot API server; automatic `ffmpeg -c copy`
  splitting down to the public 50 MB ceiling.
- Owner-only console (`/owner`, `/stats`, `/jobs`, `/logs`, `/quota`, `/broadcast`) and
  automatic crash/job DMs. Users never see backend detail.
- Per-user cooldown, daily quota, single-job lock and a global concurrency semaphore.
- Webhook mode with `WEBHOOK_SECRET` verification, `/healthz` probe and a landing page;
  polling mode for Termux/local.
- `SET_WEBHOOK=false` worker mode for the Telegram Serverless front door.
- Deep links: `t.me/<bot>?start=<url>` jumps straight to the format menu.
- Documentation: Render, Termux, VPS + systemd, Telegram Serverless, configuration,
  architecture, progress internals and troubleshooting.
- 59 unit tests, ruff config, CI workflow, Dockerfile, `render.yaml`, `docker-compose.yml`.

[1.0.0]: https://github.com/iamrita-ai/typetube-downloader-bot/releases/tag/v1.0.0
