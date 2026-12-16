# 🔧 Troubleshooting

Start here: as the owner, run **`/stats`** and **`/logs`** — the bot keeps the last 400
log records in memory and your DM receives every `ERROR` automatically.

---

## The bot doesn't reply at all

| Check | Command | Expected |
|---|---|---|
| Process alive | `systemctl status typetube-bot` / Render logs | `starting in WEBHOOK mode` |
| Health | `curl -s https://your-host/healthz` | `{"status":"ok",...}` |
| Webhook | `curl -s "https://api.telegram.org/bot<TOKEN>/getWebhookInfo"` | your URL, no `last_error_message` |
| Token | `curl -s "https://api.telegram.org/bot<TOKEN>/getMe"` | `"ok":true` |

Most common causes:

1. **Two consumers on one token** — polling somewhere plus a webhook, or two
   deployments. Telegram allows one. `delete_webhook` or stop the extra instance.
2. **Free Render instance asleep** — send a message, wait ~45 s, send again.
3. **`PUBLIC_BASE_URL` wrong** — must be `https://`, exact host, no trailing slash.
4. **`WEBHOOK_SECRET` mismatch** — Telegram gets `401` from your endpoint; redeploy so
   the bot re-registers.

---

## Downloads fail, users see the generic error

That is by design: users never see backend detail. *You* get a DM:

```
❌ JOB FAILED
id ... · user ...
error yt-dlp: HTTP Error 403: Forbidden

Attempts
• typetube: download failed: stream expired
• yt-dlp: HTTP Error 403: Forbidden
```

| Attempt trace | Meaning | Fix |
|---|---|---|
| `typetube: resolve failed: ...` | No key, expired key, or platform unsupported | Verify `TYPETUBE_API_KEY`, or let yt-dlp handle it |
| `typetube: ... region` | TypeTube cluster is Singapore-only; some VEVO tracks are region-locked | Expected — the fallback usually fixes it |
| `yt-dlp: HTTP Error 403` | YouTube bot check / age gate | Add `YTDLP_COOKIES_FILE=cookies.txt` (export from a browser), or `YTDLP_PROXY` |
| `yt-dlp: Sign in to confirm you're not a bot` | Same as above | Cookies file is the reliable answer |
| `Unsupported URL` | Site not covered | Not a bug — check the supported list |
| `file too large` | Over `MAX_UPLOAD_MB` or the API ceiling | User should pick a lower quality |
| `no download engine is available` | every engine is unconfigured/unavailable | run `/engines` — it names the missing piece |
| `typetube-node: unavailable: node not found` | Node.js is not installed | `pkg install nodejs` / `apt install nodejs npm` |
| `typetube-node: npm deps missing` | bridge deps not installed | `npm install --omit=dev --prefix bridge/typetube_node` |
| `typetube-node: auth rejected at boot` | `typetube@4` needs a key | set `TYPETUBE_NODE_API_KEY` (or `TYPETUBE_API_KEY`), or force it with `TYPETUBE_NODE_KEYLESS=true` |

---

## Which engine is actually working?

As the owner run **`/engines`** (or press 🧩 **Engines** in `/owner`):

```
🧩 ENGINE MATRIX

🟢 typetube · ready
   ok 42 · fail 3 · success 93% · streak −2
   key accepted · HiFi audio available
   last error: resolve failed: 429

🟠 typetube-node · ready
   ok 0 · fail 3 · success 0% · streak −3
   auth rejected at boot (API key or token is required) - set TYPETUBE_NODE_API_KEY
   last error: auth rejected

🔴 yt-dlp · unavailable
   import failed

Chain · typetube → typetube-node
```

Interpretation:

| Symptom | Meaning |
|---|---|
| One engine 🟢, others idle | Normal — the first healthy engine wins, the rest never run |
| 🟡 / 🟠 icon | That engine failed recently; a fallback is covering users |
| All 🟠/🔴 and jobs failing | You get a 🚨 `ALL ENGINES FAILED` DM per job — fix the top failure first |
| `streak` climbing | The alarm threshold (`ENGINE_ALERT_THRESHOLD`) will DM you at 3 by default |

You do **not** need to watch this proactively: the bot DMs you on `ENGINE DEGRADED`,
`ALL ENGINES FAILED` and `ENGINE STATE` changes automatically.

## Files above 50 MB aren't delivered whole

Expected with `BOT_API_BASE_URL=https://api.telegram.org` — that is the public limit.
The uploader auto-caps the ceiling and **splits** the file into playable parts
(`ffmpeg -c copy`), sending `Part 1 of N` with a caption on each.

For a single 2 GB upload you need a self-hosted Bot API server:
[docs/DEPLOY_VPS.md §6](DEPLOY_VPS.md#6-true-2-gb-uploads-the-reason-to-use-a-vps).

Verify what the process thinks its ceiling is:

```bash
curl -s https://your-host/healthz            # engines
# or as owner:
/stats                                        # max_upload_mb
```

---

## `TelegramRetryAfter` / flood wait

You edited too often, or sent too many messages. Fixes:

* `PROGRESS_INTERVAL=15`
* `PROGRESS_MODE=text`
* Lower `DAILY_QUOTA_PER_USER`
* Never lower `PROGRESS_INTERVAL` below 3 — the config clamps it anyway

---

## ffmpeg problems

```bash
ffmpeg -version     # must exist
```

* Missing ffmpeg ⇒ no muxing, no thumbnails, no media splitting (raw byte split is used).
* `FFMPEG_PATH` can be an absolute path.
* On Render stay on **Docker** — the image installs ffmpeg for you.

---

## Out of disk

```bash
du -sh /srv/typetube      # or $WORK_DIR
find $WORK_DIR -maxdepth 1 -type d -mmin +180 -exec rm -rf {} +
```

Workspaces are deleted in `finally`, so leftovers mean the process was SIGKILLed
mid-job (OOM, or a platform restart). A cron cleanup in the VPS guide prevents creep.

---

## Node engine specifics

```bash
node --version                     # must be >= 18
ls bridge/typetube_node/node_modules/typetube   # must exist
node bridge/typetube_node/index.mjs '{"probe":true}'   # manual probe
```

Expected without a key: `{"type":"probe","ping":true,"auth":false,"reason":"..."}` — the
cluster is reachable but `typetube@4` rejects anonymous requests. That is why the bot
disables the engine instead of paying a failed round trip on every job.

* `{"type":"error","message":"url is required"}` when you forget to pass a payload.
* Missing `node_modules` → the engine self-disables with a clear reason in `/engines`.
* Docker/Render needs nothing: the image installs Node and the bridge deps.

## Termux specifics

| Symptom | Fix |
|---|---|
| Bot dies when the screen locks | `termux-wake-lock`; set battery to *Unrestricted* |
| `pip install` compiles forever | `pkg install build-essential` then retry |
| `WORK_DIR=/tmp` fills up | Use `$HOME/typetube-work` |
| Bot stops after a reboot | Install Termux:Boot and the script in the Termux guide |
| Download very slow | Phone uplink; that's physics, not the bot |

---

## Serverless specifics

| Symptom | Fix |
|---|---|
| `409 Conflict` | The front door and worker both own the webhook → `SET_WEBHOOK=false` on the worker |
| Serverless answers but downloads never start | Use the deep-link handoff (`t.me/<bot>?start=<url>`), see the Serverless guide |
| `push` refuses | Another machine deployed first → `npx tgcloud pull` |

---

## Still stuck?

Open an issue with: platform (Render/VPS/Termux), the `/logs` output around the failure,
and the owner `JOB FAILED` DM (redact tokens and links). Never paste your `BOT_TOKEN`.
