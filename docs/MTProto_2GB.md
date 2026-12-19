# 📦 2 GB uploads — what MTProto is, and where it lives in this repo

Short version:

| Where | Ceiling | Why |
|---|---|---|
| Telegram Serverless (the bot you deploy from Termux) | **28 MB** by streaming, 19 MB by URL | the isolate has no sockets, no disk, no processes |
| Public Bot API (`api.telegram.org`) | **50 MB** per bot upload | protocol limit for bots over HTTP |
| **MTProto** (what the Telegram apps speak) | **2000 MB** per file | the protocol itself |
| Self-hosted `telegram-bot-api` | 2000 MB | same protocol, your own server |

MTProto is a **protocol**, not a library you can slip into a V8 isolate. It needs a
TCP socket, a long-lived process and a filesystem to stage the file. A Serverless
isolate is a short-lived JavaScript sandbox with `fetch` and nothing else — so
"implant MTProto into the bot" is not a small task, it is a different runtime.

That is why this repo now has **both** halves, wired together:

```
Telegram Serverless bot  --POST /relay-->  Python worker  --MTProto-->  your chat
   (28 MB, free)                            (Pyrogram, 2000 MB)
```

## 1 · The worker side (already implemented)

| File | What it does |
|---|---|
| `app/services/mtproto_uploader.py` | `MtprotoUploader` — downloads a URL, uploads over MTProto with Pyrogram, honours the 2000 MB cap, reports bytes and seconds |
| `app/main.py` → `POST /relay` | authenticated endpoint the Serverless bot calls; answers `202` immediately and uploads in the background |
| `app/config.py` | `MT_API_ID`, `MT_API_HASH`, `MT_MAX_MB` (clamped to 2000), `RELAY_SECRET` |

Enable it:

```bash
# 1. get api_id / api_hash from https://my.telegram.org  (API development tools)
# 2. in the worker's .env
MT_API_ID=1234567
MT_API_HASH=0123456789abcdef0123456789abcdef
MT_MAX_MB=2000
RELAY_SECRET=<a long random string>
# 3. one extra package
pip install pyrogram
# 4. start the worker (Render / VPS / Docker / Termux)
python -m app
```

`GET /health` then reports `"mtproto": true`, and `/diag` in the bot shows the
relay line.

## 2 · The bot side (already implemented, off by default)

In `serverless-tgcloud/tgcloud/lib/config.js`:

```js
relayUrl: "https://your-worker.onrender.com",   // empty = off
relaySecret: "<the same RELAY_SECRET>",
relayMaxMb: 2000,
```

What happens then, for a 400 MB video:

1. the bot probes the size, sees it is above the isolate ceiling,
2. it calls `POST <relayUrl>/relay` with `{chat_id, url, caption, kind, filename}`
   and the `X-Relay-Secret` header — one HTTP request, a few hundred bytes,
3. the worker downloads the file and uploads it over MTProto (2000 MB),
4. the bot tells the user "📤 Handed to the 2 GB relay" and the owner gets a note.

If the relay is unreachable, refuses, or `relayUrl` is empty, the bot keeps its old
behaviour: an honest refusal with the real number (`"This video is 400.0 MB — over
the 28 MB limit…"`). **No feature is promised that the deployment cannot deliver.**

## 3 · Do I actually need a second service?

Only for files above ~28 MB. The Serverless bot is complete without it — that was
the whole point of v2. The relay is opt-in, one environment variable, and it is the
only honest way to reach 2 GB, because 2 GB is an MTProto number and MTProto needs
a machine.

If you would rather not run a second service, the alternatives are:

* keep the 28 MB ceiling and 🎵 audio for long tracks (fits far more often),
* use the worker *instead of* Serverless for those downloads (`MODE=webhook` on any
  VPS/Render), and keep the Serverless bot for the small stuff.

## 4 · Security notes

* `/relay` only accepts `http(s)` URLs and a positive `chat_id`; anything else is `400`.
* It is **disabled** (404) unless `RELAY_SECRET` is set, and refuses (403) a wrong
  secret. Use a 32+ character random string: `python -c "import secrets;print(secrets.token_urlsafe(32))"`.
* It never returns file bytes — the upload happens on the worker's own connection,
  so a leaked URL cannot be used to exfiltrate through the endpoint.
* Downloads are capped at `MT_MAX_MB` **while streaming**, so a lying
  `content-length` cannot blow up the disk.

## 5 · Verified in this repo

```bash
python -m pytest tests/test_mtproto_uploader.py -q      # 8 checks
cd serverless-tgcloud && npm test                       # 76 checks (relay included)
```

The JavaScript tests cover the relay from the bot's side (configured, refused, and
absent), and the Python tests cover the credential guards, the 2000 MB clamp and the
"no credentials → refuse, do not crash" path.
