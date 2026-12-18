# 📱➜☁️ Deploy the whole bot to **Telegram Serverless** from **Termux**

**One runtime. One service. One push.** Termux is only the keyboard — the bot
itself lives on Telegram's servers, for free, with no VPS and no Render worker.

> ⚠️ If an older version of this guide told you to deploy a Python worker *and*
> a Serverless front door, that was based on an outdated reading of the platform.
> Read [`WHY_SERVERLESS_ONLY.md`](WHY_SERVERLESS_ONLY.md) — it is now a single
> service, with one honest exception: files above **28 MB**.

---

## 0 · What you get (and what you don't)

| ✅ Works, no other service | ❌ Needs a real machine |
|---|---|
| Links from YouTube, Instagram, TikTok, X, SoundCloud, Spotify, JioSaavn… | Files above **28 MB** |
| Video and audio, delivered straight into the chat | 50 MB uploads / 2 GB via local Bot API server |
| Progress card: MB done/total, %, MB/s, ETA | ffmpeg remux (1080p with sound, mp3 from any container) |
| Optional ETA GIFs, flood-safe edits, 429 retries | yt-dlp fallback for exotic sites |
| Owner-only `/diag` and instant failure alerts | Background queues longer than one task chain |

Ceilings, with reasons: **19 MB** = Telegram's own 20 MB cap for fetching a URL
(1 MB safety margin); **28 MB** = the isolate's ~30 MB outbound-response cap and
~128 MiB heap, minus headroom.

---

## 1 · What you need before starting

