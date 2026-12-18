// Every incoming message.
//   /start /help /limits /id /about   -> rich panels, no network
//   /diag /fileid                     -> owner only
//   any supported link                -> TypeTube resolve -> format buttons

import { api, tasks } from "sdk";
import { config } from "../lib/config.js";
import {
  PANELS,
  aboutText,
  choicesKeyboard,
  helpText,
  idText,
  limitsText,
  mainKeyboard,
  panelText,
  resolveText,
  welcomeText,
} from "../lib/cards.js";
import { alertOwner, isOwner } from "../lib/owner.js";
import { loadAudience, rememberUser } from "../lib/audience.js";
import { syncMenu } from "../lib/menu.js";
import { buildChoices, normalise } from "../lib/media.js";
import { escapeHtml, shorten } from "../lib/format.js";
import { allowRequest, newId, saveSelection } from "../lib/state.js";
import { resolveMedia, selfCheck } from "../lib/typetube.js";

const URL_PATTERN = /https?:\/\/[^\s<>"']+/i;

export default async function handler(message, ctx) {
  const chatId = message?.chat?.id;
  const userId = message?.from?.id;
  const text = String(message?.text ?? "").trim() || String(message?.caption ?? "").trim();
  if (!chatId) return { skipped: "no chat" };

  if (text === "/start" || text.startsWith("/start ")) {
    await rememberUser(userId).catch(() => {});
    await sendWelcome(chatId, userId);
    return { handled: "start" };
  }

  if (text === "/syncmenu" || text.startsWith("/syncmenu@")) {
    if (!isOwner(userId)) return { skipped: "owner only" };
    const report = await syncMenu();
    await api.sendMessage({
      chat_id: chatId,
      text: [
        "✅ <b>Menu published</b>",
        `public commands: ${report.public}`,
        `owner commands: ${report.owner}`,
        `menu button: ${report.menuButton ? "set" : "unchanged"}`,
      ].join("\n"),
      parse_mode: "HTML",
    });
    return { handled: "syncmenu" };
  }

  if (text === "/audience") {
    if (!isOwner(userId)) return { skipped: "owner only" };
    const users = await loadAudience();
    await api.sendMessage({
      chat_id: chatId,
      text: `👥 <b>Audience</b>\n${users.length} user(s) have started the bot.`,
      parse_mode: "HTML",
    });
    return { handled: "audience" };
  }

  if (text.startsWith("/broadcast")) {
    if (!isOwner(userId)) return { skipped: "owner only" };
    const body = text.replace(/^\/broadcast(@\w+)?\s*/, "").trim();
    if (!body) {
      await api.sendMessage({
        chat_id: chatId,
        text: "Usage: <code>/broadcast your message</code>\nHTML is allowed (<b>bold</b>, <i>italic</i>, links).",
        parse_mode: "HTML",
      });
      return { handled: "broadcast-help" };
    }
    const users = await loadAudience();
    if (users.length === 0) {
      await api.sendMessage({ chat_id: chatId, text: "👥 Nobody has started the bot yet." });
      return { handled: "broadcast-empty" };
    }
    await tasks.enqueue("broadcast", { text: body, cursor: 0, sent: 0, failed: 0 });
    await api.sendMessage({
      chat_id: chatId,
      text: `📣 Broadcast queued for ${users.length} user(s). I will report when it finishes.`,
    });
    return { handled: "broadcast" };
  }

  if (text === "/help" || text === "/about") {
    const panel = text === "/about" ? PANELS.about : PANELS.help;
    await api.sendMessage({
      chat_id: chatId,
      text: panelText(panel, { userId }),
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: mainKeyboard(isOwner(userId)),
    });
    return { handled: panel };
  }

  if (text === "/limits") {
    await api.sendMessage({
      chat_id: chatId,
      text: limitsText(),
      parse_mode: "HTML",
      reply_markup: mainKeyboard(isOwner(userId)),
    });
    return { handled: "limits" };
  }

  if (text === "/id") {
    await api.sendMessage({ chat_id: chatId, text: idText(userId), parse_mode: "HTML" });
    return { handled: "id" };
  }

  if (text.startsWith("/fileid") || text.startsWith("/gifid")) {
    if (!isOwner(userId)) return { skipped: "owner only" };
    const fileId = firstFileId(message);
    await api.sendMessage({
      chat_id: chatId,
      parse_mode: "HTML",
      text: fileId
        ? [
            "<b>File id captured</b>",
            `<code>${escapeHtml(fileId)}</code>`,
            "",
            "Paste it into <code>tgcloud/lib/config.js</code>:",
            "<code>startImageFileId</code> for the /start picture,",
            "<code>gifDownloadFileId</code> / <code>gifUploadFileId</code> for the ETA animations.",
            "Then: <code>npm run push</code>.",
          ].join("\n")
        : "Send the picture or GIF <b>with the caption</b> <code>/fileid</code> so I can read its id.",
    });
    return { handled: "fileid" };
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
    await api.sendMessage({
      chat_id: chatId,
      text: welcomeText(),
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: mainKeyboard(isOwner(userId)),
    });
    return { handled: "no-link" };
  }

  if (!(await allowRequest(userId, config.userCooldownS))) {
    await api.sendMessage({ chat_id: chatId, text: "⏳ One link at a time — a few seconds please." });
    return { handled: "throttled" };
  }

  const url = cleanUrl(match[0]);
  await api.sendMessage({ chat_id: chatId, text: "🔍 Reading the link…" });

  const result = await resolveMedia(url);
  if (!result.ok) {
    const friendly =
      result.code === "NO_KEY"
        ? "⚙️ Downloads are not configured on this bot yet. The owner has been notified."
        : "😕 I could not read that link — it may be private, region-locked, or not supported.";
    await api.sendMessage({ chat_id: chatId, text: friendly, reply_markup: mainKeyboard(isOwner(userId)) });
    await alertOwner(
      `❌ <b>Resolve failed</b>\nengine: typetube-rest\ncode: <code>${escapeHtml(result.code)}</code>\n` +
        `detail: ${escapeHtml(shorten(result.message, 180))}\nurl: ${escapeHtml(url)}`,
    );
    return { resolved: false, code: result.code };
  }

  const media = normalise(result.data);
  if (!media) {
    await api.sendMessage({ chat_id: chatId, text: "😕 No downloadable stream came back for that link." });
    await alertOwner(
      `❌ <b>No streams</b>\nengine: typetube-rest\nurl: ${escapeHtml(url)}\n` +
        `payload keys: <code>${escapeHtml(Object.keys(result.data ?? {}).slice(0, 12).join(","))}</code>`,
    );
    return { resolved: false, code: "NO_STREAMS" };
  }

  const choices = buildChoices(media, { maxHeight: config.maxVideoHeight });
  if (choices.length === 0) {
    await api.sendMessage({ chat_id: chatId, text: "😕 Nothing I can deliver from that link without re-encoding." });
    return { resolved: false, code: "NO_CHOICE" };
  }

  const selectionId = newId();
  await saveSelection({
    id: selectionId,
    chatId,
    userId,
    url,
    title: media.title,
    duration: media.duration,
    platform: media.platform,
    thumbnail: media.thumbnail,
    choices: choices.map(({ index, ...rest }) => rest),
  });

  await api.sendMessage({
    chat_id: chatId,
    text: resolveText(media, { count: choices.length }),
    parse_mode: "HTML",
    disable_web_page_preview: false,
    reply_markup: choicesKeyboard(selectionId, choices),
  });

  return { resolved: true, choices: choices.length, platform: media.platform };
}

/**
 * /start: a picture when the owner has configured one, text otherwise.
 * @param {number} chatId
 * @param {number|undefined} userId
 * @returns {Promise<void>}
 */
async function sendWelcome(chatId, userId) {
  const keyboard = mainKeyboard(isOwner(userId));
  const photo = String(config.startImageFileId ?? "").trim() || String(config.startImageUrl ?? "").trim();
  if (photo) {
    try {
      await api.sendPhoto({
        chat_id: chatId,
        photo,
        caption: welcomeText(),
        parse_mode: "HTML",
        reply_markup: keyboard,
      });
      return;
    } catch {
      // a stale file_id must not cost the user their start menu
    }
  }
  await api.sendMessage({
    chat_id: chatId,
    text: welcomeText(),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: keyboard,
  });
}

/**
 * @param {any} message
 * @returns {string|null}
 */
function firstFileId(message) {
  const candidates = [
    message?.photo?.[message.photo.length - 1],
    message?.animation,
    message?.video,
    message?.document,
    message?.audio,
  ];
  for (const item of candidates) {
    if (item?.file_id) return String(item.file_id);
  }
  return null;
}

/**
 * @param {string} raw
 * @returns {string}
 */
function cleanUrl(raw) {
  return raw.replace(/[),.;!?]+$/, "");
}

export const _internals = { cleanUrl, welcomeText, helpText, limitsText, firstFileId };
