// Every user-facing text and keyboard in one place, so the voice stays
// consistent and the test suite can assert on it.
//
// Two variants of each panel exist on purpose:
//   * `*Text()`  — classic HTML (parse_mode=HTML), always works
//   * `*Rich()`  — Bot API 10.x rich-message HTML (real tables, expandable
//                  quotations, <details>), used when the runtime accepts it
// lib/rich.js picks automatically and falls back to the classic variant.

import { config } from "./config.js";
import { duration as fmtDuration, escapeHtml, shorten } from "./format.js";
import { btn } from "./rich.js";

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

/** The menu under /start. Blue = navigate, green = action, red = destructive. */
export function mainKeyboard(isOwner = false) {
  const rows = [
    [
      btn({ text: "📥 How it works", data: panelButtonData(PANELS.help), style: "primary" }),
      btn({ text: "📊 Limits", data: panelButtonData(PANELS.limits), style: "primary" }),
    ],
    [
      btn({ text: "📘 About", data: panelButtonData(PANELS.about) }),
      btn({ text: "🆔 My id", data: panelButtonData(PANELS.id) }),
    ],
  ];
  if (isOwner) rows.push([btn({ text: "🩺 Diagnostics", data: panelButtonData(PANELS.diag), style: "success" })]);
  return { inline_keyboard: rows };
}

/**
 * Keyboard while a download is running: the chosen format is a *disabled* button
 * (it cannot be tapped again), plus Status and Cancel.
 * @param {string} jobId
 * @param {string} label chosen format, e.g. "🎬 360p"
 * @returns {{inline_keyboard: any[][]}}
 */
export function workingKeyboard(jobId, label) {
  return {
    inline_keyboard: [
      [btn({ text: `⏳ ${label}`.trim(), disabled: true })],
      [
        btn({ text: "📊 Status", data: `s:${jobId}`, style: "primary" }),
        btn({ text: "✖ Cancel", data: panelButtonData(PANELS.cancel), style: "danger" }),
      ],
    ],
  };
}

/**
 * Keyboard shown when a job stalled: one obvious way forward.
 * @param {string} selectionId
 * @param {number} index
 * @returns {{inline_keyboard: any[][]}}
 */
export function retryKeyboard(selectionId, index) {
  const rows = [];
  if (selectionId) {
    rows.push([btn({ text: "🔁 Retry", data: `q:${selectionId}:${index}`, style: "success" })]);
  }
  rows.push([btn({ text: "✖ Close", data: panelButtonData(PANELS.cancel), style: "danger" })]);
  return { inline_keyboard: rows };
}

/**
 * Informational keyboard: no action to retry, just the numbers and a way out.
 * @returns {{inline_keyboard: any[][]}}
 */
export function infoKeyboard() {
  return {
    inline_keyboard: [
      [
        btn({ text: "📊 Limits", data: panelButtonData(PANELS.limits), style: "primary" }),
        btn({ text: "✖ Close", data: panelButtonData(PANELS.cancel), style: "danger" }),
      ],
    ],
  };
}


/** Panel ids for the queue card (handled by callback_query before PANELS). */
export const QUEUE_ACTIONS = Object.freeze({
  pause: "qpause",
  cancel: "qcancel",
  resume: "qcontinue",
  drop: "qdrop",
});

/**
 * The keyboard on the queue card. Green = go, blue = hold, red = stop.
 * @param {string} state "running" | "paused" | "cancelled" | "done"
 * @returns {{inline_keyboard: any[][]}}
 */
export function queueKeyboard(state) {
  if (state === "running") {
    return {
      inline_keyboard: [
        [
          btn({ text: "⏸ Pause", data: panelButtonData(QUEUE_ACTIONS.pause), style: "primary" }),
          btn({ text: "✖ Cancel", data: panelButtonData(QUEUE_ACTIONS.cancel), style: "danger" }),
        ],
      ],
    };
  }
  return {
    inline_keyboard: [
      [
        btn({ text: "▶️ Continue", data: panelButtonData(QUEUE_ACTIONS.resume), style: "success" }),
        btn({ text: "🗑 Drop", data: panelButtonData(QUEUE_ACTIONS.drop), style: "danger" }),
      ],
    ],
  };
}

/**
 * The live queue card.
 * @param {any} queue
 * @param {{total: number, done: number, pending: number, failed: number, skipped: number,
 *          active: number, position: number}} stats
 * @param {{title?: string, url?: string, error?: string}|null} [nowItem]
 * @returns {string} HTML
 */
