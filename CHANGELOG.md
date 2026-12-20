# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased] — Telegram Serverless only (v2)

### Fixed (links that point straight at a file now work)

- **`du2.devuploads.com/d/<token>/Stuart_Bray_-_Broken_.m4b` and friends.**
  A URL that *is* the file is no longer sent to a resolver: `lib/direct.js` spots
  known media/archive extensions, probes the URL (HEAD, then a one-byte ranged
  GET), reads `content-type`/`content-disposition`, and hands the file to the
  normal pipeline with the right method (`sendAudio` for `.m4b`, `sendVideo`,
  `sendPhoto`, `sendDocument`). A single-file link is delivered immediately —
  there is no format to choose.
- The same sniff runs as a **fallback after a failed resolve**, so an unknown CDN
  that answers with real bytes (a signed `.mp4`, a `.zip` behind a token) is
  delivered instead of refused. `text/html` is never mistaken for a file.
- Keyless attempt: with no `typetubeKey` the bot now tries the HTTP API
  anonymously (`typetubeKeyless`) before reporting `NO_KEY`.
- A rate-limited resolver is reported as **"the resolver is busy — try again in a
  minute"** (`code: BUSY`) instead of "could not read that link".

### Added (the 2 GB path now reports its own health)

- **`GET /relay/health`** on the worker: `{ok, mtproto, reason, max_mb}` — the one question an
  isolate cannot answer alone. Same `X-Relay-Secret` as `POST /relay`, no credential ever echoed.
- **`relayProbe()`** in the bot: `/diag` now says `relay: reachable — MTProto up to 2000 MB ✅`,
  `relay: set but MT_API_ID is missing ❌`, `secret rejected (403)`, or `unreachable — …`
  instead of merely echoing that a URL is configured.
- 4 endpoint tests (`tests/test_relay_endpoint.py`) + 2 flow tests → **83 JS checks, 98 Python**.

### Documented (no false promises)

- `docs/MTProto_2GB.md` §2c compares the cited repo module by module: it is a Docker/Render
  Python service (78 files, zero JS) whose MTProto uploader is already ported here; §2d gives the
  three commands that prove the relay works end to end.
- `docs/MTProto_2GB.md` §2b answers "why not put `API_ID`/`API_HASH` in the
  tgcloud environment": the CLI has no env store (12 commands, listed) and MTProto
  is TCP, which an isolate cannot open. TypeTube's public key-less tier is a
  **TAP socket** (`tap://…:8443`), so its 60/min · 1500/day allowance is not
  reachable from Serverless either — only the HTTP API is, with or without a key.
- `.env.example` now documents `MT_API_ID`, `MT_API_HASH`, `MT_MAX_MB`,
  `RELAY_SECRET` for the worker, where those values actually work.
- 83 JavaScript checks (was 76), 98 Python.

### Added (any file, many links, Google Drive, and a real 2 GB path)

- **Every file type.** Streams are classified (`lib/media.js#classify`) and sent
  with the right method: `sendVideo`, `sendAudio`, `sendPhoto` (≤ 9 MB, else
  `sendDocument`) and `sendDocument` for zip/pdf/apk/anything else. The pipeline
  still routes by size, so a 3 MB zip arrives instantly by URL and a 24 MB one is
  streamed.
- **Serial queue** (`lib/queue.js` + `tasks/queue_run.js`): send several links at
  once — or a **`.txt` full of links** — and they download one file at a time.
  Each item resolves, picks the best format that really exists, and only starts
  after the previous file has landed. Commands/cards: `/queue`, `/cancel`
  (⏹ stop after the current file), `/continue` (▶️ resume), ⏸ Pause and 🗑 Drop
  buttons. A stalled item is marked failed so the queue can never freeze.
- **Google Drive / Docs / Sheets / Slides** (`lib/googledrive.js`): file links are
  turned into a direct `drive.usercontent.google.com` download (including the
  `confirm`/`uuid` token Google asks for on big files), Docs/Sheets/Slides are
  exported as docx/xlsx/pptx, folders are refused with a sentence that makes
  sense. Drive hosts are IP-bound, so they are always streamed, never handed to
  Telegram.
