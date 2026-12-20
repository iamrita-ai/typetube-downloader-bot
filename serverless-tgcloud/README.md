# ☁️ The bot, running only on Telegram Serverless

This folder is a **complete bot** for Telegram's own serverless runtime
(`tgcloud`). No VPS, no Render worker, no second service, no webhook of your own.

```
link ──▶ handlers/message.js ──▶ TypeTube REST ──▶ format buttons
                                                      │ tap
                                                      ▼
                              tasks/deliver.js ──▶ progress card ──▶ the video/audio
```

Everything below runs inside Telegram's V8 isolate: JavaScript modules, the
built-in Bot API, the built-in KV store, background tasks and outbound `fetch`.

---

## What works, exactly

| Capability | On Serverless alone | Notes |
|---|---|---|
| Video/audio from 18+ platforms | ✅ | TypeTube REST (`api.typetube.xyz`) — same API as the Python/Node packages |
| Images, zip, pdf, apk — any file the source offers | ✅ | Auto-classified: photo ≤ 9 MB, everything else as a document |
| Several links at once, or a `.txt` of links | ✅ | Serial queue with `/queue`, `/cancel`, `/continue` and pause/drop buttons |
| Google Drive / Docs / Sheets / Slides | ✅ | Direct-download URL + export links; folders refused with a sentence |
| **Any direct file link** (`…m4b`, `…zip`, `…jpg` on any host) | ✅ | `lib/direct.js` probes the URL and delivers it — no resolver involved |
| Unknown CDN with no extension | ✅ | after the resolver fails, the content type is sniffed and real bytes are delivered |
| Files up to **19 MB** | ✅ instant | Delivered by URL: Telegram downloads it, we move zero bytes |
| Files **19–28 MB** | ✅ slower | Streamed through the isolate and uploaded as bytes |
| Files above **28 MB** | ⚙️ opt-in | With `relayUrl` set they go to the worker and are uploaded over MTProto (2000 MB) — [`docs/MTProto_2GB.md`](../docs/MTProto_2GB.md) |
| Files above **28 MB**, no relay | ❌ | Hard ceiling of this runtime — refused with the real number |
| Any 2 GB file | ⚙️ opt-in | 2 GB is an MTProto number: the bot hands the file to the worker over one HTTP call, the worker uploads over MTProto. Serverless alone can never do it — see §6 of the WHY doc |
| Live progress: MB done/total, %, speed, ETA, elapsed | ✅ | Real byte counters while streaming, written into the ETA GIF's caption |
| A job that dies says so | ✅ | `tasks/watch.js` reads a KV heartbeat and posts "too long" + **🔁 Retry** |
| 📊 Status button on a running job | ✅ | answers with stage, MB moved and elapsed seconds, instantly |
| Coloured buttons, disabled buttons | ✅ | Bot API 10.3 `style` (`primary`/`success`/`danger`) + `disabled` |
| Rich messages: real tables, expandable quotes | ✅ | Bot API 10.1 `sendRichMessage`, with a plain-HTML fallback |
| Greeting for users invited by the owner | ✅ | Bot API 10.5 `write_access_allowed` via `t.me/botinvite/<bot>` |
| A second resolve engine when the key dies | ✅ | `typetubeKeyAlt` + `fallbackResolvers` (same `/resolve` protocol) |
| yt-dlp / ffmpeg / aria2 as a fallback | ❌ | Needs a process and a disk — impossible in a V8 isolate, even as a "fallback" |
| Rich UI: start picture, inline menu, panels, cancel | ✅ | `startImageFileId` + `h:` callbacks |
| Works without an API key | ⚙️ best effort | tries the HTTP API anonymously; the key-less public tier itself is TAP-over-TCP, which an isolate cannot open |
| Progress widget drawn in the bubble | ✅ | Bot API 10.4 `sendWidget` + `editMessageWidgetData`, with GIF/text fallback |
| Video thumbnails + quality picker | ✅ | the source artwork travels with the file |
| ETA GIF during download and upload | ✅ optional | Uses a `file_id` you upload once (`/gifid`) |
| Instant owner alerts, `/diag` | ✅ | Owner-only, nothing leaks to users |
| yt-dlp fallback, ffmpeg remux, 50 MB / 2 GB uploads | ❌ | Needs a real machine — see [`docs/WHY_SERVERLESS_ONLY.md`](../docs/WHY_SERVERLESS_ONLY.md) |

### Why 28 MB and not 2 GB