export function queueCardText(queue, stats, nowItem = null) {
  const icon = queue.state === "running" ? "📚" : queue.state === "cancelled" ? "⏹" : "✅";
  const filled = stats.total ? Math.round((stats.done / stats.total) * 10) : 0;
  const bar = "▰".repeat(filled) + "▱".repeat(Math.max(0, 10 - filled));
  const lines = [
    `${icon} <b>Queue</b> · ${stats.done} of ${stats.total}`,
    `${bar} ${stats.total ? Math.floor((stats.done / stats.total) * 100) : 0}%`,
    `✅ ${stats.done} done · ⏳ ${stats.pending + stats.active} left` +
      (stats.failed ? ` · ❌ ${stats.failed} failed` : "") +
      (stats.skipped ? ` · ⏭ ${stats.skipped} skipped` : ""),
  ];
  if (nowItem) {
    const title = String(nowItem.title ?? "").trim() || shorten(String(nowItem.url ?? ""), 48);
    const state = nowItem.status === "active" ? "⬇️ now" : nowItem.status === "failed" ? "❌ failed" : "•";
    lines.push(`${state}: <i>${escapeHtml(shorten(title, 60))}</i>`);
  }
  if (queue.state === "cancelled") {
    lines.push("", "<i>Stopped between files. /continue resumes, /cancel again drops the rest.</i>");
  } else if (queue.state === "done") {
    lines.push("", "<i>All done. Send more links any time.</i>");
  } else {
    lines.push("", "<i>One file at a time — /cancel stops after the current one.</i>");
  }
  return lines.join("\n");
}

/**
 * The card that appears when several links (or a .txt) arrive at once.
 * @param {number} count
 * @param {number} [skipped] links that did not fit in the cap
 * @returns {string}
 */
