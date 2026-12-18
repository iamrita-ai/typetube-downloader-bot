// A tiny audience list, kept in KV (no schema, no migrations).
// One JSON array of numeric ids; KV values cap at 64 KB, so the list is capped
// well below that and stops growing instead of failing writes.

import { kv } from "sdk";

const KEY = "audience";
const MAX_USERS = 4000;

/**
 * @returns {Promise<number[]>}
 */
export async function loadAudience() {
  const value = await kv.get(KEY);
  if (!Array.isArray(value)) return [];
  return value.filter((id) => Number.isFinite(Number(id))).map(Number);
}

/**
 * Remember someone who started the bot. Idempotent and cheap.
 * @param {number} userId
 * @returns {Promise<boolean>} true when the list changed
 */
export async function rememberUser(userId) {
  const id = Number(userId);
  if (!Number.isFinite(id) || id <= 0) return false;
  const users = await loadAudience();
  if (users.includes(id)) return false;
  if (users.length >= MAX_USERS) return false;
  users.push(id);
  await kv.set(KEY, users);
  return true;
}

/**
 * Drop a user who blocked the bot (403) so broadcasts stay clean.
 * @param {number} userId
 * @returns {Promise<void>}
 */
export async function forgetUser(userId) {
  const id = Number(userId);
  const users = await loadAudience();
  if (!users.includes(id)) return;
  await kv.set(KEY, users.filter((value) => value !== id));
}

/**
 * Next slice for a broadcast.
 * @param {number} cursor
 * @param {number} chunk
 * @returns {Promise<{ids: number[], next: number, total: number, done: boolean}>}
 */
export async function page(cursor, chunk = 20) {
  const users = await loadAudience();
  const start = Math.max(0, Number(cursor) || 0);
  const size = Math.max(1, Number(chunk) || 20);
  const ids = users.slice(start, start + size);
  const next = start + ids.length;
  return { ids, next, total: users.length, done: next >= users.length };
}
