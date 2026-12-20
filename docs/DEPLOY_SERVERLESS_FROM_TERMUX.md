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
| A Serverless **CLI access token** | same screen → **CLI Access** → looks like `app9158973087:DhF2…` | ✅ |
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

> You never need to remember `cd serverless-tgcloud` again: every command below
> also works from the repository root as `./tgcloud.sh <command>` or
> `npm run <script>`.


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
npm test               # 81 checks, offline, ~1 second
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

  // optional: keep working when the first key is rejected
  typetubeKeyAlt: "",                  // a second TypeTube key
  typetubeBaseAlt: "",                 // its origin ("" = same as typetubeBase)
  fallbackResolvers: [],               // [{ name: "home", base: "https://…", key: "…" }]

  // optional: 2 GB uploads through the worker (see docs/MTProto_2GB.md)
  relayUrl: "",                        // e.g. "https://your-worker.onrender.com"
  relaySecret: "",                     // the worker's RELAY_SECRET
  relayMaxMb: 2000,

  // optional tuning: how long a silent download may be before the bot says so
  stallSeconds: 90,
  urlPatienceSeconds: 180,
  watchIntervalS: 45,
  watchMaxChecks: 12,
};
```

Save with `Ctrl+O`, `Enter`, `Ctrl+X`.

> **Only `ownerId` and `typetubeKey` matter on the first deploy.** Everything
> else has a working default: the start banner, the ETA GIFs, the buttons and the
> watchdog all work with no further setup.

> You do not have your numeric id yet? Deploy first with `ownerId: 0`, send
> `/id` to the bot, then edit this file and `push` again.

---

## 6 · Log the CLI in

> ⚠️ **`app<id>:<secret>` in these docs is a *shape*, not a value.** The angle
> brackets are placeholders. A real token is digits and letters only — it starts
> with the word `app`, then a **number**, then a colon, then the secret:
>
> ```
> app9158973087:DhF2IiIocUvJLyHI_UFVLczgdhjSazxU5QjN7qgnTXI
>    └────┬────┘ └──────────────┬───────────────┘
>     app id                secret
> ```
> Copying the placeholder yields exactly this error:
> `Error: TGCLOUD_TOKEN has invalid format. Expected "app<id>:<secret>".`

Interactive (simplest — the CLI saves it in `.tgcloud/`):

```bash
cd ~/typetube-downloader-bot/serverless-tgcloud   # ← must be this folder
npm run login
# paste YOUR token when it asks. Expect: "Linked to app<your-number>."
```

Non-interactive (CI, scripts):

```bash
export TGCLOUD_TOKEN="app9158973087:DhF2IiIocUvJLyHI_UFVLczgdhjSazxU5QjN7qgnTXI"   # your own values
```

**`TGCLOUD_TOKEN` always wins over the saved token** — the CLI even warns about
it. So after a successful `login`, either unset the broken variable:

```bash
unset TGCLOUD_TOKEN
```

…or export a correct one. A one-line sanity check:

```bash
echo "$TGCLOUD_TOKEN" | grep -qE '^app[0-9]+:.+$' && echo "token format OK" || echo "token format BAD"
```

If it says `BAD`, every command will fail with the error above, no matter what
else you fix.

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

> ⚠️ **Always run these from `serverless-tgcloud/`, and prefer `npm run …` over
> `npx tgcloud …`.** At the repository root there is no Node project (that folder
> is the Python worker), so `npx tgcloud` would download an **unrelated** npm
> package that happens to be called `tgcloud` — it has no `push`/`status`/`webhook`
> commands and prints `unknown command 'push'`. The `npm run` forms always use the
> CLI installed in this folder.

Now deploy (from **either** folder):

```bash
# inside serverless-tgcloud/:
npm run status          # what changed (first run may warn "No local snapshot")
npm run push            # handlers + tasks + lib, all of tgcloud/
npm run webhook:sync
npm run webhook         # must say: in sync

# all three at once:
npm run deploy

# ... or from the repository root, if that is where you are:
cd ~/typetube-downloader-bot
./tgcloud.sh deploy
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
   `resolve: ok` means downloads will work; `NETWORK` means the isolate could not
   reach the resolver and is worth one retry.
