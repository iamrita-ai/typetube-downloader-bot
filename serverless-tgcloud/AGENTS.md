# AGENTS.md — context for AI coding agents

You are editing a **Telegram Serverless (`tgcloud`)** project.

## Hard rules of this runtime

- **JavaScript only**, ES modules, executed in a V8 isolate.
- **No npm packages at runtime.** Only the platform `sdk` and files inside `tgcloud/`.
- **No filesystem.** No temp files, no ffmpeg, no yt-dlp, no shell.
- **No file uploads from handlers** — use `file_id` if you need to reference media.
- HTTP responses from external `fetch` calls are capped (~30 MB); text responses ~32 MB.
- Imports are relative and **must end in `.js`**.
- Every database call is `async`.
- No foreign keys (`PRAGMA foreign_keys` is off; declaring one fails the deploy).

## How this project works

`tgcloud/handlers/message.js` and `callback_query.js` **forward the raw Update** to the
Python worker (see `lib/forward.js`) and answer `/start`, `/help`, `/id` locally.
The actual downloading happens on the Python worker (Render/VPS). Never try to
implement downloading here — it is impossible in this runtime.

## Before you deploy

1. `npx tgcloud run handlers/message '{ "chat": { "id": 1 }, "from": { "id": 1 }, "text": "/start" }'`
2. `npx tgcloud push`
3. `npx tgcloud webhook`

Do not commit the CLI token. `.tgcloud/` is git-ignored on purpose.
