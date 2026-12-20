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

## 2b · "Just put API_ID / API_HASH in the tgcloud environment"

I checked the platform before answering, because "it should be possible" is not an
answer. Two independent walls:

| Wall | Evidence |
|---|---|
| **No env store.** `npx tgcloud` has exactly these commands: `add, completion, deploy, diff, fetch, init, login, migrate, pull, reset, run, status, tasks, upgrade, webhook`. There is no `env`/`secrets`/`vars` command, and the SDK exposes `db, api, fetch, cache, kv, tasks, InputFile, BotApiError` — no `process.env`. |
| **No sockets.** MTProto is a *binary protocol over TCP*. The isolate's only outbound capability is `fetch` (HTTP). A `tap://` or `mtproto://` socket cannot be opened, and there is no HTTP gateway that speaks MTProto on your behalf. |

So `API_ID`/`API_HASH` in a Serverless config would have nothing to talk to. They
belong where they work: **the worker's environment** (already wired — see §1
above), and the Serverless bot only needs its two relay values.

The same applies to TypeTube's **public, key-less tier**: the `typetube` npm client
connects to `tap://sg.clusters.typetube.xyz:8443` — a persistent **TAP socket**
(binary RPC multiplexing), not HTTP. Its 60 resolves/minute, 1500/day per-IP
allowance is granted on that socket. An isolate cannot open it. What the bot does
instead: with no key configured it still tries the HTTP API anonymously
(`typetubeKeyless: true`) — if the service ever allows that, it works, and if it
answers 401 the bot reports `NO_KEY` exactly as before. No claim beyond that.

## 2c · "But that repo is deployed on tgCloud Serverless"

I read it line by line before writing this. `botstelegram7-cmyk/YouTube-Downloader-For-telegram-` contains **78 files and not one of them is JavaScript or tgcloud**
(`Dockerfile`, `docker-compose.yml`, `render.yaml`, `main.py`, `bot/*.py`, `pyproject.toml`). It is a
long-running Python service. It cannot be deployed to Telegram Serverless because there is no
Serverless entry point in it — the deploy story is Docker, and Render's blueprint is in the repo.

What *is* worth taking is its upload method, and that is already taken. Its `bot/mtproto.py`
says it in its own words:

> "The HTTP Bot API caps a bot's uploads at 50 MB. MTProto, the protocol every official client
> speaks, allows **2000 MB per file for bots** … Pyrogram can sign in as a bot … `api_id` /
> `api_hash` identify the *application*; `BOT_TOKEN` identifies the *account*."

That is exactly `app/services/mtproto_uploader.py` in this repo — same three credentials, same
Pyrogram client, same `send_video`/`send_audio`/`send_document` choice, same streaming download
before the upload. The difference is packaging, and it is the honest difference:

| Their repo | This repo |
|---|---|
| The bot process itself speaks MTProto (one program, needs a host) | The isolate stays HTTP-only; **one `POST /relay`** hands the file to a worker that speaks MTProto |
| `bot/upload.py` picks a transport per file size | `tasks/deliver.js` does the same: URL → multipart → relay |
| Requires Docker / Render / a VPS | Requires nothing extra until you want > 28 MB; then any small host runs the worker |

If you deploy *their* repo, you get 2000 MB — on a server. If you deploy *this* repo on Telegram
Serverless, you get 28 MB until you point `relayUrl` at the worker above. Both statements are true
at the same time; the protocol is not the limitation, the isolate is.

## 2d · Prove the 2 GB path in three commands

Once the worker is up (`uvicorn app.main:app` on any small host, with `MT_API_ID`, `MT_API_HASH`,
`RELAY_SECRET` set):

```bash
# 1. is MTProto really live? (no secrets in the reply)
curl -s -H "x-relay-secret: $RELAY_SECRET" https://your-worker.example.com/relay/health
# {"ok": true, "mtproto": true, "reason": null, "max_mb": 2000}

# 2. the bot agrees — set relayUrl + relaySecret in tgcloud/lib/config.js, then in Telegram:
/diag
# relay: reachable — MTProto up to 2000 MB ✅

# 3. send a big link. The bot answers "📤 Handed to the 2 GB relay" and the worker
#    messages the chat itself when the upload finishes.
```

If `/diag` says `relay: set but MT_API_ID is missing ❌`, the endpoint is alive and telling you
exactly which variable to set. That is the whole point of the self-test: no guessing, no
"it should work".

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
cd serverless-tgcloud && npm test                       # 81 checks (relay included)
```

The JavaScript tests cover the relay from the bot's side (configured, refused, and
absent), and the Python tests cover the credential guards, the 2000 MB clamp and the
"no credentials → refuse, do not crash" path.