6. **/syncmenu** (owner only) — publishes the command menu to everyone and an
   extra owner list (`/diag /fileid /audience /broadcast`) in your own chat.
7. **/broadcast <text>** (owner only, needs `ownerId`) — message everyone who has
   pressed `/start`. It is paged (20 per run), re-queues itself until done, drops
   users who blocked the bot, and waits out any `retry_after`. `/audience` shows
   the count.

> Why a YouTube video sometimes refuses: Telegram cannot fetch `googlevideo.com`
> links at all (they are signed and IP-bound), so those downloads are streamed
> through the isolate and capped at 28 MB. That is a platform ceiling, not a bug —
> the bot says so instead of failing with a Telegram error.

### What you can send

* **One link** → the bot shows the formats it really has; you tap one.
* **Several links in one message**, or **a `.txt` file of links** → a queue. They
  download one after another; `/cancel` stops after the current file, `/continue`
  resumes, `/queue` shows what is left.
* **Google Drive** file links work (`drive.google.com/file/d/…`), and Docs/Sheets/
  Slides arrive as docx/xlsx/pptx. Folders cannot be downloaded — the bot says so.
* **Any file type**: video, audio, images (photos up to ~9 MB, larger ones as
  files), zip, pdf, apk, anything the source offers.
* **A link that is just a file** (`…/audio.m4b`, `…/pack.zip`, `…/shot.jpg` on any
  CDN) is downloaded straight away — no format card, because there is only one
  format. This is the fix for "links to download a file don't work".
* **Files above 28 MB** are refused with the real number — unless you configured
  the relay ([`MTProto_2GB.md`](MTProto_2GB.md)), in which case they are uploaded
  over MTProto by the worker, up to 2000 MB.

### What a download looks like, and why it cannot go quiet

```
tap a format
  → a progress widget appears at once (Bot API 10.4): a real bar inside the bubble
  → the bar moves with MB, %, MB/s and ETA; no caption churn, no "edited" mark
  → ⬆️ Uploading, then the file with its thumbnail and full details
```

If the platform or the client has no widgets yet, the same card is drawn as the
ETA GIF's caption, and as a plain text card after that — `progressStyle` in
config.js decides, and "auto" always picks the best available.

If the platform kills the task halfway, nothing can run to say so — but the bot
scheduled a **watchdog** task before it started. 90 seconds of silence and the
watchdog edits that same card into "⌛️ This is taking too long" and attaches a
**🔁 Retry** button for the exact same quality. A download now always ends with
either a file, an explicit error, or that card. `📊 Status` on a running job
answers with the live numbers without touching a message.

If you ever see rich cards degrade to plain text or the buttons lose their
colours, that is the runtime or the Telegram client being older than Bot API
10.x — the fallback is deliberate and nothing is broken.

---

## 9 · Optional: branding (start picture + ETA GIFs)

**Nothing to do.** `config.startImageUrl`, `gifDownloadUrl` and `gifUploadUrl`
already point at the repo's own assets on `raw.githubusercontent.com`, so the
`/start` banner and the animated ETA GIFs appear on a fresh deploy. Override them
only if you want your own artwork — Serverless cannot host files, but Telegram
already stores yours, and a `file_id` is free and weightless:

```bash
# 1. send a picture (or GIF) to your bot TWICE:
#    the second time with the caption   /fileid
# 2. the bot replies with something like  AgACAgQAAxkBAAI…
nano tgcloud/lib/config.js
#    startImageFileId: "AgACAgQAAxkBAAI…"     <- the /start banner
#    gifDownloadFileId: "CgACAgQAAxkBAAI…"    <- optional ETA animation
npm run push
```

A set `file_id` beats the default URL. If a `file_id` is ever wrong, `/start`
falls back to the text menu instead of failing — you cannot brick the bot with it.

