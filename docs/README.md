# 📚 Documentation

Pick the path that matches what you have and what you want to end up with.

```
Do you only have an Android phone?
├─ and you want Telegram to HOST the whole bot (Termux = CLI)  DEPLOY_SERVERLESS_FROM_TERMUX.md
├─ and you want the Python worker to LIVE on the phone ........ DEPLOY_TERMUX.md
└─ and you want a free public HTTPS worker .................... DEPLOY_RENDER.md (from the browser)

Do you have a PC / VPS?
├─ one runtime, no server, files up to 28 MB ................. DEPLOY_SERVERLESS_FROM_TERMUX.md
├─ files up to 50 MB, ffmpeg, yt-dlp ......................... DEPLOY_RENDER.md
├─ full control + true 2 GB uploads .......................... DEPLOY_VPS.md
└─ "why was I told to deploy two services?" .................. WHY_SERVERLESS_ONLY.md
```

---

## Deployment guides

| Guide | Termux role | Runtime | Best for |
|---|---|---|---|
| **[DEPLOY_SERVERLESS_FROM_TERMUX.md](DEPLOY_SERVERLESS_FROM_TERMUX.md)** | CLI only 📱 | **Telegram Serverless only** | **The default:** one runtime, free, files up to 28 MB, real progress card, no VPS |
| **[DEPLOY_RENDER.md](DEPLOY_RENDER.md)** | — | Render **Web Service** (Docker) | Files up to 50 MB, ffmpeg remux, yt-dlp fallback. Manual service creation, no Blueprint needed |
| **[DEPLOY_TERMUX.md](DEPLOY_TERMUX.md)** | the server itself 📱 | Your Android phone (long polling) | No PC, no bill, no public URL. One consumer per token |
| **[DEPLOY_VPS.md](DEPLOY_VPS.md)** | — | Ubuntu + systemd + Caddy | True 2000 MB uploads via a local Bot API server |
| **[DEPLOY_TELEGRAM_SERVERLESS.md](DEPLOY_TELEGRAM_SERVERLESS.md)** | optional | `tgcloud` | How the bot uses the SDK: KV state, tasks, delivery routes, every quota |

> ⚠️ **One consumer per bot token.** Polling (`DEPLOY_TERMUX.md`), a Render webhook and a
> a Serverless deploy are three different "owners" of the same bot token. Run exactly one:
> **Serverless** (the default) **or** the Python worker — never both without the documented
> `SET_WEBHOOK=false` hybrid, which is no longer recommended.

---

## Reference

| Document | What's inside |
|---|---|
| [CONFIGURATION.md](CONFIGURATION.md) | Every environment variable, defaults, validation rules, ready-made recipes |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Module map, job lifecycle, three-engine chain, threading model |
| [PROGRESS_AND_ETA.md](PROGRESS_AND_ETA.md) | The ETA card, the anti-flood delay, why uploads top out at 97 % |
| [TROUBLESHOOTING.md](TROUBLESHOOTING.md) | Symptom → cause → fix, engine matrix reading guide, Node/Termux/Serverless quirks |
| [WHY_SERVERLESS_ONLY.md](WHY_SERVERLESS_ONLY.md) | The three walls (20 MB URL, ~30 MB fetch, ~128 MiB heap), the three deployment shapes, what changed |

---

## Which service do I actually need?

| Need | Runtime | Extra service |
|---|---|---|
| Everything for videos ≤ 19 MB, audio of almost any length | Telegram Serverless | none |
| Videos 19–28 MB (slower, streamed) | Telegram Serverless | none |
| A 40–90 MB video, 1080p with sound, odd sites | Render Web Service or VPS | none |
| True 2 GB uploads | VPS + local Bot API server | none |
| The old "front door + worker" hybrid | — | not recommended, see [WHY_SERVERLESS_ONLY.md](WHY_SERVERLESS_ONLY.md) |

---

## The 10-second version

```bash
git clone https://github.com/iamrita-ai/typetube-downloader-bot.git
cd typetube-downloader-bot
cp .env.example .env          # BOT_TOKEN + OWNER_ID are the only required values
pip install -r requirements.txt
npm install --omit=dev --prefix bridge/typetube_node   # optional middle engine
python -m app                 # MODE=polling in .env for the first run
```

Then in Telegram: **/start** → paste a link → pick a format → watch the ETA card.
As the owner: **/engines** (which method works) and **/stats** (traffic, chains, quota).