- **HTML widgets for progress** (`lib/widget.js`, Bot API 10.4 `sendWidget`): the
  progress bar is now drawn *inside the message bubble* — max ~90 px of HTML with
  inline CSS/JS reading `TelegramWidget.chatData`, moved by
  `editMessageWidgetData`. No caption churn, no "edited" mark. `progressStyle`
  selects `auto` (widget → GIF → text), `widget`, `gif` or `text`; every path
  degrades into the next, so no client is left without a card.
- **The honest 2 GB path**: `app/services/mtproto_uploader.py` (Pyrogram, 2000 MB)
  + `POST /relay` in the worker + `lib/relay.js` in the bot. Configure
  `MT_API_ID`/`MT_API_HASH`/`RELAY_SECRET` and `config.relayUrl`, and files above
  the isolate ceiling are handed to the worker, which uploads them over MTProto.
  Leave it unset and the bot refuses big files with real numbers, exactly as
  before. See [`docs/MTProto_2GB.md`](docs/MTProto_2GB.md).
- `/diag` now reports the engine chain and the relay state.
- 76 JavaScript checks (was 64) + 8 Python checks for the MTProto module.

### Fixed

- A queue that hits a failure, a size refusal or a stall keeps walking instead of
  stopping at the bad link.
- The progress bar advances whenever it moves by 10 points, not only on the
  3-second flood clock — a fast file no longer sits at 0 % until it finishes.

### Added (a download can no longer fail silently)

- **`lib/jobs.js` + `tasks/watch.js` — a watchdog for long downloads.** The
  delivery writes a KV heartbeat on every progress tick; a watchdog task reads it
  later and can tell three cases apart: still moving (stay silent, check again),
  finished (the file already spoke), stalled (edit the same card into
  "⌛️ This is taking too long" with a **🔁 Retry** button that re-runs the exact
  same choice). Tunables: `stallSeconds` (90), `urlPatienceSeconds` (180),
  `watchIntervalS` (45), `watchMaxChecks` (12).
- **Live progress in the ETA GIF's caption.** The download/upload animation is
  now the progress card itself — `editMessageCaption` keeps MB, %, speed and ETA
  moving inside it, and the previous text/photo card is deleted so the GIF *is*
  the card. Delivered videos carry `show_caption_above_media: true`, so the
  title/quality line sits above the media and the thumbnail is the first thing
  visible.
- **📊 Status button** (`s:<jobId>`) on the running card: answers the tap with
  `⏳ downloading · 3.0 MB / 9.0 MB · 42s elapsed` without touching a message.
- **Rich messages** (Bot API 10.1+ `sendRichMessage`) for `/start`, `/help`,
  `/limits`, `/about` and the resolve card: real `<table>`, expandable
  `<blockquote>`, `<details>`, `<hr>`, and the source thumbnail as a `<figure>`
  block on top of the card. `lib/rich.js` falls back to plain `parse_mode=HTML`
  the moment the runtime refuses one, so an old platform costs nothing.
- **Coloured + disabled buttons** (Bot API 10.3+): `style: "primary"` for video,
  `"success"` for audio and the Retry button, `"danger"` for Cancel; the chosen
  format on a running job is a `disabled` button so it cannot be tapped twice.
- **`write_access_allowed` greeting** (Bot API 10.5): when the owner invites
  people with `https://t.me/botinvite/<bot>`, the bot greets each of them
  immediately and adds them to the broadcast audience.
- **Engine fallback chain** in `lib/typetube.js`: primary key → `typetubeKeyAlt`
  (with `typetubeBaseAlt`) → any number of `fallbackResolvers`
  (`[{name, base, key}]`) that speak the same `GET /resolve?url=` JSON. Each
  attempt is recorded, `/diag` shows `engine chain: …` and `via <engine>`, and
  the owner alert lists `typetube=UNAUTHORIZED, typetube-alt=OK`.
