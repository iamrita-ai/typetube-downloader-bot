// The actual delivery, run in the background so no update ever waits on it.
//   1. probe the size (HEAD — no bytes moved)
//   2. pick the route: URL hand-off (≤19 MB) or stream-through (≤28 MB)
//   3. deliver, keeping one progress card alive meanwhile

import { api, tasks } from "sdk";
import { config } from "../lib/config.js";
import { decide, needsDirectFetch, tooBigMessage } from "../lib/delivery.js";
import { duration as fmtDuration, escapeHtml, shorten } from "../lib/format.js";
import { alertOwner, outcomeLine } from "../lib/owner.js";
import { DeliveryError, progressWriter, sendByBytes, sendByUrl } from "../lib/send.js";
import { probeSize } from "../lib/typetube.js";

const MAX_ATTEMPTS = 2;

export default async function deliver(input) {
  const chatId = input?.chatId;
  const messageId = input?.messageId ?? null;
  const title = String(input?.title ?? "media");
  const choice = input?.choice ?? {};
  const attempt = Number(input?.attempt ?? 0);
  const kind = choice.kind === "audio" ? "audio" : "video";
  const limits = {
    urlMaxMb: Number(input?.limits?.urlMaxMb) || config.urlDeliveryMaxMb,
    bufferMaxMb: Number(input?.limits?.bufferMaxMb) || config.bufferMaxMb,
  };

  if (!chatId || !choice.url) {
    await alertOwner("❌ <b>deliver</b>: task started without chat/url — nothing to do.");
    return;
  }

  const caption = buildCaption(input);
  const startedAt = Date.now();
  const writer = progressWriter({ chatId, messageId, title, durationSeconds: input?.duration });
  let gifMessageId = null;

  const showGif = async (fileId, text) => {
    if (!fileId) return;
    try {
      const sent = await api.sendAnimation({
        chat_id: chatId,
        animation: fileId,
        caption: text,
        parse_mode: "HTML",
      });
      gifMessageId = sent?.message_id ?? null;
    } catch {
      // A missing GIF must never break a delivery.
    }
  };

  const dropGif = async () => {
    if (!gifMessageId) return;
    await api.deleteMessage({ chat_id: chatId, message_id: gifMessageId }).catch(() => {});
    gifMessageId = null;
  };

  try {
    const size = await probeSize(choice.url);
    // googlevideo & co. are IP-bound and signed: Telegram's fetchers get a 403,
    // which is the "failed to get HTTP URL content" the owner sees. Stream those.
    const forceBuffer = needsDirectFetch(choice.url);
    let plan = decide({
      bytes: size,
      urlMaxMb: limits.urlMaxMb,
      bufferMaxMb: limits.bufferMaxMb,
      forceBuffer,
    });

    if (plan.mode === "too_big") {
      await tooBig(chatId, messageId, size, kind, limits);
      return;
    }

    // ---- route 1: Telegram fetches the URL itself ------------------------
    if (plan.mode === "url") {
      await writer({ stage: "download", done: 0, total: size ?? 0, startedAt });
      await showGif(config.gifDownloadFileId || config.gifDownloadUrl, "⬇️ <b>Downloading…</b>");
      try {
        await sendByUrl({
          chatId,
          choice,
          title,
          duration: input?.duration ?? 0,
          caption,
          performer: input?.platform,
          thumbnail: config.showThumbnails ? input?.thumbnail || "" : "",
        });
        await dropGif();
        await clearCard(chatId, messageId);
        return;
      } catch (error) {
        const failure = error instanceof DeliveryError ? error : new DeliveryError("failed", String(error));
        await dropGif();

        // The size was unknown and the file was too big for the URL route —
        // stream it instead when it still fits the isolate.
        const fallback = decide({
          bytes: size ?? 0,
          urlMaxMb: limits.urlMaxMb,
          bufferMaxMb: limits.bufferMaxMb,
          urlFailed: true,
        });
        if ((failure.kind === "too_big" || failure.urlFetchFailed) && fallback.mode !== "too_big") {
          plan = fallback;
        } else {
          throw failure;
        }
      }
    }

    // ---- route 2: stream it through the isolate --------------------------
    await showGif(config.gifDownloadFileId || config.gifDownloadUrl, "⬇️ <b>Downloading…</b>");
    await writer({ stage: "download", done: 0, total: size ?? 0, startedAt });

    let gifSwapped = false;
    await sendByBytes({
      chatId,
      choice,
      title,
      duration: input?.duration ?? 0,
      caption,
      performer: input?.platform,
      thumbnail: config.showThumbnails ? input?.thumbnail || "" : "",
      totalBytes: size,
      onProgress: async (state) => {
        if (state.stage === "upload" && !gifSwapped) {
          gifSwapped = true;
          await dropGif();
          await showGif(config.gifUploadFileId || config.gifUploadUrl, "⬆️ <b>Uploading…</b>");
        }
        await writer({ stage: state.stage ?? "download", ...state });
      },
    });

    await dropGif();
    await clearCard(chatId, messageId);
    return;
  } catch (error) {
    await dropGif();
    const failure = error instanceof DeliveryError ? error : new DeliveryError("failed", String(error));

    if (failure.kind === "too_big") {
      await tooBig(chatId, messageId, null, kind, limits);
      return;
    }

    // Flood control: the Bot API told us exactly how long to wait.
    if (failure.retryAfter && attempt + 1 < MAX_ATTEMPTS) {
      await edit(chatId, messageId, "⏳ Telegram is rate-limiting me — retrying in a few seconds…");
      await tasks.enqueue("deliver", { ...input, attempt: attempt + 1 }, { delay: Math.round(failure.retryAfter) });
      return;
    }

    await edit(
      chatId,
      messageId,
      "😕 That file could not be delivered. The source link may have expired.\n\n" +
        "Send it again to get a fresh one.",
    );
    await alertOwner(
      "❌ <b>Delivery failed</b>\n" +
        outcomeLine({
          stage: "deliver",
          ok: false,
          detail: shorten(failure.detail, 200),
          elapsedMs: Date.now() - startedAt,
        }) +
        `\nengine: typetube-rest (${kind})\nurl: ${escapeHtml(shorten(choice.url, 120))}`,
    );
  }
}

