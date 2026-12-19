# 🤔 Why "deploy both" was wrong — and what Serverless can really do

This page exists because the earlier guides told you to run a Python worker on
Render/VPS **and** a Serverless front door. That was based on an outdated reading
of the platform. It is corrected here, with numbers.

---

## 1 · The corrected picture

Telegram Serverless (the `tgcloud` runtime) does **more** than the early articles
claimed. As of `@tgcloud/cli` `0.3.x` the platform SDK exposes:

| SDK piece | What it gives us | Source of truth |
|---|---|---|
| `api.<method>` | the whole Bot API, including **`InputFile` multipart uploads** | `docs/tgcloud-sdk.md` shipped in the CLI |
| `api.getFileContent/getFileStream` | reading a file **by `file_id`** (20 MB cap) | same |
| `fetch` | outbound HTTP, streaming bodies, binary request bodies | same |
| `kv` / `cache` | persistent + volatile key-value state (64 KB values, TTL ≤ 30 d) | same |
| `db` | SQLite-backed SQL | same |
| `tasks` | background tasks with `delay` / `at`, plus cron schedules | same |

The two things it still cannot do are the ones that actually matter here:

1. **No filesystem, no ffmpeg, no npm, no `setTimeout`.** So no yt-dlp, no
   remuxing, no muxing separate video+audio streams.
2. **A hard pipe of roughly 20–30 MB per file.** Two different caps apply —
   20 MB when Telegram fetches a URL for you, ~30 MB when *you* stream the bytes
   through the isolate — and the isolate's JS heap tops out around 128 MiB.

So a bot that resolves a link, downloads the file, shows real progress and
uploads it can live **entirely** on Serverless — up to ~28 MB per file.

---

## 2 · The numbers behind "28 MB"

| Constraint | Limit | Where it bites |
|---|---|---|
| `sendVideo` / `sendAudio` **by URL** | 20 MB (5 MB for photos) | route 1: we hand Telegram a CDN URL |
| Outbound `fetch` response | ~30 MB | route 2: we stream the file into the isolate |
| Isolate JS heap | ~128 MiB (community-measured) | route 2 uses ~2× the file size while buffering |
| Bot API multipart upload | 50 MB | not the bottleneck — the two above are |
| `getFile` | 20 MB | only relevant if we re-send someone else's file |

`bufferMaxMb: 28` is therefore deliberate: it leaves room under both the 30 MB
response cap and the heap, and it keeps a single delivery from competing with
the next one.

---

## 3 · What genuinely needs a real machine

Only three things, and only if you actually want them:

| Want | Needs | Cost |
|---|---|---|
| Files **> 28 MB** | a service with a disk, or a long-running process | Render Web Service / VPS |
| **50 MB** bot uploads, **2 GB** via a local Bot API server | Docker + `api_id`/`api_hash` + `BOT_API_BASE_URL` | VPS |
| ffmpeg remux (1080p with sound, mp3 from any container) | a filesystem and a binary | Render Web Service / VPS |
| yt-dlp fallback for sites TypeTube can't resolve | Node/Python + disk | Render Web Service / VPS |

Everything else — resolve, buttons, progress with MB/s and ETA, owner
diagnostics, flood-safe edits, retries on 429 — is already in this repo, in
`serverless-tgcloud/`, and runs for free on Telegram's infrastructure.

---

## 4 · The three deployment shapes

```
A. Serverless only  (this repo, default)      ── ≤28 MB per file, no other service
B. Web Service only (Render "Web Service")    ── ≤50 MB, ffmpeg, yt-dlp, Python worker
C. Both               (not recommended)       ── only if you want Serverless to be the
                                                 face while the worker does big files
```

* **A** — what `serverless-tgcloud/` implements. Nothing else to pay for or keep
  alive. Pick this unless you need > 28 MB.
* **B** — the Python app in `../app` deployed as a Render **Web Service** (not a
  Blueprint, not a background worker). Full 50 MB uploads, ffmpeg, three engines.
  See [`DEPLOY_RENDER.md`](DEPLOY_RENDER.md).
* **C** — the old hybrid: Serverless forwards updates to the worker. It works,
  but it doubles the moving parts and needs `SET_WEBHOOK=false` on the worker.
  Only worth it if you want Telegram to own the webhook. The code still exists;
  it is no longer the documented default.

---

## 5 · What changed in the repo

* `serverless-tgcloud/` is now a **complete bot**, not a front door: it resolves
  links itself, delivers media itself, shows progress itself.
* `lib/forward.js` (update forwarding to the worker) was **deleted** — the
  Serverless project no longer requires `WORKER_URL` or `WEBHOOK_SECRET`.
* Documentation that said "two services are required" was rewritten: Termux /
  Serverless guide, the Serverless concepts page, the docs index and the root
  README.
* The Render guide no longer assumes a **Blueprint** (`render.yaml`): it leads
  with *New → Web Service* and manual environment variables, because Blueprints
  and background workers are not available on every account.

---

## 6 · "But this other bot sends 2 GB — why can't you copy it?"

Verified against its file list (GitHub trees API, 70 files):

| Check | Result |
|---|---|
| `tgcloud/` directory (required by Telegram Serverless) | **absent** |
| `.js` modules (the only thing Serverless can execute) | **none — zero files** |
| `Dockerfile`, `docker-compose.yml` | present |