- `lib/surface.js` — the progress message abstraction (photo → GIF → text), so
  delivery never depends on cosmetics working.
- 64 checks (was 54), including the watchdog, the GIF caption, the rich-message
  fallback, styled/disabled buttons, the invite greeting and the engine chain.

### Fixed (progress used to lie by omission)

- The queued "Preparing…" card is replaced by a real card that counts elapsed
  seconds, so a slow source never looks like a dead bot.
- `/limits`, `/help` and `/about` no longer depend on emoji-heavy ASCII art: the
  numbers are a `<pre>` band table in plain mode and a `<table>` in rich mode.

### Added

- **`serverless-tgcloud/` is now the whole bot**, not a front door: it resolves
  links with TypeTube REST, delivers video/audio (by URL ≤ 19 MB, streamed
  through the isolate ≤ 28 MB), renders a real progress card (MB done/total, %,
  MB/s, ETA), cleans it up, and reports failures to the owner instantly.
- `tgcloud/tasks/deliver.js` — delivery runs as a background task, so a button
  tap never waits on the network; re-queues itself once on a Bot API 429 using
  `retry_after`.
- KV-backed selections (`lib/state.js`) with a 1 h TTL and an atomic per-user
  throttle, plus optional ETA GIFs by `file_id` (`/gifid`).
- `npm test` in `serverless-tgcloud/` — 64 checks (unit + end-to-end flow) against
  a stub `sdk`, no network needed.
- `docs/WHY_SERVERLESS_ONLY.md` — the measured limits behind the 19 MB / 28 MB
  ceilings, the three deployment shapes, and what changed after the earlier
  "deploy both services" advice.

### Changed

- Documentation no longer requires a Python worker for a Serverless deploy:
  `docs/DEPLOY_SERVERLESS_FROM_TERMUX.md`, `docs/DEPLOY_TELEGRAM_SERVERLESS.md`,
  `docs/README.md` and the root `README.md` were rewritten around
  **Serverless-only**, with the worker framed as the path for > 28 MB.
- `docs/DEPLOY_RENDER.md` leads with manual **New → Web Service** creation;
  Blueprints (and any background-worker service type) are now optional notes.
- README carries an explicit runtime ↔ max-file ↔ ffmpeg table instead of the
  old "Serverless cannot do this" claim.

### Removed

- `serverless-tgcloud/tgcloud/lib/forward.js` and the `WORKER_URL` /
  `WEBHOOK_SECRET` requirement — the Serverless project no longer forwards
  updates anywhere.

### Fixed

- Docs no longer show a copy-pastable placeholder as if it were syntax:
  `app<id>:<secret>` is now explained as a *shape* with a real-looking example,
  plus the exact error it causes (`TGCLOUD_TOKEN has invalid format`), the note
  that `TGCLOUD_TOKEN` overrides `tgcloud login`, and `unset TGCLOUD_TOKEN` as
  the fix.
- `scripts/termux_serverless_deploy.sh` validates the token shape
  (`^app[0-9]+:[A-Za-z0-9_-]+$`) before doing anything, and prints a fix line
  instead of letting the CLI fail later.
- Troubleshooting gained the stale-clone signature (`typetube-serverless-frontdoor@1.0.0`,
  `tgcloud/lib/forward.js` in `status`) → `git pull && npm install && npm test`.

### Changed (limits are clamped, not wished away)

- `lib/delivery.js` exports `HARD_URL_CAP_MB` (20) and `HARD_BUFFER_CAP_MB` (30)
  and clamps `urlDeliveryMaxMb` / `bufferMaxMb` to them, so a `bufferMaxMb: 2048`
  produces an honest refusal instead of an out-of-memory death mid-transfer.
- `docs/WHY_SERVERLESS_ONLY.md` gained a "why not just set 2048 MB" section with
  the arithmetic (68× the response cap, 16× the heap, 50 MB public upload cap).

### Added (`scripts/check_serverless_tree.sh`)

