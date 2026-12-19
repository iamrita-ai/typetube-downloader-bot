// The thing the user actually watches: one message that carries the progress card.
//
// It can be a photo (the source thumbnail, so the artwork sits on top), a GIF
// (the ETA animation, with the card in its caption) or plain text — whichever the
// Bot API accepts first. If none of the fancy ones work, the text card always
// does, because a download must never depend on cosmetics.

import { api } from "sdk";
import { config } from "./config.js";
import { workingKeyboard } from "./cards.js";
import { safeCall } from "./rich.js";
import { beatJob } from "./jobs.js";
import { renderCard } from "./progress.js";
import { sendProgressWidget, updateProgressWidget, widgetData } from "./widget.js";

/**
 * @typedef {object} Surface
 * @property {number} chatId
 * @property {"video"|"audio"} kind
 * @property {string} title
 * @property {number} durationSeconds
 * @property {string} jobId
 * @property {string} jobLabel
 * @property {"widget"|"photo"|"animation"|"text"} type
 * @property {number|null} messageId
 * @property {number} startedAt
 * @property {number} lastEditAt
 * @property {number} sizeHint
 * @property {number} lastPercent
 */

/**
 * Open the progress message immediately, before any network call.
 * @param {{chatId: number, kind: "video"|"audio", title: string, durationSeconds?: number,
 *          thumbnail?: string, jobId: string, jobLabel?: string, threadId?: number}} input
 * @returns {Promise<Surface>}
 */
export async function openSurface(input) {
  /** @type {Surface} */
  const surface = {
    chatId: input.chatId,
    kind: input.kind,
    title: input.title,
    durationSeconds: Number(input.durationSeconds) || 0,
    jobId: input.jobId,
    jobLabel: input.jobLabel ?? "",
    type: "text",
    messageId: null,
    startedAt: Date.now(),
    lastEditAt: 0,
    sizeHint: 0,
    lastPercent: -1,
  };

  const caption = cardText(surface, { stage: "preparing" });
  const keyboard = workingKeyboard(surface.jobId, surface.jobLabel);
  const style = String(config.progressStyle ?? "auto").toLowerCase();

  // 1. HTML widget — a real progress bar inside the bubble, no caption churn
  if (style === "auto" || style === "widget") {
    const widgetMessageId = await sendProgressWidget({
      chatId: surface.chatId,
      data: widgetData({
        head: headFor(surface.kind, "preparing"),
        title: surface.title,
        percent: 0,
        left: "checking size…",
        right: "0s",
      }),
      caption,
      keyboard,
      threadId: input.threadId,
    }).catch(() => null);
    if (widgetMessageId) {
      surface.type = "widget";
      surface.messageId = widgetMessageId;
      await remember(surface);
      return surface;
    }
  }

  // 2. thumbnail card — the picture sits above the caption
  const thumb = String(input.thumbnail ?? "");
  if (thumb.startsWith("http")) {
    try {
      const sent = await api.sendPhoto({
        chat_id: surface.chatId,
        photo: thumb,
        caption,
        parse_mode: "HTML",
        show_caption_above_media: true,
        ...(input.threadId ? { message_thread_id: input.threadId } : {}),
        reply_markup: keyboard,
      });
      surface.type = "photo";
      surface.messageId = sent?.message_id ?? null;
      await remember(surface);
      return surface;
    } catch {
      // A bad thumbnail must not cost the user the card.
    }
  }

  // 3. plain text card — always available
  const sent = await api.sendMessage({
    chat_id: surface.chatId,
    text: caption,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    ...(input.threadId ? { message_thread_id: input.threadId } : {}),
    reply_markup: keyboard,
  });
  surface.type = "text";
  surface.messageId = sent?.message_id ?? null;
  await remember(surface);
  return surface;
}

/**
 * Redraw the card. Flood-safe: at most one edit per `progressIntervalS`.
 * @param {Surface} surface
 * @param {{stage: "preparing"|"download"|"upload", done?: number, total?: number,
 *          force?: boolean}} state
 * @returns {Promise<void>}
 */
