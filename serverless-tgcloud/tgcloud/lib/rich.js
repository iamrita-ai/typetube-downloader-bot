// Bot API 10.x surface: rich messages, styled buttons, disabled buttons.
//
// Everything here is *optional by design*. A Bot API method that the platform
// SDK does not expose, or a client that cannot render a rich message, must never
// cost the user their download — so every call has a plain-HTML fallback that is
// used automatically when the modern one fails.

import { api } from "sdk";

/**
 * One inline-keyboard button.
 * Bot API 10.3+: `style` is "primary" (blue), "success" (green) or "danger" (red);
 * `disabled: {}` renders a button that does nothing (useful for "this is running").
 * @param {{text: string, data?: string, url?: string, style?: "primary"|"success"|"danger",
 *          disabled?: boolean, emoji?: string}} input
 * @returns {Record<string, unknown>}
 */
export function btn(input) {
  /** @type {Record<string, unknown>} */
  const button = { text: input.text };
  if (input.emoji) button.icon_custom_emoji_id = input.emoji;
  if (input.style) button.style = input.style;
  if (input.url) button.url = input.url;
  else if (input.data) button.callback_data = input.data;
  if (input.disabled) {
    delete button.callback_data;
    delete button.url;
    button.disabled = {};
  }
  return button;
}

/** Is the runtime able to send rich messages at all? */
export function hasRichApi() {
  return typeof api?.sendRichMessage === "function";
}

/**
 * Send a rich message (Bot API 10.1+ `sendRichMessage`) and fall back to the
 * classic HTML message when the platform refuses it.
 * @param {{chatId: number, html: string, fallbackText: string, markup?: any,
 *          threadId?: number, replyTo?: number, preview?: boolean}} input
 * @returns {Promise<{message: any, rich: boolean, error?: string}>}
 */
export async function sendRich(input) {
  const markup = input.markup ?? undefined;
  const richMessage = { html: input.html };
  if (hasRichApi()) {
    try {
      const message = await api.sendRichMessage({
        chat_id: input.chatId,
        rich_message: richMessage,
        ...(markup ? { reply_markup: markup } : {}),
        ...(input.threadId ? { message_thread_id: input.threadId } : {}),
        ...(input.replyTo
          ? { reply_parameters: { message_id: input.replyTo, allow_sending_without_reply: true } }
          : {}),
      });
      if (message) return { message, rich: true };
    } catch (error) {
      // Not supported here (older platform, older client) -> classic message.
      return sendPlain(input, String(error?.description ?? error?.message ?? error));
    }
  }
  return sendPlain(input);
}

/**
 * The always-works route.
 * @param {{chatId: number, fallbackText: string, markup?: any, threadId?: number,
 *          replyTo?: number, preview?: boolean}} input
 * @param {string} [error]
 * @returns {Promise<{message: any, rich: boolean, error?: string}>}
 */
async function sendPlain(input, error) {
  const message = await api.sendMessage({
    chat_id: input.chatId,
    text: input.fallbackText,
    parse_mode: "HTML",
    disable_web_page_preview: !input.preview,
    ...(input.replyTo
      ? { reply_parameters: { message_id: input.replyTo, allow_sending_without_reply: true } }
      : {}),
    ...(input.markup ? { reply_markup: input.markup } : {}),
    ...(input.threadId ? { message_thread_id: input.threadId } : {}),
  });
  return error ? { message, rich: false, error } : { message, rich: false };
}

/**
 * Edit an existing message into a rich panel, falling back to plain HTML.
 * @param {{chatId: number, messageId: number, html: string, fallbackText: string, markup?: any}} input
 * @returns {Promise<boolean>} true when the rich form was used
 */
export async function editRich(input) {
  if (hasRichApi()) {
    try {
      await api.editMessageText({
        chat_id: input.chatId,
        message_id: input.messageId,
        rich_message: { html: input.html },
        ...(input.markup ? { reply_markup: input.markup } : {}),
      });
      return true;
    } catch {
      /* fall through to plain */
    }
  }
  try {
    await api.editMessageText({
      chat_id: input.chatId,
      message_id: input.messageId,
      text: input.fallbackText,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(input.markup ? { reply_markup: input.markup } : {}),
    });
  } catch {
    await api
      .editMessageCaption({
        chat_id: input.chatId,
        message_id: input.messageId,
        caption: input.fallbackText,
        parse_mode: "HTML",
        ...(input.markup ? { reply_markup: input.markup } : {}),
      })
      .catch(() => {});
  }
  return false;
}

/**
 * Replace the keyboard of a delivered card with nothing, so a stale format button
 * cannot be tapped twice. Works for text, photo and rich messages alike.
 * @param {number} chatId
 * @param {number|null} messageId
 * @returns {Promise<void>}
 */
export async function dropKeyboard(chatId, messageId) {
  if (!chatId || !messageId) return;
  await safeCall("editMessageReplyMarkup", {
    chat_id: chatId,
    message_id: messageId,
    reply_markup: { inline_keyboard: [] },
  });
}

/**
 * Call an optional Bot API method without ever throwing: a runtime that does not
 * expose it must degrade, not crash the update.
 * @param {string} method
 * @param {Record<string, unknown>} params
 * @returns {Promise<any|null>}
 */
export async function safeCall(method, params) {
  const fn = api?.[method];
  if (typeof fn !== "function") return null;
  try {
    return await fn(params);
  } catch {
    return null;
  }
}
