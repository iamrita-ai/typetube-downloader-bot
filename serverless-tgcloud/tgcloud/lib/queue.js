// A per-chat queue of links.
//
// Send five links at once (or a .txt full of them) and the bot walks the list one
// file at a time, in this chat, without any of them waiting on a button. State
// lives in KV so `/cancel`, `/continue` and `/queue` work from any update — the
// isolate that started the queue may be long gone.

import { kv } from "sdk";
import { config } from "./config.js";

const PREFIX = "queue:";
const TTL_S = 86400;

/** @typedef {{url: string, status: "pending"|"active"|"done"|"failed"|"skipped",
 *             title?: string, kind?: string, error?: string, startedAt?: number}} QueueItem */
/** @typedef {{id: string, chatId: number, state: "running"|"paused"|"cancelled"|"done",
 *             items: QueueItem[], cardId: number|null, createdAt: number, updatedAt: number,
 *             delivered: number, failed: number}} Queue */

/**
 * Pull every http(s) link out of a message, de-duplicated and capped.
 * @param {string} text
 * @param {number} [max]
 * @returns {string[]}
 */
export function parseLinks(text, max = 25) {
  const found = String(text ?? "").match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  const cleaned = found.map((url) => url.replace(/[),.;!?]+$/, ""));
  const unique = [];
  for (const url of cleaned) {
    if (!unique.includes(url)) unique.push(url);
    if (unique.length >= Math.max(1, max)) break;
  }
  return unique;
}

/**
 * @param {number} chatId
 * @returns {Promise<Queue|null>}
 */
export async function readQueue(chatId) {
  const value = await kv.get(`${PREFIX}${chatId}`);
  return value && typeof value === "object" ? /** @type {Queue} */ (value) : null;
}

/**
 * @param {Queue} queue
 * @returns {Promise<Queue>}
 */
export async function saveQueue(queue) {
  queue.updatedAt = Date.now();
  await kv.set(`${PREFIX}${queue.chatId}`, queue, { ttl: TTL_S });
  return queue;
}

/**
 * Start a fresh queue for this chat (replacing any finished one).
 * @param {number} chatId
 * @param {string[]} urls
 * @param {{cardId?: number|null}} [options]
 * @returns {Promise<Queue>}
 */
export async function createQueue(chatId, urls, options = {}) {
  const max = Math.max(1, Number(config.queueMaxLinks) || 25);
  const items = urls.slice(0, max).map((url) => ({ url, status: "pending" }));
  /** @type {Queue} */
  const queue = {
    id: Math.random().toString(36).slice(2, 10),
    chatId,
    state: "running",
    items,
    cardId: options.cardId ?? null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    delivered: 0,
    failed: 0,
  };
  return saveQueue(queue);
}

/**
 * Index of the item to work on next, or -1.
 * @param {Queue} queue
 * @returns {number}
 */
export function nextIndex(queue) {
  return queue.items.findIndex((item) => item.status === "pending");
}

/**
 * @param {Queue} queue
 * @param {number} index
 * @param {Partial<QueueItem>} patch
 * @returns {Promise<Queue>}
 */
export async function patchItem(queue, index, patch) {
  const item = queue.items[index];
  if (item) Object.assign(item, patch);
  if (patch.status === "done") queue.delivered = queue.items.filter((i) => i.status === "done").length;
  if (patch.status === "failed") queue.failed = queue.items.filter((i) => i.status === "failed").length;
  return saveQueue(queue);
}

/**
 * `/cancel` — stop before the next file. The one in flight cannot be killed
 * (nothing runs once the isolate is recycled), so it is allowed to finish.
 * @param {number} chatId
 * @returns {Promise<Queue|null>}
 */
export async function cancelQueue(chatId) {
  const queue = await readQueue(chatId);
  if (!queue) return null;
  queue.state = "cancelled";
  for (const item of queue.items) if (item.status === "pending") item.status = "skipped";
  return saveQueue(queue);
}

/**
 * ⏸ Pause — keep the pending items, just stop dispatching new ones.
 * @param {number} chatId
 * @returns {Promise<Queue|null>}
 */
export async function pauseQueue(chatId) {
  const queue = await readQueue(chatId);
  if (!queue) return null;
  queue.state = "paused";
  return saveQueue(queue);
}

/**
 * 🗑 Drop — forget the queue entirely.
 * @param {number} chatId
 * @returns {Promise<boolean>}
 */
export async function dropQueue(chatId) {
  await kv.delete(`${PREFIX}${chatId}`).catch(() => {});
  return true;
}

/**
 * `/continue` — put the skipped items back and start walking again.
 * @param {number} chatId
 * @returns {Promise<Queue|null>}
 */
export async function resumeQueue(chatId) {
  const queue = await readQueue(chatId);
  if (!queue) return null;
  for (const item of queue.items) if (item.status === "skipped") item.status = "pending";
  queue.state = "running";
  return saveQueue(queue);
}

/**
 * `/queue` and the queue card: counts plus the current item.
 * @param {Queue} queue
 * @returns {{total: number, done: number, pending: number, failed: number, skipped: number,
 *            active: number, position: number}}
 */
export function queueStats(queue) {
  const count = (status) => queue.items.filter((item) => item.status === status).length;
  const done = count("done");
  const active = count("active");
  const position = Math.min(queue.items.length, done + active + count("failed") + 1);
  return {
    total: queue.items.length,
    done,
    pending: count("pending"),
    failed: count("failed"),
    skipped: count("skipped"),
    active,
    position,
  };
}

/**
 * A queue is only worth a card while it has something left to do.
 * @param {Queue} queue
 * @returns {boolean}
 */
export function isFinished(queue) {
  return !queue.items.some((item) => item.status === "pending" || item.status === "active");
}
