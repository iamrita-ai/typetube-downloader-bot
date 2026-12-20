// Every incoming message.
//   /start /help /limits /id /about   -> rich panels, no network
//   /diag /fileid /syncmenu /audience /broadcast  -> owner only
//   write_access_allowed              -> a user was invited by the owner: greet them
//   any supported link                -> resolve -> format buttons

import { api, tasks } from "sdk";
import { config } from "../lib/config.js";
import {
  PANELS,
  aboutRich,
  aboutText,
  choicesKeyboard,
  helpText,
  idText,
  limitsText,
  mainKeyboard,
  panelRich,
  panelText,
  queueCardText,
  queueKeyboard,
  queueStartText,
  queueStatusText,
  resolveRich,
  resolveText,
  welcomeRich,
  welcomeText,
} from "../lib/cards.js";
import { alertOwner, isOwner } from "../lib/owner.js";
import { loadAudience, rememberUser } from "../lib/audience.js";
import { syncMenu } from "../lib/menu.js";
import { buildChoices, normalise } from "../lib/media.js";
import { escapeHtml, shorten } from "../lib/format.js";
import { safeCall, sendRich } from "../lib/rich.js";
import {
  cancelQueue,
  createQueue,
  parseLinks,
  queueStats,
  readQueue,
  resumeQueue,
  saveQueue,
} from "../lib/queue.js";
import { isGoogleDrive, resolveDrive } from "../lib/googledrive.js";
import { looksLikeFile, resolveDirect } from "../lib/direct.js";
import { asBytes } from "../lib/bytes.js";
import { allowRequest, newId, saveSelection } from "../lib/state.js";
import { resolveMedia, selfCheck } from "../lib/typetube.js";

