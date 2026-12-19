// Walks a chat's queue, one file at a time.
//
// The queue is a KV list, this task takes the next pending link, resolves it,
// picks the best format that actually exists, and hands it to tasks/deliver.js.
// When that delivery finishes, deliver re-enqueues this task, so the next link
// starts only after the previous file is in the chat — no parallel downloads, no
// rate-limit storms, and `/cancel` always lands between two files.

import { api, tasks } from "sdk";
import { config } from "../lib/config.js";
import { queueCardText, queueKeyboard } from "../lib/cards.js";
import { alertOwner } from "../lib/owner.js";
import { escapeHtml, shorten } from "../lib/format.js";
import { buildChoices, defaultChoice, normalise } from "../lib/media.js";
import { isFinished, nextIndex, patchItem, queueStats, readQueue, saveQueue } from "../lib/queue.js";
import { newId, saveSelection } from "../lib/state.js";
import { resolveMedia } from "../lib/typetube.js";
import { isGoogleDrive, resolveDrive } from "../lib/googledrive.js";

export default async function queueRun(input) {
  const chatId = Number(input?.chatId);
  if (!chatId) return { skipped: "no chat" };

  const queue = await readQueue(chatId);
  if (!queue) return { skipped: "no queue" };
  if (queue.state !== "running") return { state: queue.state };

  const index = nextIndex(queue);
  if (index < 0) {
    queue.state = "done";
    await saveQueue(queue);
    await renderCard(queue, "✅ <b>Queue finished</b>");
    return { state: "done" };
  }

  const item = queue.items[index];
  await patchItem(queue, index, { status: "active", startedAt: Date.now() });
  await renderCard(queue, undefined, item.url);

  const result = isGoogleDrive(item.url) ? await resolveDrive(item.url) : await resolveMedia(item.url);
  if (!result?.ok) {
    await patchItem(queue, index, { status: "failed", error: String(result?.code ?? "RESOLVE") });
    await renderCard(queue, undefined, item.url);
    await tasks.enqueue("queue_run", { chatId }, { delay: 2 }).catch(() => {});
    return { state: "failed", code: result?.code };
  }

  const media = normalise(result.data);
  const choices = media ? buildChoices(media, { maxHeight: config.maxVideoHeight }) : [];
  const choice = defaultChoice(choices, { maxHeight: config.maxVideoHeight });
  if (!choice) {
    await patchItem(queue, index, { status: "failed", error: "NO_STREAMS" });
    await tasks.enqueue("queue_run", { chatId }, { delay: 2 }).catch(() => {});
    return { state: "failed", code: "NO_STREAMS" };
  }

  await patchItem(queue, index, { title: media.title, kind: choice.kind });

  // A selection id means the Retry button on a failed item works exactly like
  // a single download does.
  const selectionId = newId();
  await saveSelection({
    id: selectionId,
    chatId,
    userId: queue.userId ?? null,
    url: item.url,
    title: media.title,
    duration: media.duration,
    platform: media.platform,
    thumbnail: media.thumbnail,
    choices: [{ ...choice, index: 0 }].map(({ index: _index, ...rest }) => rest),
  });

  await tasks.enqueue("deliver", {
    chatId,
    messageId: null,
    title: media.title,
    duration: media.duration,
    platform: media.platform,
    thumbnail: media.thumbnail,
    sourceUrl: item.url,
    selectionId,
    index: 0,
    choice: {
      kind: choice.kind,
      label: choice.label ?? "",
      url: choice.url,
      mimeType: choice.mimeType,
      filename: choice.filename,
      height: choice.height ?? null,
      hasAudio: choice.hasAudio !== false,
    },
    limits: { urlMaxMb: config.urlDeliveryMaxMb, bufferMaxMb: config.bufferMaxMb },
    attempt: 0,
    jobId: null,
    watched: false,
    // deliver calls back here when it is done, which is what keeps the queue serial
    queue: true,
    queueIndex: index,
  });

  return { state: "dispatched", index, kind: choice.kind };
}

/**
 * Draw (or redraw) the one card that represents the queue.
 * @param {import("../lib/queue.js").Queue} queue
 * @param {string} [headline] HTML line that replaces the default header
 * @param {string} [nowUrl]
 * @returns {Promise<void>}
 */
async function renderCard(queue, headline, nowUrl) {
  const stats = queueStats(queue);
  const nowItem = nowUrl ? queue.items.find((item) => item.url === nowUrl) : null;
  const text = headline ?? queueCardText(queue, stats, nowItem);
  const markup = isFinished(queue) ? undefined : queueKeyboard(queue.state);
  const chatId = queue.chatId;

  if (queue.cardId) {
    try {
      await api.editMessageText({
        chat_id: chatId,
        message_id: queue.cardId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        ...(markup ? { reply_markup: markup } : { reply_markup: { inline_keyboard: [] } }),
      });
      return;
    } catch {
      // deleted by the user or unchanged text -> send a fresh one
    }
  }

  try {
    const sent = await api.sendMessage({
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(markup ? { reply_markup: markup } : {}),
    });
    queue.cardId = sent?.message_id ?? null;
    await saveQueue(queue);
  } catch (error) {
    await alertOwner(`⚠️ <b>queue card</b> could not be sent: ${escapeHtml(shorten(String(error?.message ?? error), 120))}`);
  }
}

export const _internals = { renderCard };
