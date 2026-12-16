# 📱➜☁️ Deploy to **Telegram Serverless** using **Termux** (phone only, no PC)

This is the guide for: *"I only have my Android phone. I want my bot's backend to run on
**Telegram's own infrastructure** (Telegram Serverless / `tgcloud`), and I want to deploy it
from Termux."*

Termux here is your **workstation** — the terminal that runs the `tgcloud` CLI, uploads the
code and points the webhook. Termux is **not** the runtime.

> 🧭 **Two different Termux guides — pick the right one**
>
> | You want | Guide |
> |---|---|
> | Deploy to **Telegram Serverless** from your phone (Termux = CLI) | **this page** |
> | Run the **Python download worker** on the phone itself (24×7 polling) | [DEPLOY_TERMUX.md](DEPLOY_TERMUX.md) |

---

## 0 · Read this first: what can actually live on Serverless

Telegram Serverless runs **JavaScript modules in V8 isolates** on Telegram's side. It has
**no filesystem, no npm packages, no shell and no bot file uploads**. So the split for this
bot is fixed — and this is the honest part most tutorials skip:

| Piece | Where it runs | Why |
|---|---|---|
| Menus, `/start`, `/help`, `/id`, inline buttons | **Telegram Serverless** (`tgcloud/`) | pure event handling, no I/O |
| The bot's webhook front door | **Telegram Serverless** | Telegram hosts it; no URL to maintain |
| Download · mux · split · upload · ETA card | **Python worker** (Render / VPS / your phone) | needs ffmpeg, yt-dlp and disk |

So "deploy on Telegram Serverless through Termux" = **deploy the serverless front door from
your phone**, with the Python worker already published somewhere reachable by HTTPS.

👉 **Step 1 below deploys the worker.** It is a 5-minute Render Blueprint or a Termux run —
either way, do it before you touch `tgcloud`, because the front door needs its URL.

---

## 1 · Publish the Python worker (pick one)

### Option A — Render, from the phone's browser (recommended)

1. Open <https://dashboard.render.com/blueprints> in the phone browser → **New Blueprint**.
2. Connect GitHub, pick your fork of this repo, paste the secrets (`BOT_TOKEN`, `OWNER_ID`,
   `TYPETUBE_API_KEY`) and `PUBLIC_BASE_URL=https://<service>.onrender.com`.
3. Wait for **Live**, then open `https://<service>.onrender.com/healthz`.
   You want `{"status":"ok", ...}`.
4. In **Environment**, add:

```ini
SET_WEBHOOK    = false     # the Serverless front door owns the webhook
WEBHOOK_SECRET = <a long random string, SAME value as config.js step 4>
```

   Then **Manual Deploy → Deploy latest commit**.

Full detail: [DEPLOY_RENDER.md](DEPLOY_RENDER.md).

### Option B — the worker on the phone itself

Follow [DEPLOY_TERMUX.md](DEPLOY_TERMUX.md) in `MODE=polling`. ⚠️ In that mode the phone
owns the webhook, so you **cannot** also enable the Serverless front door for the same bot
(one consumer per token). Use Option A if you want the Serverless deploy.

---

## 2 · Install Termux and the tools