const URL_PATTERN = /https?:\/\/[^\s<>"']+/i;

export default async function handler(message, ctx) {
  const chatId = message?.chat?.id;
  const userId = message?.from?.id;
  if (!chatId) return { skipped: "no chat" };

  // Bot API 10.5: the owner can invite users with https://t.me/botinvite/<bot>.
  // Each invite produces a service message — greet the person immediately instead
  // of leaving them in an empty chat.
  if (message?.write_access_allowed) {
    await rememberUser(userId).catch(() => {});
    await sendWelcome(chatId, userId, { invited: Boolean(message.write_access_allowed.inviter) });
    return { handled: "write-access" };
  }

  const text = String(message?.text ?? "").trim() || String(message?.caption ?? "").trim();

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
        "",
        `invite link: <code>https://t.me/botinvite/${escapeHtml(config.botUsername)}</code>`,
        "<i>Anyone who joins through it gets greeted automatically.</i>",
      ].join("\n"),
      parse_mode: "HTML",
      disable_web_page_preview: true,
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

  // --- queue controls ---------------------------------------------------
  if (text === "/cancel" || text === "/stop") {
    const cancelled = await cancelQueue(chatId);
    if (!cancelled) {
      await api.sendMessage({ chat_id: chatId, text: "There is no queue to cancel here." });
      return { handled: "cancel-empty" };
    }
    await api.sendMessage({
      chat_id: chatId,
      text: queueCardText(cancelled, queueStats(cancelled), null),
      parse_mode: "HTML",
      reply_markup: queueKeyboard(cancelled.state),
    });
    return { handled: "queue-cancel", skipped: queueStats(cancelled).skipped };
  }

  if (text === "/continue" || text === "/resume") {
    const resumed = await resumeQueue(chatId);
    if (!resumed) {
      await api.sendMessage({ chat_id: chatId, text: "There is no queue to continue here." });
      return { handled: "continue-empty" };
    }
    await api.sendMessage({
      chat_id: chatId,
      text: queueCardText(resumed, queueStats(resumed), null),
      parse_mode: "HTML",
      reply_markup: queueKeyboard(resumed.state),
    });
    await tasks.enqueue("queue_run", { chatId }).catch(() => {});
    return { handled: "queue-continue" };
  }

  if (text === "/queue") {
    const queue = await readQueue(chatId);
    if (!queue) {
      await api.sendMessage({ chat_id: chatId, text: "No queue here yet. Send me two or more links." });
      return { handled: "queue-empty" };
    }
    await api.sendMessage({
      chat_id: chatId,
      text: queueStatusText(queue, queueStats(queue)),
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(queue.state === "done" ? {} : { reply_markup: queueKeyboard(queue.state) }),
    });
    return { handled: "queue-status" };
  }

  if (text === "/help" || text === "/about" || text === "/limits") {
    const panel = text === "/about" ? PANELS.about : text === "/limits" ? PANELS.limits : PANELS.help;
    await sendRich({
      chatId,
      html: panelRich(panel) ?? panelText(panel, { userId }),
      fallbackText: panelText(panel, { userId }) ?? helpText(),
      markup: mainKeyboard(isOwner(userId)),
    });
    return { handled: panel };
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
    const { relayProbe } = await import("../lib/relay.js");
    const relay = await relayProbe();
    const relayLine = !relay.configured
      ? "relay: off — large files are refused honestly"
      : relay.online && relay.mtproto
        ? `relay: reachable — MTProto up to ${relay.maxMb} MB ✅`
        : `relay: set but ${relay.reason ?? "not ready"} ❌`;
    await api.sendMessage({
      chat_id: chatId,
      text: `${await selfCheck("https://www.youtube.com/watch?v=dQw4w9WgXcQ")}\n${relayLine}`,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
    return { handled: "diag" };
  }

  // --- a .txt (or .csv) full of links -----------------------------------
  if (message?.document) {
    const links = await linksFromDocument(message.document);
    if (links === null) {
      await api.sendMessage({
        chat_id: chatId,
        text:
          "📄 I can read a <b>.txt</b> file of links, but this file is not text.\n" +
          "Paste the links in a message instead.",
        parse_mode: "HTML",
      });
      return { handled: "bad-file" };
    }
    if (links.length === 0) {
      await api.sendMessage({ chat_id: chatId, text: "📄 That file had no links in it." });
      return { handled: "file-no-links" };
    }
    return startQueue(chatId, userId, links);
  }

  // --- media links --------------------------------------------------------
  const found = parseLinks(text, 200);
  if (found.length > 1) {
    if (!(await allowRequest(userId, config.userCooldownS))) {
      await api.sendMessage({ chat_id: chatId, text: "⏳ One batch at a time — a few seconds please." });
      return { handled: "throttled" };
    }
    return startQueue(chatId, userId, found);
  }

  const match = URL_PATTERN.exec(text);
  if (!match) {
    await sendRich({
      chatId,
      html: welcomeText(),
      fallbackText: welcomeText(),
      markup: mainKeyboard(isOwner(userId)),
      replyTo: message?.message_id,
    });
    return { handled: "no-link" };
  }

  if (!(await allowRequest(userId, config.userCooldownS))) {
    await api.sendMessage({ chat_id: chatId, text: "⏳ One link at a time — a few seconds please." });
    return { handled: "throttled" };
  }

  const url = cleanUrl(match[0]);
  const reading = await api
    .sendMessage({ chat_id: chatId, text: "🔍 Reading the link…" })
    .catch(() => null);

  // 1. a URL that *is* the file (….m4b, ….zip, ….jpg) skips the resolvers
  // 2. otherwise resolve, and fall back to a content-type sniff: unknown CDNs
  //    answer with bytes, and those bytes deserve to arrive.
  const directFirst = looksLikeFile(url);
  let result = directFirst ? await resolveDirect(url) : await resolveMedia(url);
  let engine = directFirst ? "direct" : "resolver";
  if (!result.ok && !directFirst) {
    const sniffed = await resolveDirect(url);
    if (sniffed.ok) {
      result = sniffed;
      engine = "direct";
    }
  }
  if (!result.ok && directFirst) {
    const viaResolver = await resolveMedia(url);
    if (viaResolver.ok) {
      result = viaResolver;
      engine = "resolver";
    }
  }
  if (!result.ok) {
    if (reading?.message_id) {
      await api.deleteMessage({ chat_id: chatId, message_id: reading.message_id }).catch(() => {});
    }
    const friendly =
      result.code === "NO_KEY"
        ? "⚙️ Downloads are not configured on this bot yet. The owner has been notified."
        : result.code === "DRIVE_FOLDER"
          ? "📁 Google Drive folders cannot be downloaded — open one file and share its link."
          : result.code === "BUSY"
            ? "⏳ The resolver is busy right now. Wait a minute and send the link again."
            : "😕 I could not read that link — it may be private, region-locked, or not supported.\n" +
              "<i>Tip: a link that points straight at a file (…m4b, …mp4, …zip) works too.</i>";
    await api.sendMessage({ chat_id: chatId, text: friendly, reply_markup: mainKeyboard(isOwner(userId)) });
    await alertOwner(
      `❌ <b>Resolve failed</b>\nengines: ${escapeHtml(String(result.tried?.map((step) => `${step.engine}=${step.code}`).join(", ")) || "none")}\n` +
        `code: <code>${escapeHtml(result.code)}</code>\n` +
        `detail: ${escapeHtml(shorten(result.message, 180))}\nurl: ${escapeHtml(url)}`,
    );
    return { resolved: false, code: result.code };
  }

  const media = normalise(result.data);
  if (reading?.message_id) {
    await api.deleteMessage({ chat_id: chatId, message_id: reading.message_id }).catch(() => {});
  }
  if (!media) {
    await api.sendMessage({ chat_id: chatId, text: "😕 No downloadable stream came back for that link." });
    await alertOwner(
      `❌ <b>No streams</b>\nengine: ${escapeHtml(result.engine ?? "?")}\nurl: ${escapeHtml(url)}\n` +
        `payload keys: <code>${escapeHtml(Object.keys(result.data ?? {}).slice(0, 12).join(","))}</code>`,
    );
    return { resolved: false, code: "NO_STREAMS" };
  }

  const choices = buildChoices(media, { maxHeight: config.maxVideoHeight });
  if (choices.length === 0) {
    await api.sendMessage({ chat_id: chatId, text: "😕 Nothing I can deliver from that link without re-encoding." });
    return { resolved: false, code: "NO_CHOICE" };
  }

  // A direct file link has exactly one possible format: hand it over at once
  // instead of asking the user to confirm their own link.
  if (engine === "direct" && choices.length === 1) {
    const only = choices[0];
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
      choices: [{ ...only, index: 0 }].map(({ index: _index, ...rest }) => rest),
    });
    if (reading?.message_id) {
      await api.deleteMessage({ chat_id: chatId, message_id: reading.message_id }).catch(() => {});
    }
    await tasks.enqueue("deliver", {
      chatId,
      messageId: null,
      userId,
      title: media.title,
      duration: 0,
      platform: media.platform,
      thumbnail: "",
      sourceUrl: url,
      selectionId,
      index: 0,
      choice: {
        kind: only.kind,
        label: only.label ?? "",
        url: only.url,
        mimeType: only.mimeType,
        filename: only.filename,
        height: only.height ?? null,
        hasAudio: only.hasAudio !== false,
      },
      limits: { urlMaxMb: config.urlDeliveryMaxMb, bufferMaxMb: config.bufferMaxMb },
      attempt: 0,
      jobId: null,
      watched: false,
    });
    return { resolved: true, engine: "direct", kind: only.kind, auto: true };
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

  await sendRich({
    chatId,
    html: resolveRich(media, { count: choices.length }),
    fallbackText: resolveText(media, { count: choices.length }),
    markup: choicesKeyboard(selectionId, choices),
    preview: true,
    replyTo: message?.message_id,
  });

  return { resolved: true, choices: choices.length, platform: media.platform, engine: result.engine };
}

/**
 * Turn a list of links into a serial queue and start it.
 * @param {number} chatId
 * @param {number|undefined} userId
 * @param {string[]} links
 * @returns {Promise<object>}
 */
async function startQueue(chatId, userId, links) {
  const queue = await createQueue(chatId, links);
  queue.userId = userId ?? null;
  const skipped = Math.max(0, links.length - queue.items.length);
  const sent = await api
    .sendMessage({
      chat_id: chatId,
      text: queueStartText(queue.items.length, skipped),
      parse_mode: "HTML",
      reply_markup: queueKeyboard("running"),
    })
    .catch(() => null);
  queue.cardId = sent?.message_id ?? null;
  await saveQueue(queue);
  await tasks.enqueue("queue_run", { chatId }).catch(() => {});
  return { handled: "queue", queued: queue.items.length, skipped };
}

/**
 * Read the links out of an uploaded text file.
 * `getFileContent` is the SDK's file download (≤ 20 MB); when the runtime does
 * not expose it, `null` tells the caller to ask for pasted links instead.
 * @param {any} document
 * @returns {Promise<string[]|null>}
 */
async function linksFromDocument(document) {
  const name = String(document.file_name ?? "").toLowerCase();
  const mime = String(document.mime_type ?? "").toLowerCase();
  const isText = mime.startsWith("text/") || /\.(txt|csv|list|m3u)$/.test(name);
  if (!isText) return null;

  const content = await safeCall("getFileContent", { file_id: document.file_id });
  const text = decodeContent(content);
  if (text === null) return null;
  return parseLinks(text, 200);
}

/**
 * @param {any} content
 * @returns {string|null}
 */
function decodeContent(content) {
  if (!content) return null;
  if (typeof content === "string") return content;
  try {
    const bytes = asBytes(content);
    if (typeof TextDecoder === "function") return new TextDecoder("utf-8").decode(bytes);
    let text = "";
    for (let i = 0; i < bytes.length; i += 1) text += String.fromCharCode(bytes[i]);
    return text;
  } catch {
    return null;
  }
}

/**
 * /start: a picture when the owner has configured one, a rich card otherwise.
 * @param {number} chatId
 * @param {number|undefined} userId
 * @param {{invited?: boolean}} [options]
 * @returns {Promise<void>}
 */
async function sendWelcome(chatId, userId, options = {}) {
  const keyboard = mainKeyboard(isOwner(userId));
  const caption = options.invited
    ? [
        "<b>Welcome 👋</b>",
        "You were invited here, and the bot can already message you — nothing else to do.",
        "",
        ...welcomeText().split("\n").slice(3),
      ].join("\n")
    : welcomeText();

  const photo = String(config.startImageFileId ?? "").trim() || String(config.startImageUrl ?? "").trim();
  if (photo) {
    try {
      await api.sendPhoto({
        chat_id: chatId,
        photo,
        caption,
        parse_mode: "HTML",
        reply_markup: keyboard,
      });
      return;
    } catch {
      // a stale file_id must not cost the user their start menu
    }
  }
  await sendRich({
    chatId,
    html: options.invited ? caption : welcomeRich(),
    fallbackText: caption,
    markup: keyboard,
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
