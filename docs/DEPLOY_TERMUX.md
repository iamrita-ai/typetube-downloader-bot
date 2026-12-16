# 📱 Run the Python worker on Termux (Android) — step by step

No PC, no VPS, no monthly bill: the **download worker** runs inside Termux on your
phone using long polling (no public URL needed). Tested on Android 11+.

> 🧭 **Is this the guide you want?**
>
> * **This page** = the bot *lives* on the phone (Termux is the server, `MODE=polling`).
> * **Deploy to Telegram Serverless from Termux** (Termux is only the CLI, Telegram hosts
>   the front door) → **[DEPLOY_SERVERLESS_FROM_TERMUX.md](DEPLOY_SERVERLESS_FROM_TERMUX.md)**
>
> ⚠️ You cannot do both on the same bot token: polling and the Serverless webhook are
> both "the consumer", and Telegram allows exactly one. Pick one.

> ⚠️ You need **Termux from F-Droid** (<https://f-droid.org/packages/com.termux/>).
> The Play Store build is outdated and breaks `pkg install python`.

---

## 1 · Install Termux and the base packages

Open Termux and run, one block at a time:

```bash
pkg update -y && pkg upgrade -y
pkg install -y python ffmpeg git openssl libffi nano nodejs
```

Verify:

```bash
python -V        # 3.11 or newer
ffmpeg -version  # must print a version banner
node -v          # 18 or newer (middle engine; optional but recommended)
```

---

## 2 · Get the code

```bash
pkg install -y git
git clone https://github.com/iamrita-ai/typetube-downloader-bot.git
cd typetube-downloader-bot
```

---

## 3 · Install Python dependencies

```bash
pip install --upgrade pip
pip install -r requirements.txt
npm install --omit=dev --prefix bridge/typetube_node   # middle engine (optional)
```

If a package tries to compile and fails, install the toolchain once:

```bash
pkg install -y build-essential
pip install -r requirements.txt
```

---

## 4 · Configure

```bash
cp .env.example .env
nano .env
```

Minimum for a phone:

```ini
BOT_TOKEN=123456789:AA...
OWNER_ID=123456789
MODE=polling                                   # polling: no public URL, no TLS
TYPETUBE_API_KEY=                              # optional
ENABLE_TYPETUBE_NODE=true                      # middle engine (needs nodejs)
TYPETUBE_NODE_KEYLESS=false
PROGRESS_INTERVAL=10                           # a phone is slower: be gentle
PROGRESS_MODE=text                             # 'animation' also works
MAX_UPLOAD_MB=50                               # public API ceiling
MAX_CONCURRENT_DOWNLOADS=1                     # one job at a time on mobile
WORK_DIR=$HOME/typetube-work                   # NOT /tmp on Android
DAILY_QUOTA_PER_USER=10
```

Save with `CTRL+O`, `Enter`, then `CTRL+X`.

> `PUBLIC_BASE_URL` is **not** needed in polling mode — the app skips that
> requirement automatically.

---

## 5 · First run

```bash
python -m app
```

Expected output:

```
TypeTube Downloader v1.0.0 booting
  mode               polling
  work_dir           /data/data/com.termux/files/home/typetube-work
starting in POLLING mode
```

Open Telegram → your bot → **Start** → paste a link. Stop the bot with `CTRL+C`.

---

## 6 · Keep it alive

### 6a · Prevent Android from freezing Termux

1. `termux-wake-lock` (acquired automatically by the script below).
2. Android Settings → Apps → **Termux** → Battery → **Unrestricted**
   (Xiaomi/MIUI: also enable *Autostart*; Samsung: *Remove from sleeping apps*).

### 6b · Run it in tmux so it survives a closed session

```bash
pkg install -y tmux
tmux new -s bot
cd ~/typetube-downloader-bot && python -m app
# detach: CTRL+B then D      reattach: tmux attach -t bot
```

### 6c · Auto-start on phone boot

```bash
pkg install -y termux-boot        # install the Termux:Boot app from F-Droid too
mkdir -p ~/.termux/boot
cat > ~/.termux/boot/start-bot.sh <<'SH'
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock
cd $HOME/typetube-downloader-bot || exit 1
exec python -m app >> $HOME/bot.log 2>&1
SH
chmod +x ~/.termux/boot/start-bot.sh
```

Reboot the phone once and check `~/.termux/boot` ran by tailing `~/bot.log`.

### 6d · A restart-safe supervisor (optional)

```bash
cat > ~/bot.sh <<'SH'
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock
cd $HOME/typetube-downloader-bot || exit 1
while true; do
  python -m app >> $HOME/bot.log 2>&1
  echo "[supervisor] bot exited, restarting in 10s" >> $HOME/bot.log
  sleep 10
done
SH
chmod +x ~/bot.sh && nohup ~/bot.sh >/dev/null 2>&1 &
```

---

## 7 · Housekeeping on a phone

| Task | Command |
|---|---|
| Free up downloads | `rm -rf ~/typetube-work/*` |
| Update the bot | `cd ~/typetube-downloader-bot && git pull && pip install -r requirements.txt` |
| Watch logs | `tail -f ~/bot.log` |
| Check RAM/CPU pressure | `pkg install -y htop && htop` |
| Stop everything | `pkill -f "python -m app"` |

---

## 8 · Phone-specific limits

* **Uploads**: mobile data is the bottleneck, not the bot. The upload ETA calibrates itself after
  the first part; `UPLOAD_SPEED_MBPS=0.4` gives a better starting estimate on 4G.
* **Heat/battery**: long 1080p muxes are the heaviest operation. Keep
  `MAX_CONCURRENT_DOWNLOADS=1` and prefer 720p.
* **2 GB files**: not practical on a phone (storage + battery). Leave `MAX_UPLOAD_MB=50`; the
  uploader will split anything bigger.
* **Engine chain on a phone**: keep `ENABLE_TYPETUBE_NODE=true` only if you ran the
  `npm install` step — it costs ~10 MB of storage and gives you a second download path.
  Run `/engines` (as owner) to confirm all three engines report their state.
* **Polling conflicts**: never run the Termux bot and a Render deploy of the *same* token at the
  same time — Telegram allows only one consumer. Stop one first.
* **No wake lock = silent death**: if the bot stops answering after a few hours, wake lock or
  battery optimisation is the usual cause.

More: [DEPLOY_SERVERLESS_FROM_TERMUX.md](DEPLOY_SERVERLESS_FROM_TERMUX.md) (Telegram-hosted
front door) · [TROUBLESHOOTING.md](TROUBLESHOOTING.md) · [CONFIGURATION.md](CONFIGURATION.md)
