// A format button was tapped: queue the delivery task and answer instantly.
// The actual download lives in tasks/deliver.js, so the tap never waits on the
// network (handlers have a hard response deadline; tasks do not).

import { api, tasks } from "sdk";
import { config } from "../lib/config.js";
import { alertOwner, isOwner } from "../lib/owner.js";
import { escapeHtml, shorten } from "../lib/format.js";
import { loadSelection } from "../lib/state.js";
import { renderQueued } from "../lib/progress.js";

export default async function handler(callbackQuery, ctx) {
  const data = String(callbackQuery?.data ?? "");
  const parts = data.split(":");
  if (parts[0] !== "q" || parts.length !== 3) {
    await answer(callbackQuery?.id, "This button is out of date.");
    return { handled: "unknown" };
  }

  const [, selectionId, rawIndex] = parts;
  const index = Number(rawIndex);
  const selection = await loadSelection(selectionId);
  if (!selection) {
    await answer(callbackQuery?.id, "This offer expired — send the link again.");
    return { handled: "expired" };
  }

  const choice = selection.choices?.[index];
  if (!choice) {
    await answer(callbackQuery?.id, "That format is gone — send the link again.");
    return { handled: "no-choice" };
  }

  const chatId = selection.chatId ?? callbackQuery?.message?.chat?.id;
  const messageId = callbackQuery?.message?.message_id ?? null;

  await answer(callbackQuery?.id, "Queued ✔️");

  if (messageId) {
    await api
      .editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: renderQueued({
          title: selection.title,
          kind: choice.kind,
          size: null,
          etaSeconds: 0,
        }),
        parse_mode: "HTML",
        disable_web_page_preview: true,
        reply_markup: { inline_keyboard: [] },
      })
      .catch(() => {});
  }

  try {
    await tasks.enqueue("deliver", {
      chatId,
      messageId,
      userId: selection.userId ?? callbackQuery?.from?.id ?? null,
      title: selection.title,
      duration: selection.duration ?? 0,
      platform: selection.platform ?? "",
      choice: {
        kind: choice.kind,
        url: choice.url,
        mimeType: choice.mimeType,
        height: choice.height ?? null,
        hasAudio: choice.hasAudio !== false,
      },
      limits: { urlMaxMb: config.urlDeliveryMaxMb, bufferMaxMb: config.bufferMaxMb },
      attempt: 0,
    });
    return { queued: true, kind: choice.kind };
  } catch (error) {
    await api
      .sendMessage({
        chat_id: chatId,
        text: "😕 I could not start that download. Please send the link again.",
      })
      .catch(() => {});
    if (isOwner(callbackQuery?.from?.id)) {
      await alertOwner(
        `❌ <b>Enqueue failed</b>\ntask: deliver\ndetail: ${escapeHtml(shorten(String(error?.message ?? error), 180))}\n` +
          "hint: <code>npx tgcloud push</code> deploys <code>tgcloud/tasks/</code>.",
      );
    }
    return { queued: false, error: String(error?.message ?? error) };
  }
}

/**
 * @param {string|undefined} id
 * @param {string} text
 * @returns {Promise<void>}
 */
async function answer(id, text) {
  if (!id) return;
  try {
    await api.answerCallbackQuery({ callback_query_id: id, text });
  } catch {
    // An expired callback id is harmless.
  }
}
