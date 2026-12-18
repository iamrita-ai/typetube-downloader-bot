// Owner-only surface: numbers, engine outcomes, instant failure alerts.
// Nothing here is ever shown to a normal user.

import { api } from "sdk";
import { config } from "./config.js";

/**
 * @param {number|undefined|null} userId
 * @returns {boolean}
 */
export function isOwner(userId) {
  const owner = Number(config.ownerId);
  return Number.isFinite(owner) && owner > 0 && Number(userId) === owner;
}

/**
 * Instant, fire-and-forget owner alert. Never throws, never blocks a user.
 * @param {string} text HTML
 * @param {number} [chatId] defaults to OWNER_ID
 * @returns {Promise<boolean>}
 */
export async function alertOwner(text, chatId) {
  if (!config.notifyOwner) return false;
  const target = Number(chatId ?? config.ownerId);
  if (!Number.isFinite(target) || target <= 0) return false;
  try {
    await api.sendMessage({ chat_id: target, text, parse_mode: "HTML", disable_web_page_preview: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * One-line outcome record for the owner log.
 * @param {{stage: string, ok: boolean, detail?: string, size?: number|null,
 *          mode?: string, elapsedMs?: number}} event
 * @returns {string}
 */
export function outcomeLine(event) {
  const parts = [event.ok ? "✅" : "❌", event.stage];
  if (event.mode) parts.push(`route=${event.mode}`);
  if (event.size) parts.push(`${(event.size / (1024 * 1024)).toFixed(1)}MB`);
  if (event.elapsedMs) parts.push(`${(event.elapsedMs / 1000).toFixed(1)}s`);
  if (event.detail) parts.push(`— ${event.detail}`);
  return parts.join(" ");
}
