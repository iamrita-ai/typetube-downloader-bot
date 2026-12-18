#!/usr/bin/env bash
# ---------------------------------------------------------------------------
#  Deploy the whole bot to Telegram Serverless FROM Termux (or any Linux shell).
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
warn() { printf '  \033[33m!\033[0m %b\n' "$*"; }
die()  { printf '  \033[31m✗\033[0m %b\n' "$*" >&2; exit 1; }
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
if grep -q "tt_replace_with_your_key" "$CONFIG"; then
    die "config.js still has the placeholder media key. Paste your TypeTube key first:
       nano $CONFIG     # typetubeKey: \"tt_live_...\""
fi
if ! grep -qE 'typetubeKey:\s*"tt' "$CONFIG"; then
    die "typetubeKey not found in $CONFIG — see docs/DEPLOY_SERVERLESS_FROM_TERMUX.md §5"
fi
ok "media key present (value not printed)"

if grep -qE 'ownerId:\s*0\b' "$CONFIG"; then
    warn "ownerId is 0 — /diag and owner alerts stay off until you set it (send /id to the bot)"
else
    ok "owner id configured"
fi

ceiling="$(grep -E 'bufferMaxMb:' "$CONFIG" | sed -E 's/[^0-9]//g')"
if [ -n "${ceiling:-}" ] && [ "$ceiling" -gt 28 ]; then
    warn "bufferMaxMb=$ceiling is above 28 — expect out-of-memory failures on large files"
fi

# -------------------------------------------------------------- 4. credentials
step "Checking CLI credentials"
if [ -n "${TGCLOUD_TOKEN:-}" ]; then
    case "$TGCLOUD_TOKEN" in
        app*:*) : ;;
        *) die "TGCLOUD_TOKEN has the wrong shape.\n       Yours: ${TGCLOUD_TOKEN%%:*}:…\n       Need : app<number>:<secret> with real values (no angle brackets).\n       Fix  : unset TGCLOUD_TOKEN && npx tgcloud login" ;;
    esac
    if ! printf '%s' "$TGCLOUD_TOKEN" | grep -qE '^app[0-9]+:[A-Za-z0-9_-]+$'; then
        die "TGCLOUD_TOKEN is malformed.\n       Need : app<number>:<secret>, e.g. app9158973087:DhF2…\n       Fix  : unset TGCLOUD_TOKEN && npx tgcloud login"
    fi
    ok "TGCLOUD_TOKEN is set and well-formed (value not printed)"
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

  1. /start      -> welcome
  2. /id         -> paste your id into config.js as ownerId, then push again
  3. /diag       -> owner only: key present? API reachable? size probe?
  4. /limits     -> 19 MB by URL | 28 MB streamed | above that refused
  5. send a link -> tap a format -> watch MB/s + ETA

Nothing else to deploy: no worker, no webhook of your own, no second service.

Guide: docs/DEPLOY_SERVERLESS_FROM_TERMUX.md
--------------------------------------------------------------------
DONE