Telegram Serverless runs *only* JavaScript files inside `tgcloud/`. A repository
with no `.js` file and no `tgcloud/` folder cannot be deployed there by any
tool — whatever host it is on, it is a container.

Its own README says
it ships as a Docker image (`docker compose up -d --build`, "any VPS", Render,
Fly.io), downloads with a TypeTube CLI + aria2, muxes with **FFmpeg**, and sends
big files over **MTProto** (Pyrogram) using `api_id` + `api_hash`:

| What it needs | Available in a Serverless isolate |
|---|---|
| a Docker container / VPS | ❌ there is no container |
| FFmpeg + aria2 binaries | ❌ no filesystem, no processes |
| Pyrogram + arbitrary npm/pip packages | ❌ only the platform `sdk` |
| raw MTProto sockets | ❌ only the SDK's `fetch` |
| MTProto's 2000 MB ceiling | — that is a *protocol* limit, not a hosting one |

So the 2 GB ceiling exists — **behind a protocol and a machine you don't get on
Serverless**. Nothing was "not integrated": there is no place to put it.

**If you want those 2 GB**, this repo now implements the path end to end:
[`MTProto_2GB.md`](MTProto_2GB.md) — Pyrogram in the worker (2000 MB) plus a
one-request `POST /relay` that the Serverless bot calls for files above its
ceiling. It is opt-in; without it the bot refuses big files honestly.

The Python worker in [`../app`](../app) is the right home: it already runs FFmpeg and yt-dlp in a container, and an MTProto upload path
(Pyrogram with `api_id`/`api_hash`) is what would lift it from 50 MB to 2000 MB.
That is a VPS/Render-Web-Service deployment, not a Serverless one — see
[`DEPLOY_RENDER.md`](DEPLOY_RENDER.md) and [`DEPLOY_VPS.md`](DEPLOY_VPS.md).

### "Then at least make yt-dlp a *fallback*"

A fallback is still executed code. Inside the isolate, `spawn`, `exec`, `require`,
`fs`, `Deno.run`, worker threads and even `setTimeout` do not exist — so a
"fallback" that shells out to `yt-dlp` is not a smaller version of the same idea,
it is a different runtime. There is no degraded mode to switch to.

What a fallback *can* be here is **another HTTP resolver**, and that now exists
(`lib/typetube.js`):

| Hop | Configured by | What it is |
|---|---|---|
| 1 | `typetubeKey` | TypeTube REST, the default engine |
| 2 | `typetubeKeyAlt` (+ `typetubeBaseAlt`) | a second key with its own quota |
| 3 | `fallbackResolvers: [{name, base, key}]` | any endpoint that answers `GET /resolve?url=` with the same JSON |

Each hop is recorded, `/diag` shows `engine chain:` and `via <engine>`, and a
total failure names every hop in the owner alert (`typetube=UNAUTHORIZED,
typetube-alt=OK`). The user only sees "I could not read that link".

The engines that need a machine — yt-dlp, FFmpeg, aria2, Pyrogram — do exist in
this repo, in the Python worker (`../app`), where they run in a container:
TypeTube → typetube-node → yt-dlp. That is a second deployment, not a fallback
inside Serverless, and Serverless-only users never need it.

---

## 7 · "Why not just set the limit to 2048 MB?"

Because these are not settings of the bot — they are the size of the pipe:

| You might expect | Reality inside a Serverless isolate |
|---|---|
| `bufferMaxMb: 2048` unlocks 2 GB | 2 GB is **68×** the ~30 MB outbound-response cap and ~16× the ~128 MiB heap. The isolate dies long before the first GB. |
| "Telegram allows 2 GB, so the bot can" | The **public** Bot API takes **50 MB** per upload. 2 GB exists only with a **self-hosted** Bot API server (`api_id` + `api_hash` + Docker + disk) — i.e. a machine. |
| "Streaming avoids the limit" | Streaming lowers *memory use*, not the *response cap*: the whole body still has to pass through one response. |

What the code does with a wishful value: `lib/delivery.js` **clamps**
`urlDeliveryMaxMb` to 20 and `bufferMaxMb` to 30, then refuses with an honest
message instead of crashing mid-transfer. Raising the numbers is allowed; going
past the pipe is not possible in this runtime.

**If you genuinely need 2 GB**, that is a different deployment, not a config
tweak: VPS + local Bot API server → [`DEPLOY_VPS.md`](DEPLOY_VPS.md). Files up
to 50 MB are enough for most people and fit a Render **Web Service** →
[`DEPLOY_RENDER.md`](DEPLOY_RENDER.md).

---

## 8 · Honest expectations

* A 15 MB video arrives in a second or two (Telegram fetches it from the CDN).
* A 24 MB video takes as long as the isolate needs to move 24 MB twice
  (down + up); on a phone-hosted test that was roughly 10–25 s. The card shows
  real MB/s and a real ETA while it happens.
* Audio almost always fits — it is the reliable path for long tracks.
* Nothing about this leaks to users: they see "Downloading", "Uploading",
  MB done/total, % and ETA. Engine names, API keys, URLs and error codes go to
  the owner only.
