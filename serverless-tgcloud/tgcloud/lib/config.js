// ---------------------------------------------------------------------------
//  EDIT THIS FILE BEFORE DEPLOYING
//  Nothing here is a bot token: the CLI access token stays in .tgcloud/ (local).
// ---------------------------------------------------------------------------

/** Public webhook URL of the Python worker (Render / VPS). */
export const WORKER_URL = "https://typetube-downloader-bot.onrender.com/webhook";

/** Must be identical to WEBHOOK_SECRET on the worker. */
export const WEBHOOK_SECRET = "change-me-to-the-same-random-secret";

/** Bot username without the @ — used to build deep-link handoff buttons. */
export const BOT_USERNAME = "your_bot_username";

/** Forward raw updates to the worker? Set false to keep everything local. */
export const FORWARD_UPDATES = true;

/** How long a forwarded request may take before we give up (ms). */
export const FORWARD_TIMEOUT_MS = 4000;
