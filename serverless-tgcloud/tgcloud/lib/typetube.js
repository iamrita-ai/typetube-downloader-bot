// TypeTube REST client — the only engine available inside a V8 isolate
// (no ffmpeg, no yt-dlp, no npm). Same API the Python and Node packages use.

import { fetch } from "sdk";
import { config } from "./config.js";
import { timeoutSignal } from "./env.js";

const TIMEOUT_MS = 20000;

/** @typedef {{ok: true, data: any} | {ok: false, code: string, message: string, status: number}} ApiResult */

/**
 * @param {string} path
 * @param {Record<string, string>} params
 * @param {string} [bearer]
 * @returns {Promise<ApiResult>}
 */
async function getJson(path, params, bearer) {
  const query = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
  const url = `${config.typetubeBase}${path}${query ? `?${query}` : ""}`;

  const headers = { accept: "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  else headers["x-api-key"] = config.typetubeKey;

  let response;
  try {
    response = await fetch(url, { method: "GET", headers, signal: timeoutSignal(TIMEOUT_MS) });
  } catch (error) {
    return { ok: false, code: "NETWORK", message: String(error?.message ?? error), status: 0 };
  }

  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    return { ok: false, code: "BAD_RESPONSE", message: "unreadable API response", status: response.status };
  }

  if (!response.ok || body?.ok === false || body?.success === false) {
    const detail = body?.error ?? {};
    return {
      ok: false,
      code: String(detail.code ?? `HTTP_${response.status}`),
      message: String(detail.message ?? body?.message ?? `HTTP ${response.status}`),
      status: response.status,
    };
  }
  const data = body && typeof body === "object" && "data" in body ? body.data : body;
  return { ok: true, data };
}

/**
 * Is a usable key configured (i.e. not the shipped placeholder)?
 * @returns {boolean}
 */
export function hasKey() {
  const key = String(config.typetubeKey ?? "").trim();
  return key.length > 0 && !key.startsWith("tt_replace");
}

/**
 * Exchange the API key for a short-lived bearer token (the API's own flow).
 * @returns {Promise<string|null>}
 */
async function exchangeToken() {
  if (!hasKey()) return null;
  const result = await getJson("/auth/token", { apiKey: config.typetubeKey });
  const token = result.ok ? result.data?.token : null;
  return typeof token === "string" && token ? token : null;
}

/**
 * Resolve any supported link into streams.
 * @param {string} url
 * @returns {Promise<{ok: true, data: any} | {ok: false, code: string, message: string}>}
 */
export async function resolveMedia(url) {
  if (!hasKey()) {
    return { ok: false, code: "NO_KEY", message: "No media API key configured." };
  }

  let result = await getJson("/resolve", { url });

  // A single retry: the isolate has no timers, but a dropped connection is
  // common on mobile networks and the second attempt almost always succeeds.
  if (!result.ok && result.code === "NETWORK") {
    result = await getJson("/resolve", { url });
  }

  // Expired/rotated key -> try the documented token exchange once.
  if (!result.ok && (result.status === 401 || result.code === "UNAUTHORIZED")) {
    const token = await exchangeToken();
    if (token) result = await getJson("/resolve", { url }, token);
    if (!result.ok && token) result = await getJson("/resolve", { url });
  }

  return result;
}

/**
 * Size of a remote file, without downloading it.
 * Tries HEAD, then a one-byte ranged GET (some CDNs reject HEAD).
 * @param {string} url
 * @returns {Promise<number|null>} bytes, or null when the server won't say
 */
export async function probeSize(url) {
  const timeout = () => timeoutSignal(12000);

  try {
    const head = await fetch(url, { method: "HEAD", signal: timeout() });
    const fromHead = contentLength(head);
    if (fromHead) return fromHead;
  } catch {
    /* fall through */
  }

  try {
    const ranged = await fetch(url, { headers: { range: "bytes=0-0" }, signal: timeout() });
    const total = totalFromRange(ranged);
    if (total) return total;
    const fromGet = contentLength(ranged);
    if (fromGet) return fromGet;
  } catch {
    /* unknown size */
  }

  return null;
}

/**
 * @param {any} response
 * @returns {number|null}
 */
function contentLength(response) {
  const raw = response?.headers?.get?.("content-length");
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * "bytes 0-0/4194304" -> 4194304
 * @param {any} response
 * @returns {number|null}
 */
function totalFromRange(response) {
  const raw = response?.headers?.get?.("content-range");
  const match = /\/(\d+)\s*$/.exec(String(raw ?? ""));
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Owner diagnostics: key present, API reachable.
 * @param {string} sampleUrl
 * @returns {Promise<string>} HTML block
 */
export async function selfCheck(sampleUrl) {
  const lines = ["<b>Diagnostics</b>"];
  lines.push(`key: ${hasKey() ? "present" : "missing"}`);
  lines.push(`base: ${config.typetubeBase}`);

  if (hasKey()) {
    const result = await resolveMedia(sampleUrl);
    lines.push(result.ok ? `resolve: ok (${String(result.data?.platform ?? "?")})` : `resolve: ${result.code} — ${result.message}`);
    if (result.ok) {
      const size = await probeSize(pickAnyUrl(result.data));
      lines.push(`size probe: ${size ? `${(size / (1024 * 1024)).toFixed(1)} MB` : "not reported"}`);
    }
  }
  return lines.join("\n");
}

/**
 * @param {any} data
 * @returns {string}
 */
function pickAnyUrl(data) {
  const candidate =
    data?.videoStreams?.[0]?.url ??
    data?.bestVideo?.url ??
    data?.audioStreams?.[0]?.url ??
    data?.bestAudio?.url;
  return typeof candidate === "string" ? candidate : "https://example.com/none";
}
