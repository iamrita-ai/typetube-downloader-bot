// Short-lived state between the resolve step, the button tap and the task run.
// The isolate can be recycled at any moment, so nothing lives in module scope.

import { cache, kv } from "sdk";

const SELECTION_PREFIX = "sel:";
const SELECTION_TTL_S = 3600;

/**
 * Random, callback_data-safe id (Telegram caps callback_data at 64 bytes, so the
 * whole payload is `q:<id>:<index>`).
 * @returns {string}
 */
export function newId() {
  const random = () => Math.random().toString(36).slice(2, 8);
  return `${random()}${random()}`.slice(0, 10);
}

/**
 * Remember what a set of buttons refers to.
 * @param {{id: string, chatId: number, userId: number, title: string, duration: number,
 *          platform: string, choices: object[]}} selection
 * @returns {Promise<void>}
 */
export async function saveSelection(selection) {
  await kv.set(`${SELECTION_PREFIX}${selection.id}`, selection, { ttl: SELECTION_TTL_S });
}

/**
 * Read a selection back (kept after the tap so a second tap still works, e.g.
 * "send the audio too").
 * @param {string} id
 * @returns {Promise<any|null>}
 */
export async function loadSelection(id) {
  if (!id) return null;
  const value = await kv.get(`${SELECTION_PREFIX}${id}`);
  return value && typeof value === "object" ? value : null;
}

/**
 * Per-user throttle. `cache.add` is atomic: false means "already requested".
 * @param {number} userId
 * @param {number} cooldownSeconds 0 disables the throttle
 * @returns {Promise<boolean>} true when the request may proceed
 */
export async function allowRequest(userId, cooldownSeconds) {
  if (!cooldownSeconds || cooldownSeconds <= 0) return true;
  try {
    return await cache.add(`cd:${userId}`, 1, { ttl: Math.max(1, Math.round(cooldownSeconds)) });
  } catch {
    // A throttle must never break the bot.
    return true;
  }
}

/**
 * Remaining cooldown seconds, for a friendly "wait a moment" reply.
 * @param {number} userId
 * @returns {Promise<number>}
 */
export async function cooldownLeft(userId) {
  try {
    const value = await cache.get(`cd:${userId}`);
    return value ? 1 : 0;
  } catch {
    return 0;
  }
}
