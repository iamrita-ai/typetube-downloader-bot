# ⚙️ Configuration reference

Every setting is an environment variable (or a line in `.env`). Settings are
validated at boot: invalid values fail loudly instead of silently degrading.

```bash
cp .env.example .env
```

---

## Telegram

| Variable | Default | Notes |
|---|---|---|
| `BOT_TOKEN` | **required** | From @BotFather. Wrapped in `SecretStr`, never logged |
| `OWNER_ID` | **required** | Numeric id (from @userinfobot). Receives all backend reporting |
| `BOT_API_BASE_URL` | `https://api.telegram.org` | Set to `http://127.0.0.1:8081` to use a local Bot API server (unlocks 2 GB) |
| `ALLOWED_USERS` | *(empty)* | Comma-separated ids. Empty = public bot. The owner is always allowed |

## Runtime

| Variable | Default | Notes |
|---|---|---|
| `MODE` | `webhook` | `webhook` for Render/VPS; `polling` for Termux/local |
| `PUBLIC_BASE_URL` | — | **Required** in webhook mode. `https://`, no trailing slash |
| `WEBHOOK_PATH` | `/webhook` | Path Telegram posts to |
| `WEBHOOK_SECRET` | auto-generated | Verified via `X-Telegram-Bot-Api-Secret-Token` |
| `SET_WEBHOOK` | `true` | `false` = serve the endpoint but let another component own the webhook (Serverless front door) |
| `HOST` / `PORT` | `0.0.0.0` / `8080` | Render injects `PORT` automatically |
| `HEALTH_PATH` | `/healthz` | Point the platform health check here (`/health` also works) |
| `LOG_LEVEL` | `INFO` | `DEBUG` adds per-edit progress diagnostics |

## Engines

| Variable | Default | Notes |
|---|---|---|
| `TYPETUBE_API_KEY` | *(empty)* | Free key from [@TypeTubeBot](https://t.me/TypeTubeBot). Empty ⇒ yt-dlp only, still fully functional |
| `TYPETUBE_TRANSPORT` | `rpc` | `rpc` (lowest latency) or `rest` (HTTPS, firewall-friendly) |
| `ENABLE_YTDLP_FALLBACK` | `true` | Keep `true`: it is the safety net |
| `YTDLP_COOKIES_FILE` | *(empty)* | Netscape `cookies.txt` for age/region-locked YouTube |
| `YTDLP_PROXY` | *(empty)* | e.g. `http://user:pass@host:port` |
| `FFMPEG_PATH` / `FFPROBE_PATH` | `ffmpeg` / `ffprobe` | Absolute paths also accepted |

## Limits & fairness

| Variable | Default | Notes |
|---|---|---|
| `MAX_UPLOAD_MB` | `2000` | Capped at 2000; auto-lowered to **50** when talking to the public API |
| `MAX_DURATION_SECONDS` | `7200` | Refuse longer media *before* downloading |
| `MAX_CONCURRENT_DOWNLOADS` | `3` | Global semaphore. 1–2 on a phone, 3–5 on a VPS |
| `PER_USER_COOLDOWN_SECONDS` | `15` | Gap between two requests from one user |
| `DAILY_QUOTA_PER_USER` | `25` | `0` = unlimited |

## Progress / ETA

| Variable | Default | Notes |
|---|---|---|
| `PROGRESS_INTERVAL` | `9` | Seconds between card edits. Clamped to **3–120**. This is the anti-flood delay |
| `PROGRESS_MODE` | `text` | `text` = edited message; `animation` = bundled GIF + edited caption |
| `UPLOAD_SPEED_MBPS` | `1.5` | Starting estimate for the upload ETA; self-calibrates after the first part |

## Storage

| Variable | Default | Notes |
|---|---|---|
| `WORK_DIR` | `/tmp/typetube-work` | Per-job workspaces + `store.json`. Must be writable. On Termux use `$HOME/typetube-work` |

## Owner reporting

| Variable | Default | Notes |
|---|---|---|
| `OWNER_NOTIFY_ERRORS` | `true` | Job started / done / failed DMs + crash alerts to `OWNER_ID` |

---

## Recipes

**Free Render instance, public bot, gentle limits**

```ini
MODE=webhook
PROGRESS_MODE=animation
PROGRESS_INTERVAL=12
MAX_CONCURRENT_DOWNLOADS=2
DAILY_QUOTA_PER_USER=10
```

**Private bot for a handful of people**

```ini
ALLOWED_USERS=11111111,22222222,33333333
DAILY_QUOTA_PER_USER=0
PER_USER_COOLDOWN_SECONDS=3
```

**Phone (Termux)**

```ini
MODE=polling
WORK_DIR=$HOME/typetube-work
MAX_UPLOAD_MB=50
MAX_CONCURRENT_DOWNLOADS=1
PROGRESS_INTERVAL=10
UPLOAD_SPEED_MBPS=0.4
```

**VPS with local Bot API server**

```ini
MODE=webhook
BOT_API_BASE_URL=http://127.0.0.1:8081
MAX_UPLOAD_MB=2000
MAX_CONCURRENT_DOWNLOADS=4
WORK_DIR=/srv/typetube
```

---

## Validated at boot

The process refuses to start when:

* `BOT_TOKEN` or `OWNER_ID` is missing/invalid,
* `MODE=webhook` without `PUBLIC_BASE_URL`,
* `PROGRESS_INTERVAL` is outside 3–120 (it is clamped, not rejected),
* `MAX_UPLOAD_MB` is outside 1–2000.

`/stats` prints the effective, secret-free configuration so you can confirm what
the running process actually uses.
