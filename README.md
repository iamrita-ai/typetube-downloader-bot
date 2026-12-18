<div align="center">

# 🎬 TypeTube Downloader Bot

**A professional, serverless-first Telegram media downloader.**
A three-engine chain — **TypeTube → typetube (Node) → yt-dlp** — with live **ETA progress cards**,
**2 GB uploads**, and **owner-only telemetry** that tells you which method actually worked.

[![CI](https://github.com/iamrita-ai/typetube-downloader-bot/actions/workflows/ci.yml/badge.svg)](https://github.com/iamrita-ai/typetube-downloader-bot/actions/workflows/ci.yml)
[![Deploy to Render](https://img.shields.io/badge/deploy-Render-46E3B7?logo=render&logoColor=white)](docs/DEPLOY_RENDER.md)
[![Termux](https://img.shields.io/badge/run-on%20Termux-000000?logo=android&logoColor=white)](docs/DEPLOY_TERMUX.md)
[![Python](https://img.shields.io/badge/python-3.10%2B-3776AB?logo=python&logoColor=white)](pyproject.toml)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/tests-86%20passing-brightgreen.svg)](tests)

</div>

---

## Why this bot

Most downloader bots spam you with six messages per download, hammer the Telegram API until it
rate-limits them, and die when one extractor breaks. This one is built the other way around:

| | |
|---|---|
| 🧠 **Triple engine** | [TypeTube (Python)](https://github.com/PlayeonX/TypeTube-Py) → [typetube (Node)](https://github.com/botstelegram7-cmyk/typetube) → **yt-dlp**. Every hop is transparent; the user never sees an error they can't act on, and `/engines` shows the owner which one is carrying the traffic. |
| ⏳ **One live ETA card** | A single message is edited in place with a circular gauge, progress bar, `done MB / total MB`, percentage, live speed and a countdown. Deliberately **throttled** (default 9 s) so the bot never gets flood-waited. |
| 🎞️ **Real animation** | Optional GIF spinner (`PROGRESS_MODE=animation`) that plays while the caption streams live numbers. |
| 📦 **2 GB per file** | Works with the public API (auto-splits above 50 MB) *and* with a self-hosted Bot API server for true 2000 MB uploads. |
| 🔒 **Silent backend** | Users only ever see friendly copy. Engine names, stack traces, quotas, logs and traffic stats go to the **owner's DM only**. |
| ☁️ **Serverless ready** | Webhook + `/healthz` design for Render (and any container host), plus a polling mode for Termux/VPS. |
| 🧩 **Engine telemetry** | Per-engine success/fail counters, streak tracking and instant owner alarms ("engine degraded", "all engines failed") — plus a boot probe so a broken engine never costs latency. |
| 🧪 **Tested** | 86 unit tests over the ETA renderer, split planner, fallback chain, Node bridge, engine telemetry, settings guards and callbacks. |

---

## 60-second quickstart

```bash
git clone https://github.com/iamrita-ai/typetube-downloader-bot.git
cd typetube-downloader-bot

python3 -m venv .venv && source .venv/bin/activate     # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt

cp .env.example .env
#   BOT_TOKEN  -> @BotFather
#   OWNER_ID   -> your id from @userinfobot
#   MODE=polling for the first run

npm install --omit=dev --prefix bridge/typetube_node   # optional: Node fallback engine
python -m app            # or: make dev
```

Open your bot in Telegram, press **Start**, paste a link, pick a format. That's it.

> `ffmpeg` is required for muxing, thumbnails and lossless splitting:
> `sudo apt install ffmpeg` · `brew install ffmpeg` · `pkg install ffmpeg` (Termux)
>
> **Node.js 18+** is only needed for the middle engine (`bridge/typetube_node`).
> Without it the bot runs TypeTube → yt-dlp and says so in `/engines`.

---

## ☁️ Deploy the Serverless bot (works from the repo root)

The Serverless bot is a small Node project in [`serverless-tgcloud/`](serverless-tgcloud).
Two entry points exist so the folder you are standing in never matters:

```bash
# from the repository root — the wrapper cds for you
./tgcloud.sh deploy            # = push + webhook sync + webhook

# or through npm (installs the subproject automatically on first run)
npm install                    # postinstall sets up serverless-tgcloud/
npm run push
npm run webhook:sync
npm run webhook
```

`npm run <script>` and `./tgcloud.sh <cmd>` always use the CLI installed in
`serverless-tgcloud/`. Typing a bare `npx tgcloud` at the root is the only way to
get it wrong: npm then resolves an **unrelated package that is also called
`tgcloud`**, which has no `push`/`status`/`webhook` commands.

Full walkthrough: [docs/DEPLOY_SERVERLESS_FROM_TERMUX.md](docs/DEPLOY_SERVERLESS_FROM_TERMUX.md).

---

## Deployment guides

Every guide is step-by-step, from a blank machine to a live bot. **No PC? Start with the
Termux → Serverless guide** — it deploys straight from an Android phone, and it is the only
service you need.

> 🧭 Confused about which Termux guide you need? *"Deploy **to** Telegram Serverless **with**
> Termux"* → `DEPLOY_SERVERLESS_FROM_TERMUX.md` (Termux is just the CLI). *"Run the bot **on**
> Termux"* → `DEPLOY_TERMUX.md` (the phone is the server). Full index:
> [docs/README.md](docs/README.md).

| Target | Use it when | Guide |
|---|---|---|
| ☁️ **Telegram Serverless only** (default, free) | You want one runtime, no VPS, files up to 28 MB | **[docs/DEPLOY_SERVERLESS_FROM_TERMUX.md](docs/DEPLOY_SERVERLESS_FROM_TERMUX.md)** |
| 🟢 **Render Web Service** | You need files up to 50 MB, ffmpeg remux or the yt-dlp fallback | **[docs/DEPLOY_RENDER.md](docs/DEPLOY_RENDER.md)** |
| 📱 **Termux (Android)** | You want the Python worker to *live* on your phone (long polling, no PC) | **[docs/DEPLOY_TERMUX.md](docs/DEPLOY_TERMUX.md)** |
| 🖥️ **VPS + systemd** | You want full control and true 2 GB uploads | **[docs/DEPLOY_VPS.md](docs/DEPLOY_VPS.md)** |
| ☁️ **Serverless: concepts and quotas** | You want to know exactly what the runtime allows | **[docs/DEPLOY_TELEGRAM_SERVERLESS.md](docs/DEPLOY_TELEGRAM_SERVERLESS.md)** |
| 🤔 **Why not both services?** | You were told to deploy a worker *and* a front door | **[docs/WHY_SERVERLESS_ONLY.md](docs/WHY_SERVERLESS_ONLY.md)** |

> ☁️ **Telegram Serverless runs the whole bot — alone.**
> The early Serverless releases could only pass `file_id`s around, so this repo used to ship a
> "front door + Python worker" hybrid. The current `tgcloud` SDK can stream bytes, upload through
> the Bot API, keep state in KV and run background tasks, so [`serverless-tgcloud/`](serverless-tgcloud)
> is now a **complete bot**: resolve, deliver, progress card, owner diagnostics — one runtime, one
> push, no VPS. The one hard limit is file size: **≤ 19 MB** goes out by URL, **19–28 MB** is
> streamed through the isolate, and **above 28 MB** needs a real machine (Render Web Service / VPS).
> Numbers and reasons: [docs/WHY_SERVERLESS_ONLY.md](docs/WHY_SERVERLESS_ONLY.md).

| Runtime | Max file | ffmpeg / yt-dlp | Extra service needed |
|---|---|---|---|
| ☁️ Telegram Serverless (default) | 28 MB | ❌ | none |
| 🟢 Render Web Service | 50 MB | ✅ | none |
| 🖥️ VPS + local Bot API server | 2000 MB | ✅ | none |

---

## The engine chain

```
1. TypeTube (Python SDK)   needs TYPETUBE_API_KEY   → fastest, HiFi audio
2. typetube (Node SDK)     key optional            → independent implementation
3. yt-dlp                  no key needed           → 1000+ sites, last line of defence
```

The chain advances on any *recoverable* failure (timeout, 403, expired stream, SDK bug) and
stops only on a policy refusal (file too large, clip too long, user pressed Cancel).

**About "no API key":** the upstream `typetube` README advertises keyless public access
(~60 resolves/min per IP), but `typetube@4.x` — the version published on npm — rejects
anonymous requests with *"API key or token is required"*, and `1.x` crashes on Node 20.
So this repo does the honest thing: at boot it **probes** engine #2, keeps it in the chain
when authentication works (it happily reuses `TYPETUBE_API_KEY`, or its own
`TYPETUBE_NODE_API_KEY`), and otherwise disables it with the reason visible in `/engines`.
Set `TYPETUBE_NODE_KEYLESS=true` to force attempts anyway. Engine #2 is still valuable: it
is a *completely different client stack*, so an SDK-level bug in one path doesn't take the
other down with it.

## The ETA card

```
📥 Downloading…
⠸ ◐ ████████░░░░░░░░ 49.5%
📦 24.60 MB of 49.69 MB
⚡ 3.05 MB/s   ⏳ ETA 00:08

🔗 https://youtu.be/dQw4w9WgXcQ
⟳ refreshing on a delay to keep the bot fast for everyone
```

* **Circular gauge** (`○ ◔ ◐ ◓ ◕ ●`) + **block bar** + **percentage** in one glance.
* **`done MB of total MB`** exactly as asked — never a bare percentage.
* **ETA countdown** derived from engine byte counters, with a fallback estimate when an engine
  only reports a percentage.
* **Upload stage** is estimated from a calibrated EMA of measured throughput (Telegram's HTTP
  client doesn't expose uploaded bytes), capped at 97 % until the API confirms the send.
* **Delay by design**: `PROGRESS_INTERVAL` (default **9 s**, hard minimum 3 s) plus automatic
  `TelegramRetryAfter` obedience. One card, one edit every few seconds, zero flood-waits.
  Details: [docs/PROGRESS_AND_ETA.md](docs/PROGRESS_AND_ETA.md).

---

## Owner-only backend reporting

Users see:

> 😕 **That one didn't work.** I couldn't fetch this link…

You see (DM, owner only):

```
❌ JOB FAILED
id 9f2c1ab4 · user 7712…
url https://youtu.be/…
error yt-dlp: HTTP Error 403: Forbidden

Attempts
• typetube: download failed: stream expired
• yt-dlp: HTTP Error 403: Forbidden
```

| Command | What it returns |
|---|---|
| `/owner` | Owner console with buttons (stats · jobs · logs · quota) |
| `/stats` | Uptime, active jobs, users, jobs ok/failed, GB delivered, engine health, disk, config |
| `/engines` | **Engine matrix**: ready/unavailable, ok/fail counters, success rate, streak, last error, and the live chain |
| `/jobs` | Live job table: id, user, kind, quality, stage, age |
| `/logs` | Last N log records from the in-memory ring buffer (no disk needed) |
| `/quota` | Remaining TypeTube API quota |
| `/broadcast <text>` | Message every user that ever started the bot |

Any non-owner who tries these gets `🔒 That command belongs to the bot owner.` — and every
`ERROR`-level log line is pushed to the owner's DM by a deduplicating background worker.

**Instant alarms** (all owner-only, all rate-limited so they never become noise):

| Alarm | Trigger |
|---|---|
| 🚨 `ENGINE DEGRADED` | one engine fails `ENGINE_ALERT_THRESHOLD` times in a row (default 3) |
| 🚨 `ALL ENGINES FAILED` | the whole chain died for a single job — sent *before* the user sees anything |
| 🔌 `ENGINE STATE` | the chain's availability changed since the last report (boot, recovery, death) |
| ❌ `JOB FAILED` | any job failure, with the per-engine attempt trail |

---

## Configuration

All settings are environment variables — full table in
[docs/CONFIGURATION.md](docs/CONFIGURATION.md).

| Variable | Default | Meaning |
|---|---|---|
| `BOT_TOKEN` | **required** | Bot token from @BotFather |
| `OWNER_ID` | **required** | Your numeric Telegram id — all backend info goes here |
| `MODE` | `webhook` | `webhook` (Render/VPS) or `polling` (Termux/local) |
| `PUBLIC_BASE_URL` | — | Public HTTPS URL, required in webhook mode |
| `WEBHOOK_SECRET` | auto | Verified against Telegram's `X-Telegram-Bot-Api-Secret-Token` |
| `TYPETUBE_API_KEY` | — | Free key from [@TypeTubeBot](https://t.me/TypeTubeBot); empty ⇒ Node/yt-dlp engines take over |
| `ENABLE_TYPETUBE_NODE` | `true` | Middle engine (Node bridge). Requires Node 18+ and `npm install` in `bridge/typetube_node` |
| `TYPETUBE_NODE_API_KEY` | — | Optional separate key for the Node engine (falls back to `TYPETUBE_API_KEY`) |
| `TYPETUBE_NODE_KEYLESS` | `false` | Force the Node engine even if the boot probe finds no working credentials |
| `ENGINE_ALERT_THRESHOLD` | `3` | Consecutive failures before an instant owner DM |
| `ENGINE_ALERT_COOLDOWN` | `900` | Seconds between repeat alerts for the same engine |
| `MAX_UPLOAD_MB` | `2000` | Ceiling; auto-lowered to 50 MB on the public API |
| `PROGRESS_INTERVAL` | `9` | Seconds between card edits (min 3) |
| `PROGRESS_MODE` | `text` | `text` or `animation` (GIF spinner + edited caption) |
| `MAX_CONCURRENT_DOWNLOADS` | `3` | Global worker slots |
| `DAILY_QUOTA_PER_USER` | `25` | Fair-use cap per user per day |
| `PER_USER_COOLDOWN_SECONDS` | `15` | Anti-spam gap between requests |
| `BOT_API_BASE_URL` | `https://api.telegram.org` | Point at your local Bot API server for 2 GB uploads |

---

## Architecture

```
Telegram ──webhook──► aiohttp  ──►  Dispatcher (aiogram 3)
                                     │
   /start /help /settings ───────────┤  handlers/common.py
   link → format menu ───────────────┤  handlers/download.py
   pick/cancel ──────────────────────┤  handlers/callbacks.py
   /owner /stats /engines /logs ─────┤  handlers/owner.py   (owner only)
                                     ▼
                             services/jobs.py  ── lifecycle
                                     │
                        ┌────────────┴─────────────┐
                        ▼                          ▼
              services/pipeline.py        services/uploader.py
         typetube ──► typetube-node ──► yt-dlp   split → send → report
              (observer: per-engine stats + instant alerts)
                        │                          │
                        └──── ui/progress.py ◄─────┘
                              throttled ETA card
```

Deeper dive: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Project layout

```
app/
  config.py              typed settings, secret-safe
  main.py                webhook aiohttp app + polling + owner alert worker
  core/                  types, app context, logging & telemetry bridge
  engines/               typetube_engine.py, typetube_node_engine.py, ytdlp_engine.py, base.py
  services/              pipeline (fallback), jobs (lifecycle), uploader, store
  ui/                    progress card, keyboards, user texts, owner texts
  utils/                 fmt (bars/ETA), files (split/probe), asyncbridge
assets/                  eta_download.gif, eta_upload.gif
bridge/typetube_node/    Node bridge (index.mjs) for the no-cli JavaScript SDK
docs/                    guide index + Render/Termux/Serverless/VPS + reference
scripts/                 generate_assets.py
serverless-tgcloud/      the whole bot, Telegram Serverless only (JS)
scripts/termux_serverless_deploy.sh   guided phone deploy (checks → push → webhook)
tests/                   86 unit tests
```

---

## Security & privacy

* Secrets live in `SecretStr` and never reach logs, `/stats` or error messages.
* Webhook calls are verified with a secret token; the bot refuses to boot in webhook mode without
  a public URL.
* Per-job workspaces under `WORK_DIR` are wiped in a `finally` block — success or failure.
* The store keeps an anonymous counter only: no links, no titles, no media.
* `.env`, `cookies.txt` and session files are git-ignored. See [SECURITY.md](SECURITY.md).

---

## Contributing

Bug reports, new engine adapters and doc fixes are welcome — read
[CONTRIBUTING.md](CONTRIBUTING.md) first. `make test && make lint` must stay green.

```bash
make install     # python dependencies
make bridge      # node dependencies for the middle engine
make test        # pytest
make lint        # ruff
make assets      # regenerate the spinner GIFs

# Deploying from an Android phone? One guided command:
bash scripts/termux_serverless_deploy.sh
```

## License & credits

[MIT](LICENSE) © 2026 iamrita-ai.

Built on the shoulders of [aiogram](https://github.com/aiogram/aiogram),
[yt-dlp](https://github.com/yt-dlp/yt-dlp),
[TypeTube-Py](https://github.com/PlayeonX/TypeTube-Py) and
[typetube (Node)](https://github.com/botstelegram7-cmyk/typetube). TypeTube is a third-party service — grab
a free key from [@TypeTubeBot](https://t.me/TypeTubeBot). Download only content you have the right
to download.