> Use **Termux from F-Droid** (<https://f-droid.org/packages/com.termux/>). The Play Store
> build is stale and its `pkg` repos are broken.

```bash
pkg update -y && pkg upgrade -y
pkg install -y nodejs git nano openssl ca-certificates
```

Check Node — the CLI needs **18 or newer**:

```bash
node -v      # v20.x or v22.x is fine
npm -v
```

If `node -v` prints something older than 18:

```bash
pkg install -y nodejs-lts     # LTS line
pkg upgrade -y nodejs         # or upgrade the current line
```

Troubleshooting `pkg` itself:

```bash
termux-change-repo            # pick a mirror near you (India: default works)
```

---

## 3 · Clone this repository

```bash
cd $HOME
git clone https://github.com/iamrita-ai/typetube-downloader-bot.git
cd typetube-downloader-bot/serverless-tgcloud
```

**Editing files on a phone:** `nano` is installed, but the easiest way to paste is the Termux
keyboard bar → **Paste** (long-press the terminal → *Paste*). Save with `CTRL+O` → `Enter`,
exit with `CTRL+X`.

---

## 4 · Install the Serverless CLI and configure the front door

The CLI is a project-local dev dependency (already declared in
`serverless-tgcloud/package.json`), so we never need `npm -g`:

```bash
npm install                 # installs @tgcloud/cli locally
npx tgcloud --version       # -> prints the CLI version
```

Now fill in the three values the module needs:

```bash
nano tgcloud/lib/config.js
```

```js
// Public webhook URL of the Python worker (step 1)
export const WORKER_URL = "https://<your-service>.onrender.com/webhook";

// Must be byte-for-byte identical to WEBHOOK_SECRET on the worker
export const WEBHOOK_SECRET = "<the same long random string>";

// Bot username without the @, used for deep-link hand-off buttons
export const BOT_USERNAME = "your_bot_username";

export const FORWARD_UPDATES = true;
export const FORWARD_TIMEOUT_MS = 4000;
```

Generate a strong secret without leaving the phone:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

> 🔐 This file contains a secret. It is safe to keep locally, but **never commit it** with a
> real value — `.gitignore` already protects `.tgcloud/`, and the repo ships placeholders.

---

## 5 · Turn on Serverless and link the bot

1. In Telegram: **@BotFather → your bot → Serverless → Enable**.
2. Same menu → **CLI Access → Access token**. It looks like `app<id>:<secret>` and is a
   **different token from your bot token** — do not mix them up.
3. Back in Termux:

```bash
npx tgcloud login
# paste the app<id>:<secret> token when prompted
```

Non-interactive alternative (useful in scripts or CI):

```bash
export TGCLOUD_TOKEN="app<id>:<secret>"
```

The token is stored inside `serverless-tgcloud/.tgcloud/`. Lock it down:

```bash
chmod 600 .tgcloud/* 2>/dev/null
ls -a .tgcloud         # token file lives here, git-ignored
```

Confirm the project is linked:

```bash
npx tgcloud status
```

---

## 6 · Dry run before you publish

Run one handler **on the platform, with your local files** — nothing is deployed:

```bash
npx tgcloud run handlers/message \
  '{"chat":{"id":1},"from":{"id":1},"text":"/start"}'
```

You should see the handler's `console.log` output, its return value and the duration. Then
see exactly what would be uploaded:

```bash
npx tgcloud diff
```

> ℹ️ **First-run quirk:** on a fresh clone `status` may print *"No local snapshot. Run
> "tgcloud pull" or "tgcloud fetch" first."* — that is normal. `status` and `diff` compare
> your files against a local reference copy of the cloud, so:
>
> * `npx tgcloud fetch` → refresh that reference copy **without** touching your files
> * `npx tgcloud pull` → overwrite your local files with the cloud state (careful)
> * your very first `push` creates the snapshot

---

## 7 · Deploy

```bash
npx tgcloud push
```

`push` uploads every changed module atomically (options: `push tgcloud/handlers/message.js`
to send specific files, `--dry-run` to preview, `--force` to override a conflict). Then point
Telegram's webhook at the cloud so updates actually arrive:

```bash
npx tgcloud webhook sync
```

`webhook sync` re-points the webhook and refreshes `allowed_updates` from the handlers you
deployed. Verify:

```bash
npx tgcloud webhook     # show url / allowed updates / in-sync state
npx tgcloud status      # overall project status
```

You want:

```
Webhook:
  url: https://...            ✓ in sync with your deployed handlers
```

> There is no `schema.js` in this project (the front door is stateless), so `migrate` is not
> needed. If you later add a database, `push` then `npx tgcloud migrate`.

---

## 8 · End-to-end check

1. Telegram → your bot → **/start** → the **Serverless** handler replies (instant, no worker).
2. **/help** and **/id** — also served by Telegram.
3. Tap a demo button / send a media link:
   * with the **deep-link hand-off**, you land in the worker's format menu;
   * with **update forwarding**, the Serverless handler `POST`s the update to
     `WORKER_URL` and the worker answers.
4. Pick a quality → the **ETA card** appears (that card is produced by the Python worker,
   because only it can download and upload).
5. As the owner, run **`/engines`** and **`/stats`** in the bot: they must reach the worker,
   which proves the front door is forwarding correctly.

---

## 9 · …but which pattern did I just deploy?

Both are already wired in `tgcloud/lib/forward.js`:

| Pattern | What happens | When to use |
|---|---|---|
| **Deep-link hand-off** (best) | Serverless answers the cheap commands and builds `https://t.me/<bot>?start=<url>` buttons. The worker handles `/start <url>` and owns the whole download flow. | Always — no proxies, no timeouts, no conflicts |
| **Update forwarding** | Serverless `POST`s the raw Update to `WORKER_URL` with the secret header and returns fast. | When you want the front door to be the only webhook owner |

Requirements for both: worker has `SET_WEBHOOK=false` and the same `WEBHOOK_SECRET`.

---

## 10 · Updating, rollback and recovery

```bash
cd $HOME/typetube-downloader-bot
git pull                                   # new version of the module
cd serverless-tgcloud
npx tgcloud status                         # what changed?
npx tgcloud push                           # deploy
npx tgcloud webhook sync                   # re-sync if handlers changed
```

| Situation | Command |
|---|---|
| Someone else deployed first (`push` refuses) | `npx tgcloud pull` then `push` |
| Local copy is wrong, cloud is right | `npx tgcloud pull --force` |
| Throw away local edits | `npx tgcloud reset` |
| Refresh the reference copy without touching files | `npx tgcloud fetch` |
| See module-level differences | `npx tgcloud diff` |
| One-off run of a local module | `npx tgcloud run handlers/message '{...}'` |
| See every command the CLI has | `npx tgcloud --help` · `npx tgcloud completion bash` |
| Upgrade the CLI | `npx tgcloud upgrade` |

---

## 11 · Living with Termux (phone survival notes)

| Habit | Why / command |
|---|---|
| `termux-wake-lock` | Stops Android from freezing long uploads |
| `tmux` for big pushes | `pkg install tmux`, `tmux new -s deploy`; detach `CTRL+B` `D`, reattach `tmux attach -t deploy` |
| Keep the repo in `$HOME` | Termux's home is private storage; no `termux-setup-storage` needed |
| Check free space | `df -h $HOME` — keep ≥200 MB (node_modules + CLI) |
| Android battery setting | Termux → **Unrestricted**, or the session dies mid-push |
| Move the project to another phone | copy the folder, or re-clone and `npx tgcloud login` again |
| Reclaim space later | `rm -rf serverless-tgcloud/node_modules` (re-install with `npm install`) |

---

## 12 · Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `npx tgcloud: not found` | deps not installed in `serverless-tgcloud/` | `npm install` in that folder, or `npm install -D @tgcloud/cli` |
| `No CLI access token found` | not logged in | `npx tgcloud login`, or `export TGCLOUD_TOKEN=...` |
| `401 / 403` from the CLI | wrong token type | Use the **CLI Access** token (`app<id>:<secret>`), not the bot token |
| `node: bad option` / syntax error | Node < 18 | `pkg install nodejs-lts` / `pkg upgrade` |
| `push` says the cloud changed | another device deployed | `npx tgcloud pull` → review → `push` |
| Bot silent after deploy | webhook not synced / worker down | `npx tgcloud webhook sync`, then `curl <worker>/healthz` |
| `409 Conflict` in worker logs | two consumers on one token | worker must have `SET_WEBHOOK=false`; or stop the phone's polling instance |
| Serverless replies, downloads fail | `WORKER_URL`/secret wrong, or worker asleep | open `/healthz`; check `WEBHOOK_SECRET` matches `config.js` |
| Free Render worker asleep | cold start | send `/start` twice, or keep the worker warm |
| `401 Unauthorized` in worker | secret mismatch | same string in `config.js` and Render env, then redeploy |
| Handler runs locally but not in Telegram | webhook still points elsewhere | `npx tgcloud webhook` to inspect, then `sync` |

---

## 13 · What Serverless will never do for this bot

* **Download** a video (no filesystem, no binaries).
* **Upload** the result (file upload from a handler is not available yet).
* **Run ffmpeg / yt-dlp / Python** (V8 isolates, JS only, no npm at runtime).
* **Serve media** (HTTP responses are capped at tens of MB, binary not supported).

That is exactly why the architecture is *JS front door + Python worker*: the split is
deliberate, not a limitation of this repo.

---

## 14 · Copy-paste summary (whole flow)

```bash
# --- on the phone, once ---
pkg update -y && pkg upgrade -y
pkg install -y nodejs git nano openssl ca-certificates
git clone https://github.com/iamrita-ai/typetube-downloader-bot.git
cd typetube-downloader-bot/serverless-tgcloud

npm install
nano tgcloud/lib/config.js        # WORKER_URL, WEBHOOK_SECRET, BOT_USERNAME

npx tgcloud login                 # paste app<id>:<secret>
npx tgcloud status
npx tgcloud run handlers/message '{"chat":{"id":1},"from":{"id":1},"text":"/start"}'
npx tgcloud push
npx tgcloud webhook sync
npx tgcloud webhook               # must say: in sync
```

Worker side (Render env):

```ini
SET_WEBHOOK=false
WEBHOOK_SECRET=<same value as config.js>
```

Or run the guided version that checks all of the above for you:

```bash
bash scripts/termux_serverless_deploy.sh
```

---

**Next:** [DEPLOY_TELEGRAM_SERVERLESS.md](DEPLOY_TELEGRAM_SERVERLESS.md) (concepts, patterns,
quotas) · [CONFIGURATION.md](CONFIGURATION.md) · [TROUBLESHOOTING.md](TROUBLESHOOTING.md)
