#!/usr/bin/env bash
# ---------------------------------------------------------------------------
#  Is this clone actually the v2 Serverless bot?
#
#      bash scripts/check_serverless_tree.sh        # diagnose
#      bash scripts/check_serverless_tree.sh --fix  # repair if it is a git clone
#
#  Run it from anywhere inside the repository. Exits 1 when the tree is stale.
# ---------------------------------------------------------------------------
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT="$ROOT/serverless-tgcloud"
MODE="${1:-check}"

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %b\n' "$*"; }
bad()  { printf '  \033[31m✗\033[0m %b\n' "$*"; }
info() { printf '  · %b\n' "$*"; }

PROBLEMS=0     # the tree itself is wrong -> cannot deploy
WARNINGS=0     # tree is fine, config still needs your values
fail() { bad "$*"; PROBLEMS=$((PROBLEMS + 1)); }
warn() { bad "$*"; WARNINGS=$((WARNINGS + 1)); }

bold "1. where am I"
info "repo    : $ROOT"
if [ -d "$ROOT/.git" ]; then
    ok "git repository"
    info "remote  : $(git -C "$ROOT" remote get-url origin 2>/dev/null || echo 'none')"
    info "branch  : $(git -C "$ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?')"
    info "commit  : $(git -C "$ROOT" log -1 --format='%h %s' 2>/dev/null || echo '?')"
else
    fail "no .git here — this is a zip/tarball copy, updates must be downloaded again"
fi
[ -d "$PROJECT" ] || { fail "serverless-tgcloud/ missing — wrong directory?"; exit 1; }

bold "2. is it the v2 bot?"
name="$(sed -n 's/^ *"name": *"\([^"]*\)".*/\1/p' "$PROJECT/package.json" | head -1)"
case "$name" in
    typetube-serverless-bot) ok "package: $name (v2)" ;;
    *) fail "package: $name — v1 front door. v2 is 'typetube-serverless-bot'" ;;
esac

for f in \
    tgcloud/handlers/message.js \
    tgcloud/handlers/callback_query.js \
    tgcloud/tasks/deliver.js \
    tgcloud/lib/config.js \
    tgcloud/lib/typetube.js \
    tgcloud/lib/send.js \
    tgcloud/lib/progress.js \
    tgcloud/lib/media.js \
    tgcloud/lib/delivery.js \
    tgcloud/lib/format.js \
    tgcloud/lib/bytes.js \
    tgcloud/lib/state.js \
    tgcloud/lib/owner.js
do
    [ -f "$PROJECT/$f" ] || fail "missing $f"
done

if [ -f "$PROJECT/tgcloud/lib/forward.js" ]; then
    fail "tgcloud/lib/forward.js still here — that file was deleted in v2 and breaks every run"
    info "  (its error: module './config.js' does not provide an export named 'FORWARD_TIMEOUT_MS')"
fi
[ -f "$PROJECT/tgcloud/tasks/deliver.js" ] && ok "tasks/deliver.js present"

bold "3. config sanity"
CONFIG="$PROJECT/tgcloud/lib/config.js"
if grep -q "tt_replace_with_your_key" "$CONFIG" 2>/dev/null; then
    warn "typetubeKey is still the placeholder (the bot will answer 'not configured yet')"
else
    ok "typetubeKey filled in"
fi
if grep -qE 'ownerId: *0\b' "$CONFIG" 2>/dev/null; then
    warn "ownerId is 0 (no /diag, no owner alerts)"
else
    ok "ownerId set"
fi
if grep -q "WORKER_URL" "$CONFIG" 2>/dev/null; then
    fail "config.js still has WORKER_URL — that is the v1 shape"
fi

bold "4. toolchain"
command -v node >/dev/null && ok "node $(node -v)" || fail "node missing (pkg install nodejs-lts)"
command -v npm  >/dev/null && ok "npm  $(npm -v)"  || fail "npm missing"
[ -d "$PROJECT/node_modules/@tgcloud/cli" ] && ok "tgcloud CLI installed" \
    || info "tgcloud CLI not installed yet (npm install in $PROJECT)"

echo
if [ "$PROBLEMS" -eq 0 ]; then
    if [ "$WARNINGS" -gt 0 ]; then
        bold "RESULT: tree is v2 ✔ — $WARNINGS config value(s) still need you"
        printf '  nano %s\n' "$CONFIG"
        printf '  cd %s && npm test && npx tgcloud push && npx tgcloud webhook sync\n' "$PROJECT"
    else
        bold "RESULT: tree is v2 and configured — push it:"
        printf '  cd %s && npx tgcloud push && npx tgcloud webhook sync\n' "$PROJECT"
    fi
    exit 0
fi

bold "RESULT: $PROBLEMS problem(s) — this clone is stale"
if [ "$MODE" = "--fix" ] && [ -d "$ROOT/.git" ]; then
    echo
    bold "Repairing from origin/main..."
    git -C "$ROOT" fetch --prune origin || exit 1
    git -C "$ROOT" reset --hard origin/main || exit 1
    git -C "$ROOT" clean -fd serverless-tgcloud/tgcloud || exit 1
    bold "Repaired. Re-run this script (without --fix), then fill in config.js."
    exit 0
fi

cat <<EOF

Fix it with one of these:

  A) it is a git clone (there is a .git above)
       git -C "$ROOT" fetch --prune origin
       git -C "$ROOT" reset --hard origin/main
       git -C "$ROOT" clean -fd serverless-tgcloud/tgcloud
       # or simply:  bash $ROOT/scripts/check_serverless_tree.sh --fix

  B) guaranteed, 30 seconds — throw the copy away and re-clone
       cd ~ && mv typetube-downloader-bot typetube-downloader-bot.old
       git clone https://github.com/iamrita-ai/typetube-downloader-bot.git
       cd typetube-downloader-bot/serverless-tgcloud && npm install

Then, either way:
  1. nano tgcloud/lib/config.js      # ownerId + typetubeKey
  2. npm test                        # expect: # tests 40 / # fail 0
  3. npx tgcloud push                # must report: tgcloud/lib/forward.js — removed
  4. npx tgcloud webhook sync
EOF
exit 1
