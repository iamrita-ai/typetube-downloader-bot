// The actual delivery, run in the background so no update ever waits on it.
//   1. open the progress card at once (thumbnail photo / text) and start a watchdog
//   2. probe the size (HEAD — no bytes moved) and pick the route
//   3. deliver, keeping the card — or the ETA GIF's caption — alive meanwhile
//   4. close the job in KV either way, so the watchdog never has to guess

import { api, tasks } from "sdk";
import { config } from "../lib/config.js";
import { decide, needsDirectFetch, tooBigMessage } from "../lib/delivery.js";
import { infoKeyboard, retryKeyboard } from "../lib/cards.js";
import { duration as fmtDuration, escapeHtml, eta, shorten } from "../lib/format.js";
import { finishJob, startJob } from "../lib/jobs.js";
import { alertOwner, outcomeLine } from "../lib/owner.js";
import { DeliveryError, sendByBytes, sendByUrl } from "../lib/send.js";
import {
  attachGif,
  closeSurface,
  failSurface,
  openSurface,
  renderSurface,
  swapGif,
} from "../lib/surface.js";
import { probeSize } from "../lib/typetube.js";

const MAX_ATTEMPTS = 2;

export default async function deliver(input) {
  const chatId = input?.chatId;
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

  const jobId =
    input?.jobId ||
    (await startJob({
      chatId,
      title,
      kind,
      selectionId: input?.selectionId ?? "",
      index: Number.isFinite(input?.index) ? input.index : 0,
    }));

  // One watchdog per job: it is the answer to "did it fail or is it still going?"
  if (!input?.watched) {
    await tasks
      .enqueue("watch", { jobId, checks: 0 }, { delay: Math.max(10, Number(config.watchIntervalS) || 45) })
      .catch(() => {});
  }

  const caption = buildCaption(input);
  const startedAt = Date.now();
  const surface = await openSurface({
    chatId,
    kind,
    title,
    durationSeconds: Number(input?.duration) || 0,
    thumbnail: config.showThumbnails ? input?.thumbnail || "" : "",
    jobId,
    jobLabel: String(choice.label ?? kind),
  });

  try {
    const size = await probeSize(choice.url);
    surface.sizeHint = Number(size) || 0;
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
      await tooBig(surface, jobId, size, kind, limits);
      return;
    }

    // ---- route 1: Telegram fetches the URL itself ------------------------
    if (plan.mode === "url") {
      await renderSurface(surface, { stage: "download", done: 0, total: size ?? 0, force: true });
      await attachGif(surface, gifFor("download"), { stage: "download", done: 0, total: size ?? 0 });
      try {
        await sendByUrl({
          chatId,
          choice,
          title,
          duration: input?.duration ?? 0,
          caption,
          performer: input?.platform,
          thumbnail: config.showThumbnails ? input?.thumbnail || "" : "",
          threadId: input?.threadId,
        });
        await closeSurface(surface);
        await dropOfferCard(input?.messageId, surface.messageId);
        await finishJob(jobId, "done");
        return;
      } catch (error) {
        const failure = error instanceof DeliveryError ? error : new DeliveryError("failed", String(error));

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
    await renderSurface(surface, { stage: "download", done: 0, total: size ?? 0, force: true });
    await attachGif(surface, gifFor("download"), { stage: "download", done: 0, total: size ?? 0 });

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
      threadId: input?.threadId,
      onProgress: async (state) => {
        if (state.stage === "upload" && !gifSwapped) {
          gifSwapped = true;
          await swapGif(surface, gifFor("upload"), { stage: "upload", done: 0, total: size ?? 0 });
        }
        await renderSurface(surface, { stage: state.stage ?? "download", done: state.done, total: state.total });
      },
    });

    await closeSurface(surface);
    await dropOfferCard(input?.messageId, surface.messageId);
    await finishJob(jobId, "done");
    return;
  } catch (error) {
    const failure = error instanceof DeliveryError ? error : new DeliveryError("failed", String(error));

    if (failure.kind === "too_big") {
      await tooBig(surface, jobId, null, kind, limits);
      return;
    }

    // Flood control: the Bot API told us exactly how long to wait.
    if (failure.retryAfter && attempt + 1 < MAX_ATTEMPTS) {
      await finishJob(jobId, "failed", "rate limited, retrying");
      await failSurface(surface, "⏳ Telegram is rate-limiting me — retrying in a few seconds…");
      await tasks.enqueue(
        "deliver",
        { ...input, attempt: attempt + 1, jobId: null, watched: false },
        { delay: Math.round(failure.retryAfter) },
      );
      return;
    }

    const elapsed = Math.round((Date.now() - startedAt) / 1000);
    const retryable = Boolean(input?.selectionId);
    await finishJob(jobId, "failed", shorten(failure.detail, 160));
    await failSurface(
      surface,
      [
        "😕 <b>That file could not be delivered</b>",
        `<i>${escapeHtml(shorten(title, 70))}</i>`,
        "",
        `Stopped after ${eta(elapsed)}. The source link may have expired, or the platform ` +
          "refused the transfer.",
        retryable ? "Tap <b>Retry</b> to try again." : "Send the link again to get a fresh one.",
      ].join("\n"),
      retryable ? retryKeyboard(input.selectionId, Number(input?.index) || 0) : infoKeyboard(),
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
 * The resolved-link card has done its job once the file is in the chat.
 * @param {number|null|undefined} cardId
 * @param {number|null} surfaceId
 * @returns {Promise<void>}
 */
async function dropOfferCard(cardId, surfaceId) {
  if (!cardId || cardId === surfaceId) return;
  await api.deleteMessage({ chat_id: undefined, message_id: cardId }).catch(() => {});
}

/**
 * @param {"download"|"upload"} stage
 * @returns {string} the configured GIF, file_id first then public URL
 */
function gifFor(stage) {
  return String(
    (stage === "upload" ? config.gifUploadFileId || config.gifUploadUrl : config.gifDownloadFileId || config.gifDownloadUrl) ??
      "",
  ).trim();
}

/**
 * Explain a size refusal to the user and record it for the owner.
 * @param {any} surface
 * @param {string} jobId
 * @param {number|null} size bytes when known
 * @param {"video"|"audio"} kind
 * @param {{bufferMaxMb: number}} limits
 * @returns {Promise<void>}
 */
async function tooBig(surface, jobId, size, kind, limits) {
  const megabytes = size ? size / (1024 * 1024) : limits.bufferMaxMb;
  const text = tooBigMessage({ megabytes, ceilingMb: limits.bufferMaxMb, kind });
  await finishJob(jobId, "failed", `over the ${limits.bufferMaxMb} MB ceiling`);
  await failSurface(surface, `<b>Too big for this mode</b>\n\n${escapeHtml(text)}`, infoKeyboard());
  await alertOwner(
    `⚠️ <b>Size ceiling hit</b>\n` +
      `size: ${size ? `${megabytes.toFixed(1)} MB` : "over limit"}\nceiling: ${limits.bufferMaxMb} MB\nkind: ${kind}`,
  );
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
  if (config.botUsername && !config.botUsername.startsWith("your_")) {
    lines.push(`<i>via @${escapeHtml(config.botUsername)}</i>`);
  }
  return lines.join("\n");
}

export const _internals = { buildCaption, tooBig, gifFor };
