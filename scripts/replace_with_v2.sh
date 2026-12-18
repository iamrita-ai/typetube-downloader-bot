#!/usr/bin/env bash
# ---------------------------------------------------------------------------
#  Replace a stale (v1) Serverless project IN PLACE with v2 — same folder, so
#  the commands you already have in muscle memory land on the new code.
#
#      curl -fsSL .../scripts/replace_with_v2.sh | bash            # install only
#      curl -fsSL .../scripts/replace_with_v2.sh | bash -s -- --push   # install + deploy
#
#  Keeps .tgcloud/ (your CLI login) and config.js values you already filled in.
#  Target defaults to ~/typetube-downloader-bot/serverless-tgcloud.
# ---------------------------------------------------------------------------
set -euo pipefail

TARBALL_URL="https://codeload.github.com/iamrita-ai/typetube-downloader-bot/tar.gz/refs/heads/main"
PUSH=0
TARGET=""

for arg in "$@"; do
    case "$arg" in
        --push) PUSH=1 ;;
        -*) printf 'unknown option: %s\n' "$arg" >&2; exit 2 ;;
        *) TARGET="$arg" ;;
    esac
done
TARGET="${TARGET:-$HOME/typetube-downloader-bot/serverless-tgcloud}"

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %b\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %b\n' "$*"; }
die()  { printf '  \033[31m✗\033[0m %b\n' "$*" >&2; exit 1; }

command -v node >/dev/null || die "node not found — pkg install nodejs-lts"
command -v npm  >/dev/null || die "npm not found"
command -v curl >/dev/null || die "curl not found — pkg install curl"

bold "1. Target"
printf '  %s\n' "$TARGET"
if [ -f "$TARGET/package.json" ]; then
    printf '  current: %s@%s\n' \
        "$(node -p "require('$TARGET/package.json').name" 2>/dev/null || echo '?')" \
        "$(node -p "require('$TARGET/package.json').version" 2>/dev/null || echo '?')"
fi

ALREADY=0
if [ -f "$TARGET/package.json" ] \
   && [ "$(node -p "require('$TARGET/package.json').name" 2>/dev/null || echo '')" = "typetube-serverless-bot" ] \
   && [ ! -f "$TARGET/tgcloud/lib/forward.js" ] \
   && [ -f "$TARGET/tgcloud/tasks/deliver.js" ]; then
    ALREADY=1
    ok "this folder is already v2 — install steps will be skipped"
fi

if [ "$ALREADY" -eq 1 ]; then
    bold "2-4. Skipped (already v2)"
    cd "$TARGET"
    [ -d node_modules/@tgcloud/cli ] || npm install --no-audit --no-fund >/dev/null 2>&1 || true
    CONFIG="$TARGET/tgcloud/lib/config.js"
    KEY_OK=1; grep -q "tt_replace_with_your_key" "$CONFIG" && KEY_OK=0
    OWNER_OK=1; grep -qE 'ownerId: *0\b' "$CONFIG" && OWNER_OK=0
    bold "6. State"
    [ "$KEY_OK" -eq 1 ]  && ok "typetubeKey filled in" || warn "typetubeKey is still the placeholder"
    [ "$OWNER_OK" -eq 1 ] && ok "ownerId filled in"    || warn "ownerId is still 0"
    [ -d "$TARGET/.tgcloud" ] && ok "CLI login present" || warn "not logged in yet"
    if [ "$PUSH" -eq 0 ]; then
        printf '\n  Nothing to install. To deploy:  cd %s && npx tgcloud push && npx tgcloud webhook sync\n' "$TARGET"
        exit 0
    fi
fi

if [ "$ALREADY" -eq 0 ]; then
bold "2. Downloading main"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
curl -fL --retry 3 --retry-delay 2 -o "$TMP/repo.tar.gz" "$TARBALL_URL" || die "download failed"
tar xzf "$TMP/repo.tar.gz" -C "$TMP" || die "unpack failed"
SRC="$TMP/typetube-downloader-bot-main/serverless-tgcloud"
[ -d "$SRC" ] || die "unexpected archive layout"
[ ! -f "$SRC/tgcloud/lib/forward.js" ] || die "archive still contains v1 forward.js — try again in a minute (CDN cache)"
[ -f "$SRC/tgcloud/tasks/deliver.js" ] || die "archive is missing tasks/deliver.js"
[ "$(node -p "require('$SRC/package.json').name")" = "typetube-serverless-bot" ] || die "archive is not v2"
ok "v2 archive verified"

