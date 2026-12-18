// Every incoming message.
//   /start /help /id           -> answered instantly
//   /limits                    -> what this hosting mode can deliver
//   /diag /gifid               -> owner only
//   any supported link         -> resolve with TypeTube, show format buttons

import { config } from "../lib/config.js";
import { alertOwner, isOwner } from "../lib/owner.js";
import { buildChoices, normalise } from "../lib/media.js";
import { duration as fmtDuration, escapeHtml, shorten } from "../lib/format.js";
import { allowRequest, newId, saveSelection } from "../lib/state.js";
import { resolveMedia, selfCheck } from "../lib/typetube.js";
import { api } from "sdk";

const URL_PATTERN = /https?:\/\/[^\s<>"']+/i;

export default async function handler(message, ctx) {
  const chatId = message?.chat?.id;
  const userId = message?.from?.id;
  const text = String(message?.text ?? "").trim();
  if (!chatId) return { skipped: "no chat" };

  // --- owner: capture a GIF file_id ---------------------------------------
  if (text.startsWith("/gifid")) {
    if (!isOwner(userId)) return { skipped: "owner only" };
    const fileId = message?.animation?.file_id ?? message?.document?.file_id ?? message?.video?.file_id;
    await api.sendMessage({
      chat_id: chatId,
      parse_mode: "HTML",
      text: fileId
        ? `File id:\n<code>${escapeHtml(fileId)}</code>\n\nSend it with a caption (not as a command) to get its id, then paste it into <code>lib/config.js</code> as <code>gifDownloadFileId</code> / <code>gifUploadFileId</code>.`
        : "Send the GIF <b>with</b> the caption <code>/gifid</code> so I can read its file id.",
    });
    return { handled: "gifid" };
  }

  if (text === "/start" || text.startsWith("/start ")) {
    await api.sendMessage({ chat_id: chatId, text: welcomeText(), parse_mode: "HTML" });
    return { handled: "start" };
  }

  if (text === "/help") {
    await api.sendMessage({ chat_id: chatId, text: helpText(), parse_mode: "HTML", disable_web_page_preview: true });
    return { handled: "help" };
  }

  if (text === "/id") {
    await api.sendMessage({
      chat_id: chatId,
      text: `Your Telegram id: <code>${escapeHtml(userId ?? "unknown")}</code>`,
      parse_mode: "HTML",
    });
    return { handled: "id" };
  }

  if (text === "/limits") {
    await api.sendMessage({ chat_id: chatId, text: limitsText(), parse_mode: "HTML" });
    return { handled: "limits" };
  }

  if (text === "/diag") {
    if (!isOwner(userId)) return { skipped: "owner only" };
    await api.sendMessage({
      chat_id: chatId,
      text: await selfCheck("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
    return { handled: "diag" };
  }

  // --- media links --------------------------------------------------------
  const match = URL_PATTERN.exec(text);
  if (!match) {
    await api.sendMessage({ chat_id: chatId, text: helpText(), parse_mode: "HTML", disable_web_page_preview: true });
    return { handled: "no-link" };
  }

  if (!(await allowRequest(userId, config.userCooldownS))) {
    await api.sendMessage({
      chat_id: chatId,
      text: "⏳ One link at a time — give me a few seconds.",
    });
    return { handled: "throttled" };
  }

  const url = cleanUrl(match[0]);
  await api.sendMessage({ chat_id: chatId, text: "🔍 Reading the link…" });

  const result = await resolveMedia(url);
  if (!result.ok) {
    const friendly =
      result.code === "NO_KEY"
        ? "⚙️ Downloads are not configured on this bot yet. The owner has been notified."
        : "😕 I could not read that link. It may be private, region-locked, or not supported.";
    await api.sendMessage({ chat_id: chatId, text: friendly });
    await alertOwner(
      `❌ <b>Resolve failed</b>\nengine: typetube-rest\ncode: <code>${escapeHtml(result.code)}</code>\n` +
        `detail: ${escapeHtml(shorten(result.message, 180))}\nurl: ${escapeHtml(url)}`,
    );
    return { resolved: false, code: result.code };
  }

  const media = normalise(result.data);
  if (!media) {
    await api.sendMessage({
      chat_id: chatId,
      text: "😕 No downloadable stream came back for that link.",
    });
    await alertOwner(
      `❌ <b>No streams</b>\nengine: typetube-rest\nurl: ${escapeHtml(url)}\n` +
        `payload keys: <code>${escapeHtml(Object.keys(result.data ?? {}).slice(0, 12).join(","))}</code>`,
    );
    return { resolved: false, code: "NO_STREAMS" };
  }

  const choices = buildChoices(media, { maxHeight: config.maxVideoHeight });
  if (choices.length === 0) {
    await api.sendMessage({
      chat_id: chatId,
      text: `😕 Nothing I can deliver without re-encoding. Try another link.`,
    });
    return { resolved: false, code: "NO_CHOICE" };
  }

  const selection = {
    id: newId(),
    chatId,
    userId,
    url,
    title: media.title,
    duration: media.duration,
    platform: media.platform,
    choices: choices.map(({ index, ...rest }) => rest),
  };
  await saveSelection(selection);

  await api.sendMessage({
    chat_id: chatId,
    text: cardText(media),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: keyboardFor(selection.id, choices) },
  });

  return { resolved: true, choices: choices.length, platform: media.platform };
}

/**
 * @param {string} raw
 * @returns {string}
 */
function cleanUrl(raw) {
  return raw.replace(/[),.;!?]+$/, "");
}

/**
 * @param {{title: string, duration: number, platform: string}} media
 * @returns {string}
 */
function cardText(media) {
  const lines = [
    `<b>${escapeHtml(shorten(media.title, 90))}</b>`,
    `🎞 ${media.duration ? fmtDuration(media.duration) : "unknown length"} · ${escapeHtml(media.platform)}`,
    "",
    "Pick a format 👇",
    `<i>Up to ${config.urlDeliveryMaxMb} MB per file in this hosting mode.</i>`,
  ];
  return lines.join("\n");
}

/**
 * @param {string} selectionId
 * @param {Array<{index: number, label: string}>} choices
 * @returns {Array<Array<{text: string, callback_data: string}>>}
 */
export function keyboardFor(selectionId, choices) {
  const buttons = choices.map((choice) => ({
    text: choice.label,
    callback_data: `q:${selectionId}:${choice.index}`,
  }));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  return rows;
}

function welcomeText() {
  return [
    "<b>TypeTube Downloader</b>",
    "",
    "Send me a link from YouTube, Instagram, TikTok, X, SoundCloud, Spotify, JioSaavn and more.",
    "I show the formats, you tap one, and the file arrives here with a live progress card.",
    "",
    "/help — commands",
    "/limits — what this bot can deliver",
  ].join("\n");
}

function helpText() {
  return [
    "<b>How to use</b>",
    "",
    "1. Send a video or audio link.",
    "2. Tap 🎬 video or 🎵 audio.",
    "3. Watch the card: MB done/total, speed and ETA.",
    "",
    "<b>Commands</b>",
    "/start — welcome",
    "/help — this message",
    "/id — your Telegram id",
    "/limits — size limits of this hosting mode",
    "",
    `<i>${escapeHtml(config.botUsername)}</i>`,
  ].join("\n");
}

function limitsText() {
  return [
    "<b>Delivery limits</b>",
    "",
    `📥 Up to ${config.urlDeliveryMaxMb} MB — delivered instantly.`,
    `📦 ${config.urlDeliveryMaxMb}–${config.bufferMaxMb} MB — streamed through the bot (slower).`,
    `🚫 Above ${config.bufferMaxMb} MB — not possible in this hosting mode.`,
    "",
    "Audio is usually far smaller than video, so it almost always fits.",
  ].join("\n");
}

export const _internals = { cleanUrl, cardText, welcomeText, helpText, limitsText };