- One command answers "is my clone really v2?": prints the remote, branch and
  commit, checks the package name, the 13 v2 modules, the absence of
  `lib/forward.js`, whether `config.js` still holds placeholders or the v1
  `WORKER_URL`, and whether the CLI is installed.
- Distinguishes a *stale tree* (must be repaired) from *unfilled config*
  (tree is fine, two values missing), and `--fix` repairs a git clone with
  `fetch` + `reset --hard origin/main` + `clean`.

### Added (`scripts/install_serverless_fresh.sh`)

- Git-free install: downloads the current `main` tarball, verifies it is really v2
  (package name, no `lib/forward.js`, `tasks/deliver.js` present), installs the CLI
  and runs the 40 checks — into a clean folder, so a stale checkout cannot poison
  the deploy. Runnable straight from a raw URL, which means it works even from
  inside the broken clone:
  `curl -fsSL .../scripts/install_serverless_fresh.sh | bash`

### Added (`scripts/replace_with_v2.sh`)

- Replaces a stale v1 project **in place**: same path, so existing commands keep
  working. Keeps `.tgcloud/` (CLI login) and carries over a filled-in
  `typetubeKey` / `ownerId`, backs the old tree up next to it, verifies the
  archive is really v2 before touching anything, runs the 40 checks.
- `--push` mode skips the install when the folder is already v2 and goes straight
  to `push` + `webhook sync` + `webhook`, refusing to deploy if the config is
  still placeholder-only.

### Fixed (YouTube links could never be delivered by URL)

- **`Bad Request: failed to get HTTP URL content`** — `googlevideo.com` URLs are
  signed and IP-bound, so Telegram's fetchers get a 403. `lib/delivery.js` gained
  `needsDirectFetch()` (googlevideo, ytimg, ggpht, googleusercontent, akamaized)
  and `decide()` takes `forceBuffer`, so those links are streamed and uploaded
  instead of handed over. A URL-delivery failure now also falls back to streaming
  (`DeliveryError.urlFetchFailed`) instead of ending the job.
- `resolve()` retries once on a `NETWORK` failure — a dropped connection in the
  isolate no longer kills the request.

### Added (menu, broadcast, artwork out of the box)

- `lib/menu.js` + `/syncmenu`: publishes the public command list and an
  owner-only list in the owner's chat, and sets the menu button.
- `lib/audience.js` + `tasks/broadcast.js` + `/broadcast`, `/audience`: paged
  broadcasts that drop blocked users, honour `retry_after`, and report totals.
- `config.startImageUrl` / `gifDownloadUrl` / `gifUploadUrl` default to this
  repo's assets on `raw.githubusercontent.com`, so the `/start` banner and the
  ETA GIFs work with no setup; a `file_id` still wins when provided.
- The limits panel now uses a monospace table and blockquotes.

### Fixed (downloads were broken on the real platform)

- **`AbortSignal is not defined`** — every resolve failed with `code: NETWORK`
  because the isolate has no `AbortSignal`. All timeouts now go through
  `lib/env.js → timeoutSignal()`, which feature-detects `AbortSignal.timeout`,
  then `AbortController`, then falls back to `undefined` (a legal `fetch` option).
  Regression test deletes `globalThis.AbortSignal` and resolves a link anyway.

### Added (interface rework)

- `lib/cards.js`: every text and keyboard in one place — welcome, help, limits,
  id, about, resolve card, quality keyboard (rows of two + **✖ Cancel**).
- `/start` now sends a **picture** (`config.startImageFileId`, captured with the
  new owner command `/fileid`) with the menu as its caption, and falls back to
  text if the `file_id` is stale.
- Inline menu everywhere: **📥 How it works · 📊 Limits · 🆔 My id**, plus
  **🩺 Diagnostics** for the owner; panels are edited in place (`h:` callbacks),
  cancelling deletes the message.
- Delivered videos carry the **source thumbnail** (`thumbnail`, with a retry
  without it if Telegram refuses the image) and the chosen quality in the
  caption, plus a back-link to the source.
