// The resolve engine chain.
//
// A V8 isolate can only speak HTTP: no processes, no binaries, no filesystem.
// So every engine that *can* live here has the same shape — a REST endpoint that
// answers `GET /resolve?url=…` with the stream list. The chain is walked in order:
//
//   1. TypeTube with the primary key        (the default, required)
//   2. TypeTube with a second key           (optional: separate quota)
//   3. any self-hosted / mirror resolvers   (optional: your own endpoint)
//
// What can never be a link in this chain: yt-dlp, ffmpeg, aria2, Pyrogram — they
// need to spawn a process and write to disk. Those live in the Python worker
// (`../app`), which is a different deployment, not a fallback inside Serverless.

import { fetch } from "sdk";
import { config } from "./config.js";
import { timeoutSignal } from "./env.js";

const TIMEOUT_MS = 20000;

/**
 * @typedef {{name: string, base: string, key: string}} Engine
 * @typedef {{ok: true, data: any, engine: string, tried: object[]}
 *          | {ok: false, code: string, message: string, status: number, tried: object[]}} ApiResult
 */

/**
 * @param {Record<string, string>} params
 * @param {Engine} engine
 * @param {string} [bearer]
 * @param {string} path
 * @returns {Promise<{ok: true, data: any} | {ok: false, code: string, message: string, status: number}>}
 */
async function getJson(path, params, engine, bearer) {
  const query = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
  const base = String(engine.base ?? "").replace(/\/+$/, "");
  const url = `${base}${path}${query ? `?${query}` : ""}`;

  const headers = { accept: "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  else if (engine.key) headers["x-api-key"] = engine.key;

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
 * Is a key real (not empty, not the shipped placeholder)?
 * @param {unknown} key
 * @returns {boolean}
 */
function keyUsable(key) {
  const value = String(key ?? "").trim();
  return value.length > 0 && !value.startsWith("tt_replace");
}

/**
 * Is a usable primary key configured?
 * @returns {boolean}
 */
export function hasKey() {
  return keyUsable(config.typetubeKey);
}

/**
 * The engines to try, in order. Empty when nothing is configured.
 * @returns {Engine[]}
 */
export function resolverChain() {
  /** @type {Engine[]} */
  const chain = [];
  if (keyUsable(config.typetubeKey)) {
    chain.push({ name: "typetube", base: config.typetubeBase, key: config.typetubeKey });
  } else if (config.typetubeKeyless !== false) {
    // No key configured: still try the HTTP API anonymously. If the service
    // allows public traffic it just works; if it answers 401 we report NO_KEY
    // exactly as before. Costs one request and can only help.
    chain.push({ name: "typetube-public", base: config.typetubeBase, key: "" });
  }
  if (keyUsable(config.typetubeKeyAlt)) {
    chain.push({
      name: "typetube-alt",
      base: config.typetubeBaseAlt || config.typetubeBase,
      key: config.typetubeKeyAlt,
    });
  }
  const extras = Array.isArray(config.fallbackResolvers) ? config.fallbackResolvers : [];
  for (const extra of extras) {
    if (!extra || typeof extra.base !== "string" || !extra.base.startsWith("http")) continue;
    chain.push({
      name: String(extra.name ?? "fallback").slice(0, 24),
      base: extra.base,
      key: String(extra.key ?? ""),
    });
  }
  return chain;
}

/**
 * Exchange an API key for a short-lived bearer token (the API's own flow).
 * @param {Engine} engine
 * @returns {Promise<string|null>}
 */
async function exchangeToken(engine) {
  if (!keyUsable(engine.key)) return null;
  const result = await getJson("/auth/token", { apiKey: engine.key }, engine);
  const token = result.ok ? result.data?.token : null;
  return typeof token === "string" && token ? token : null;
}

/**
 * One engine: retry a dropped connection once, exchange a rejected key once.
 * @param {Engine} engine
 * @param {string} url
 * @returns {Promise<{ok: true, data: any} | {ok: false, code: string, message: string, status: number}>}
 */
export async function resolveWithEngine(engine, url) {
  let result = await getJson("/resolve", { url }, engine);

  // The isolate has no timers, but a dropped connection is common on mobile
  // networks and the second attempt almost always succeeds.
  if (!result.ok && result.code === "NETWORK") {
    result = await getJson("/resolve", { url }, engine);
  }

  // Expired/rotated key -> try the documented token exchange once.
  if (!result.ok && (result.status === 401 || result.status === 403 || result.code === "UNAUTHORIZED")) {
    const token = await exchangeToken(engine);
    if (token) result = await getJson("/resolve", { url }, engine, token);
    if (!result.ok && token) result = await getJson("/resolve", { url }, engine);
  }

  return result;
}

/**
 * Resolve any supported link into streams, walking the whole engine chain so a
 * dead key is not a dead bot.
 * @param {string} url
 * @returns {Promise<ApiResult>}
 */
export async function resolveMedia(url) {
  const chain = resolverChain();
  if (chain.length === 0) {
    return {
      ok: false,
      code: "NO_KEY",
      message: "No media API key configured.",
      status: 0,
      tried: [],
    };
  }

  /** @type {{engine: string, ok: boolean, code: string}[]} */
  const tried = [];
  let last = { code: "UNKNOWN", message: "no engine answered", status: 0 };

  for (const engine of chain) {
    const result = await resolveWithEngine(engine, url);
    tried.push({ engine: engine.name, ok: result.ok, code: result.ok ? "OK" : result.code });
    if (result.ok) return { ...result, engine: engine.name, tried };
    last = { code: result.code, message: result.message, status: result.status };
  }

  // A rate-limited resolver is not a broken link — say so, and say when.
  if (last.status === 429 || /RATE_LIMIT|TOO_MANY|BUSY/i.test(String(last.code))) {
    return { ok: false, code: "BUSY", message: "the resolver is rate-limiting this bot", status: 429, tried };
  }
  return { ok: false, ...last, tried };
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
 * Owner diagnostics: which engines exist, which one answered.
 * @param {string} sampleUrl
 * @returns {Promise<string>} HTML block
 */
export async function selfCheck(sampleUrl) {
  const chain = resolverChain();
  const lines = ["<b>Diagnostics</b>"];
  lines.push(`key: ${hasKey() ? "present" : "none — trying the public tier"}`);
  lines.push(`engine chain: ${chain.length ? chain.map((engine) => engine.name).join(" → ") : "none"}`);
  if (chain.length === 0) {
    lines.push("resolve: NO_KEY — nothing is configured");
    return lines.join("\n");
  }

  const result = await resolveMedia(sampleUrl);
  if (result.ok) {
    lines.push(`resolve: ok (${String(result.data?.platform ?? "?")}) via ${result.engine}`);
    const size = await probeSize(pickAnyUrl(result.data));
    lines.push(`size probe: ${size ? `${(size / (1024 * 1024)).toFixed(1)} MB` : "not reported"}`);
  } else {
    lines.push(`resolve: ${result.code} — ${result.message}`);
  }
  if (result.tried.length > 1) {
    lines.push(`tried: ${result.tried.map((step) => `${step.engine}=${step.code}`).join(", ")}`);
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