bold "3. Backing up what is there"
STAMP="$(date +%s)"
if [ -d "$TARGET" ]; then
    # keep CLI credentials and any values you already typed into config.js
    if [ -d "$TARGET/.tgcloud" ]; then
        cp -R "$TARGET/.tgcloud" "$TMP/tgcloud-credentials"
        ok "CLI login (.tgcloud) preserved"
    fi
    if [ -f "$TARGET/tgcloud/lib/config.js" ] && grep -q "ownerId" "$TARGET/tgcloud/lib/config.js" 2>/dev/null; then
        cp "$TARGET/tgcloud/lib/config.js" "$TMP/config.js.old"
        warn "old config.js backed up to $TMP (values are carried over below if they look real)"
    fi
    mv "$TARGET" "$TARGET.v1-backup-$STAMP"
    ok "old tree moved to $TARGET.v1-backup-$STAMP"
fi

bold "4. Installing v2 in the same place"
mkdir -p "$TARGET"
cp -R "$SRC"/. "$TARGET"/
[ -d "$TMP/tgcloud-credentials" ] && cp -R "$TMP/tgcloud-credentials" "$TARGET/.tgcloud"
ok "$(node -p "require('$TARGET/package.json').name")@$(node -p "require('$TARGET/package.json').version")"
[ ! -f "$TARGET/tgcloud/lib/forward.js" ] && ok "no lib/forward.js" || die "forward.js reappeared — aborting"
[ -f "$TARGET/tgcloud/tasks/deliver.js" ] && ok "tasks/deliver.js present"

# carry over a filled-in key / owner id from the old config, if any
if [ -f "$TMP/config.js.old" ]; then
    old_key="$(sed -nE 's/.*typetubeKey: *"([^"]+)".*/\1/p' "$TMP/config.js.old" | head -1)"
    old_owner="$(sed -nE 's/.*ownerId: *([0-9]+).*/\1/p' "$TMP/config.js.old" | head -1)"
    if [ -n "${old_key:-}" ] && [ "$old_key" != "tt_replace_with_your_key" ]; then
        sed -i.bak "s|typetubeKey: \"[^\"]*\"|typetubeKey: \"$old_key\"|" "$TARGET/tgcloud/lib/config.js" && rm -f "$TARGET/tgcloud/lib/config.js.bak"
        ok "kept your typetubeKey"
    fi
    if [ -n "${old_owner:-}" ] && [ "$old_owner" != "0" ]; then
        sed -i.bak "s|ownerId: [0-9]*|ownerId: $old_owner|" "$TARGET/tgcloud/lib/config.js" && rm -f "$TARGET/tgcloud/lib/config.js.bak"
        ok "kept your ownerId ($old_owner)"
    fi
fi

bold "5. CLI + tests"
cd "$TARGET"
npm install --no-audit --no-fund >/dev/null 2>&1 || die "npm install failed"
ok "CLI installed"
if npm test >/tmp/tt-test.log 2>&1; then
    ok "$(grep -E '^# (tests|pass|fail)' /tmp/tt-test.log | tr '\n' ' ')"
else
    warn "tests failed — see /tmp/tt-test.log"
fi

CONFIG="$TARGET/tgcloud/lib/config.js"
KEY_OK=1
grep -q "tt_replace_with_your_key" "$CONFIG" && KEY_OK=0
OWNER_OK=1
grep -qE 'ownerId: *0\b' "$CONFIG" && OWNER_OK=0

bold "6. State"
[ "$KEY_OK" -eq 1 ]  && ok "typetubeKey filled in" || warn "typetubeKey is still the placeholder"
[ "$OWNER_OK" -eq 1 ] && ok "ownerId filled in"    || warn "ownerId is still 0"
[ -d "$TARGET/.tgcloud" ] && ok "CLI login present" || warn "not logged in yet"
fi

if [ "$PUSH" -eq 1 ]; then
    bold "7. Deploying"
    [ "$KEY_OK" -eq 1 ] || die "cannot deploy: fill typetubeKey first —  nano $CONFIG"
    [ -d "$TARGET/.tgcloud" ] || die "cannot deploy: run  cd $TARGET && npx tgcloud login"
    npx tgcloud push || die "push failed (read the message above)"
    npx tgcloud webhook sync || warn "webhook sync failed"
    bold "Webhook"
    npx tgcloud webhook || true
    cat <<EOF

$(bold "Done. Now test in the TELEGRAM app:")
  /start   -> welcome text
  /id      -> paste the number into ownerId, then: cd $TARGET && npx tgcloud push
  /diag    -> owner only: key present, API reachable
  a link   -> tap a format, watch MB/s and ETA
EOF
    exit 0
fi

cat <<EOF

$(bold "Next — two commands, in this folder:")
  cd $TARGET
  nano tgcloud/lib/config.js                 # ownerId + typetubeKey
  bash -c 'curl -fsSL https://raw.githubusercontent.com/iamrita-ai/typetube-downloader-bot/main/scripts/replace_with_v2.sh | bash -s -- --push'

  (that second line re-runs this script in --push mode: installs nothing new,
   keeps your config, then pushes and syncs the webhook)

Old tree kept at: $TARGET.v1-backup-$STAMP   (delete it once /start answers)
EOF
