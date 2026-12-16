# Telegram Serverless front door (optional)

A tiny **JavaScript** project for Telegram's [`tgcloud`](https://core.telegram.org/bots/serverless)
runtime. It runs on Telegram's own infrastructure and forwards work to the Python
downloader in this repository.

**Why it exists:** Telegram Serverless is JS-only, has no filesystem and cannot
upload files, so the Python engine cannot live there. This module is the *face*;
the worker in `app/` stays the *hands*.

Full walkthrough: [../docs/DEPLOY_TELEGRAM_SERVERLESS.md](../docs/DEPLOY_TELEGRAM_SERVERLESS.md)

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
npx tgcloud login                 # CLI Access token from @BotFather -> Serverless
nano tgcloud/lib/config.js        # set WORKER_URL, WEBHOOK_SECRET, BOT_USERNAME
npx tgcloud push                  # deploy the modules
npx tgcloud webhook               # route Telegram updates here
```

On the Python worker set:

```
SET_WEBHOOK=false
WEBHOOK_SECRET=<same value as config.js>
```