- `assets/start_banner.png`: 16:9 dark-blue banner for `/start`.
- 46 checks (was 40), including the missing-`AbortSignal` regression, thumbnail
  fallback, start-picture fallback and owner-only diagnostics.

### Fixed (`npm test` on Node 22+)

- `test/run-tests.mjs` passed a **directory** to `node --test`. Node 22 changed
  that: the folder is treated as a test file, so `npm test` printed one synthetic
  failure (`test at test:1:1 ✖ test — 'test failed'`) and exited non-zero even
  though every check passes. The runner now passes the explicit `test/*.test.mjs`
  files, which behaves identically on Node 18, 20, 22 and 24.
- Verified: 40 checks (23 unit + 17 flow), `# fail 0` under both Node 20.20 and
  Node 22.24.

### Added (root entry point — the folder no longer matters)

- `package.json` at the repository root: `npm install` also installs the
  Serverless subproject (postinstall), and `npm run push|deploy|webhook|status|…`
  delegate into `serverless-tgcloud/`. With a local `.bin/tgcloud` present, even
  a bare `npx tgcloud` at the root resolves **our** CLI (0.3.0) instead of the
  unrelated npm package with the same name.
- `tgcloud.sh` at the repository root: `./tgcloud.sh push`, `./tgcloud.sh webhook
  sync`, `./tgcloud.sh deploy` — it `cd`s for you and installs the CLI on first
  use.

### Added (npx-free scripts)

- `npm run doctor` (CLI version + tests), `npm run deploy`
  (`push` → `webhook sync` → `webhook`), plus the existing `push` / `status` /
  `webhook:sync` / `webhook` / `login` / `smoke`. They always use the CLI in
  `serverless-tgcloud/node_modules`, so `npx` can no longer resolve the
  **unrelated** npm package called `tgcloud` (which has no `push`/`webhook`
  commands). Documented, with the root-folder `ENOENT package.json` pitfall.

### Fixed (legacy exports in `config.js`)

- `tgcloud/lib/config.js` now also exports the **v1 names**:
  `FORWARD_TIMEOUT_MS` (default `4000`), `WORKER_URL`, `WEBHOOK_SECRET`,
  `FORWARD_UPDATES` (default `false`) plus `BOT_USERNAME`, `OWNER_ID`,
  `URL_DELIVERY_MAX_MB`, `BUFFER_MAX_MB`, … as aliases of the `config` object.
  `tgcloud push` parses *every* file under `tgcloud/`, so a leftover v1
  `lib/forward.js` used to abort the whole deploy with
  `does not provide an export named 'FORWARD_TIMEOUT_MS'`. It no longer can.
- New `config` keys `forwardTimeoutMs`, `workerUrl`, `webhookSecret`,
  `forwardUpdates` document that nothing in v2 forwards anywhere (they are inert
  defaults).
- Two tests: the legacy names exist and are wired to `config`, and a real v1
  `forward.js` module imports cleanly against the current `config.js` (40 checks).

