# 🖥️ Deploy on a VPS (Ubuntu 24.04 + systemd + Caddy) — step by step

Use a VPS when you want **true 2 GB uploads**, no cold starts and full logs.
A 2 vCPU / 2 GB / 40 GB box is plenty. Commands assume you are `root` or use `sudo`.

---

## 1 · Base setup

```bash
apt update && apt upgrade -y
apt install -y python3 python3-venv python3-pip ffmpeg git curl ufw nodejs npm

useradd -m -s /bin/bash bot
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
```

---

## 2 · Get the code

```bash
su - bot
git clone https://github.com/iamrita-ai/typetube-downloader-bot.git
cd typetube-downloader-bot
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r requirements.txt
npm install --omit=dev --prefix bridge/typetube_node   # middle engine
node -v                                                # expect >= 18
```

---

## 3 · Configure

```bash
cp .env.example .env
nano .env
```

```ini
BOT_TOKEN=123456789:AA...
OWNER_ID=123456789
MODE=webhook
PUBLIC_BASE_URL=https://bot.yourdomain.com
WEBHOOK_SECRET=<openssl rand -hex 32>
TYPETUBE_API_KEY=              # optional (engine 1)
ENABLE_TYPETUBE_NODE=true      # engine 2 (Node)
ENGINE_ALERT_THRESHOLD=3
MAX_UPLOAD_MB=2000
WORK_DIR=/srv/typetube         # big disk for 2 GB files
PROGRESS_INTERVAL=9
PROGRESS_MODE=animation
MAX_CONCURRENT_DOWNLOADS=3
```

```bash
sudo mkdir -p /srv/typetube && sudo chown bot:bot /srv/typetube
chmod 600 .env
```

---

## 4 · TLS + reverse proxy (Caddy, automatic certificates)

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
  | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
  | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
```

`/etc/caddy/Caddyfile`:

```
bot.yourdomain.com {
    encode gzip
    request_body {
        max_size 10MB      # Telegram updates are tiny; refuse the rest
    }
    reverse_proxy 127.0.0.1:8080
}
```

```bash
sudo systemctl reload caddy
curl -s https://bot.yourdomain.com/healthz
```

> No domain yet? Use the DNS name of your VPS with a self-signed setup is *not* an option —
> Telegram requires a valid certificate. Either buy a cheap domain or keep `MODE=polling`
> (works fine on a VPS too, no TLS needed).

---

## 5 · systemd unit

`/etc/systemd/system/typetube-bot.service`:

```ini
[Unit]
Description=TypeTube Downloader Bot
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=bot
Group=bot
WorkingDirectory=/home/bot/typetube-downloader-bot
EnvironmentFile=/home/bot/typetube-downloader-bot/.env
ExecStart=/home/bot/typetube-downloader-bot/.venv/bin/python -m app
Restart=always
RestartSec=5
# a 2 GB upload needs headroom, not a hard kill
TimeoutStopSec=30
KillSignal=SIGTERM

# hardening
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=/srv/typetube

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now typetube-bot
sudo systemctl status typetube-bot --no-pager
sudo journalctl -u typetube-bot -f        # live logs
```

---

## 6 · True 2 GB uploads (the reason to use a VPS)

The public Bot API rejects bot uploads above **50 MB**. Unlock **2000 MB** with
Telegram's own Bot API server:

1. Get `api_id` / `api_hash`: <https://my.telegram.org> → API development tools.
2. Build or run the server:

```bash
sudo apt install -y docker.io docker-compose-plugin
mkdir -p /srv/telegram-bot-api && cd /srv/telegram-bot-api
cat > docker-compose.yml <<'YML'
services:
  bot-api:
    image: ghcr.io/tdlib/telegram-bot-api:latest
    restart: unless-stopped
    ports: ["127.0.0.1:8081:8081"]
    command:
      - "--api-id=YOUR_API_ID"
      - "--api-hash=YOUR_API_HASH"
      - "--local"
      - "--http-port=8081"
      - "--http-ip-address=127.0.0.1"
      - "--dir=/var/lib/telegram-bot-api"
    volumes:
      - ./data:/var/lib/telegram-bot-api
YML
sudo docker compose up -d
```

3. Point the bot at it and restart:

```bash
sed -i 's|^BOT_API_BASE_URL=.*|BOT_API_BASE_URL=http://127.0.0.1:8081|' ~/typetube-downloader-bot/.env
sudo systemctl restart typetube-bot
```

4. Test with something big; `/stats` should now show `max_upload_mb 2000`.

Notes:
* `--local` mode means files are served from local disk; keep `/srv/typetube` and
  the server's `--dir` on the same volume with plenty of free space.
* The Bot API server must run before the bot boots, or the bot will log connection errors.
* 2 GB uploads to Telegram take minutes on typical uplinks — the ETA card handles that.

---

## 7 · Maintenance

```bash
sudo systemctl restart typetube-bot          # config change
su - bot -c 'cd typetube-downloader-bot && git pull && .venv/bin/pip install -r requirements.txt'
sudo systemctl restart typetube-bot          # after an update
find /srv/typetube -type f -mmin +120 -delete   # safety net for orphaned files
```

Housekeeping cron (prevents disk creep if a job is SIGKILLed):

```cron
0 * * * * find /srv/typetube -mindepth 1 -maxdepth 1 -type d -mmin +180 -exec rm -rf {} +
```

---

## 8 · Hardening checklist

- [ ] `.env` is `chmod 600` and owned by `bot`
- [ ] `ufw` allows only 22/80/443
- [ ] Bot API server bound to `127.0.0.1` only
- [ ] `PROGRESS_INTERVAL` ≥ 9 to stay clear of flood-waits
- [ ] `DAILY_QUOTA_PER_USER` set for a public bot
- [ ] `journalctl` rotation configured (`/etc/systemd/journald.conf` → `SystemMaxUse=500M`)
- [ ] Owner id is correct — it is the only account that sees backend data
- [ ] `node -v` ≥ 18 and `bridge/typetube_node/node_modules` exists (engine 2)
- [ ] `/engines` shows the chain you expect (run it right after the first boot)

More: [CONFIGURATION.md](CONFIGURATION.md) · [TROUBLESHOOTING.md](TROUBLESHOOTING.md)