| Thing | Where to get it | Free? |
|---|---|---|
| An Android phone with Termux | F-Droid (preferred) or Play Store | ✅ |
| A bot token | [@BotFather](https://t.me/BotFather) → `/newbot` | ✅ |
| Serverless switched on for that bot | @BotFather → your bot → **Serverless** | ✅ |
| A Serverless **CLI access token** | same screen → **CLI Access** → format `app<id>:<secret>` | ✅ |
| A TypeTube API key | [@TypeTubeBot](https://t.me/TypeTubeBot) → `/newkey` | ✅ |

> The CLI token is **not** the Bot API token. One manages deploys, the other
> talks to Telegram. Never commit either — `.tgcloud/` is git-ignored.

---

## 2 · Install the tools in Termux

```bash
pkg update -y && pkg upgrade -y
pkg install -y git nodejs-lts
node -v      # need v18 or newer
npm -v
```

Android can kill Termux in the background mid-deploy. Stop that first:

```bash
termux-wake-lock
```

(and in Android settings → Apps → Termux → Battery → **Unrestricted**).

---

## 3 · Get the code

```bash
cd ~
git clone https://github.com/iamrita-ai/typetube-downloader-bot.git
cd typetube-downloader-bot/serverless-tgcloud
```

Only this folder matters for the deploy. `../app` is the optional Python worker
you do **not** need today.

---

## 4 · Install the CLI and run the tests

```bash
npm install            # local dev dependency: @tgcloud/cli
npm test               # 39 checks, offline, ~1 second
```

`npm test` installs a stub `sdk` into `node_modules/sdk` (git-ignored, never
deployed) so the modules can be exercised on Node. If it prints `# fail 0`,
your copy is healthy.

---

## 5 · Fill in the only two required values

```bash
nano tgcloud/lib/config.js
```

```js
export const config = {
  ownerId: 123456789,                  // REQUIRED: /id in the bot, after first deploy
  typetubeKey: "tt_live_…",            // REQUIRED: from @TypeTubeBot
  typetubeBase: "https://api.typetube.xyz",
  botUsername: "your_bot_username",
  urlDeliveryMaxMb: 19,                // leave as is (Telegram caps URL delivery at 20)
  bufferMaxMb: 28,                     // leave as is unless you like memory errors
  progressIntervalS: 3,
  maxVideoHeight: 720,
  userCooldownS: 5,
  notifyOwner: true,
  gifDownloadFileId: "",               // optional, see §9
  gifUploadFileId: "",
};
```

Save with `Ctrl+O`, `Enter`, `Ctrl+X`.

> You do not have your numeric id yet? Deploy first with `ownerId: 0`, send
> `/id` to the bot, then edit this file and `push` again.

---

## 6 · Log the CLI in

```bash
npx tgcloud login
# paste app<id>:<secret> from @BotFather → Serverless → CLI Access
```

Non-interactive (CI, scripts, copy-paste):

```bash
export TGCLOUD_TOKEN="app<id>:<secret>"
```

The token lands in `.tgcloud/` (git-ignored). `npx tgcloud status` should now
answer with your bot.

---

## 7 · Dry run, then push

Run a handler **on Telegram's platform with your local code** — no deploy yet:

```bash
npx tgcloud run handlers/message '{"chat":{"id":1},"from":{"id":1},"text":"/start"}'
```

Expect your welcome text in the output. Then a real resolve, using the key from
`config.js`:

```bash
npx tgcloud run handlers/message '{"chat":{"id":1},"from":{"id":1},"text":"https://www.youtube.com/watch?v=dQw4w9WgXcQ"}'
```

Expect `{ "resolved": true, "choices": 3, "platform": "YouTube" }`-ish output.
If it says `resolved: false`, look at `code` (`NO_KEY` = placeholder key,
`UNAUTHORIZED` = wrong key).

Now deploy:

```bash
npx tgcloud status      # what changed (first run may warn "No local snapshot")
npx tgcloud push        # handlers + tasks + lib, all of tgcloud/
npx tgcloud webhook sync
npx tgcloud webhook     # must say: in sync
```

`push` deploys **everything** under `tgcloud/`, including `tasks/`. A partial
push (with file arguments) does not deploy schedules — use the plain command.

---

## 8 · Try it in Telegram

1. **/start** — welcome.
2. **/id** — your id → put it in `ownerId` → `npx tgcloud push` again.
3. **/limits** — the three size bands this bot supports.
4. Send a link → tap 🎬 or 🎵 → watch the card:

```
⬇️ Downloading
Test clip
▰▰▰▰▰▰▱▱▱▱ 62%
📦 9.9 MB / 16.0 MB
🚀 3.1 MB/s
⏳ ETA 2s
```

5. **/diag** (owner only) — key present? API reachable? what size does the CDN report?

---

## 9 · Optional: ETA GIFs without hosting a file

Serverless cannot store files, but a GIF that already exists on Telegram is just
a `file_id`:

```bash
# 1. send assets/eta_download.gif to your bot, twice:
#    the second time with the caption  /gifid
# 2. the bot replies with a long id — paste it into config.js:
nano tgcloud/lib/config.js      # gifDownloadFileId: "CgACAgQAAxkBAAI…"
npx tgcloud push
```

Repeat with `assets/eta_upload.gif` → `gifUploadFileId`. The GIF is sent when the
transfer starts and deleted when the media arrives.

---

## 10 · Updating the bot

```bash
cd ~/typetube-downloader-bot
git pull
cd serverless-tgcloud
npm install          # only if package.json changed
npm test
npx tgcloud status
npx tgcloud push
```

`push` replaces the deployed modules with what is on disk. **Modules you deleted
locally are deleted in the cloud too** — that is the point, but it also means
"push from a fresh clone" is a legitimate way to clean up.

---

## 11 · Living with Termux

| Symptom | Fix |
|---|---|
| `npm` killed mid-install | `termux-wake-lock`, keep Termux in the foreground, retry |
| Session dies on screen off | Android settings → Termux → battery → *Unrestricted*; install `termux-api` and use `termux-wake-lock` |
| `EACCES` on `~/.npm` | `npm config set cache ~/.npm-cache` |
| `npx` slow on first call | it resolves the CLI once; afterwards it is cached |

---

## 12 · Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `npx tgcloud webhook` says *out of sync* | someone called `setWebhook` with the raw token | `npx tgcloud webhook sync` |
| Buttons say "This offer expired" | the KV entry passed its 1 h TTL | resend the link |
| `TASK_NOT_FOUND` | `tasks/deliver.js` was never pushed | plain `npx tgcloud push` |
| "not configured on this bot yet" | placeholder key in `config.js` | paste the real key, `push` |
| "file is too big" from Telegram | the source is > 20 MB for URL delivery and > 28 MB overall | pick a lower quality or 🎵 audio |
| Progress card frozen | the task was killed by the runtime | resend; lower `bufferMaxMb` |
| No `/diag` reply | `ownerId` is still 0 | `/id`, paste, `push` |
| `resolve: NO_KEY` in `/diag` | key missing/placeholder | `config.js` |

Deeper diagnostics:

```bash
npx tgcloud status
npx tgcloud tasks          # queue + schedules
npx tgcloud pull           # what the cloud actually has (writes into a temp dir)
```

---

## 13 · When you outgrow Serverless

You will know: users keep sending 40–90 MB videos, or ask for 1080p with sound
(muxing), or a site TypeTube cannot resolve. Then deploy the Python worker
instead of, not next to, this bot:

* **Render Web Service** (manual, not a Blueprint) → [`DEPLOY_RENDER.md`](DEPLOY_RENDER.md)
* **VPS with a local Bot API server** for true 2 GB uploads → [`DEPLOY_VPS.md`](DEPLOY_VPS.md)

Both give you ffmpeg, yt-dlp and 50 MB uploads. You cannot run both consumers on
one bot token without the documented `SET_WEBHOOK=false` hybrid, and the hybrid
is no longer recommended — see [`WHY_SERVERLESS_ONLY.md`](WHY_SERVERLESS_ONLY.md) §4.

---

## 14 · Copy-paste summary

```bash
# --- once, on the phone ---
pkg update -y && pkg install -y git nodejs-lts
termux-wake-lock
git clone https://github.com/iamrita-ai/typetube-downloader-bot.git
cd typetube-downloader-bot/serverless-tgcloud
npm install && npm test

nano tgcloud/lib/config.js          # ownerId + typetubeKey
export TGCLOUD_TOKEN="app<id>:<secret>"
npx tgcloud login

# --- deploy ---
npx tgcloud run handlers/message '{"chat":{"id":1},"from":{"id":1},"text":"/start"}'
npx tgcloud push
npx tgcloud webhook sync
npx tgcloud webhook                 # expect: in sync

# --- in Telegram ---
# /start, /id, /limits, /diag, then send a link and tap a format
```
