// A job is the memory of one download. The isolate that started it can be
// recycled at any moment, so the only trustworthy place for "is it alive?" is KV.
//
// tasks/deliver.js writes a heartbeat on every progress tick; tasks/watch.js
// reads it later and can therefore tell the difference between
//   * still working  -> keep quiet, check again
//   * finished       -> the delivery already told the user
//   * stalled        -> say so, with a Retry button

import { kv } from "sdk";

const PREFIX = "job:";
const TTL_S = 1800;

/**
 * @typedef {object} Job
 * @property {string} id
 * @property {"running"|"done"|"failed"|"stalled"} state
 * @property {number} startedAt epoch ms
 * @property {number} heartbeatAt epoch ms
 * @property {number} chatId
 * @property {string} [title]
 * @property {string} [kind]
 * @property {string} [stage]
 * @property {number} [done] bytes
 * @property {number} [total] bytes
 * @property {string} [selectionId] set when the job can be retried
 * @property {number} [index] choice index for the retry button
 * @property {{kind: string, messageId: number}|null} [surface]
 * @property {string} [detail]
 */

/** @returns {string} */
export function newJobId() {
  const part = () => Math.random().toString(36).slice(2, 8);
  return `j${part()}${part()}`.slice(0, 12);
}

/**
 * Record a new job before the first byte moves.
 * @param {Partial<Job> & {chatId: number}} seed
 * @returns {Promise<string>} the job id
 */
export async function startJob(seed) {
  const id = seed.id ?? newJobId();
  /** @type {Job} */
  const job = {
    ...seed,
    id,
    state: "running",
    startedAt: Date.now(),
    heartbeatAt: Date.now(),
  };
  await kv.set(`${PREFIX}${id}`, job, { ttl: TTL_S });
  return id;
}

/**
 * Prove the job is still alive (and record what it is doing).
 * @param {string} id
 * @param {Partial<Job>} [patch]
 * @returns {Promise<Job|null>}
 */
export async function beatJob(id, patch = {}) {
  if (!id) return null;
  const current = await readJob(id);
  if (!current) return null;
  /** @type {Job} */
  const next = { ...current, ...patch, heartbeatAt: Date.now() };
  await kv.set(`${PREFIX}${id}`, next, { ttl: TTL_S });
  return next;
}

/**
 * @param {string} id
 * @returns {Promise<Job|null>}
 */
export async function readJob(id) {
  if (!id) return null;
  const value = await kv.get(`${PREFIX}${id}`);
  return value && typeof value === "object" ? /** @type {Job} */ (value) : null;
}

/**
 * Close a job. `state` is what the watchdog will see from now on.
 * @param {string} id
 * @param {"done"|"failed"|"stalled"} state
 * @param {string} [detail]
 * @returns {Promise<Job|null>}
 */
export async function finishJob(id, state, detail) {
  return beatJob(id, detail ? { state, detail } : { state });
}

/**
 * Plain-language status, used by the 🔄 Status button and the watchdog.
 * @param {Job} job
 * @returns {string}
 */
export function describeJob(job) {
  const elapsed = Math.max(0, Math.round((Date.now() - job.startedAt) / 1000));
  const idle = Math.max(0, Math.round((Date.now() - job.heartbeatAt) / 1000));
  const mb = (bytes) => (Number(bytes) > 0 ? `${(Number(bytes) / (1024 * 1024)).toFixed(1)} MB` : "");
  switch (job.state) {
    case "done":
      return "✅ delivered";
    case "failed":
      return `❌ failed${job.detail ? ` — ${job.detail}` : ""}`;
    case "stalled":
      return "⌛️ stalled";
    default: {
      const stage = job.stage === "upload" ? "uploading" : "downloading";
      const moved = mb(job.done);
      const total = mb(job.total);
      const size = moved && total ? `${moved} / ${total}` : moved ? `${moved} received` : "starting";
      return `⏳ ${stage} · ${size} · ${elapsed}s elapsed` + (idle > 20 ? ` (last update ${idle}s ago)` : "");
    }
  }
}