export async function renderSurface(surface, state) {
  const now = Date.now();
  const interval = Math.max(1, Number(config.progressIntervalS) || 3) * 1000;
  const total = Number(state.total) || surface.sizeHint || 0;
  const percent = total > 0 ? Math.floor((Number(state.done) / total) * 100) : 0;
  // Redraw on the flood-safe clock, and also whenever the bar has genuinely moved
  // by 10 points — a fast file must not sit at 0% until it is finished.
  const moved = percent >= surface.lastPercent + 10;
  const shouldDraw = state.force || !surface.lastEditAt || now - surface.lastEditAt >= interval || moved;
  if (shouldDraw) surface.lastPercent = percent;
  surface.lastEditAt = now;

  // The heartbeat is written even when the edit is skipped: the watchdog asks
  // "is bytes still moving?" not "did we redraw?".
  await beatJob(surface.jobId, {
    stage: state.stage,
    done: Number(state.done) || 0,
    total: Number(state.total) || surface.sizeHint || 0,
  }).catch(() => {});

  if (!shouldDraw || !surface.messageId) return;
  if (surface.type === "widget") {
    const percent = Number(state.total) > 0 ? (Number(state.done) / Number(state.total)) * 100 : 0;
    const ok = await updateProgressWidget({
      chatId: surface.chatId,
      messageId: surface.messageId,
      data: widgetData({
        head: headFor(surface.kind, state.stage),
        title: surface.title,
        percent,
        left: footerLeft(state, surface),
        right: footerRight(state, surface),
      }),
    });
    // A widget that refuses to update still has a caption; keep it truthful.
    if (!ok) await write(surface, cardText(surface, state));
    return;
  }
  await write(surface, cardText(surface, state));
}

/**
 * Replace the card with the ETA animation, whose caption carries the card.
 * The previous message is deleted so the GIF *is* the card — it ends up on top.
 * @param {Surface} surface
 * @param {string} fileId animation file_id or https URL
 * @param {{stage: "download"|"upload", done?: number, total?: number}} state
 * @returns {Promise<boolean>}
 */
export async function attachGif(surface, fileId, state) {
  // A widget already *is* the card: a GIF would be a downgrade.
  if (!fileId || surface.type === "widget" || config.progressStyle === "widget") return false;
  const caption = cardText(surface, state);
  let sent;
  try {
    sent = await api.sendAnimation({
      chat_id: surface.chatId,
      animation: fileId,
      caption,
      parse_mode: "HTML",
      show_caption_above_media: true,
      reply_markup: workingKeyboard(surface.jobId, surface.jobLabel),
    });
  } catch {
    return false;
  }
  const previous = surface.messageId;
  surface.type = "animation";
  surface.messageId = sent?.message_id ?? null;
  surface.lastEditAt = Date.now();
  if (previous && previous !== surface.messageId) {
    await api.deleteMessage({ chat_id: surface.chatId, message_id: previous }).catch(() => {});
  }
  await remember(surface);
  return true;
}

/**
 * Swap the download animation for the upload one, keeping the caption live.
 * @param {Surface} surface
 * @param {string} fileId
 * @param {{stage: "upload", done?: number, total?: number}} state
 * @returns {Promise<boolean>}
 */
export async function swapGif(surface, fileId, state) {
  if (!fileId || surface.type !== "animation") return false;
  const caption = cardText(surface, state);
  try {
    const sent = await api.sendAnimation({
      chat_id: surface.chatId,
      animation: fileId,
      caption,
      parse_mode: "HTML",
      show_caption_above_media: true,
      reply_markup: workingKeyboard(surface.jobId, surface.jobLabel),
    });
    const previous = surface.messageId;
    surface.messageId = sent?.message_id ?? null;
    surface.lastEditAt = Date.now();
    if (previous && previous !== surface.messageId) {
      await api.deleteMessage({ chat_id: surface.chatId, message_id: previous }).catch(() => {});
    }
    await remember(surface);
    return true;
  } catch {
    return false;
  }
}

/**
 * End of a successful delivery: the file speaks for itself, so the card goes.
 * @param {Surface} surface
 * @returns {Promise<void>}
 */
export async function closeSurface(surface) {
  if (!surface.messageId) return;
  await api.deleteMessage({ chat_id: surface.chatId, message_id: surface.messageId }).catch(() => {});
  surface.messageId = null;
}

