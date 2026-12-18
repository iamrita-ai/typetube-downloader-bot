#!/usr/bin/env bash
# ---------------------------------------------------------------------------
#  Install the v2 Serverless bot WITHOUT git, into a clean folder.
#
#      bash scripts/install_serverless_fresh.sh              # -> ~/typetube-serverless-v2
#      bash scripts/install_serverless_fresh.sh ~/bot-v2     # custom target
#
#  Use it when your old clone keeps deploying `lib/forward.js` (v1 front door):
#  a stale git checkout cannot poison a fresh download.
# ---------------------------------------------------------------------------
set -euo pipefail

TARGET="${1:-$HOME/typetube-serverless-v2}"
TARBALL_URL="https://codeload.github.com/iamrita-ai/typetube-downloader-bot/tar.gz/refs/heads/main"

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %b\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %b\n' "$*"; }
die()  { printf '  \033[31m✗\033[0m %b\n' "$*" >&2; exit 1; }

command -v node >/dev/null || die "node not found — pkg install nodejs-lts"
command -v npm  >/dev/null || die "npm not found"
command -v curl >/dev/null || die "curl not found — pkg install curl"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 18 ] || die "Node $(node -v) is too old, need 18+"

bold "1. Downloading the current main branch"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
curl -fL --retry 3 --retry-delay 2 -o "$TMP/repo.tar.gz" "$TARBALL_URL" || die "download failed — check the phone's connection"
tar xzf "$TMP/repo.tar.gz" -C "$TMP" || die "could not unpack the archive"
SRC="$TMP/typetube-downloader-bot-main/serverless-tgcloud"
[ -d "$SRC" ] || die "unexpected archive layout"
ok "downloaded"

bold "2. Installing into $TARGET"
if [ -e "$TARGET" ]; then
    BACKUP="$TARGET.bak-$(date +%s)"
    mv "$TARGET" "$BACKUP"
    warn "existing folder moved to $BACKUP"
fi
mkdir -p "$TARGET"
cp -R "$SRC"/. "$TARGET"/
cd "$TARGET"

NAME="$(node -p 'require("./package.json").name')"
VERSION="$(node -p 'require("./package.json").version')"
[ "$NAME" = "typetube-serverless-bot" ] || die "downloaded project is '$NAME', expected typetube-serverless-bot (v2)"
[ ! -f "tgcloud/lib/forward.js" ] || die "archive still contains lib/forward.js — GitHub may be serving a cached branch"
[ -f "tgcloud/tasks/deliver.js" ] || die "archive is missing tgcloud/tasks/deliver.js"
ok "$NAME@$VERSION (v2, no forward.js, tasks/ present)"

bold "3. Installing the CLI"
npm install --no-audit --no-fund || die "npm install failed"
ok "cmd: $(node -e 'console.log(require("@tgcloud/cli/package.json").version)' 2>/dev/null || echo installed)"

bold "4. Running the test suite"
if npm test >/tmp/tt-test.log 2>&1; then
    ok "$(grep -E '^# (tests|pass|fail)' /tmp/tt-test.log | tr '\n' ' ')"
else
    warn "tests failed — see /tmp/tt-test.log (the deploy below may still work)"
fi

cat <<EOF

$(bold "Ready. Now, in $TARGET:")

  1. nano tgcloud/lib/config.js      # ownerId: <your id>, typetubeKey: "tt_live_…"
  2. npx tgcloud login               # paste YOUR app<number>:<secret> token
  3. npx tgcloud push                # expect: ~16 modules, and no lib/forward.js
  4. npx tgcloud webhook sync
  5. npx tgcloud webhook             # expect a real url + "in sync"

Then, in the Telegram app (not in Termux): /start → /id → /diag → send a link.

Old clone kept around? Delete it later so you never push it by accident:
  rm -rf ~/typetube-downloader-bot
EOF
