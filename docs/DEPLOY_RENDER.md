# 🟢 Deploy on Render — step by step

Render is the recommended host: free HTTPS, automatic deploys on every push,
a real health check, and no server to maintain. Total time: ~10 minutes.

---

## 0 · Before you start

Collect these four values. You will paste them into Render.

| Value | Where to get it |
|---|---|
| `BOT_TOKEN` | Telegram → **@BotFather** → `/newbot` (or `/mybots` → API Token) |
| `OWNER_ID` | Telegram → **@userinfobot** → send `/start` → copy your numeric id |
| `TYPETUBE_API_KEY` *(optional)* | Telegram → **@TypeTubeBot** → request a free API key. Skip it and yt-dlp handles everything |
| `WEBHOOK_SECRET` | Any random string. Generate one: `openssl rand -hex 32` |

Also needed: a GitHub account with this repository in it (fork it, or push your own copy).

---

## 1 · Get the code onto your GitHub

```bash
git clone https://github.com/iamrita-ai/typetube-downloader-bot.git
cd typetube-downloader-bot
git remote set-url origin https://github.com/<your-username>/typetube-downloader-bot.git
git push -u origin main
```

---

## 2 · Create the service

Two ways to create the **same** service. Option A works on every account, so it
is listed first; Option B only if your dashboard shows **Blueprints**.

> This repo does **not** need a background worker or a worker service type — a
> plain **Web Service** that runs the Dockerfile is enough.

### Option A — Manual web service (works everywhere, recommended)

1. Dashboard → **New +** → **Web Service** → pick the repo.
2. Settings:

   | Field | Value |
   |---|---|
   | Name | `typetube-downloader-bot` |
   | Language / Runtime | **Docker** |
   | Region | Singapore (closest to the TypeTube cluster) |
   | Instance type | Free (sleeps when idle) or Starter (always on) |
   | Health Check Path | `/healthz` |
   | Auto-Deploy | Yes |

3. **Create Web Service**, then open **Environment** and add:

```
BOT_TOKEN            = 123456789:AA...
OWNER_ID             = 123456789
MODE                 = webhook
PUBLIC_BASE_URL      = https://<your-service>.onrender.com
WEBHOOK_SECRET       = <random hex>
TYPETUBE_API_KEY     = <your key, or leave empty>
ENABLE_TYPETUBE_NODE = true          # middle engine (Node is in the image)
ENGINE_ALERT_THRESHOLD = 3           # instant DM after 3 consecutive engine failures
PROGRESS_MODE        = animation
PROGRESS_INTERVAL    = 9
MAX_UPLOAD_MB        = 2000
WORK_DIR             = /tmp/typetube-work
LOG_LEVEL            = INFO
```

### Option B — Blueprint (only if your account has it)

> Render Blueprints are not available on every account, and a Blueprint cannot
> create a *background worker* plan on the free tier. If the dashboard has no
> **Blueprints** entry, use Option A above — it is the same service, created by hand.

1. Open <https://dashboard.render.com/blueprints>.
2. **New Blueprint Instance** → connect GitHub → pick the repo.
3. Render reads `render.yaml` and shows a service named
   `typetube-downloader-bot`.
4. It asks for each secret marked `sync: false`. Paste `BOT_TOKEN`, `OWNER_ID`,
   `PUBLIC_BASE_URL` (see step 4) and `TYPETUBE_API_KEY`.
5. **Apply**. The first build takes ~3–5 minutes (installs ffmpeg + Python deps).

---

## 3 · Know your URL before the bot boots

The bot **refuses to start** in webhook mode without `PUBLIC_BASE_URL` (a webhook
with no public address is a silent-failure machine). So:

* Render assigns the URL at creation time: `https://<service-name>.onrender.com`.
* Paste that exact value into `PUBLIC_BASE_URL` — **with `https://` and no trailing slash**.
* If you already deployed, just add the variable and press **Manual Deploy → Deploy latest commit**.

> 💡 Blueprint users: put your URL in *after* the first apply, then redeploy. `render.yaml` cannot
> concatenate `https://` onto the auto-generated hostname, which is why this one stays manual.

---

## 4 · Verify the deploy

Open your service → **Logs**. You should see:

