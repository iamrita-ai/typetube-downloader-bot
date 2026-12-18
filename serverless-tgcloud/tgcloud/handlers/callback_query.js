// Button taps.
//   q:<selection>:<index>  a format was chosen -> queue the delivery task
//   h:<panel>              a menu panel (help / limits / id / about / diag / cancel)
// Both answer instantly; the download itself runs in tasks/deliver.js.

import { api, tasks } from "sdk";
import { config } from "../lib/config.js";
import { PANELS, mainKeyboard, panelText } from "../lib/cards.js";
import { alertOwner, isOwner } from "../lib/owner.js";
import { escapeHtml, shorten } from "../lib/format.js";
import { loadSelection } from "../lib/state.js";
import { renderQueued } from "../lib/progress.js";
import { selfCheck } from "../lib/typetube.js";

export default async function handler(callbackQuery, ctx) {
  const data = String(callbackQuery?.data ?? "");
  const [prefix, first, second] = data.split(":");

  if (prefix === "q" && first && second !== undefined) {
    return chooseFormat(callbackQuery, first, Number(second));
  }
  if (prefix === "h" && first) {
    return openPanel(callbackQuery, first);
  }

  await answer(callbackQuery?.id, "This button is out of date.");
  return { handled: "unknown" };
}

/**
 * A format button: queue the delivery, never make the user wait on the network.
 * @param {any} callbackQuery
 * @param {string} selectionId
 * @param {number} index
 */
async function chooseFormat(callbackQuery, selectionId, index) {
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
        text: renderQueued({ title: selection.title, kind: choice.kind, size: null, etaSeconds: 0 }),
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
      thumbnail: selection.thumbnail ?? "",
      sourceUrl: selection.url ?? "",
      choice: {
        kind: choice.kind,
        label: choice.label ?? "",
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
      .sendMessage({ chat_id: chatId, text: "😕 I could not start that download. Please send the link again." })
      .catch(() => {});
    if (isOwner(callbackQuery?.from?.id)) {
      await alertOwner(
        `❌ <b>Enqueue failed</b>\ntask: deliver\ndetail: ${escapeHtml(shorten(String(error?.message ?? error), 180))}\n` +
          "hint: <code>npm run push</code> deploys <code>tgcloud/tasks/</code>.",
      );
    }
    return { queued: false, error: String(error?.message ?? error) };
  }
}

/**
 * A menu panel: edit the message in place so /start behaves like a small app.
 * @param {any} callbackQuery
 * @param {string} panel
 */
async function openPanel(callbackQuery, panel) {
  const chatId = callbackQuery?.message?.chat?.id;
  const messageId = callbackQuery?.message?.message_id;
  const userId = callbackQuery?.from?.id;

  if (panel === PANELS.cancel) {
    await answer(callbackQuery?.id, "Cancelled");
    if (chatId && messageId) {
      await api.deleteMessage({ chat_id: chatId, message_id: messageId }).catch(() => {});
    }
    return { handled: "cancel" };
  }

  if (panel === PANELS.diag) {
    if (!isOwner(userId)) {
      await answer(callbackQuery?.id, "Owner only.");
      return { handled: "denied" };
    }
    await answer(callbackQuery?.id, "Running checks…");
    const report = await selfCheck("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await editPanel(chatId, messageId, report, isOwner(userId));
    return { handled: "diag" };
  }

  const text = panelText(panel, { userId });
  if (!text) {
    await answer(callbackQuery?.id, "Unknown panel.");
    return { handled: "unknown-panel" };
  }
  await answer(callbackQuery?.id, "");
  await editPanel(chatId, messageId, text, isOwner(userId));
  return { handled: panel };
}

/**
 * @param {number} chatId
 * @param {number} messageId
 * @param {string} text
 * @param {boolean} owner
 * @returns {Promise<void>}
 */
async function editPanel(chatId, messageId, text, owner) {
  if (!chatId || !messageId) return;
  try {
    await api.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: mainKeyboard(owner),
    });
  } catch {
    // The message may be a photo with a caption; retry as a caption edit.
    await api
      .editMessageCaption({
        chat_id: chatId,
        message_id: messageId,
        caption: text,
        parse_mode: "HTML",
        reply_markup: mainKeyboard(owner),
      })
      .catch(() => {});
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
    await api.answerCallbackQuery({ callback_query_id: id, text: text || undefined });
  } catch {
    // An expired callback id is harmless.
  }
}
