# ☁️ Telegram Serverless (`tgcloud`) + this bot

Docs: <https://core.telegram.org/bots/serverless> ·
AI guide: <https://core.telegram.org/bots/serverless#building-with-ai>

This page tells you **exactly** what Telegram Serverless can and cannot do for a
media downloader, and gives you a hybrid setup that actually works.

> 📱 **Deploying from your phone?** Every command here has a Termux equivalent, with
> Android-specific checks, clipboard tips, `termux-wake-lock`, tmux and a one-command
> script → **[DEPLOY_SERVERLESS_FROM_TERMUX.md](DEPLOY_SERVERLESS_FROM_TERMUX.md)**
> (that guide also covers publishing the Python worker from the phone's browser).

---

## 1 · What Telegram Serverless is

A new Telegram feature: you upload plain **JavaScript** modules, and Telegram runs
them in isolated **V8 isolates** right next to the Bot API. You get:

* every Bot API method, with no token in your code,
* a built-in **SQLite** database (Drizzle-style query builder),
* outbound HTTP via `fetch`,
* a CLI — `npx tgcloud push` / `migrate` / `run` / `status`,
* no webhook URL to set, no server, no containers.

To switch it on: **@BotFather → your bot → Serverless → enable**, then grab the
**CLI Access token** from the same menu (it looks like `app<id>:<secret>` and is a
*different* token from your bot API token).

---

## 2 · What it cannot do (verified against the docs)

| Constraint | Consequence for this bot |
|---|---|
| **JavaScript only** — V8 isolates, no Python | The Python worker in `app/` cannot run there at all |
| **No filesystem** | Can't write a 700 MB video, can't run ffmpeg |
| **No npm packages / no native binaries** | No `yt-dlp`, no `ffmpeg`, no shell |
| **File upload from a handler not available yet** | Can't deliver a downloaded file |
| **HTTP responses capped (~32 MB)** | Can't stream media through either |
| **No foreign keys in SQLite** | Irrelevant here, just noting it |

**Verdict:** a Python + ffmpeg + yt-dlp downloader **cannot** be hosted on Telegram
Serverless today. Downloading is I/O- and binary-heavy; Serverless is built for
event handling. Anything that claims otherwise is not telling you the whole story.

---

## 3 · The pattern that does work: hybrid front door

```
            ┌─────────────── Telegram ───────────────┐
            │                                        │
            ▼                                        │
  tgcloud (JavaScript, Telegram-hosted)              │
   • /start, /help, /id, inline menu                 │
   • deep-link handoff: t.me/<bot>?start=<url>       │
            │                                        │
            │  fetch(update) + secret header         │
            ▼                                        │
  Python worker on Render / VPS  ────────────────────┘
   • resolve → download → split → upload → ETA card
```

Two supported variants:

### 3a · Deep-link handoff (recommended, fully reliable)

1. The Serverless module answers `/start`, `/help`, `/id` and builds buttons that
   open `https://t.me/<your_bot>?start=<urlencoded-media-url>`.
2. Tapping the button drops the user straight into **this** bot's format menu —
   the `python -m app` worker handles `/start <url>` as a deep link (implemented in
   `app/handlers/common.py`).
3. Download, split, upload and the ETA card all happen on the worker.

No proxy, no timeouts, no duplicated webhook.

### 3b · Update forwarding (works, with caveats)

The Serverless handler `POST`s the raw Update to the worker's webhook and returns
`200` immediately. Requires `SET_WEBHOOK=false` on the worker so it **serves** the
endpoint without stealing it from Telegram.

Caveats: the worker must answer within the isolate's execution budget — fine for
menus and job starts, risky for anything that awaits the Bot API for seconds. Use
3a when in doubt.

---

## 4 · Step-by-step: deploy the front door

### Step 1 — the worker first

Deploy this repository to Render ([guide](DEPLOY_RENDER.md)) and note the URL:

```
https://typetube-downloader-bot.onrender.com
```

Then add two variables in Render:

```
SET_WEBHOOK   = false        # the front door owns the webhook
WEBHOOK_SECRET= <same secret you paste into the front door>
```

Redeploy. `/healthz` must still answer — that proves the endpoint is served.

### Step 2 — switch Serverless on

@BotFather → your bot → **Serverless** → **Enable** → **CLI Access** → copy the
`app<id>:<secret>` token.

### Step 3 — log the CLI in

```bash
cd serverless-tgcloud
npm install                      # installs @tgcloud/cli locally (declared in package.json)
npx tgcloud login                # paste app<id>:<secret> from BotFather
# non-interactive / CI alternative:
# export TGCLOUD_TOKEN="app<id>:<secret>"

npx tgcloud status
```

The CLI needs **Node 18+**. The token lives in `serverless-tgcloud/.tgcloud/` (git-ignored);
it is a *separate* token from the bot API token.

### Step 4 — point the module at your worker

Edit `serverless-tgcloud/tgcloud/lib/config.js`:

```js
export const WORKER_URL = "https://typetube-downloader-bot.onrender.com/webhook";
export const WEBHOOK_SECRET = "<same secret as the worker>";
export const BOT_USERNAME = "your_bot_username";   // without @
```

### Step 5 — deploy

```bash
npx tgcloud run handlers/message '{ "chat": { "id": 1 }, "from": { "id": 1 }, "text": "/start" }'
npx tgcloud push        # uploads tgcloud/handlers/*.js and lib/*.js
npx tgcloud webhook sync  # point the webhook at the cloud + refresh allowed_updates
npx tgcloud webhook     # must report "in sync with your deployed handlers"
```

Run `run` **before** `push`: it executes your local modules on the platform and prints the
console output, so you catch mistakes without deploying.

`tgcloud run` prints the handler's console output **and** the response — do this
before pushing if you want to be sure.

### Step 6 — verify the handoff

1. In Telegram, message the bot `/start` → the Serverless handler replies.
2. Tap a demo button → you land in the worker's format menu.
3. Pick a quality → the ETA card appears (that card is generated by the worker,
   because only it can actually download).

---

## 5 · When Telegram Serverless is genuinely the right choice

| Use case | Serverless? |
|---|---|
| A Mini App catalogue / search UI in front of the downloader | ✅ perfect |
| `/start`, `/help`, `/id`, admin buttons | ✅ perfect |
| A queue/DB of "who asked for what" (SQLite built in) | ✅ good |
| Downloading a 700 MB video | ❌ impossible |
| Uploading the resulting file | ❌ impossible |
| Running ffmpeg / yt-dlp | ❌ impossible |

Use Serverless as the **face**, Python as the **hands**. That is the honest split,
and it is what this repository ships.

---

## 6 · Budgets and gotchas

* `npx tgcloud push` deploys **only** `.js` files under `tgcloud/` — Markdown, `.env`
  and `.tgcloud/` stay local. Keep the CLI token in `.tgcloud/` (git-ignored) or
  `TGCLOUD_TOKEN`.
* Deploying never migrates the database: `push` then `migrate`.
* Two people pushing to the same bot → `push` stops and asks for `pull` first.
* Never run polling (`MODE=polling`) and Serverless on the same token — one
  consumer only.
* If Telegram reports `409 Conflict` in the worker logs, the front door and worker
  are both trying to own the webhook: set `SET_WEBHOOK=false` on the worker.

More: [DEPLOY_SERVERLESS_FROM_TERMUX.md](DEPLOY_SERVERLESS_FROM_TERMUX.md) ·
[ARCHITECTURE.md](ARCHITECTURE.md) · [TROUBLESHOOTING.md](TROUBLESHOOTING.md)
