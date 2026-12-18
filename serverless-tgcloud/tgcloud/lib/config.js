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

  /** Ping the owner instantly on every failed delivery. */
  notifyOwner: true,

  // --- optional: ETA GIFs --------------------------------------------------
  //  Serverless cannot host files, but a GIF already on Telegram is just a
  //  file_id — zero bytes for us. Send the GIF to your bot once, read the id
  //  with /gifid, paste it here. Empty string = GIF mode off.
  gifDownloadFileId: "",
  gifUploadFileId: "",
};

export default config;
