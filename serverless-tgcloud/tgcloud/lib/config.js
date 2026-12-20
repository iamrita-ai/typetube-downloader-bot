// ---------------------------------------------------------------------------
//  EDIT THIS FILE BEFORE DEPLOYING
//  Nothing here is a bot token: the CLI access token stays in .tgcloud/ (local)
//  and the Bot API token never leaves Telegram.
// ---------------------------------------------------------------------------

export const config = {
  /** Your numeric Telegram id — unlocks /diag and /gifid. Get it with /id. */
  ownerId: 0,

  /** TypeTube REST key from @TypeTubeBot. Required: this is the only engine on
   *  Serverless (no ffmpeg, no yt-dlp, no npm packages). */
  typetubeKey: "tt_replace_with_your_key",

  /** TypeTube API origin. Only change this if you know why. */
  typetubeBase: "https://api.typetube.xyz",

  // --- fallback engines ----------------------------------------------------
  //  If the primary key is rejected (quota, rotation, outage) the bot walks this
  //  list instead of failing. Both entries are optional and empty by default:
  //  nothing extra is needed for the bot to work.
  //
  //  A second TypeTube key — same protocol, separate quota:
  typetubeKeyAlt: "",
  /** Origin for the second key (leave "" to reuse typetubeBase). */
  typetubeBaseAlt: "",
  /** Try the HTTP API anonymously when no key is set (costs one request). */
  typetubeKeyless: true,
  //
  //  Any number of extra resolvers that speak the same `GET /resolve?url=` JSON
  //  (a self-hosted TypeTube instance, a mirror, a friend's API):
  //    fallbackResolvers: [{ name: "home", base: "https://my.host", key: "..." }],
  //
  //  What cannot go here: yt-dlp, ffmpeg, aria2, Pyrogram. Those need a process,
  //  a filesystem and a subprocess — none of which exist in a V8 isolate.
  fallbackResolvers: [],

  /** Bot username without the @ — shown in /help. */
  botUsername: "your_bot_username",

  // --- delivery ceilings ---------------------------------------------------
  //  A URL handed to Telegram is fetched by Telegram: hard cap 20 MB.
  //  Above that we stream the bytes through the isolate: outbound HTTP
  //  responses are capped around 30 MB and the JS heap around 128 MiB.
  /** Files at or below this size are delivered by URL (no memory, no CPU). */
  urlDeliveryMaxMb: 19,

  /** Files up to this size are streamed into the isolate and uploaded.
   *  The runtime ceiling is ~30 MB (outbound response) — `lib/delivery.js`
   *  clamps anything larger, so setting 2048 here does not enable 2 GB files. */
  bufferMaxMb: 28,

  // --- behaviour -----------------------------------------------------------
  /** Seconds between two edits of the same progress message (flood safety). */
  progressIntervalS: 3,

  /** Highest video rendition offered in the quality keyboard. */
  maxVideoHeight: 720,

  /** One resolve per user per N seconds (0 disables the throttle). */
  userCooldownS: 5,

  // --- progress honesty ----------------------------------------------------
  //  A Serverless isolate cannot run a timer, so a watchdog *task* is scheduled
  //  after the delivery starts. It compares "when did we last hear from the job?"
  //  (KV heartbeat) with these numbers, and reports a stall instead of leaving
  //  the user staring at a frozen card.
  /** Seconds of silence before a normal (streamed) delivery counts as stalled. */
  stallSeconds: 90,

  /** Seconds of silence allowed while Telegram fetches the URL itself. */
  urlPatienceSeconds: 180,

  /** How long the watchdog waits between two checks. */
  watchIntervalS: 45,

  // --- progress rendering --------------------------------------------------
  //  "auto"   -> HTML widget (Bot API 10.4) if available, else ETA GIF, else text
  //  "widget" -> widget only,  "gif" -> GIF only,  "text" -> one plain card
  progressStyle: "auto",

  // --- queue ---------------------------------------------------------------
  /** Links accepted in one queue (a .txt or a multi-link message). */
  queueMaxLinks: 25,

  // --- the 2 GB path (optional, off by default) ----------------------------
  //  MTProto cannot run in an isolate. If you run the Python worker
  //  (`app/`, see docs/MTProto_2GB.md) with MT_API_ID / MT_API_HASH /
  //  RELAY_SECRET, put its base URL here and files above the isolate ceiling are
  //  uploaded by the worker over MTProto instead of being refused.
  //    relayUrl: "https://your-worker.onrender.com"
  //  Empty = stay honest and refuse big files.
  relayUrl: "",
  relaySecret: "",
  /** The worker's own MTProto ceiling in MB (max 2000). */
  relayMaxMb: 2000,

  /** Give up watching after this many checks (45 s * 12 = 9 minutes). */
  watchMaxChecks: 12,

  /** Ping the owner instantly on every failed delivery. */
  notifyOwner: true,

  // --- legacy v1 compatibility -------------------------------------------
  //  A stale `tgcloud/lib/forward.js` (the old "front door" that forwarded
  //  updates to a Python worker) is parsed by `tgcloud push` even when nothing
  //  imports it, so it must not crash on a missing export. These keep that file
  //  loadable. Nothing in v2 forwards anything: they are inert by default.
  /** ms before the old forwarder gave up on the worker. */
  forwardTimeoutMs: 4000,
  /** empty = the old forwarder is disabled (v2 never calls it). */
  workerUrl: "",
  /** empty = no shared secret (v2 has no worker to authenticate). */
  webhookSecret: "",
  /** false = the old forwarder stays off. */
  forwardUpdates: false,

  // --- branding ------------------------------------------------------------
  //  Two ways to show artwork, no file hosting needed:
  //   1. a public https URL that Telegram fetches itself (default, works now)
  //   2. a file_id from your own bot: send the picture with the caption /fileid
  //  A set file_id wins over the URL.
  startImageFileId: "",
  startImageUrl:
    "https://raw.githubusercontent.com/iamrita-ai/typetube-downloader-bot/main/assets/start_banner.png",

  /** Attach the source thumbnail to delivered videos (falls back if refused). */
  showThumbnails: true,

  // --- optional: ETA GIFs --------------------------------------------------
  //  Serverless cannot host files, but a GIF already on Telegram is just a
  //  file_id — zero bytes for us. Send the GIF to your bot once, read the id
  //  with /gifid, paste it here. Empty string = GIF mode off.
  gifDownloadFileId: "",
  gifDownloadUrl:
    "https://raw.githubusercontent.com/iamrita-ai/typetube-downloader-bot/main/assets/eta_download.gif",
  gifUploadFileId: "",
  gifUploadUrl:
    "https://raw.githubusercontent.com/iamrita-ai/typetube-downloader-bot/main/assets/eta_upload.gif",

  // --- owner tools ---------------------------------------------------------
  /** Users per broadcast task run (the task re-enqueues itself for the rest). */
  broadcastChunk: 20,
};

