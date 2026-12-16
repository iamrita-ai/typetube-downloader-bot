# ⏳ Progress, ETA and the anti-flood delay

The ETA card is the personality of this bot, so it gets its own page.

---

## What the card shows

```
📥 Downloading…
⠸ ◐ ████████░░░░░░░░ 49.5%
📦 24.60 MB of 49.69 MB
⚡ 3.05 MB/s   ⏳ ETA 00:08

🔗 https://youtu.be/dQw4w9WgXcQ
⟳ refreshing on a delay to keep the bot fast for everyone
```

| Element | Source | Fallback |
|---|---|---|
| Stage headline | `Progress.stage` | `Resolving` |
| Part counter | uploader (`Part 1 of 3`) | hidden when single-part |
| Circular gauge | `circle_gauge(percent)` → `○ ◔ ◐ ◓ ◕ ●` | animates when percent is unknown |
| Block bar | `progress_bar(percent, 16)` with fractional `▏▎▍▌▋▊▉█` | sliding head when unknown |
| Percentage | engine percent, else `downloaded / total` | `--%` |
| **done MB of total MB** | byte counters | only the received line when total is unknown |
| Speed | engine bytes/s | hidden outside the download stage |
| **ETA** | engine ETA, else `(total − downloaded) / speed` | `--:--` |

---

## The delay (why it exists)

Telegram throttles `editMessageText`/`editMessageCaption`. A card that edits on every
progress tick (dozens per second) gets a `429`, and after a few of those the whole
chat feels broken.

This bot publishes **at most one edit per `PROGRESS_INTERVAL`** — default **9
seconds**, hard-clamped to a **3-second minimum**:

```python
@field_validator("progress_interval")
def _clamp_interval(cls, value):
    return max(3.0, min(float(value), 120.0))
```

Implementation (`app/ui/progress.py`):

* `push()` never talks to Telegram. It overwrites the latest snapshot and sets an
  `asyncio.Event`.
* One consumer loop per job waits on the event **with a timeout equal to the interval**,
  so the card keeps animating even when no new numbers arrive.
* Edits are wrapped in a lock; `TelegramRetryAfter` is honoured with a sleep;
  "message is not modified" is ignored.
* The card is finalised once with `status.final()` — the loop is cancelled first, so
  no edit can race the final text.

Total per download: a handful of edits instead of hundreds.

---

## Animation modes

**`PROGRESS_MODE=text`** (default) — the card is a normal message; motion comes from
the braille spinner and the stepped circular gauge.

**`PROGRESS_MODE=animation`** — the bot sends `assets/eta_download.gif` (blue ring) or
`assets/eta_upload.gif` (green ring) once, then live-edits the **caption**. The GIF loops
on the client while the numbers stream, so the user sees continuous motion with zero
extra API calls. Regenerate the assets any time:

```bash
python scripts/generate_assets.py
```

If the GIF is missing, the bot silently falls back to text mode — no user-facing error.

---

## Upload progress

Telegram's HTTP client never exposes how many bytes of an upload have been sent, so
the upload stage cannot be measured — only estimated honestly:

1. Start from `UPLOAD_SPEED_MBPS` (default 1.5).
2. Interpolate: `percent = min(97, elapsed / expected_duration * 100)`.
3. After each part, measure the real duration and fold it in with a 70/30 EMA.
4. Never report 100 % until Telegram confirms the send.

That is why the upload card tops out at 97 % and then jumps to *Delivered* — the
alternative (a fake 100 % while nothing has arrived) is worse.

---

## Cancellation

The card carries a **Cancel** button (`stop|<job_id>`). Cancellation sets `Job.cancelled`,
which is polled by the yt-dlp progress hook (`raise _Abort`) and by the TypeTube
callback, so the transfer stops within a tick. The workspace is cleaned in `finally`.

---

## Tuning cheat-sheet

| Situation | Setting |
|---|---|
| `429` in logs | `PROGRESS_INTERVAL=15` |
| Users want snappier feedback | `PROGRESS_INTERVAL=6` (never below 3) |
| Big files on slow links | leave `9`; the ETA matters more than refresh rate |
| Phone / Termux | `PROGRESS_MODE=text`, `PROGRESS_INTERVAL=10` |
