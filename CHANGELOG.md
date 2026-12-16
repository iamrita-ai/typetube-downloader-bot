# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased] — docs

### Added
- **`docs/DEPLOY_SERVERLESS_FROM_TERMUX.md`** — the phone-only path: deploy the bot to
  **Telegram Serverless** *from* Termux (Termux = CLI workstation, Telegram = runtime),
  including publishing the Python worker from the phone's browser, `tgcloud login/push/
  webhook sync`, verification, updating, rollback and a Termux-specific troubleshooting table.
- **`scripts/termux_serverless_deploy.sh`** — guided deploy: checks Node ≥ 18, installs the
  project-local CLI, refuses to run with placeholder config, verifies credentials, dry-runs a
  handler, then pushes and syncs the webhook. Supports `--check` for validation only.
- **`docs/README.md`** — a documentation index with a decision tree so "Termux" is never
  ambiguous again.

### Changed
- `docs/DEPLOY_TERMUX.md` is now explicitly *"run the Python worker on the phone"* with a
  banner pointing to the Serverless-from-Termux guide (and the one-consumer-per-token warning).
- `docs/DEPLOY_TELEGRAM_SERVERLESS.md` uses the real CLI flow (`npm install`, `tgcloud login`,
  `tgcloud run` before `push`, `tgcloud webhook sync`) and links the Termux variant.
- `serverless-tgcloud/README.md` gained the Termux quick path and the script reference.
- README deployment table now separates "Serverless deployed from Termux" from "worker on
  Termux".

## [1.1.0] — 2026-12-16

### Added
- **Third engine stage.** The chain is now `TypeTube (Python SDK) → typetube (Node
  SDK) → yt-dlp`. The middle stage is a new bridge (`bridge/typetube_node/`) that runs the
  JavaScript [`typetube`](https://github.com/botstelegram7-cmyk/typetube) SDK as a child
  process and streams NDJSON progress back, so the ETA card shows real
  `downloadedBytes`/`totalBytes` no matter which engine did the work.
- **Boot probe for the Node engine.** The upstream project advertises keyless public
  access, but `typetube@4.x` rejects anonymous requests ("API key or token is
  required"). The bot therefore probes once at startup, reuses `TYPETUBE_API_KEY` (or
  `TYPETUBE_NODE_API_KEY`), and disables the engine with a visible reason instead of
  burning a round trip on every job. `TYPETUBE_NODE_KEYLESS=true` forces attempts.
- **Owner-only engine telemetry.** Per-engine ok/fail counters, success rate,
  consecutive-failure streak and last error, persisted in the store and rendered by the
  new **`/engines`** command and the 🧩 Engines button in `/owner`.
- **Instant failure alarms** for the owner: 🚨 `ENGINE DEGRADED` after
  `ENGINE_ALERT_THRESHOLD` consecutive failures (cooldown-protected), 🚨
  `ALL ENGINES FAILED` when a job dies on every engine, and 🔌 `ENGINE STATE` when the
  chain's availability changes.
- `BaseEngine.detail` so any engine can explain *why* it is unavailable.
- Docker image now installs Node.js 18 + bridge dependencies; CI gained a `bridge` job
  that runs `npm ci`, a syntax check and a live probe.
- 27 new tests (86 total) covering the bridge contract, probe verdicts, failure
  translation, engine statistics and alert escalation.

### Changed
- `Pipeline` accepts an `observer` and reports every attempt; `DownloadError` carries
  `all_failed` so the owner report can escalate to a critical banner.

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

[1.1.0]: https://github.com/iamrita-ai/typetube-downloader-bot/releases/tag/v1.1.0
[1.0.0]: https://github.com/iamrita-ai/typetube-downloader-bot/releases/tag/v1.0.0
