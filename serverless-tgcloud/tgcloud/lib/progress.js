// The progress card, rendered as text (Serverless has no timers and no
// editMessageMedia, so one text message is edited in place).

import { bar, bytes, duration, eta, escapeHtml, mb, shorten, speed } from "./format.js";

/**
 * @typedef {object} CardState
 * @property {string} title
 * @property {"download"|"upload"} stage
 * @property {number} done bytes moved
 * @property {number} total bytes expected (0 when unknown)
 * @property {number} startedAt epoch ms
 * @property {number} now epoch ms
 * @property {number} [durationSeconds]
 */

/**
 * @param {CardState} state
 * @returns {string} HTML for parse_mode=HTML
 */
export function renderCard(state) {
  const total = Number(state.total) || 0;
  const done = Math.max(0, Number(state.done) || 0);
  const elapsedSeconds = Math.max(0.001, (state.now - state.startedAt) / 1000);
  const bps = done / elapsedSeconds;
  const ratio = total > 0 ? Math.min(1, done / total) : 0;
  const percent = total > 0 ? Math.floor(ratio * 100) : 0;
  const remaining = total > 0 ? Math.max(0, (total - done) / (bps || 1)) : 0;

  const head = state.stage === "download" ? "⬇️ <b>Downloading</b>" : "⬆️ <b>Uploading</b>";
  const lines = [
    head,
    `<i>${escapeHtml(shorten(state.title, 70))}</i>`,
    "",
    total > 0
      ? `${bar(ratio)} <b>${percent}%</b>`
      : `${bar(0.35)} <b>…</b>`,
    total > 0
      ? `📦 ${mb(done)} / ${mb(total)}`
      : `📦 ${mb(done)} received`,
  ];

  if (state.stage === "download") {
    lines.push(`🚀 ${speed(bps)}`);
    lines.push(`⏳ ETA ${total > 0 ? eta(remaining) : "calculating…"}`);
  }
  if (state.durationSeconds) {
    lines.push(`🎞 Length ${duration(state.durationSeconds)}`);
  }
  if (total > 0 && state.stage === "download") {
    lines.push(`<i>${bytes(Math.max(0, total - done))} left</i>`);
  }
  return lines.join("\n");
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
 * @param {{title: string, kind: "video"|"audio", size: number|null, etaSeconds: number}} input
 * @returns {string}
 */
export function renderQueued(input) {
  const lines = [
    input.kind === "video" ? "🎬 <b>Preparing video</b>" : "🎵 <b>Preparing audio</b>",
    `<i>${escapeHtml(shorten(input.title, 70))}</i>`,
    "",
  ];
  if (input.size) {
    lines.push(`📦 ${mb(input.size)}`);
    lines.push(`⏳ about ${eta(input.etaSeconds)}`);
  } else {
    lines.push("📦 checking size…");
  }
  lines.push("<i>You can keep using the bot — this message updates itself.</i>");
  return lines.join("\n");
}
