// Two delivery routes, both fully inside the Serverless runtime:
//   1. by URL  — Telegram fetches the file itself (≤20 MB, zero bytes for us)
//   2. by bytes — we stream it through the isolate and upload it (≤~30 MB)

import { BotApiError, InputFile, api, fetch } from "sdk";
import { asBytes, concat } from "./bytes.js";
import { config } from "./config.js";
import { fileName } from "./media.js";
import { renderCard, shouldEdit } from "./progress.js";

/** A delivery problem we can explain to the user without leaking internals. */
export class DeliveryError extends Error {
  /**
   * @param {"too_big"|"unavailable"|"failed"} kind
   * @param {string} detail internal detail — owner only
   */
  constructor(kind, detail) {
    super(detail);
    this.kind = kind;
    this.detail = detail;
  }
}

/**
 * Route 1 — hand Telegram a URL.
 * @param {{chatId: number, choice: any, title: string, duration: number, caption: string,
 *          performer?: string, threadId?: number}} input
 * @returns {Promise<any>} the sent Message
 */
export async function sendByUrl(input) {
  const { choice, chatId, title, duration, caption } = input;
  const common = {
    chat_id: chatId,
    caption,
    parse_mode: "HTML",
    duration: duration || undefined,
    ...(input.threadId ? { message_thread_id: input.threadId } : {}),
  };

  try {
    if (choice.kind === "audio") {
      return await api.sendAudio({
        ...common,
        audio: choice.url,
        title,
        performer: input.performer || undefined,
      });
    }
    return await api.sendVideo({
      ...common,
      video: choice.url,
      supports_streaming: true,
      width: undefined,
      height: choice.height || undefined,
    });
  } catch (error) {
    throw translate(error);
  }
}

/**
 * Route 2 — stream the file through the isolate, then upload the bytes.
 * @param {{chatId: number, choice: any, title: string, duration: number, caption: string,
 *          performer?: string, messageId?: number, totalBytes?: number|null,
 *          onProgress?: (state: {done: number, total: number, startedAt: number,
 *                                 stage?: "download"|"upload"}) => Promise<void>,
 *          threadId?: number}} input
 * @returns {Promise<{message: any, bytes: number}>}
 */
export async function sendByBytes(input) {
  const { choice, chatId, title, duration, caption } = input;

  let response;
  try {
    response = await fetch(choice.url, { headers: { accept: "*/*" } });
  } catch (error) {
    throw new DeliveryError("unavailable", `download failed: ${String(error?.message ?? error)}`);
  }
  if (!response.ok) {
    throw new DeliveryError("unavailable", `download HTTP ${response.status}`);
  }

  const declared = Number(response.headers?.get?.("content-length"));
  const total = Number.isFinite(declared) && declared > 0 ? declared : Number(input.totalBytes) || 0;
  const startedAt = Date.now();

  /** @type {Uint8Array[]} */
  const chunks = [];
  let done = 0;
  let lastEditAt = 0;

  try {
    for await (const raw of response.body) {
      const chunk = asBytes(raw);
      chunks.push(chunk);
      done += chunk.length;
      if (input.onProgress) {
        const now = Date.now();
        if (shouldEdit({ lastEditAt, now, intervalSeconds: config.progressIntervalS })) {
          lastEditAt = now;
          await input.onProgress({ done, total: total || done, startedAt }).catch(() => {});
        }
      }
    }
  } catch (error) {
    throw new DeliveryError("unavailable", `stream interrupted: ${String(error?.message ?? error)}`);
  }

  const bytes = concat(chunks, total || done);
  if (bytes.length === 0) throw new DeliveryError("unavailable", "empty body");

  if (input.onProgress) {
    await input
      .onProgress({ done: bytes.length, total: bytes.length, startedAt: Date.now(), stage: "upload" })
      .catch(() => {});
  }

  const name = fileName(title, choice.mimeType);
  const file = new InputFile(bytes, name, { type: choice.mimeType });

  const common = {
    chat_id: chatId,
    caption,
    parse_mode: "HTML",
    duration: duration || undefined,
    ...(input.threadId ? { message_thread_id: input.threadId } : {}),
  };

  try {
    const message =
      choice.kind === "audio"
        ? await api.sendAudio({ ...common, audio: file, title, performer: input.performer || undefined })
        : await api.sendVideo({
            ...common,
            video: file,
            supports_streaming: true,
            height: choice.height || undefined,
          });
    return { message, bytes: bytes.length };
  } catch (error) {
    throw translate(error);
  }
}

/**
 * Map a Bot API failure onto something we can say out loud.
 * @param {unknown} error
 * @returns {DeliveryError}
 */
export function translate(error) {
  if (error instanceof DeliveryError) return error;
  if (error instanceof BotApiError) {
    const description = String(error.description ?? "").toLowerCase();
    if (error.code === 429) {
      const wait = Number(error.parameters?.retry_after);
      const limited = new DeliveryError("failed", `bot api 429: ${error.description}`);
      limited.retryAfter = Number.isFinite(wait) && wait > 0 ? wait : 5;
      return limited;
    }
    if (error.code === 400 && (description.includes("too big") || description.includes("too large"))) {
      return new DeliveryError("too_big", `bot api: ${error.description}`);
    }
    if (error.code === 400 && description.includes("wrong file identifier")) {
      return new DeliveryError("failed", `bot api: ${error.description}`);
    }
    if (error.code === 413) {
      return new DeliveryError("too_big", `bot api: ${error.description}`);
    }
    return new DeliveryError("failed", `bot api ${error.code}: ${error.description}`);
  }
  return new DeliveryError("failed", String(error?.message ?? error));
}

/**
 * Idempotent progress edit helper bound to one chat/message pair.
 * @param {{chatId: number, messageId: number|null, title: string, durationSeconds?: number}} target
 * @returns {(state: {done: number, total: number, startedAt: number, stage?: "download"|"upload"}) => Promise<void>}
 */
export function progressWriter(target) {
  return async (state) => {
    if (!target?.chatId || !target?.messageId) return;
    const text = renderCard({
      title: target.title,
      stage: state.stage ?? "download",
      done: state.done,
      total: state.total,
      startedAt: state.startedAt,
      now: Date.now(),
      durationSeconds: target.durationSeconds,
    });
    try {
      await api.editMessageText({
        chat_id: target.chatId,
        message_id: target.messageId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      });
    } catch {
      // Editing is cosmetic: never fail a delivery because of a flood warning.
    }
  };
}
