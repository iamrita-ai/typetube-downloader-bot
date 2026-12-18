# ☁️ Telegram Serverless (`tgcloud`) — how this bot uses it

The bot's default deployment is **Serverless only**: JavaScript modules running
in Telegram's V8 isolates, talking to the Bot API, KV storage, background tasks
and outbound HTTP. There is no other service.

* Step-by-step, from a phone → [`DEPLOY_SERVERLESS_FROM_TERMUX.md`](DEPLOY_SERVERLESS_FROM_TERMUX.md)
* Why "deploy both" was wrong, with numbers → [`WHY_SERVERLESS_ONLY.md`](WHY_SERVERLESS_ONLY.md)
* The code → [`../serverless-tgcloud`](../serverless-tgcloud)

---

## 1 · The runtime in one paragraph

Everything Telegram runs lives in `tgcloud/`: `handlers/` react to updates,
`tasks/` run in the background, `lib/` is shared code. Only `sdk` and your own
modules can be imported — no npm, no filesystem, no `setTimeout`. Deploying is
`npx tgcloud push`; the platform derives and maintains the webhook from your
handlers, so `setWebhook` is never called by hand.

---

## 2 · What the SDK gives a download bot

| SDK | Used for | File |
|---|---|---|
| `api.<method>` | every Bot API call, incl. multipart `InputFile` uploads | `lib/send.js` |
| `fetch` | TypeTube REST + streaming the media bytes | `lib/typetube.js`, `lib/send.js` |
| `kv` | the pending selection behind each button (1 h TTL) | `lib/state.js` |
| `cache` | per-user throttle (`cache.add` is atomic) | `lib/state.js` |
| `tasks` | the delivery itself, including self re-queue on 429 | `tasks/deliver.js` |
| `InputFile` | wrapping streamed bytes for `sendVideo`/`sendAudio` | `lib/send.js` |

That is the whole backend. No database schema is required, so there is no
`npx tgcloud migrate` step.

---

## 3 · The flow, and why it is shaped like this

```
message ──▶ handlers/message.js
              ├─ /start /help /id /limits        (no network)
              ├─ /diag /gifid                    (owner only)
              └─ link → TypeTube /resolve        → inline keyboard
                          │
                   kv.set("sel:<id>", …)  id in callback_data (≤ 64 bytes)
                          │
callback_query ──▶ handlers/callback_query.js
                   answerCallbackQuery immediately (handlers have a deadline)
                   edit the card to "Preparing…"
                   tasks.enqueue("deliver", …)
                          │
tasks/deliver.js ──▶ probeSize(url)            (HEAD, then Range: bytes=0-0)
                     decide(route)              URL ≤19 MB | stream ≤28 MB | refuse
                     sendByUrl / sendByBytes    progress card edited every 3 s
                     delete card + GIF, ping the owner only on failure
```

Two invariants make the whole thing survive the isolate being recycled at any
moment:

1. **Nothing lives in module scope.** The selection is in `kv`, the throttle in
   `cache`, the work in a task.
2. **The user's tap never waits on the network.** The callback answers in
   milliseconds; the download happens in a task the platform runs for us.

---

## 4 · Delivery routes

| Size | Route | Bytes we move | Why |
|---|---|---|---|
| ≤ 19 MB | `sendVideo`/`sendAudio` with the CDN **URL** | 0 | Telegram's servers fetch it; instant and free |
| 19–28 MB | stream through the isolate → `InputFile` upload | 2× | Telegram's URL fetch caps at 20 MB |
| > 28 MB | refused, with the real numbers shown | 0 | ~30 MB fetch cap, ~128 MiB heap |
| size unknown | try URL, fall back to streaming | 0 → 2× | some CDNs hide `content-length` |

The refusal is a normal, friendly message — never a stack trace:

> This video is 41.2 MB — over the 28 MB limit of the free hosting mode.
> Try the 🎵 audio option, or a shorter clip. Larger files need the self-hosted mode.

---

## 5 · Progress inside a timerless runtime

There is no `setTimeout`, so the card is edited by the code that is already
running: the streaming loop in `lib/send.js` checks `Date.now()` and edits at
most once per `progressIntervalS` (default 3 s), which is well under Telegram's
per-chat edit limits. Uploads have no byte callback, so the card switches to the
upload stage and shows the full size — honest, not fake.

---

## 6 · Limits you should design around

| Limit | Value | Consequence here |
|---|---|---|
| URL delivery by Telegram | 20 MB | `urlDeliveryMaxMb: 19` |
| Outbound `fetch` response | ~30 MB | `bufferMaxMb: 28` |
| Isolate JS heap (measured) | ~128 MiB | keep `bufferMaxMb` ≤ 28 |
| Bot API multipart upload | 50 MB | not the bottleneck |
| `callback_data` | 64 bytes | `q:<10-char id>:<index>` |
| KV value | 64 KB, TTL ≤ 30 d | one entry per pending offer |
| Task fan-out | 10 enqueues per run, ≤ 24 h ahead | one re-queue on 429 |

---

## 7 · Owner-only surface

| Command / event | Who sees it |
|---|---|
| `/diag` — key present, API reachable, size probe | owner |
| `/gifid` — read a GIF's `file_id` | owner |
| instant alert on resolve failure / delivery failure / size ceiling | owner |
| MB done/total, %, MB/s, ETA, "Downloading"/"Uploading" | everyone |
| engine name, URL, error codes, API key | nobody but the owner |

---

## 8 · When Serverless is the wrong tool

* Files above 28 MB, 50 MB uploads or a local Bot API server (2 GB) → Render Web
  Service or a VPS, see [`DEPLOY_RENDER.md`](DEPLOY_RENDER.md).
* ffmpeg remuxing (1080p with sound, mp3 from odd containers) → same.
* yt-dlp-specific extractors → same.

You do not run both at once. Pick one runtime per bot token.
