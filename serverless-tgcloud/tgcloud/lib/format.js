// Pure formatting helpers — no SDK imports, unit-testable anywhere.

const UNITS = ["B", "KB", "MB", "GB", "TB"];

/**
 * 1536 -> "1.5 KB", 4194304 -> "4 MB".
 * @param {number} value bytes
 * @returns {string}
 */
export function bytes(value) {
  let n = Number(value);
  if (!Number.isFinite(n) || n < 0) return "—";
  let unit = 0;
  while (n >= 1024 && unit < UNITS.length - 1) {
    n /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || n >= 100 ? 0 : 1;
  return `${n.toFixed(digits)} ${UNITS[unit]}`;
}

/**
 * 4194304 -> "4.0 MB" (always MB, one decimal — the progress card's unit).
 * @param {number} value bytes
 * @returns {string}
 */
export function mb(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return "—";
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 95 -> "1:35", 3725 -> "1:02:05".
 * @param {number} totalSeconds
 * @returns {string}
 */
export function duration(totalSeconds) {
  const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  const pad = (v) => String(v).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/**
 * 2_500_000 -> "2.4 MB/s".
 * @param {number} bps bytes per second
 * @returns {string}
 */
export function speed(bps) {
  const n = Number(bps);
  if (!Number.isFinite(n) || n <= 0) return "—";
  return `${mb(n)}/s`;
}

/**
 * @param {number} seconds
 * @returns {string} "12s", "3m 04s", "1h 02m"
 */
export function eta(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const s = Math.round(n);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

/**
 * HTML-escape untrusted text (titles, platform names) for parse_mode=HTML.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>]/g, (ch) => ESCAPES[ch]);
}

/**
 * Cut a title to `max` characters on a word boundary.
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
export function shorten(text, max = 60) {
  const value = String(text ?? "").trim();
  if (value.length <= max) return value;
  const cut = value.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${space > max * 0.6 ? cut.slice(0, space) : cut}…`;
}

/**
 * Bar of `cells` blocks for a 0..1 ratio.
 * @param {number} ratio
 * @param {number} [cells]
 * @returns {string}
 */
export function bar(ratio, cells = 10) {
  const clamped = Math.min(1, Math.max(0, Number(ratio) || 0));
  const filled = Math.round(clamped * cells);
  return "▰".repeat(filled) + "▱".repeat(cells - filled);
}
