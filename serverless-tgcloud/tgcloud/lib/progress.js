// The progress card. It is rendered as HTML and lives in ONE message that is
// edited in place — on a photo caption, a GIF caption or plain text, whichever
// surface tasks/deliver.js managed to open.

import { bar, bytes, duration, eta, escapeHtml, mb, shorten, speed } from "./format.js";

/**
 * @typedef {object} CardState
 * @property {string} title
 * @property {"preparing"|"download"|"upload"} stage
 * @property {number} done bytes moved
 * @property {number} total bytes expected (0 when unknown)
 * @property {number} startedAt epoch ms
 * @property {number} now epoch ms
 * @property {number} [durationSeconds]
 * @property {"video"|"audio"|"image"|"document"} [kind]
 * @property {number} [sizeHint] bytes, known before a single byte moves
 */

/**
 * @param {CardState} state
 * @returns {string} HTML for parse_mode=HTML
 */
export function renderCard(state) {
  const total = Number(state.total) || Number(state.sizeHint) || 0;
  const done = Math.max(0, Number(state.done) || 0);
  const elapsedSeconds = Math.max(0.001, (state.now - state.startedAt) / 1000);
  const bps = done / elapsedSeconds;
  const ratio = total > 0 ? Math.min(1, done / total) : 0;
  const percent = total > 0 ? Math.floor(ratio * 100) : 0;
  const remaining = total > 0 ? Math.max(0, (total - done) / (bps || 1)) : 0;
  const kind = ["audio", "image", "document"].includes(state.kind) ? state.kind : "video";

  const lines = [head(state.stage, kind), `<i>${escapeHtml(shorten(state.title, 70))}</i>`, ""];

  if (state.stage === "preparing") {
    lines.push(`📦 ${total > 0 ? mb(total) : "checking size…"}`);
    lines.push(`⏱ ${eta(elapsedSeconds)} elapsed`);
    if (state.durationSeconds) lines.push(`🎞 Length ${duration(state.durationSeconds)}`);
    lines.push("", "<i>You can keep using the bot — this card updates itself.</i>");
    return lines.join("\n");
  }

  if (state.stage === "download") {
    lines.push(total > 0 ? `${bar(ratio)} <b>${percent}%</b>` : `${bar(0.35)} <b>…</b>`);
    lines.push(total > 0 ? `📦 ${mb(done)} / ${mb(total)}` : `📦 ${mb(done)} received`);
    lines.push(`🚀 ${speed(bps)}`);
    lines.push(`⏳ ETA ${total > 0 ? eta(remaining) : "calculating…"}`);
  } else {
    lines.push(`${bar(1)} <b>uploading</b>`);
    lines.push(`📤 ${mb(done)}${total > 0 ? ` / ${mb(total)}` : ""}`);
    lines.push(`⏳ ETA ${eta(estimateUploadSeconds(total || done))}`);
  }

  if (state.durationSeconds) lines.push(`🎞 Length ${duration(state.durationSeconds)}`);
  if (total > 0 && state.stage === "download") lines.push(`<i>${bytes(Math.max(0, total - done))} left</i>`);
  lines.push(`<i>⏱ ${eta(elapsedSeconds)} elapsed</i>`);
  return lines.join("\n");
}

/**
 * @param {string} stage
 * @param {"video"|"audio"} kind
 * @returns {string}
 */
const ICONS = { video: "🎬", audio: "🎵", image: "🖼", document: "📄" };

function head(stage, kind) {
  const icon = ICONS[kind] ?? ICONS.video;
  if (stage === "preparing") {
    const what = kind === "document" ? "file" : kind === "image" ? "image" : kind;
    return `${icon} <b>Preparing ${what}</b>`;
  }
  if (stage === "upload") return "⬆️ <b>Uploading</b>";
  return "⬇️ <b>Downloading</b>";
}

/**
 * Upload speed through an isolate is roughly steady; an honest estimate beats a
 * spinner because the user knows whether to wait or walk away.
 * @param {number} bytesToSend
 * @returns {number} seconds
 */
export function estimateUploadSeconds(bytesToSend) {
  const size = Number(bytesToSend) || 0;
  if (size <= 0) return 5;
  return Math.max(2, Math.ceil(size / (1024 * 1024)) * 2);
}

/**
 * Flood-safe edit cadence: true when enough time passed since the last edit.
 * @param {{lastEditAt: number, now: number, intervalSeconds: number}} input
 * @returns {boolean}
 */
export function shouldEdit(input) {
  const interval = Math.max(1, Number(input.intervalSeconds) || 3) * 1000;
  if (!input.lastEditAt) return true;
  return input.now - input.lastEditAt >= interval;
}

/**
 * The static "working on it" card shown before the first byte arrives.
 * @param {{title: string, kind: "video"|"audio"|"image"|"document", size: number|null, etaSeconds: number}} input
 * @returns {string}
 */
export function renderQueued(input) {
  return renderCard({
    title: input.title,
    kind: input.kind,
    stage: "preparing",
    done: 0,
    total: 0,
    sizeHint: Number(input.size) || 0,
    startedAt: Date.now(),
    now: Date.now(),
    durationSeconds: 0,
  });
}

/**
 * The card shown when the watchdog decides the job is no longer moving. It always
 * carries a way forward, so nobody is left guessing.
 * @param {{title: string, elapsedSeconds: number, stage?: string, retryable?: boolean}} input
 * @returns {string}
 */
export function renderStalled(input) {
  const lines = [
    "⌛️ <b>This is taking too long</b>",
    `<i>${escapeHtml(shorten(input.title, 70))}</i>`,
    "",
    `No progress for a while after ${eta(input.elapsedSeconds)}. The source may be slow, ` +
      "rate-limited or gone.",
  ];
  lines.push(
    input.retryable === false
      ? "<i>Send the link again to start over.</i>"
      : "<i>Tap <b>Retry</b> to try again — nothing is charged for a retry.</i>",
  );
  return lines.join("\n");
}