/**
 * Show a failure on the same message, with a way forward.
 * @param {Surface} surface
 * @param {string} text HTML
 * @param {any} [keyboard]
 * @returns {Promise<void>}
 */
export async function failSurface(surface, text, keyboard) {
  if ((surface.type === "animation" || surface.type === "widget") && surface.messageId) {
    // A GIF caption cannot carry a button reliably in every client — send text.
    await api.deleteMessage({ chat_id: surface.chatId, message_id: surface.messageId }).catch(() => {});
    surface.messageId = null;
    surface.type = "text";
  }
  if (surface.messageId) {
    const ok = await write(surface, text, keyboard);
    if (ok) return;
  }
  await api
    .sendMessage({
      chat_id: surface.chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(keyboard ? { reply_markup: keyboard } : {}),
    })
    .catch(() => {});
}

/**
 * @param {string} kind
 * @param {string} stage
 * @returns {string}
 */
function headFor(kind, stage) {
  const icon = kind === "audio" ? "🎵" : kind === "image" ? "🖼" : kind === "document" ? "📄" : "🎬";
  if (stage === "upload") return "⬆️ Uploading";
  if (stage === "download") return "⬇️ Downloading";
  const what = kind === "document" ? "file" : kind === "image" ? "image" : kind;
  return `${icon} Preparing ${what}`;
}

/**
 * @param {{done?: number, total?: number}} state
 * @param {Surface} surface
 * @returns {string}
 */
function footerLeft(state, surface) {
  const done = Number(state.done) || 0;
  const total = Number(state.total) || surface.sizeHint || 0;
  if (!total) return done ? `${(done / (1024 * 1024)).toFixed(1)} MB received` : "starting…";
  return `${(done / (1024 * 1024)).toFixed(1)} / ${(total / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * @param {{done?: number, total?: number}} state
 * @param {Surface} surface
 * @returns {string}
 */
function footerRight(state, surface) {
  const elapsed = Math.max(1, Math.round((Date.now() - surface.startedAt) / 1000));
  const done = Number(state.done) || 0;
  const total = Number(state.total) || surface.sizeHint || 0;
  if (done > 0 && total > 0) {
    const bps = done / elapsed;
    const left = Math.max(0, (total - done) / (bps || 1));
    return `ETA ${left >= 1 ? `${Math.round(left)}s` : "<1s"}`;
  }
  return `${elapsed}s`;
}

/**
 * @param {Surface} surface
 * @param {{stage: "preparing"|"download"|"upload", done?: number, total?: number}} state
 * @returns {string}
 */
function cardText(surface, state) {
  return renderCard({
    title: surface.title,
    kind: surface.kind,
    stage: state.stage,
    done: Number(state.done) || 0,
    total: Number(state.total) || surface.sizeHint || 0,
    startedAt: surface.startedAt,
    now: Date.now(),
    durationSeconds: surface.durationSeconds,
  });
}

/**
 * @param {Surface} surface
 * @param {string} text
 * @param {any} [keyboard]
 * @returns {Promise<boolean>}
 */
async function write(surface, text, keyboard) {
  if (!surface.messageId) return false;
  const markup = keyboard ?? workingKeyboard(surface.jobId, surface.jobLabel);
  const method = surface.type === "text" ? "editMessageText" : "editMessageCaption";
  const result = await safeCall(
    method,
    surface.type === "text"
      ? {
          chat_id: surface.chatId,
          message_id: surface.messageId,
          text,
          parse_mode: "HTML",
          disable_web_page_preview: true,
          reply_markup: markup,
        }
      : {
          chat_id: surface.chatId,
          message_id: surface.messageId,
          caption: text,
          parse_mode: "HTML",
          reply_markup: markup,
        },
  );
  return result !== null;
}

/**
 * Let the watchdog find the same message without the isolate surviving.
 * @param {Surface} surface
 * @returns {Promise<void>}
 */
async function remember(surface) {
  await beatJob(surface.jobId, {
    surface: { kind: surface.type, messageId: surface.messageId },
  }).catch(() => {});
}
