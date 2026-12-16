"""Every user-facing string in one place.

Rule of this repository: users only ever see friendly, branded copy. Backend
details (engine names, stack traces, byte counts, quotas, logs) are owner-only
and live in :mod:`app.ui.owner_texts`.
"""

from __future__ import annotations

from app import __version__

BOT_NAME = "TypeTube Downloader"
BRAND_LINE = "Fast · Serverless · 18 platforms"

WELCOME = (
    f"🎬 <b>{BOT_NAME}</b>\n"
    f"<i>{BRAND_LINE}</i>\n"
    "━━━━━━━━━━━━━━━━━━━━\n\n"
    "Send me a link and I'll fetch the video or the audio for you — "
    "with a live ETA so you always know what's happening.\n\n"
    "<b>What I accept</b>\n"
    "• YouTube · YouTube Music · Spotify · SoundCloud\n"
    "• Instagram · X (Twitter) · Facebook · TikTok\n"
    "• Vimeo · Dailymotion · Reddit · Pinterest · and more\n\n"
    "<b>How to use</b>\n"
    "1. Paste a link\n"
    "2. Pick 🎬 video quality or 🎵 audio\n"
    "3. Wait for the progress card — the file arrives when it's done\n\n"
    "<i>Tip: /settings remembers your favourite format.</i>"
)

HELP = (
    "📖 <b>How to use {bot}</b>\n"
    "━━━━━━━━━━━━━━━━━━━━\n\n"
    "<b>1 · Send a link</b>\n"
    "Paste any supported URL. I resolve it, show you the title and offer "
    "formats.\n\n"
    "<b>2 · Choose an output</b>\n"
    "🎬 <b>Video</b> — 2160p / 1440p / 1080p / 720p / 480p / 360p\n"
    "🎵 <b>Audio</b> — M4A, best available bitrate\n\n"
    "<b>3 · Watch the ETA card</b>\n"
    "The card shows a circular gauge, a progress bar, downloaded / total MB, "
    "live speed and a countdown. It refreshes on a delay on purpose — that "
    "keeps the bot responsive for everyone. Press <b>Cancel</b> any time.\n\n"
    "<b>Commands</b>\n"
    "/start — welcome screen\n"
    "/help — this guide\n"
    "/settings — default format\n"
    "/about — what powers the bot\n"
    "/id — your Telegram id\n"
    "/cancel — stop the running job\n\n"
    "<b>Limits</b>\n"
    "• Up to <b>{limit}</b> per file\n"
    "• Files bigger than the API ceiling are split into numbered parts\n"
    "• Fair-use quota keeps the service free for everyone"
)

ABOUT = (
    f"ℹ️ <b>About {BOT_NAME}</b>\n"
    "━━━━━━━━━━━━━━━━━━━━\n\n"
    f"<b>Version</b> · v{__version__}\n"
    "<b>Architecture</b> · serverless-first webhook service\n"
    "<b>Resolvers</b> · dual engine with automatic fallback\n"
    "<b>Platforms</b> · 18+ media sources\n"
    "<b>Runtime</b> · Render · VPS · Termux\n\n"
    "Built for people who just want the file, not a slideshow of ads. "
    "No accounts, no trackers, no stored media — every download lives in a "
    "temporary workspace and is deleted right after it is delivered."
)

NEED_LINK = (
    "🔗 <b>Send me a link</b>\n\n"
    "Paste a video or music URL and I'll take it from there.\n"
    "<i>Example:</i> <code>https://youtu.be/dQw4w9WgXcQ</code>"
)

UNSUPPORTED_LINK = (
    "🤔 That doesn't look like a link I can open.\n\n"
    "Send a full URL starting with <code>http://</code> or "
    "<code>https://</code>."
)

BUSY = (
    "⏳ <b>You already have a download running.</b>\n\n"
    "Let it finish (or press <b>Cancel</b> on the progress card) and send the "
    "link again."
)

COOLDOWN = "🕒 <b>Slow down a little.</b> Try again in about <b>{seconds}s</b>."

QUOTA_DONE = (
    "📊 <b>Daily limit reached.</b>\n\n"
    "You've used all <b>{limit}</b> downloads for today. The counter resets at "
    "midnight — thanks for keeping the bot healthy for everyone else!"
)

CANCELLED = "🚫 <b>Cancelled.</b> Nothing was uploaded."
NOTHING_TO_CANCEL = "Nothing is running right now."
JOB_GONE = "⌛️ This request expired. Send the link again, please."

GENERIC_ERROR = (
    "😕 <b>That one didn't work.</b>\n\n"
    "I couldn't fetch this link. It may be private, region-locked, age-gated or "
    "too large.\n\n"
    "<i>Try a different link, or pick a smaller quality from the menu.</i>"
)

TOO_LARGE = (
    "📦 <b>File too big.</b>\n\n"
    "This one is <b>{size}</b>, above my <b>{limit}</b> ceiling. Try a lower "
    "quality or the audio option."
)

TOO_LONG = (
    "⏱ <b>Too long to process.</b>\n\nThe maximum length I can handle is "
    "<b>{limit}</b>."
)

LINK_ACCEPTED = (
    "🔗 <b>Link received</b>\n\n"
    "<code>{url}</code>\n\n"
    "Pick an output — the file arrives when it's ready:"
)

RESOLVING_TEXT = (
    "🔎 <b>Resolving…</b>\n"
    "Getting the title, formats and size.\n"
    "<code>{url}</code>"
)

SETTINGS = (
    "⚙️ <b>Your defaults</b>\n"
    "━━━━━━━━━━━━━━━━━━━━\n\n"
    "Output · <b>{kind}</b>\n"
    "Video quality · <b>{quality}</b>\n\n"
    "New links will use these without asking again."
)

OWNER_ONLY = "🔒 That command belongs to the bot owner."

# ---------------------------------------------------------------- progress card
PROGRESS_TITLE = {
    "resolving": "Resolving",
    "downloading": "Downloading",
    "converting": "Converting",
    "uploading": "Uploading",
    "done": "Delivered",
}

PROGRESS_HINT = "on a delay to keep the bot fast for everyone"

PART_LINE = "🧩 Part {index} of {total}"


def delivered_caption(title: str, engine: str, size: str, duration: str) -> str:
    lines = [f"🎬 <b>{title}</b>"]
    meta = [f"📦 {size}"]
    if duration and duration != "--:--":
        meta.append(f"⏱ {duration}")
    lines.append(" · ".join(meta))
    lines.append(f"\n<i>Powered by {BOT_NAME}</i>")
    return "\n".join(lines)


def audio_caption(title: str, uploader: str, size: str) -> str:
    lines = [f"🎵 <b>{title}</b>"]
    meta = [m for m in (uploader, size) if m]
    if meta:
        lines.append(" · ".join(meta))
    lines.append(f"\n<i>Powered by {BOT_NAME}</i>")
    return "\n".join(lines)
