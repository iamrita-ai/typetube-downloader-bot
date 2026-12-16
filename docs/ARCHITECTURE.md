# 🏗️ Architecture

```
                        ┌──────────────────────────────┐
   Telegram ──HTTPS──►  │  aiohttp (webhook + /healthz)│
                        └──────────────┬───────────────┘
                                       ▼
                        ┌──────────────────────────────┐
                        │  aiogram 3 Dispatcher        │
                        │  owner → common → callbacks  │
                        │  → download (catch-all)      │
                        └──────────────┬───────────────┘
                                       ▼
                        ┌──────────────────────────────┐
                        │  services/jobs.py (JobRunner)│  lifecycle
                        └───┬──────────────────────┬───┘
                            ▼                      ▼
             ┌──────────────────────┐  ┌──────────────────────────┐
             │ services/pipeline    │  │ services/uploader        │
             │ typetube → node →    │  │ split → send → calibrate │
             │ yt-dlp + observer    │  └────────────┬─────────────┘
             └─────────┬────────────┘               ▼
                       ▼                    app/ui/progress.py
             app/engines/*.py               (single throttled card)
             python · node subprocess ·
             thread (yt-dlp)
                       └────────► ui/progress ◄────────┘
```

---

## Modules

| Path | Responsibility |
|---|---|
| `app/config.py` | Pydantic-settings. Typed, validated, secret-safe. Fails fast on bad config |
| `app/main.py` | Builds Bot/Dispatcher, webhook aiohttp app, health + landing, owner alert worker, signal handling |
| `app/core/types.py` | `Job`, `Progress`, `MediaResult`, `Stage`, policy exceptions |
| `app/core/context.py` | `AppContext`: engines, uploader, job registry, pending menus, cooldown, quota, owner notify |
| `app/core/logging_conf.py` | Console + ring buffer + owner-alert log handlers |
| `app/engines/base.py` | `BaseEngine` contract |
| `app/engines/typetube_engine.py` | Primary resolver. Defensive `getattr` mapping so SDK versions can't break us |
| `app/engines/typetube_node_engine.py` | Middle engine. Spawns one `node` process per job and speaks NDJSON with `bridge/typetube_node/index.mjs` |
| `bridge/typetube_node/` | JavaScript side of that engine: the `typetube` SDK, progress events, policy exits |
| `app/engines/ytdlp_engine.py` | Final fallback. Two-pass: metadata (limit check) then download |
| `app/services/pipeline.py` | Engine order + fallback rules + attempt trail + `observer` hook for telemetry |
| `app/services/jobs.py` | The only place that knows the full order of operations |
| `app/services/uploader.py` | Effective ceiling, splitting, sending, throughput calibration |
| `app/services/store.py` | Atomic JSON store: users, quotas, prefs, stats |
| `app/ui/*` | All copy, keyboards, progress card, owner formatting |
| `app/utils/*` | Bars/ETA math, filesystem + splitter, cross-thread callback bridge |

---

## Life of a download

1. **Link** — `handlers/download.py` extracts the first URL, runs the guards
   (allow-list → cooldown → one job at a time → daily quota) and stores a
   `PendingRequest` with a 10-char id (Telegram callback data is limited to 64 bytes,
   so URLs never travel in buttons).
2. **Pick** — `handlers/callbacks.py` validates the request belongs to the clicker,
   drops the pending entry, and calls `JobRunner.start`.
3. **Card** — a `StatusMessage` is sent (text or GIF animation) and immediately shows
   *Resolving…*.
4. **Enforce** — `JobRunner` acquires the global semaphore, creates a per-job
   workspace, and calls the pipeline with `max_bytes` / `max_duration`.
5. **Resolve** — engine #1 (TypeTube, Python SDK) resolves and downloads. Progress
   objects are normalised into `Progress` and pushed to the card.
6. **Fallback** — a recoverable `EngineError` moves the same job down the chain:
   `typetube → typetube-node (Node subprocess) → yt-dlp (worker thread)`. Every attempt
   is reported to the pipeline's `observer`, which records the outcome per engine and
   raises an instant owner alarm when one engine crosses the failure threshold. A
   `PolicyError` (too large / too long / cancelled) never falls back.
   Each engine maps its own progress into the same `Progress` type, so the card looks
   identical no matter who did the work.
7. **Split** — the uploader computes the effective ceiling and cuts the file with
   `ffmpeg -c copy` (byte-split fallback) when needed.
8. **Upload** — parts are sent with captions and a real thumbnail; upload % is a
   calibrated estimate.
9. **Report** — success → owner DM `JOB DONE`; failure → owner DM `JOB FAILED` with the
   full attempt trail. The user always gets friendly copy only.
10. **Clean** — the workspace is removed in a `finally` block, the job is unregistered
    and the card is finalised.

---

## Threading model

* Everything user-facing is `asyncio` on one loop.
* yt-dlp is synchronous → `asyncio.to_thread`, with progress hooks hopping back via
  `CallbackBridge` (`run_coroutine_threadsafe` when the call comes from a worker thread).
* The Node bridge is a child process (`asyncio.create_subprocess_exec`) streamed line by
  line; a watchdog polls the job's cancel flag and terminates it (SIGTERM → SIGKILL).
* ffmpeg/ffprobe run as subprocesses inside `to_thread` so the loop never blocks.
* Per-user and global guards live in `AppContext` (in-memory, single process).

---

## Why the ETA card is delayed

Telegram rate-limits message edits per chat. Editing every progress tick is the #1
cause of `429 Too Many Requests` in downloader bots, and a flood-waited bot looks
dead to *everyone*. The card therefore:

* keeps only the newest snapshot (older pushes are overwritten, not queued),
* publishes at most once per `PROGRESS_INTERVAL` (default 9 s, min 3 s),
* obeys `TelegramRetryAfter` automatically,
* animates cheaply (spinner + stepped gauge + looping GIF) so it *feels* live
  without extra API calls.

See [PROGRESS_AND_ETA.md](PROGRESS_AND_ETA.md).

---

## Scaling notes

| Need | Change |
|---|---|
| More throughput | Raise `MAX_CONCURRENT_DOWNLOADS` (watch RAM: each job ≈ one ffmpeg process) |
| Multiple instances | Move `AppContext` registries + `Store` to Redis/Postgres; today it is single-process by design |
| Durable stats | Replace `Store` with Postgres — the interface is 6 methods |
| New platform | Write a `BaseEngine` adapter and insert it in `AppContext`'s chain |
| Add an engine type | Implement `available` + `detail` so `/engines` can explain it |