Three independent walls, none of them ours to move:

| Wall | Number | Consequence |
|---|---|---|
| `sendVideo`/`sendAudio` **by URL** (Telegram fetches it) | 20 MB | the fast route stops at ~19 MB with a 1 MB safety margin |
| Outbound HTTP response inside the isolate | ~30 MB | the second route cannot stream more than that |
| JS heap of the isolate (measured by the community) | ~128 MiB | buffering a file costs ~2× its size |

A 2 GB video also needs ffmpeg (to mux DASH streams) and a local Bot API server
— i.e. a VPS. That is physics, not configuration. If you need it, run the Python
worker in [`../app`](../app) and point the bot's webhook at it
([`docs/DEPLOY_RENDER.md`](../docs/DEPLOY_RENDER.md)); that is a *different*
deployment, not an extra piece of this one.

---

## Structure

```
serverless-tgcloud/
├── package.json                 npm test / login / push / webhook / smoke
├── tgcloud/
│   ├── handlers/
│   │   ├── message.js           /start /help /id /limits /diag /gifid + link resolve
│   │   └── callback_query.js    format button → queue the task, answer instantly
│   ├── tasks/
│   │   └── deliver.js           probe size → pick route → deliver → clean up
│   └── lib/
│       ├── config.js            ← the only file you edit
│       ├── typetube.js          REST client (resolve + size probe + self-check)
│       ├── media.js             streams → buttons, filenames, extensions
│       ├── delivery.js          routing decision (URL / stream / refuse)
│       ├── progress.js          the progress card, flood-safe edit cadence
│       ├── send.js              sendVideo/sendAudio by URL or by bytes
│       ├── state.js             KV-backed selections + per-user throttle
│       ├── bytes.js             Uint8Array plumbing (no Buffer on the platform)
│       ├── format.js            MB, %, ETA, speed, HTML escaping
│       └── owner.js             owner-only alerts
└── test/                        stub-SDK tests: npm test → 40 checks
```

Only `.js` files under `tgcloud/` are deployed. `test/` and `README.md` are
local-only, and `node_modules/` is git-ignored.

---

## Deploy

From a PC, or from the phone with Termux — see
[`../docs/DEPLOY_SERVERLESS_FROM_TERMUX.md`](../docs/DEPLOY_SERVERLESS_FROM_TERMUX.md).

```bash
cd serverless-tgcloud
npm install
npm test                                    # 40 checks, no network needed
nano tgcloud/lib/config.js                  # ownerId + typetubeKey (the only required values)

npm run doctor                              # prints the CLI version + runs the tests
npm run login                               # paste YOUR token: app9158973087:DhF2…
# or, non-interactively:  export TGCLOUD_TOKEN="app9158973087:DhF2…"   (real values)
npm run smoke                               # one handler, server-side, no deploy
npm run push                                # deploy handlers, tasks and lib
npm run webhook:sync                        # let Telegram route updates here
npm run webhook                             # expect: in sync
# or: npm run deploy   (push + sync + show the webhook)

# `npx tgcloud …` also works **inside this folder**, but never from the repo root:
# npm would resolve an unrelated npm package that is also called "tgcloud".
```

Then open the bot in Telegram:

```
/start     welcome
/help      commands
/id        your Telegram id  → paste into ownerId
/limits    what this hosting mode can deliver
/diag      owner only: key present? API reachable? size probe?
```

### config.js in full

```js
export const config = {
  ownerId: 0,                              // required for /diag, /gifid, alerts
  typetubeKey: "tt_…",                     // required — from @TypeTubeBot
  typetubeBase: "https://api.typetube.xyz",
  botUsername: "your_bot_username",
  urlDeliveryMaxMb: 19,                    // keep ≤ 19 (Telegram's own cap is 20)
  bufferMaxMb: 28,                         // keep ≤ 28 (fetch cap ~30, heap ~128 MiB)
  progressIntervalS: 3,                    // flood-safe edit cadence
  maxVideoHeight: 720,
  userCooldownS: 5,
  notifyOwner: true,

  // fallback engines (both optional, empty by default)
  typetubeKeyAlt: "",                       // a second key, separate quota
  typetubeBaseAlt: "",                      // its origin ("" = same as typetubeBase)
  fallbackResolvers: [],                    // [{name, base, key}] same /resolve JSON

  // progress honesty
  stallSeconds: 90,                         // silence before "too long" (streamed)
  urlPatienceSeconds: 180,                  // same, while Telegram fetches the URL
  watchIntervalS: 45,                       // watchdog cadence
  watchMaxChecks: 12,                       // stop watching after ~9 minutes
};
```