export default config;

// ---------------------------------------------------------------------------
//  Legacy v1 named exports.
//  `lib/forward.js` from v1 does `import { FORWARD_TIMEOUT_MS, WEBHOOK_SECRET,
//  WORKER_URL } from "./config.js"`; without these, `npx tgcloud push` dies with
//  "The requested module './config.js' does not provide an export named
//  'FORWARD_TIMEOUT_MS'" — even though the file is dead code. Keep them.
// ---------------------------------------------------------------------------
export const FORWARD_TIMEOUT_MS = config.forwardTimeoutMs;
export const WORKER_URL = config.workerUrl;
export const WEBHOOK_SECRET = config.webhookSecret;
export const FORWARD_UPDATES = config.forwardUpdates;
export const BOT_USERNAME = config.botUsername;

// v1 also imported these two by name.
export const URL_DELIVERY_MAX_MB = config.urlDeliveryMaxMb;
export const BUFFER_MAX_MB = config.bufferMaxMb;
export const MAX_VIDEO_HEIGHT = config.maxVideoHeight;
export const USER_COOLDOWN_S = config.userCooldownS;
export const OWNER_ID = config.ownerId;
export const NOTIFY_OWNER = config.notifyOwner;
export const PROGRESS_INTERVAL_S = config.progressIntervalS;
export const GIF_DOWNLOAD_FILE_ID = config.gifDownloadFileId;
export const GIF_UPLOAD_FILE_ID = config.gifUploadFileId;
export const TYPETUBE_API_KEY = config.typetubeKey;
export const TYPETUBE_BASE = config.typetubeBase;
