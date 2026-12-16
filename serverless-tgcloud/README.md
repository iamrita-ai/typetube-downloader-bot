# Telegram Serverless front door (optional)

A tiny **JavaScript** project for Telegram's [`tgcloud`](https://core.telegram.org/bots/serverless)
runtime. It runs on Telegram's own infrastructure and forwards work to the Python
downloader in this repository.

**Why it exists:** Telegram Serverless is JS-only, has no filesystem and cannot
upload files, so the Python engine cannot live there. This module is the *face*;
the worker in `app/` stays the *hands*.

Full walkthroughs:

* 📱 **From your phone with Termux** (deploy target = Telegram Serverless) →
  [../docs/DEPLOY_SERVERLESS_FROM_TERMUX.md](../docs/DEPLOY_SERVERLESS_FROM_TERMUX.md)
* 🖥️ Concepts, patterns and quotas →
  [../docs/DEPLOY_TELEGRAM_SERVERLESS.md](../docs/DEPLOY_TELEGRAM_SERVERLESS.md)

```
serverless-tgcloud/
├── package.json
├── AGENTS.md                 (context for AI coding agents)
└── tgcloud/
    ├── handlers/
    │   ├── message.js        /start, /help, /id, deep-link buttons
    │   └── callback_query.js inline button taps
    └── lib/
        ├── config.js         ← EDIT THIS: worker URL + secret
        └── forward.js        raw-Update forwarding to the worker
```

## Quick start

```bash
cd serverless-tgcloud
npm install                       # local @tgcloud/cli (Node 18+)
npx tgcloud login                 # CLI Access token from @BotFather -> Serverless
nano tgcloud/lib/config.js        # WORKER_URL, WEBHOOK_SECRET, BOT_USERNAME
npx tgcloud run handlers/message '{"chat":{"id":1},"from":{"id":1},"text":"/start"}'
npx tgcloud push                  # deploy the modules
npx tgcloud webhook sync          # route Telegram updates here
npx tgcloud webhook               # expect: in sync
```

Or run the guided script from the repository root (checks Node, deps, config placeholders,
credentials, dry-run, push, webhook):

```bash
bash scripts/termux_serverless_deploy.sh
```

On the Python worker set:

```
SET_WEBHOOK=false
WEBHOOK_SECRET=<same value as config.js>
```
