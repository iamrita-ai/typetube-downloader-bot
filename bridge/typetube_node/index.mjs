/**
 * TypeTube Node bridge — lets the Python bot use the JavaScript SDK
 * (https://github.com/botstelegram7-cmyk/typetube) as a fallback engine.
 *
 * The public cluster needs NO API key (rate-limited per IP), which is exactly
 * why this engine sits between "TypeTube with a key" and yt-dlp in the chain.
 *
 * Contract with the Python side (see app/engines/typetube_node_engine.py):
 *
 *   argv[2] = JSON payload {
 *       url, kind: "video"|"audio", quality, output, ffmpegPath?,
 *       workers?, maxBytes?, maxDuration?
 *   }
 *   stdout  = NDJSON events, one per line:
 *       {"type":"meta",     title, uploader, duration, thumbnail, id}
 *       {"type":"progress", downloaded, total, percent, speed, stage}
 *       {"type":"done",     output, size, title, uploader, duration}
 *       {"type":"error",    code, message}
 *   exit code 0 = success, 1 = error, 2 = rejected by policy
 */

const EMIT_INTERVAL_MS = 250;
const start = Date.now();
let lastEmit = 0;

const emit = (obj) => {
  try {
    process.stdout.write(JSON.stringify(obj) + "\n");
  } catch {
    /* stdout closed: the Python side went away */
  }
};

const fail = (message, code = 1) => {
  emit({ type: "error", message: String(message ?? "unknown error"), code });
  process.exit(code);
};

const payload = (() => {
  try {
    return JSON.parse(process.argv[2] ?? "{}");
  } catch (error) {
    fail(`invalid payload: ${error}`);
  }
})();

if (!payload.probe) {
  if (!payload.url) fail("url is required");
  if (!payload.output) fail("output is required");
}

const wanted = payload.kind === "audio" ? "audio" : "video";

// ---------------------------------------------------------------------------
// Defensive import: v4 exports the TypeTubeClient class, older builds exposed
// a createClient() factory. Support both so a minor bump never breaks the bot.
// ---------------------------------------------------------------------------
let client;
try {
  const sdk = await import("typetube");
  const factory = sdk.createClient ?? sdk.default?.createClient;
  const auth = payload.apiKey ? { apiKey: payload.apiKey } : {};
  if (typeof factory === "function") {
    client = factory(auth);
  } else {
    const Client = sdk.TypeTubeClient ?? sdk.default;
    if (typeof Client !== "function") throw new Error("no client export found");
    client = new Client({
      ...auth,
      autoReconnect: true,
      autoRefreshToken: true,
      retryOn429: true,
      timeoutMs: 30000,
    });
  }
} catch (error) {
  fail(`typetube sdk unavailable: ${error?.message ?? error}`);
}

// ---------------------------------------------------------------------------
// Probe mode: used at boot to learn whether this engine can authenticate at all.
// The upstream README advertises keyless public access, but typetube@4 requires
// a key, so guessing here would cost every job one wasted round trip.
// ---------------------------------------------------------------------------
if (payload.probe) {
  const result = { type: "probe", ping: false, auth: false, reason: "", latencyMs: 0 };
  const started = Date.now();
  try {
    const pong = await client.ping();
    result.ping = Boolean(pong?.pong);
    result.latencyMs = Number(pong?.latencyMs ?? Date.now() - started);
  } catch (error) {
    result.reason = `ping: ${error?.message ?? error}`;
  }
  try {
    await client.quota();
    result.auth = true;
  } catch (error) {
    if (!result.reason) result.reason = String(error?.message ?? error);
  }
  if (!result.auth && !result.reason) result.reason = "authentication rejected";
  emit(result);
  process.exit(result.auth ? 0 : 1);
}

// animated "--" so the parent process can see we are alive during resolve
const heartbeat = setInterval(() => emit({ type: "heartbeat" }), 3000);

const onProgress = (progress = {}) => {
  const now = Date.now();
  if (now - lastEmit < EMIT_INTERVAL_MS) return;
  lastEmit = now;
  emit({
    type: "progress",
    downloaded: Number(progress.downloadedBytes ?? 0),
    total: Number(progress.totalBytes ?? 0) || null,
    percent: Number.isFinite(progress.percent) ? progress.percent : null,
    speed: Number(progress.speedBps ?? 0) || null,
    stage: progress.stage ?? "downloading",
  });
};

process.on("SIGTERM", () => {
  emit({ type: "error", message: "terminated", code: 3 });
  process.exit(3);
});
process.on("uncaughtException", (error) => fail(error?.stack ?? error));
process.on("unhandledRejection", (error) => fail(error?.stack ?? error));

try {
  const track = await client.resolve(payload.url);
  clearInterval(heartbeat);

  const duration = Number(track?.duration ?? 0) || 0;
  emit({
    type: "meta",
    id: track?.id ?? null,
    title: track?.title ?? "media",
    uploader: track?.uploader ?? track?.artist ?? "",
    duration,
    thumbnail: track?.thumbnail ?? "",
  });

  // Policy checks before a single byte is transferred.
  if (payload.maxDuration && duration && duration > Number(payload.maxDuration)) {
    emit({ type: "error", message: `media too long: ${duration}s`, code: 2, policy: "too_long" });
    process.exit(2);
  }

  const options = {
    output: payload.output,
    workers: Number(payload.workers) || (wanted === "audio" ? 4 : 6),
    onProgress,
  };

  let result;
  if (wanted === "audio") {
    result = await client.downloadAudio(track, options);
  } else {
    const quality = payload.quality && payload.quality !== "best" ? payload.quality : "1080p";
    result = await client.downloadMedia(track, {
      ...options,
      quality,
      outputFormat: "mp4",
      ...(payload.ffmpegPath ? { ffmpegPath: payload.ffmpegPath } : {}),
    });
  }

  const size = Number(result?.size ?? 0) || 0;
  if (payload.maxBytes && size && size > Number(payload.maxBytes)) {
    emit({ type: "error", message: `file too large: ${size} bytes`, code: 2, policy: "too_large" });
    process.exit(2);
  }

  emit({
    type: "done",
    output: result?.output ?? payload.output,
    size,
    title: track?.title ?? result?.title ?? "media",
    uploader: track?.uploader ?? track?.artist ?? "",
    duration,
    mimeType: result?.mimeType ?? null,
    resolvedInMs: Date.now() - start,
  });
} catch (error) {
  clearInterval(heartbeat);
  const message = error?.message ?? String(error);
  const retryAfter = error?.retryAfter ?? error?.rateLimit?.retryAfter;
  fail(retryAfter ? `${message} (retry after ${retryAfter}s)` : message, 1);
}
