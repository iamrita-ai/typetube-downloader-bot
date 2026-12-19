// HTML widgets (Bot API 10.4, `sendWidget`).
//
// A widget is up to 32 KB of HTML with inline CSS/JS, drawn **inside the message
// bubble** by the Telegram app in a sandbox with no network. It reads its state as
// `TelegramWidget.chatData` (a text the bot owns) and redraws when the bot changes
// it. That makes it a far better progress surface than editing a caption:
//
//   * the bar, numbers and ETA are DOM text — one `editMessageWidgetData` moves them,
//   * no "edited" mark, no flood war with caption edits,
//   * it keeps running while the message is on screen.
//
// Everything here degrades: if `sendWidget` is not available, `lib/surface.js`
// falls back to the photo/GIF/text card without the user noticing.

import { safeCall } from "./rich.js";

/** Height of the widget in logical pixels (the client clamps it to 50-600). */
const WIDGET_HEIGHT = 96;

/**
 * The widget document. Kept small on purpose: the platform refuses anything over
 * 4096 bytes after zlib level 9.
 * @returns {string}
 */
export function progressWidgetHtml() {
  return [
    "<style>",
    ".w{font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:10px 12px;color:var(--tg-theme-text-color,#000)}",
    ".h{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".t{color:var(--tg-theme-hint-color,#707579);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin:1px 0 8px}",
    ".b{height:6px;border-radius:3px;background:var(--tg-theme-secondary-bg-color,#e6e8eb);overflow:hidden}",
    ".b i{display:block;height:100%;width:0;border-radius:3px;background:var(--tg-theme-button-color,#3390ec);transition:width .25s ease}",
    ".r{display:flex;justify-content:space-between;gap:8px;font-size:12px;color:var(--tg-theme-hint-color,#707579);margin-top:6px}",
    ".r span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    "</style>",
    '<div class="w">',
    '<div class="h" id="h">Preparing…</div>',
    '<div class="t" id="t"></div>',
    '<div class="b"><i id="i"></i></div>',
    '<div class="r"><span id="l"></span><span id="q"></span></div>',
    "</div>",
    "<script>(function(){",
    "var W=window.TelegramWidget;if(!W)return;",
    'function el(id){return document.getElementById(id)}',
    "function draw(){var d={};try{d=JSON.parse(W.chatData||'{}')}catch(e){}",
    'el("h").textContent=d.h||"Working…";',
    'el("t").textContent=d.t||"";',
    'el("i").style.width=Math.max(0,Math.min(100,Number(d.p)||0))+"%";',
    'el("l").textContent=d.l||"";',
    'el("q").textContent=d.r||"";',
    "}",
    'W.onEvent("chatDataChanged",draw);draw();if(W.ready)W.ready();',
    "})();</script>",
  ].join("");
}

/**
 * The chat state a widget needs. Must stay under 1024 bytes of UTF-8.
 * @param {{head: string, title?: string, percent?: number, left?: string, right?: string}} input
 * @returns {string}
 */
export function widgetData(input) {
  const cut = (text, max) => String(text ?? "").slice(0, max);
  const json = JSON.stringify({
    h: cut(input.head, 40),
    t: cut(input.title, 70),
    p: Math.max(0, Math.min(100, Math.round(Number(input.percent) || 0))),
    l: cut(input.left, 30),
    r: cut(input.right, 30),
  });
  return json.length > 1000 ? json.slice(0, 1000) : json;
}

/**
 * Send a progress widget with its first state.
 * @param {{chatId: number, data: string, caption: string, keyboard?: any, threadId?: number}} input
 * @returns {Promise<number|null>} message id, or null when unsupported
 */
export async function sendProgressWidget(input) {
  const message = await safeCall("sendWidget", {
    chat_id: input.chatId,
    html: progressWidgetHtml(),
    width: 300,
    height: WIDGET_HEIGHT,
    chat_data: input.data,
    caption: input.caption,
    parse_mode: "HTML",
    ...(input.threadId ? { message_thread_id: input.threadId } : {}),
    ...(input.keyboard ? { reply_markup: input.keyboard } : {}),
  });
  const id = message?.message_id;
  return Number.isFinite(id) ? id : null;
}

/**
 * Move the widget: the only call needed to update the whole card.
 * @param {{chatId: number, messageId: number, data: string}} input
 * @returns {Promise<boolean>}
 */
export async function updateProgressWidget(input) {
  const result = await safeCall("editMessageWidgetData", {
    chat_id: input.chatId,
    message_id: input.messageId,
    chat_data: input.data,
  });
  return result !== null;
}

export const _internals = { WIDGET_HEIGHT };