/**
 * Explain a size refusal to the user and record it for the owner.
 * @param {number} chatId
 * @param {number|null} messageId
 * @param {number|null} size bytes when known
 * @param {"video"|"audio"} kind
 * @param {{bufferMaxMb: number}} limits
 * @returns {Promise<void>}
 */
async function tooBig(chatId, messageId, size, kind, limits) {
  const megabytes = size ? size / (1024 * 1024) : limits.bufferMaxMb;
  const text = tooBigMessage({ megabytes, ceilingMb: limits.bufferMaxMb, kind });
  await edit(chatId, messageId, text);
  await alertOwner(
    `⚠️ <b>Size ceiling hit</b>\n` +
      `size: ${size ? `${megabytes.toFixed(1)} MB` : "over limit"}\nceiling: ${limits.bufferMaxMb} MB\nkind: ${kind}`,
  );
}

/**
 * @param {number} chatId
 * @param {number|null} messageId
 * @param {string} text
 * @returns {Promise<void>}
 */
async function edit(chatId, messageId, text) {
  if (!messageId) return;
  await api
    .editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    })
    .catch(() => {});
}

/**
 * The progress card has done its job once the file is in the chat.
 * @param {number} chatId
 * @param {number|null} messageId
 * @returns {Promise<void>}
 */
async function clearCard(chatId, messageId) {
  if (!messageId) return;
  await api.deleteMessage({ chat_id: chatId, message_id: messageId }).catch(() => {});
}

/**
 * @param {any} input
 * @returns {string} HTML caption
 */
export function buildCaption(input) {
  const lines = [`<b>${escapeHtml(shorten(input?.title ?? "media", 180))}</b>`];
  const duration = Number(input?.duration) || 0;
  const platform = String(input?.platform ?? "").trim();
  const quality = String(input?.choice?.label ?? "").replace(/^[^\w]*/, "").trim();

  const meta = [
    duration ? fmtDuration(duration) : "",
    platform ? escapeHtml(platform) : "",
    quality ? escapeHtml(quality) : "",
  ].filter(Boolean);
  if (meta.length) lines.push(`🎞 ${meta.join(" · ")}`);

  const source = String(input?.sourceUrl ?? "").trim();
  if (source.startsWith("http")) {
    lines.push(`🔗 <a href="${escapeHtml(source)}">source</a>`);
  }
  return lines.join("\n");
}

export const _internals = { buildCaption, tooBig };
