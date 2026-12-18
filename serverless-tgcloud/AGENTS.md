# AGENTS.md — context for AI coding agents

You are editing a **Telegram Serverless (`tgcloud`)** bot. This folder is the
**whole bot**, not a front door for something else. There is no Python worker,
no VPS and no npm at runtime.

## Hard rules of this runtime

- **JavaScript only**, ES modules, executed in a V8 isolate.
- **No npm packages at runtime.** Only `sdk` and files inside `tgcloud/`.
- **No filesystem, no ffmpeg, no yt-dlp, no shell, no `setTimeout`.**
  "Later" always means a task (`tasks.enqueue`).
- **Imports** of project modules are relative and **must end in `.js`**.
- **No `Buffer`** — use `Uint8Array` (`lib/bytes.js`).
- `api.*` returns the unwrapped `result` and throws `BotApiError` on failure.
- `kv` values are JSON, ≤ 64 KB, TTL ≤ 30 days; `cache` may lose a value at any
  moment and is only for throttles.
- Outbound `fetch` responses are capped around 30 MB; the JS heap around 128 MiB.

## What the bot does

```
handlers/message.js      commands + resolve a link with TypeTube REST -> buttons
handlers/callback_query.js  answer the tap instantly, enqueue tasks/deliver
tasks/deliver.js         probe size -> route (URL / stream / refuse) -> deliver
lib/typetube.js          REST client: /resolve, size probe, /diag self-check
lib/media.js             streams -> button choices, filenames
lib/delivery.js          pure routing decision + user-facing refusal text
lib/send.js              sendVideo/sendAudio by URL or by InputFile bytes
lib/progress.js          one edited progress card (MB, %, speed, ETA)
lib/state.js             kv selections + atomic per-user throttle
lib/owner.js             owner-only alerts
```

## Invariants — do not break these

1. **Nothing in module scope.** The isolate can be recycled between calls: state
   goes in `kv`/`cache`, work goes in a task.
2. **A handler never waits on the network for long.** Resolve is the only network
   call in a handler (20 s timeout); delivery always runs in `tasks/deliver`.
3. **No backend detail reaches a user.** Engine names, URLs, error codes and the
   API key go to `alertOwner()` only. User text is human, quantified and calm.
4. **Every edit is flood-safe.** Use `shouldEdit()` with `config.progressIntervalS`.
5. **Size ceilings are honest.** ≤ 19 MB by URL, ≤ 28 MB streamed, above that a
   refusal with the real numbers. Never promise more.

## Before you push

```bash
npm test                                    # 40 checks, stub sdk, no network
npx tgcloud run handlers/message '{"chat":{"id":1},"from":{"id":1},"text":"/start"}'
npx tgcloud push                            # plain push: deploys handlers, tasks, lib
npx tgcloud webhook                         # expect: in sync
```

Never commit the CLI token: `.tgcloud/` is git-ignored on purpose. `test/` and
`node_modules/` are local-only and never deployed.