export function queueStartText(count, skipped = 0) {
  const lines = [
    `📚 <b>Queued ${count} link${count === 1 ? "" : "s"}</b>`,
    "",
    "They download one after another, so nothing collides and the chat stays readable.",
    "`/cancel` stops after the current file · `/continue` resumes · `/queue` shows progress.".replace(/`/g, ""),
  ];
  if (skipped > 0) lines.push("", `<i>${skipped} more were ignored (the cap is in config.js).</i>`);
  return lines.join("\n");
}

/**
 * Queue stats as plain text, for /queue.
 * @param {any} queue
 * @param {any} stats
 * @returns {string}
 */
export function queueStatusText(queue, stats) {
  const rows = queue.items
    .slice(0, 15)
    .map((item, index) => {
      const mark =
        item.status === "done" ? "✅" : item.status === "failed" ? "❌" : item.status === "skipped" ? "⏭" : item.status === "active" ? "⬇️" : "•";
      const name = shorten(String(item.title ?? item.url ?? ""), 44);
      return `${mark} ${index + 1}. ${escapeHtml(name)}`;
    })
    .join("\n");
  return [
    `<b>Queue</b> · state: ${queue.state}`,
    `✅ ${stats.done} done · ⏳ ${stats.pending + stats.active} left · ❌ ${stats.failed} failed`,
    "",
    rows || "<i>empty</i>",
  ].join("\n");
}

/** @returns {string} caption used with the start picture */
export function welcomeText() {
  return [
    "<b>TypeTube Downloader</b>",
    "<i>video &amp; audio, straight into the chat</i>",
    RULE,
    "Send me a link from <b>YouTube, Instagram, TikTok, X, SoundCloud, Spotify, JioSaavn, Facebook, Google Drive</b> and 10+ more.",
    "",
    "Video, audio, images and plain files (zip, pdf, apk…) all work. Several links at once become a queue.",
    "",
    "I show the formats that really exist — you tap one, the file arrives with a live card: MB done / total, speed and ETA.",
    "",
    "Tap a button below to get started.",
  ].join("\n");
}

/** Rich-message variant of the welcome card. */
export function welcomeRich() {
  return [
    "<h2>TypeTube Downloader</h2>",
    "<p><i>video &amp; audio, straight into the chat</i></p>",
    "<hr/>",
    "<p>Send me a link from <b>YouTube</b>, <b>Instagram</b>, <b>TikTok</b>, <b>X</b>, " +
      "<b>SoundCloud</b>, <b>Spotify</b>, <b>JioSaavn</b>, <b>Facebook</b>, " +
      "<b>Google Drive</b> and 10+ more.</p>",
    "<p>Video, audio, images and plain files (zip, pdf, apk…) all arrive — " +
      "and several links at once become a queue.</p>",
    "<blockquote>I list only the formats the source really has — nothing is invented. " +
      "Tap one and the file arrives with a live card: MB done / total, speed and ETA.</blockquote>",
    "<p>Pick a button below to get started.</p>",
  ].join("");
}

/** @returns {string} */
export function helpText() {
  return [
    "<b>How it works</b>",
    RULE,
    "<b>1.</b> Send a link, or several at once — they become a queue.",
    "<b>2.</b> Pick a format: 🎬 video, 🎵 audio, 🖼 image or 📄 file. Or drop a .txt of links.",
    "<b>3.</b> Watch the card — it updates itself, and a stuck file says so.",
    "",
    "<b>Commands</b>",
    "/start — menu",
    "/help — this page",
    "/limits — size ceilings",
    "/queue — what is left in your queue",
    "/cancel — stop the queue after the current file",
    "/continue — resume it",
    "/id — your Telegram id",
    "/about — what this bot is",
    "",
    "<blockquote>Tip: long files are the slow ones. The card keeps counting seconds and MB, and if nothing moves for a while it says so and offers Retry — you never wait on a message that quietly died.</blockquote>",
  ].join("\n");
}

/** Rich variant of /help. */
export function helpRich() {
  return [
    "<h2>How it works</h2>",
    "<ol><li>Send a link — one link at a time.</li>",
    "<li>Pick a format: 🎬 video quality or 🎵 audio.</li>",
    "<li>Watch the card — it updates itself while the file moves.</li></ol>",
    "<h3>Commands</h3>",
    "<table striped compact>",
    "<tr><th>command</th><th>what it does</th></tr>",
    "<tr><td>/start</td><td>menu</td></tr>",
    "<tr><td>/limits</td><td>size ceilings</td></tr>",
    "<tr><td>/queue</td><td>what is left in your queue</td></tr>",
    "<tr><td>/cancel</td><td>stop after the current file</td></tr>",
    "<tr><td>/continue</td><td>resume a stopped queue</td></tr>",
    "<tr><td>/id</td><td>your Telegram id</td></tr>",
    "<tr><td>/about</td><td>what this bot is</td></tr>",
    "</table>",
    "<blockquote expandable>A quality button only appears when the source really has that quality. " +
      "Long files are the slow ones: the card counts elapsed seconds and MB, and if nothing moves " +
      "for a while it says so and offers <b>Retry</b> — you never wait on a message that quietly died." +
      "<cite>nothing here is invented</cite></blockquote>",
  ].join("");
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

/** Rich variant of /limits — a real table, which is what rich messages are for. */
export function limitsRich() {
  const fast = config.urlDeliveryMaxMb;
  const max = config.bufferMaxMb;
  return [
    "<h2>Delivery limits</h2>",
    "<table bordered striped compact>",
    "<caption>what actually arrives</caption>",
    "<tr><th>size</th><th>route</th><th>speed</th></tr>",
    `<tr><td>≤ ${fast} MB</td><td>Telegram fetches the link</td><td>instant</td></tr>`,
    `<tr><td>${fast}–${max} MB</td><td>streamed through the bot</td><td>slower</td></tr>`,
    `<tr><td>&gt; ${max} MB</td><td>refused, with the number</td><td>—</td></tr>`,
    "</table>",
    "<blockquote expandable>Telegram itself fetches links up to 20 MB. A serverless runtime can move " +
      "about 28 MB per file, and audio is far smaller than video, so a long track usually fits." +
      "<cite>hard platform ceilings, not settings</cite></blockquote>",
  ].join("");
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

/** Rich variant of /about. */
export function aboutRich() {
  return [
    "<h2>About</h2>",
    "<p>A downloader that runs entirely on Telegram's serverless platform: no VPS, no queue, no worker.</p>",
    "<details open><summary>Why some links are refused</summary>",
    "<p>The free hosting mode moves at most ~28 MB per file, and Telegram's own fetchers cannot " +
      "reach IP-bound media hosts at all — those files are streamed instead, and refused honestly " +
      "when they are too big.</p></details>",
    "<footer><i>Please respect creators' rights and local law.</i></footer>",
  ].join("");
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
 * Rich variant of the resolve card. The thumbnail is the first block, so it sits
 * on top of the card instead of hanging off the side as a link preview.
 * @param {{title: string, duration: number, platform: string, thumbnail?: string}} media
 * @param {{count: number}} options
 * @returns {string}
 */
export function resolveRich(media, options = {}) {
  const meta = [
    media.duration ? fmtDuration(media.duration) : "live / unknown length",
    escapeHtml(media.platform),
  ].join(" · ");
  const blocks = [];
  const thumb = String(media.thumbnail ?? "");
  if (thumb.startsWith("http")) {
    blocks.push(
      `<figure><img src="${escapeHtml(thumb)}"/><figcaption>${escapeHtml(shorten(media.title, 90))}</figcaption></figure>`,
    );
  }
  blocks.push(`<h3>${escapeHtml(shorten(media.title, 90))}</h3>`);
  blocks.push(`<p>🎞 ${meta}${options.count ? ` · 🎚 ${options.count} formats` : ""}</p>`);
  blocks.push("<blockquote>Pick a format below — I only list what the source really has.</blockquote>");
  return blocks.join("");
}

/**
 * Keyboard of formats for one resolved link.
 * @param {string} selectionId
 * @param {Array<{index: number, kind: "video"|"audio", label: string}>} choices
 * @returns {{inline_keyboard: any[][]}}
 */
export function choicesKeyboard(selectionId, choices) {
  const buttons = choices.map((choice) =>
    btn({
      text: choice.label,
      data: `q:${selectionId}:${choice.index}`,
      style: choice.kind === "audio" ? "success" : "primary",
    }),
  );
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  rows.push([btn({ text: "✖ Cancel", data: panelButtonData(PANELS.cancel), style: "danger" })]);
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

/**
 * Rich-message HTML by panel id; `null` when the panel has no rich variant.
 * @param {string} panel
 * @returns {string|null}
 */
export function panelRich(panel) {
  switch (panel) {
    case PANELS.help:
      return helpRich();
    case PANELS.limits:
      return limitsRich();
    case PANELS.about:
      return aboutRich();
    default:
      return null;
  }
}

export const _internals = { RULE };