```
TypeTube Downloader v1.1.0 booting
  mode               webhook
  public_base_url    https://typetube-downloader-bot.onrender.com
  typetube           configured
  typetube_node      key
  ytdlp_fallback     True
webhook registered at https://typetube-downloader-bot.onrender.com/webhook
engine chain: typetube -> typetube-node -> yt-dlp | available: typetube=up, typetube-node=up, yt-dlp=up
```

Then check the three endpoints:

```bash
curl -s https://<your-service>.onrender.com/healthz
# {"status":"ok","version":"1.1.0","mode":"webhook","uptime_seconds":42,
#  "active_jobs":0,"engines":{"typetube":true,"typetube-node":true,"yt-dlp":true}}

curl -s "https://api.telegram.org/bot<BOT_TOKEN>/getWebhookInfo"
# "url":"https://<your-service>.onrender.com/webhook"   "last_error_message" must be absent
```

Finally open the bot in Telegram → **Start** → paste a link → pick a format. A live ETA card
appears, then the file.

Then — as the owner — send **`/engines`** to confirm which download methods are live:

```
🧩 ENGINE MATRIX

🟢 typetube · ready
   ok 3 · fail 0 · success 100% · streak −0
   key configured · transport rpc

🟢 typetube-node · ready
   ok 1 · fail 0 · success 100%
   boot probe ok · keyed

🟢 yt-dlp · ready
   ok 0 · fail 0 · success — · no traffic yet
   ready · yt-dlp 2026.12.12

Chain · typetube → typetube-node → yt-dlp
```

If `typetube-node` shows 🔴 *auth rejected at boot*, that is expected without a key: the
middle engine self-disables instead of adding latency to every job. See
[CONFIGURATION.md](CONFIGURATION.md) (`TYPETUBE_NODE_API_KEY`, `TYPETUBE_NODE_KEYLESS`).
Users are unaffected — the chain continues to yt-dlp.

---

## 5 · Free-tier truths (read this once)

| Topic | Reality on Render Free | What to do |
|---|---|---|
| Idle sleep | Spins down after ~15 min idle; first request takes 30–60 s | Send the bot a message, wait, retry. Or add a 10-minute cron ping to `/healthz`, or move to Starter |
| Disk | Ephemeral and small | Never enable 2000 MB here; keep `MAX_UPLOAD_MB=2000` but the uploader auto-caps to **50 MB** because it talks to `api.telegram.org` |
| RAM | 512 MB | Keep `MAX_CONCURRENT_DOWNLOADS` at 2–3 |
| CPU | Shared | Download speed is CPU-light; ffmpeg muxing is the only spike |
| Logs | Rotated | `/logs` (owner) reads the in-memory buffer, so nothing is lost mid-run |

**True 2 GB uploads** need a self-hosted Bot API server plus multi-GB disk — use a VPS:
[docs/DEPLOY_VPS.md](DEPLOY_VPS.md).

---

## 6 · Updating

Push to `main` → Render rebuilds automatically (`autoDeployTrigger: commit`).
Rollback: **Deploys** tab → pick a previous build → **Redeploy**.

---

## 7 · Common errors and their fixes

| Log line | Cause | Fix |
|---|---|---|
| `PUBLIC_BASE_URL is required when MODE=webhook` | Variable missing | Add it, redeploy |
| `getWebhookInfo` shows `last_error_message: 401 Unauthorized` | `WEBHOOK_SECRET` mismatch | Redeploy so the bot re-registers, or clear the secret in both places |
| `Conflict: terminated by other getUpdates request` | Something else polls this token | Run only one instance; delete stray deployments |
| `TelegramRetryAfter ... flood wait` | Too many edits | Raise `PROGRESS_INTERVAL` to 12–15 |
| `upload rejected: Request Entity Too Large` | File > 50 MB on the public API | Bot auto-splits — check `MAX_UPLOAD_MB`; if you lowered it, raise it back |
| Build fails on `ffmpeg` | You switched to a native Python runtime | Stay on **Docker** with the provided `Dockerfile` |
| File never arrives, `/healthz` is fine | Engine failure | As owner run `/stats` and `/logs`, or read the automatic failure DM |

More: [TROUBLESHOOTING.md](TROUBLESHOOTING.md).