### Optional: the ETA GIFs

Serverless cannot store files, but a GIF that already lives on Telegram is just
a `file_id` — zero bytes for the isolate:

1. Send `assets/eta_download.gif` to your bot.
2. Send it again **with the caption** `/gifid`.
3. Paste the id into `gifDownloadFileId` (and `gifUploadFileId` for the upload one).
4. `npx tgcloud push`.

The GIF appears while the file moves and is deleted when the media arrives.

---

## The interface

`/start` answers with a picture (if configured) and a menu; every panel is an
edit of the same message, so the chat stays clean:

| Surface | What it looks like |
|---|---|
| `/start` | banner + "Send me a link…" + buttons **📥 How it works · 📊 Limits · 📘 About · 🆔 My id** (plus **🩺 Diagnostics** for the owner) |
| link | the source thumbnail on top, then title, length, platform, format count, then quality buttons in rows of two (video blue, audio green) and a red **✖ Cancel** |
| delivery | the video's own thumbnail with the progress card as its caption → the ETA GIF *becomes* the card (MB, %, speed, ETA in the GIF caption) → the file |
| running job | the chosen format is a **disabled** button, next to **📊 Status** and **✖ Cancel** |
| stalled job | ⌛️ "This is taking too long" on the same message, with **🔁 Retry** (same choice, one tap) |
| `/limits` | a real table in rich mode, a monospace band table in plain mode |
| `/diag` | owner only: engine chain, which engine answered, size probe |

### One delivery, start to finish

```
tap 360p
  → 📊 status card appears at once (thumbnail, "checking size…", elapsed 0s)
  → HEAD on the stream → route decided
  → ETA GIF replaces the card: ⬇️ 43% ▰▰▰▰▱▱▱▱▱▱ 12.4 MB / 28.6 MB · 2.1 MB/s · ETA 8s
  → ⬆️ Uploading (upload GIF, same live caption)
  → the video arrives with title, length, platform, quality, source link and its thumbnail
  → job closed as `done` in KV, watchdog says nothing
```

If the isolate is killed halfway, no code runs — but the watchdog task was already
scheduled, and 90 s later it finds `state: running` with a stale heartbeat, edits
that same card into an honest refusal and attaches **🔁 Retry**.

### Why YouTube links are *always* streamed

`googlevideo.com` URLs are signed and IP-bound: they only answer the client that
resolved them. When we handed such a URL to Telegram it answered
`Bad Request: failed to get HTTP URL content`, so `needsDirectFetch()` now
recognises those hosts (and `ytimg`, `ggpht`, `googleusercontent`, `akamaized`)
and forces the streaming route. Small files still arrive fast; large ones are
honestly refused instead of failing mysteriously.

### Start picture and ETA GIFs (already on by default)

Serverless cannot store files, but Telegram already stores yours:

Out of the box `config.startImageUrl` points at this repo's
[`assets/start_banner.png`](../assets/start_banner.png) on `raw.githubusercontent.com`,
and `gifDownloadUrl` / `gifUploadUrl` point at the two ETA animations — Telegram
fetches them itself, so the banner and the moving GIFs work with **zero setup**.

Want them hosted by your own bot instead? Send the file to your bot with the
caption `/fileid`, copy the id into `startImageFileId` / `gifDownloadFileId` /
`gifUploadFileId` — a set `file_id` wins over the URL. A stale or foreign id is
caught and the bot falls back to the text menu, so the config can never break
`/start`.

### Links that are just files

A link like `https://host/d/<token>/audiobook.m4b` is not a "platform": it is the
file. `lib/direct.js` recognises media/archive extensions, probes the URL (HEAD,
then a one-byte ranged GET), reads `content-type` and `content-disposition`, and
delivers it with the right method — audio for `.m4b`, video for `.mp4`, a document
for `.zip`, a photo for `.jpg`. One file, one format, so it starts immediately.

If a URL has no extension at all, the same sniff runs **after** the resolver says
no: an unknown CDN that answers with bytes is still delivered, and a `text/html`
answer is never mistaken for a file.

### The queue

Two links in one message — or a `.txt` full of them — and the bot walks them one
file at a time:

