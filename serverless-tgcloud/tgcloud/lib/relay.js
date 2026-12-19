// The 2 GB path.
//
// A V8 isolate cannot speak MTProto: that needs raw sockets, a filesystem and a
// process, and it has none of the three. What it *can* do is one HTTP call. So
// when a file is bigger than the isolate ceiling, the bot asks the Python worker
// (which runs Pyrogram with `api_id`/`api_hash`) to upload it over MTProto:
//
//   bot: POST <relayUrl> { chat_id, url, caption, kind, filename }
//   worker: downloads the URL, uploads over MTProto (≤ 2000 MB), done
//
// Off by default. Empty `relayUrl` means the bot keeps refusing big files with
// honest numbers instead of pretending — nothing else changes.

import { fetch } from "sdk";
import { config } from "./config.js";
import { timeoutSignal } from "./env.js";

/**
 * Is a relay configured?
 * @returns {boolean}
 */
export function relayConfigured() {
  return /^https?:\/\//.test(String(config.relayUrl ?? "").trim());
}

/**
 * How many MB the relay may accept (its own MTProto ceiling).
 * @returns {number}
 */
export function relayMaxMb() {
  const value = Number(config.relayMaxMb);
  return Number.isFinite(value) && value > 0 ? Math.min(2000, value) : 2000;
}

/**
 * Hand one file to the worker for an MTProto upload.
 * @param {{chatId: number, url: string, caption?: string, kind?: string, filename?: string}} input
 * @returns {Promise<{ok: boolean, status?: number, error?: string, maxMb?: number}>}
 */
export async function relayUpload(input) {
  const base = String(config.relayUrl ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base) || !input?.url) return { ok: false, error: "relay is not configured" };

  const endpoint = base.endsWith("/relay") ? base : `${base}/relay`;
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        ...(config.relaySecret ? { "x-relay-secret": config.relaySecret } : {}),
      },
      body: JSON.stringify({
        chat_id: input.chatId,
        url: input.url,
        caption: input.caption ?? "",
        kind: input.kind ?? "document",
        filename: input.filename ?? undefined,
      }),
      signal: timeoutSignal(15000),
    });
  } catch (error) {
    return { ok: false, error: `relay unreachable: ${String(error?.message ?? error)}` };
  }

  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok || body?.ok === false) {
    return {
      ok: false,
      status: response.status,
      error: String(body?.error ?? `HTTP ${response.status}`),
    };
  }
  return { ok: true, status: response.status, maxMb: Number(body?.max_mb) || relayMaxMb() };
}
