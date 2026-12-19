// Which delivery route to take for one file. Pure function, unit-tested.

/**
 * Hard ceilings of this runtime. Not preferences: an outbound response is capped
 * around 30 MB and the isolate heap around 128 MiB, so a larger `bufferMaxMb`
 * would only turn a clear refusal into an out-of-memory crash.
 */
export const HARD_URL_CAP_MB = 20;
export const HARD_BUFFER_CAP_MB = 30;

/**
 * Hosts that only answer the machine that resolved them: they are IP-bound and
 * signed, with a short expiry. Telegram's fetchers get a 403, which surfaces as
 * "Bad Request: failed to get HTTP URL content". For these we must stream the
 * bytes ourselves — there is no URL route.
 * @param {string} url
 * @returns {boolean}
 */
export function needsDirectFetch(url) {
  let host = "";
  try {
    host = new URL(String(url)).hostname.toLowerCase();
  } catch {
    return false;
  }
  return (
    host.endsWith("googlevideo.com") ||
    host.endsWith("ytimg.com") ||
    host.includes("ggpht.com") ||
    host.includes("googleusercontent.com") ||
    host.endsWith("akamaized.net") ||
    // Google Drive / Docs answer only the session that asked for the file
    host === "drive.google.com" ||
    host === "docs.google.com" ||
    host.endsWith("drive.usercontent.google.com")
  );
}

/** @typedef {"url"|"buffer"|"too_big"|"unknown"} Mode */

/**
 * @param {{bytes: number|null, urlMaxMb: number, bufferMaxMb: number, urlFailed?: boolean,
 *          forceBuffer?: boolean}} input
 * @returns {{mode: Mode, reason: string, limitBytes: number}}
 */
export function decide(input) {
  const urlMax = Math.min(HARD_URL_CAP_MB, Math.max(1, Number(input.urlMaxMb) || 19)) * 1024 * 1024;
  const bufferMax = Math.min(HARD_BUFFER_CAP_MB, Math.max(1, Number(input.bufferMaxMb) || 28)) * 1024 * 1024;
  const size = Number(input.bytes);

  if (input.forceBuffer) {
    if (!Number.isFinite(size) || size <= 0) {
      return { mode: "buffer", reason: "host cannot be fetched by Telegram; streaming", limitBytes: bufferMax };
    }
    if (size <= bufferMax) {
      return { mode: "buffer", reason: "host cannot be fetched by Telegram; streaming", limitBytes: bufferMax };
    }
    return { mode: "too_big", reason: "above the Serverless ceiling", limitBytes: bufferMax };
  }

  if (!Number.isFinite(size) || size <= 0) {
    // Unknown size: the URL route still works and costs us nothing, so try it —
    // Telegram answers with "file is too big" if it does not fit, and the caller
    // then falls back to streaming.
    return input.urlFailed
      ? { mode: "buffer", reason: "size unknown, URL route failed", limitBytes: bufferMax }
      : { mode: "url", reason: "size unknown, trying URL delivery first", limitBytes: urlMax };
  }

  if (!input.urlFailed && size <= urlMax) {
    return { mode: "url", reason: "fits the 20 MB URL-delivery cap", limitBytes: urlMax };
  }
  if (size <= bufferMax) {
    return { mode: "buffer", reason: "streamed through the isolate and uploaded", limitBytes: bufferMax };
  }
  return { mode: "too_big", reason: "above the Serverless ceiling", limitBytes: bufferMax };
}

/**
 * Seconds to move `bytes` at `bps` (defaults to a cautious mobile-ish 1.5 MB/s).
 * @param {number} bytes
 * @param {number} [bps]
 * @returns {number}
 */
export function estimateSeconds(bytes, bps = 1_500_000) {
  const size = Number(bytes);
  const rate = Number(bps) || 1_500_000;
  if (!Number.isFinite(size) || size <= 0) return 0;
  return Math.max(1, Math.ceil(size / rate));
}

/**
 * Human sentence for the "too big" case — no backend names, no stack traces.
 * @param {{megabytes: number, ceilingMb: number, kind: "video"|"audio"|"image"|"document"}} input
 * @returns {string}
 */
export function tooBigMessage(input) {
  const size = input.megabytes.toFixed(1);
  const ceiling = Math.round(input.ceilingMb);
  if (input.kind === "document" || input.kind === "image") {
    return (
      `This file is ${size} MB — over the ${ceiling} MB limit of the free hosting mode.\n\n` +
      "Split it, or use the self-hosted mode (2 GB) described in docs/WHY_SERVERLESS_ONLY.md."
    );
  }
  if (input.kind === "video") {
    return (
      `This video is ${size} MB — over the ${ceiling} MB limit of the free hosting mode.\n\n` +
      "Try the 🎵 audio option, or a shorter clip. Larger files need the self-hosted mode."
    );
  }
  return (
    `This audio file is ${size} MB — over the ${ceiling} MB limit of the free hosting mode.\n\n` +
    "Larger files need the self-hosted mode."
  );
}