### ETA GIFs (same mechanism)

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
| `Need to install the following packages: tgcloud@0.1.0-canary.0` then `unknown command 'push'` | you ran `npx tgcloud` **outside** `serverless-tgcloud/`; npm resolved an unrelated package with that name | `cd serverless-tgcloud` and use `npm run push`. Optional cleanup: `rm -rf ~/.npm/_npx` |
| `ENOENT … /typetube-downloader-bot/package.json` | `npm install` at the repository root (Python project, no Node manifest) | `cd serverless-tgcloud && npm install` |
| `TGCLOUD_TOKEN has invalid format` | placeholder pasted, or a stale/truncated value | `unset TGCLOUD_TOKEN` → `npx tgcloud login`, or export a real `app<number>:<secret>` |
| `Linked to app<id> (from env)` in `status` | the variable is winning over your login | same fix: `unset TGCLOUD_TOKEN` |
| `npm notice run typetube-serverless-frontdoor@1.0.0` | you are on the **old** code | `git pull && npm install && npm test` (v2 prints `typetube-serverless-bot@2.0.0`) |
| `status` lists `tgcloud/lib/forward.js` | same: stale clone | `git pull`; that file is gone in v2. `config.js` now exports the v1 names so it can no longer abort `push`, but delete it anyway |
| `npx tgcloud webhook` says *out of sync* | someone called `setWebhook` with the raw token | `npx tgcloud webhook sync` |
| Buttons say "This offer expired" | the KV entry passed its 1 h TTL | resend the link |
| `TASK_NOT_FOUND` | `tasks/deliver.js` was never pushed | plain `npx tgcloud push` |
| "not configured on this bot yet" | placeholder key in `config.js` | paste the real key, `push` |
| "file is too big" from Telegram | the source is > 20 MB for URL delivery and > 28 MB overall | pick a lower quality or 🎵 audio |
| Progress card frozen | the task was killed by the runtime | resend; lower `bufferMaxMb` |
| No `/diag` reply | `ownerId` is still 0 | `/id`, paste, `push` |
| `resolve: NO_KEY` in `/diag` | key missing/placeholder | `config.js` |

**Git giving you trouble?** Install v2 without git at all, into a clean folder:

```bash
curl -fsSL https://raw.githubusercontent.com/iamrita-ai/typetube-downloader-bot/main/scripts/install_serverless_fresh.sh | bash
# -> ~/typetube-serverless-v2, CLI installed, tests run, next steps printed
```

**Guaranteed, one line, no git, no scripts** — replaces `tgcloud/` and
`package.json` in the folder you are standing in (your `.tgcloud` login and a
filled `config.js` survive):

```bash
[ -f tgcloud/lib/config.js ] && grep -q ownerId tgcloud/lib/config.js && cp tgcloud/lib/config.js /tmp/oldcfg.js; rm -rf tgcloud && T=$(mktemp -d) && curl -fsSL https://codeload.github.com/iamrita-ai/typetube-downloader-bot/tar.gz/refs/heads/main | tar xz -C "$T" && cp -R "$T"/typetube-downloader-bot-main/serverless-tgcloud/tgcloud . && cp "$T"/typetube-downloader-bot-main/serverless-tgcloud/package.json "$T"/typetube-downloader-bot-main/serverless-tgcloud/package-lock.json . && rm -rf "$T" && [ -f /tmp/oldcfg.js ] && cp /tmp/oldcfg.js tgcloud/lib/config.js; npm install --no-audit --no-fund && ls tgcloud/lib
```

Expect **10 files** in `tgcloud/lib` and **no `forward.js`**; then
`npx tgcloud push` lists 13 modules.

Is the clone itself the problem? One command tells you:

```bash
cd ~/typetube-downloader-bot
bash scripts/check_serverless_tree.sh          # diagnose
bash scripts/check_serverless_tree.sh --fix    # repair a git clone
```

It checks the commit, the package name (`typetube-serverless-bot` = v2), all 13
v2 modules, that `tgcloud/lib/forward.js` is gone, and whether `config.js` still
holds placeholders. Stale trees are the #1 cause of
`does not provide an export named 'FORWARD_TIMEOUT_MS'`.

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
# either log in interactively ...
npx tgcloud login

# ... or export a REAL token (never the placeholder, never in a git repo)
# export TGCLOUD_TOKEN="app9158973087:DhF2…"
unset TGCLOUD_TOKEN   # unset it if you used login and a stale value is in the way

# --- deploy ---
npx tgcloud run handlers/message '{"chat":{"id":1},"from":{"id":1},"text":"/start"}'
npx tgcloud push
npx tgcloud webhook sync
npx tgcloud webhook                 # expect: in sync

# --- in Telegram ---
# /start, /id, /limits, /diag, then send a link and tap a format
```