```
📚 Queue · 1 of 4
▰▰▱▱▱▱▱▱▱▱ 25%
✅ 1 done · ⏳ 3 left
⬇️ now: some video title…
[⏸ Pause] [✖ Cancel]
```

`/queue` prints the list, `/cancel` stops after the file in flight (nothing can
kill a running isolate mid-transfer, and the bot says so instead of pretending),
`/continue` puts the skipped links back and resumes. A failed or stalled item is
recorded and the queue keeps walking — one bad link never costs you the rest.

### If the resolve key dies: the engine chain

The bot does not have one engine, it has a list. `lib/typetube.js` walks it in
order and records what each one said:

1. `typetubeKey` on `typetubeBase` — the default.
2. `typetubeKeyAlt` on `typetubeBaseAlt` — a second key, separate quota.
3. Every entry in `fallbackResolvers` — anything that answers the same
   `GET /resolve?url=…` JSON, including a TypeTube instance you host yourself.

`/diag` prints `engine chain: typetube → typetube-alt` and `resolve: ok (…) via
typetube-alt`; the owner alert on total failure lists every hop
(`typetube=UNAUTHORIZED, typetube-alt=OK`). The user only ever sees a calm
sentence.

What *cannot* be a hop: **yt-dlp, ffmpeg, aria2, Pyrogram**. They are programs —
they need a process, a filesystem and a subprocess, and a Serverless isolate has
none of the three. That is not a code gap, so there is nothing to "just add": see
[`docs/WHY_SERVERLESS_ONLY.md`](../docs/WHY_SERVERLESS_ONLY.md) §6. If you want
those engines, they already exist in the Python worker (`../app`) — a different
deployment, not a fallback inside this one.

### Owner tools

| Command | What it does |
|---|---|
| `/syncmenu` | publishes the command menu (public list + an owner-only list in your chat) and sets the menu button |
| `/broadcast <text>` | sends an HTML message to everyone who ever pressed `/start`; runs as paged tasks, drops users who blocked the bot, waits out 429s, and reports the totals |
| `/audience` | how many users have started the bot |
| `/diag`, `/fileid` | diagnostics, and reading a `file_id` from any file you send |

## Testing

```bash
npm test
```

`test/run-tests.mjs` installs a stub `sdk` into `node_modules/sdk` (never
committed, never deployed) and runs `node --test test/`:

* **unit** — formatting, byte concatenation, stream choosing, routing thresholds,
  progress rendering, throttling;
* **flow** — resolve → button → queued task → delivered media, using a fake Bot
  API that records calls: small files go out by URL, 19–28 MB files are uploaded
  as bytes, > 28 MB is refused with real numbers, a 429 re-queues itself with
  `retry_after`, failures notify the owner and never leak internals.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `/diag` says `key: missing` | placeholder in `config.js` | paste the real TypeTube key |
| `AbortSignal is not defined` | fixed in v2.1 — the isolate has no `AbortSignal` | update `tgcloud/lib/env.js` + `lib/typetube.js`, or `rm -rf tgcloud` and re-copy |
| `TASK_NOT_FOUND` in the logs | `tasks/` was never pushed | `npx tgcloud push` (full push, no file args) |
| Buttons answer "This offer expired" | KV entry past its 1 h TTL | resend the link |
| "not configured on this bot yet" | no API key | `config.js` → `typetubeKey` |
| Files > 19 MB feel slow | they are streamed through the isolate | that is the `bufferMaxMb` route |
| `file is too big` from Telegram | the source is bigger than its URL cap | lower quality or use audio |
| `Bad Request: failed to get HTTP URL content` | Telegram tried to fetch an IP-bound link (googlevideo) | fixed: those hosts are always streamed now |
| YouTube video refused at 28 MB | that is the Serverless ceiling, not a bug | use 🎵 audio, a shorter clip, or the worker |
| "This is taking too long" but `/diag` is healthy | the source stalled; the watchdog did its job | tap 🔁 Retry, or send the link again |
| Cards render as plain text | the client or platform has no rich messages yet | nothing to fix: `lib/rich.js` already fell back |
| Buttons look plain, no colours | older Telegram client | update the app; the layout is unchanged |
| `does not provide an export named 'FORWARD_TIMEOUT_MS'` | a v1 `lib/forward.js` is still on disk (push parses every file) | `config.js` exports the legacy names now, but delete the file: `rm tgcloud/lib/forward.js` |
| Nothing happens at all | webhook not synced | `npx tgcloud webhook sync`, then `npx tgcloud webhook` |