### Earlier docs pass
- **`docs/DEPLOY_SERVERLESS_FROM_TERMUX.md`** — the phone-only path: deploy the bot to
  **Telegram Serverless** *from* Termux (Termux = CLI workstation, Telegram = runtime),
  including publishing the Python worker from the phone's browser, `tgcloud login/push/
  webhook sync`, verification, updating, rollback and a Termux-specific troubleshooting table.
- **`scripts/termux_serverless_deploy.sh`** — guided deploy: checks Node ≥ 18, installs the
  project-local CLI, refuses to run with placeholder config, verifies credentials, dry-runs a
  handler, then pushes and syncs the webhook. Supports `--check` for validation only.
- **`docs/README.md`** — a documentation index with a decision tree so "Termux" is never
  ambiguous again.

### Changed (earlier docs pass)
- `docs/DEPLOY_TERMUX.md` is now explicitly *"run the Python worker on the phone"* with a
  banner pointing to the Serverless-from-Termux guide (and the one-consumer-per-token warning).
- `docs/DEPLOY_TELEGRAM_SERVERLESS.md` uses the real CLI flow (`npm install`, `tgcloud login`,
  `tgcloud run` before `push`, `tgcloud webhook sync`) and links the Termux variant.
- `serverless-tgcloud/README.md` gained the Termux quick path and the script reference.
- README deployment table now separates "Serverless deployed from Termux" from "worker on
  Termux".

## [1.1.0] — 2026-12-16

### Added
- **Third engine stage.** The chain is now `TypeTube (Python SDK) → typetube (Node
  SDK) → yt-dlp`. The middle stage is a new bridge (`bridge/typetube_node/`) that runs the
  JavaScript [`typetube`](https://github.com/botstelegram7-cmyk/typetube) SDK as a child
  process and streams NDJSON progress back, so the ETA card shows real
  `downloadedBytes`/`totalBytes` no matter which engine did the work.
- **Boot probe for the Node engine.** The upstream project advertises keyless public
  access, but `typetube@4.x` rejects anonymous requests ("API key or token is
  required"). The bot therefore probes once at startup, reuses `TYPETUBE_API_KEY` (or
  `TYPETUBE_NODE_API_KEY`), and disables the engine with a visible reason instead of
  burning a round trip on every job. `TYPETUBE_NODE_KEYLESS=true` forces attempts.
- **Owner-only engine telemetry.** Per-engine ok/fail counters, success rate,
  consecutive-failure streak and last error, persisted in the store and rendered by the
  new **`/engines`** command and the 🧩 Engines button in `/owner`.
- **Instant failure alarms** for the owner: 🚨 `ENGINE DEGRADED` after
  `ENGINE_ALERT_THRESHOLD` consecutive failures (cooldown-protected), 🚨
  `ALL ENGINES FAILED` when a job dies on every engine, and 🔌 `ENGINE STATE` when the
  chain's availability changes.
- `BaseEngine.detail` so any engine can explain *why* it is unavailable.
- Docker image now installs Node.js 18 + bridge dependencies; CI gained a `bridge` job
  that runs `npm ci`, a syntax check and a live probe.
- 27 new tests (86 total) covering the bridge contract, probe verdicts, failure
  translation, engine statistics and alert escalation.

### Changed
- `Pipeline` accepts an `observer` and reports every attempt; `DownloadError` carries
  `all_failed` so the owner report can escalate to a critical banner.

## [1.0.0] — 2026-12-16

### Added
- Dual-engine pipeline: TypeTube SDK first, transparent **yt-dlp** fallback with a
  per-attempt audit trail.
- Live **ETA card**: circular gauge, block bar, percentage, `done MB of total MB`,
  speed and countdown — one message, edited in place.
- Anti-flood delay (`PROGRESS_INTERVAL`, default 9 s, clamped 3–120 s) plus automatic
  `TelegramRetryAfter` obedience.
- Animated ETA mode: bundled blue/green spinner GIFs with a live-edited caption.
- Uploads up to **2 GB** with a self-hosted Bot API server; automatic `ffmpeg -c copy`
  splitting down to the public 50 MB ceiling.
- Owner-only console (`/owner`, `/stats`, `/jobs`, `/logs`, `/quota`, `/broadcast`) and
  automatic crash/job DMs. Users never see backend detail.
- Per-user cooldown, daily quota, single-job lock and a global concurrency semaphore.
- Webhook mode with `WEBHOOK_SECRET` verification, `/healthz` probe and a landing page;
  polling mode for Termux/local.
- `SET_WEBHOOK=false` worker mode for the Telegram Serverless front door.
- Deep links: `t.me/<bot>?start=<url>` jumps straight to the format menu.
- Documentation: Render, Termux, VPS + systemd, Telegram Serverless, configuration,
  architecture, progress internals and troubleshooting.
- 59 unit tests, ruff config, CI workflow, Dockerfile, `render.yaml`, `docker-compose.yml`.

[1.1.0]: https://github.com/iamrita-ai/typetube-downloader-bot/releases/tag/v1.1.0
[1.0.0]: https://github.com/iamrita-ai/typetube-downloader-bot/releases/tag/v1.0.0
