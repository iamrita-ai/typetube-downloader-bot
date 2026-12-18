#!/usr/bin/env bash
# ---------------------------------------------------------------------------
#  Run the Telegram Serverless CLI from ANYWHERE in this repository.
#
#      ./tgcloud.sh push
#      ./tgcloud.sh webhook sync
#      ./tgcloud.sh run handlers/message '{"chat":{"id":1},"from":{"id":1},"text":"/start"}'
#      bash tgcloud.sh deploy          # push + webhook sync + webhook
#
#  It always works in serverless-tgcloud/, so the Node project is found even if
#  you are standing in the repository root, and it never falls back to the
#  unrelated npm package that is also called "tgcloud".
# ---------------------------------------------------------------------------
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT="$ROOT/serverless-tgcloud"

[ -d "$PROJECT" ] || { printf 'serverless-tgcloud/ is missing next to %s\n' "$0" >&2; exit 1; }
command -v node >/dev/null || { printf 'node not found — pkg install nodejs-lts\n' >&2; exit 1; }

cd "$PROJECT"

if [ ! -x node_modules/.bin/tgcloud ]; then
    printf 'Installing the Serverless CLI (one time)...\n'
    npm install --no-audit --no-fund
fi

# npm-level helpers that are not tgcloud commands
case "${1:-}" in
    doctor|test)
        if [ ! -d node_modules/@tgcloud/cli ]; then npm install --no-audit --no-fund; fi
        exec npm run "$1"
        ;;
esac

if [ "${1:-}" = "deploy" ]; then
    shift
    node_modules/.bin/tgcloud push "$@"
    node_modules/.bin/tgcloud webhook sync
    node_modules/.bin/tgcloud webhook
    exit 0
fi

exec node_modules/.bin/tgcloud "$@"
