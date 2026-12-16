#!/usr/bin/env bash
# ---------------------------------------------------------------------------
#  Deploy the Telegram Serverless front door FROM Termux (or any Linux shell).
#
#      bash scripts/termux_serverless_deploy.sh            # guided deploy
#      bash scripts/termux_serverless_deploy.sh --check    # checks only
#
#  It never prints your token and never deploys when the config still holds
#  placeholders. Full walkthrough: docs/DEPLOY_SERVERLESS_FROM_TERMUX.md
# ---------------------------------------------------------------------------
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT="$ROOT/serverless-tgcloud"
CONFIG="$PROJECT/tgcloud/lib/config.js"
MODE="${1:-deploy}"

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
die()  { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }
step() { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }

# ------------------------------------------------------------------ 1. tools
step "Checking the toolchain"
command -v node >/dev/null 2>&1 || die "node not found — pkg install nodejs (or nodejs-lts)"
command -v npm  >/dev/null 2>&1 || die "npm not found — pkg install nodejs"
command -v git  >/dev/null 2>&1 || warn "git not found (only needed for updates)"

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
    die "Node $(node -v) is too old — tgcloud needs 18+. Try: pkg install nodejs-lts"
fi
ok "node $(node -v)"
ok "npm  $(npm -v)"

[ -d "$PROJECT" ] || die "serverless-tgcloud/ not found — run this from the repository"
[ -f "$CONFIG" ]  || die "missing $CONFIG"

# ------------------------------------------------------------- 2. dependencies
step "Installing the Serverless CLI (project-local)"
if [ -d "$PROJECT/node_modules/@tgcloud/cli" ]; then
    ok "already installed"
else
    ( cd "$PROJECT" && npm install --no-audit --no-fund )
    ok "installed @tgcloud/cli"
fi
( cd "$PROJECT" && npx --no-install tgcloud --version >/dev/null ) \
    && ok "tgcloud CLI responds" \
    || die "tgcloud CLI is not runnable — delete node_modules and reinstall"

# ------------------------------------------------------------------ 3. config
step "Validating tgcloud/lib/config.js"
if grep -q "your-service.onrender.com" "$CONFIG" || grep -q "change-me" "$CONFIG"; then
    die "config.js still has placeholders. Edit WORKER_URL and WEBHOOK_SECRET first:
       nano $CONFIG"
fi
WORKER_URL="$(grep -E '^export const WORKER_URL' "$CONFIG" | sed -E 's/.*"(.*)".*/\1/')"
case "$WORKER_URL" in
    https://*) ok "worker url: $WORKER_URL" ;;
    *) die "WORKER_URL must start with https:// (got: $WORKER_URL)" ;;
esac
grep -q "BOT_USERNAME = \"your_bot_username\"" "$CONFIG" \
    && warn "BOT_USERNAME is still the placeholder (deep-link buttons will be wrong)"
ok "secret present (value not printed)"

# -------------------------------------------------------------- 4. credentials
step "Checking CLI credentials"
if [ -n "${TGCLOUD_TOKEN:-}" ]; then
    ok "TGCLOUD_TOKEN is set in the environment"
elif [ -f "$PROJECT/.tgcloud/token" ] || [ -d "$PROJECT/.tgcloud" ]; then
    ok "credentials found in serverless-tgcloud/.tgcloud/"
else
    warn "not logged in yet"
    if [ "$MODE" = "--check" ]; then
        die "run: cd serverless-tgcloud && npx tgcloud login"
    fi
    ( cd "$PROJECT" && npx tgcloud login )
fi

if [ "$MODE" = "--check" ]; then
    step "Checks only (--check): nothing was deployed"
    ( cd "$PROJECT" && npx tgcloud status ) || true
    exit 0
fi

# ------------------------------------------------------------------ 5. dry run
step "Project status"
( cd "$PROJECT" && npx tgcloud status ) || warn "status failed — continuing"

step "Dry run: running handlers/message on the platform with local files"
( cd "$PROJECT" && npx tgcloud run handlers/message \
    '{"chat":{"id":1},"from":{"id":1},"text":"/start"}' ) \
    && ok "handler executed on Telegram's side" \
    || warn "dry run failed — check the token and config before deploying"

step "Pending changes"
( cd "$PROJECT" && npx tgcloud diff ) || true

# -------------------------------------------------------------------- 6. push
step "Deploy"
printf 'Push these modules to Telegram Serverless? [y/N] '
read -r answer
case "$answer" in
    [yY]*) ;;
    *) die "aborted — nothing was deployed" ;;
esac
( cd "$PROJECT" && npx tgcloud push )
ok "modules uploaded"

# ----------------------------------------------------------------- 7. webhook
step "Syncing the webhook"
( cd "$PROJECT" && npx tgcloud webhook sync ) && ok "webhook synced" \
    || warn "webhook sync failed — run 'npx tgcloud webhook' to inspect"
( cd "$PROJECT" && npx tgcloud webhook ) || true

cat <<'DONE'

--------------------------------------------------------------------
Done. Now verify in Telegram:

  1. /start   -> answered by Serverless (instant)
  2. send a media link -> the Python worker answers with the ETA card
  3. owner: /engines and /stats -> prove forwarding works

Worker side must map to this front door:
  SET_WEBHOOK=false
  WEBHOOK_SECRET=<same value as config.js>

Guide: docs/DEPLOY_SERVERLESS_FROM_TERMUX.md
--------------------------------------------------------------------
DONE
