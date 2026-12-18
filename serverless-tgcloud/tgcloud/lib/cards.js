// Every user-facing text and keyboard in one place, so the voice stays
// consistent and Section 4 of the test suite can assert on it.

import { config } from "./config.js";
import { duration as fmtDuration, escapeHtml, shorten } from "./format.js";

const RULE = "───────────────";

/** Static panel ids, used as `h:<panel>` in callback_data (Telegram caps it at 64 bytes). */
export const PANELS = Object.freeze({
  help: "help",
  limits: "limits",
  id: "id",
  about: "about",
  diag: "diag",
  cancel: "cancel",
});

/**
 * @param {string} panel
 * @returns {string} callback_data
 */
export function panelButtonData(panel) {
  return `h:${panel}`;
}

/** The menu under /start. */
export function mainKeyboard(isOwner = false) {
  const rows = [
    [
      { text: "📥 How it works", callback_data: panelButtonData(PANELS.help) },
      { text: "📊 Limits", callback_data: panelButtonData(PANELS.limits) },
    ],
    [{ text: "🆔 My id", callback_data: panelButtonData(PANELS.id) }],
  ];
  if (isOwner) rows.push([{ text: "🩺 Diagnostics", callback_data: panelButtonData(PANELS.diag) }]);
  return { inline_keyboard: rows };
}

/**
 * @returns {string} caption used with the start picture
 */
export function welcomeText() {
  return [
    "<b>TypeTube Downloader</b>",
    "<i>video &amp; audio, straight into the chat</i>",
    RULE,
    "Send me a link from <b>YouTube, Instagram, TikTok, X, SoundCloud, Spotify, JioSaavn, Facebook</b> and 10+ more.",
    "",
    "I show the formats that really exist — you tap one, the file arrives with a live card: MB done / total, speed and ETA.",
    "",
    "Tap a button below to get started.",
  ].join("\n");
}

/** @returns {string} */
export function helpText() {
  return [
    "<b>How it works</b>",
    RULE,
    "<b>1.</b> Send a link — one link at a time.",
    "<b>2.</b> Pick a format: 🎬 video quality or 🎵 audio.",
    "<b>3.</b> Watch the card — it updates itself while the file moves.",
    "",
    "<b>Commands</b>",
    "/start — menu",
    "/help — this page",
    "/limits — size ceilings",
    "/id — your Telegram id",
    "/about — what this bot is",
    "",
    "<blockquote>Tip: a quality button only appears when the source really has it — nothing is invented.</blockquote>",
  ].join("\n");
}

/** @returns {string} */
export function limitsText() {
  const fast = config.urlDeliveryMaxMb;
  const max = config.bufferMaxMb;
  const table = [
    "band          delivery",
    "────────────  ──────────────────────",
    `≤ ${String(fast).padStart(2)} MB        instant`,
    `${fast}–${max} MB        streamed, slower`,
    `> ${max} MB        not available`,
  ].join("\n");

  return [
    "<b>Delivery limits</b>",
    RULE,
    `<pre>${table}</pre>`,
    "<blockquote>Telegram fetches links up to 20 MB itself; a serverless runtime can move about 28 MB per file.",
    "🎵 Audio is far smaller than video — a long track usually fits.</blockquote>",
  ].join("\n");
}

/**
 * @param {number|string} userId
 * @returns {string}
 */
export function idText(userId) {
  return [
    "<b>Your Telegram id</b>",
    RULE,
    `<code>${escapeHtml(userId ?? "unknown")}</code>`,
    "",
    "The owner needs this number once, to unlock diagnostics and alerts.",
  ].join("\n");
}

/** @returns {string} */
export function aboutText() {
  return [
    "<b>About</b>",
    RULE,
    "A downloader that runs entirely on Telegram's serverless platform: no VPS, no queue, no worker.",
    "",
    "<blockquote>Formats come from the source itself, so a quality button only appears when that quality truly exists.</blockquote>",
    "",
    "<i>Please respect creators' rights and local law.</i>",
  ].join("\n");
}

/**
 * The card shown after a link is resolved.
 * @param {{title: string, duration: number, platform: string, thumbnail?: string}} media
 * @param {{count: number}} options
 * @returns {string}
 */
export function resolveText(media, options = {}) {
  const lines = [
    `<b>${escapeHtml(shorten(media.title, 120))}</b>`,
    `🎞 ${media.duration ? fmtDuration(media.duration) : "live / unknown length"} · ${escapeHtml(media.platform)}`,
  ];
  if (options.count) lines.push(`🎚 ${options.count} format${options.count > 1 ? "s" : ""} available`);
  lines.push(RULE, "<b>Pick a format</b> — I only list what the source really has.");
  return lines.join("\n");
}

/**
 * Keyboard of formats for one resolved link.
 * @param {string} selectionId
 * @param {Array<{index: number, kind: "video"|"audio", label: string}>} choices
 * @returns {{inline_keyboard: Array<Array<{text: string, callback_data: string}>>}}
 */
export function choicesKeyboard(selectionId, choices) {
  const buttons = choices.map((choice) => ({
    text: choice.label,
    callback_data: `q:${selectionId}:${choice.index}`,
  }));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  rows.push([{ text: "✖ Cancel", callback_data: panelButtonData(PANELS.cancel) }]);
  return { inline_keyboard: rows };
}

/**
 * Panel text by id (used by both /commands and the inline buttons).
 * @param {string} panel
 * @param {{userId?: number|string, diag?: string}} ctx
 * @returns {string|null}
 */
export function panelText(panel, ctx = {}) {
  switch (panel) {
    case PANELS.help:
      return helpText();
    case PANELS.limits:
      return limitsText();
    case PANELS.id:
      return idText(ctx.userId);
    case PANELS.about:
      return aboutText();
    case PANELS.diag:
      return ctx.diag ?? null;
    default:
      return null;
  }
}
