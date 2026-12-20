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
handlers/message.js         commands, invite greeting, resolve -> buttons
handlers/callback_query.js  answer the tap instantly, enqueue tasks/deliver
tasks/deliver.js            probe size -> route (URL / stream / refuse) -> deliver
tasks/watch.js              watchdog: is the job alive, done, or stalled?
tasks/broadcast.js          paged broadcast to everyone who pressed /start
tasks/queue_run.js          serial queue: resolve -> best choice -> deliver -> next
lib/typetube.js             engine chain: /resolve, size probe, /diag self-check
lib/media.js                streams -> button choices, filenames
lib/delivery.js             pure routing decision + user-facing refusal text
lib/send.js                 sendVideo/sendAudio by URL or by InputFile bytes
lib/surface.js              the progress message (widget -> photo -> GIF -> text)
lib/widget.js               HTML progress widget (sendWidget + editMessageWidgetData)
lib/progress.js             the card itself (MB, %, speed, ETA, elapsed)
lib/queue.js                KV queue: items, states, /cancel /continue
lib/googledrive.js          Drive/Docs links -> direct download URLs
lib/direct.js               links that ARE files (any CDN): probe + deliver
lib/relay.js                opt-in POST to the worker for >28 MB (MTProto, 2 GB)
lib/jobs.js                 KV heartbeat/state per download (job:<id>)
lib/rich.js                 rich messages + styled/disabled buttons (+fallbacks)
lib/cards.js                every user-facing string and keyboard
lib/state.js                kv selections + atomic per-user throttle
lib/menu.js                 setMyCommands scopes + menu button
lib/audience.js             KV audience list for broadcasts
lib/owner.js                owner-only alerts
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
6. **A download always ends in words.** Every `deliver()` run closes its job in
   `lib/jobs.js` (`done` / `failed`), and `tasks/watch.js` closes the ones that
   died with the isolate (`stalled`). A user must never be left with a frozen
   card and no explanation.
7. **A queue never stops on one bad link.** Every exit path in `deliver()` calls
   `advanceQueue()`; `tasks/watch.js` does the same for a stall.
8. **Modern Bot API is a bonus, never a dependency.** `lib/rich.js` tries the
   10.x method and falls back to `parse_mode=HTML` on any error; `safeCall()`
   swallows a method the runtime does not expose.

## Before you push

```bash
npm test                                    # 83 checks, stub sdk, no network
npx tgcloud run handlers/message '{"chat":{"id":1},"from":{"id":1},"text":"/start"}'
npx tgcloud push                            # plain push: deploys handlers, tasks, lib
npx tgcloud webhook                         # expect: in sync
```

Never commit the CLI token: `.tgcloud/` is git-ignored on purpose. `test/` and
`node_modules/` are local-only and never deployed.
