// The watchdog. A Serverless isolate can be killed mid-transfer and there are no
// timers inside it, so "did my download fail?" cannot be answered by the task
// that started it. This task is scheduled a little *after* the delivery begins
// and asks KV instead:
//
//   running + fresh heartbeat  -> re-schedule itself, stay silent
//   running + stale heartbeat  -> the job died: say so, on the same message
//   done / failed              -> nothing to do, the delivery already spoke
//
// The result is simple for the user: a download either ends with a file, an
// explicit error and a Retry button, or a "this is taking too long" card. Never
// silence.

import { api, tasks } from "sdk";
import { config } from "../lib/config.js";
import { infoKeyboard, retryKeyboard } from "../lib/cards.js";
import { escapeHtml, eta, shorten } from "../lib/format.js";
import { finishJob, readJob } from "../lib/jobs.js";
import { patchItem, readQueue } from "../lib/queue.js";
import { alertOwner, outcomeLine } from "../lib/owner.js";
import { renderStalled } from "../lib/progress.js";

export default async function watch(input) {
  const jobId = input?.jobId;
  if (!jobId) return { skipped: "no job id" };

  const job = await readJob(jobId);
  if (!job) return { skipped: "job expired" };

  // The delivery already told the user something final.
  if (job.state === "done" || job.state === "failed" || job.state === "stalled") {
    return { state: job.state };
  }

  const intervalS = Math.max(10, Number(config.watchIntervalS) || 45);
  const patienceS = Number(job.patience) || Number(config.stallSeconds) || 90;
  const idleS = Math.max(0, (Date.now() - Number(job.heartbeatAt ?? job.startedAt)) / 1000);

  if (idleS < patienceS) {
    const checks = Number(input?.checks ?? 0) + 1;
    if (checks < (Number(config.watchMaxChecks) || 12)) {
      await tasks.enqueue("watch", { jobId, checks }, { delay: intervalS }).catch(() => {});
    }
    return { state: "running", idleS: Math.round(idleS), checks };
  }

  // Stale: stop assuming, start telling.
  await finishJob(jobId, "stalled", `no progress for ${Math.round(idleS)}s`);
  const text = renderStalled({
    title: job.title ?? "your file",
    elapsedSeconds: Math.max(1, Math.round((Date.now() - Number(job.startedAt ?? Date.now())) / 1000)),
    stage: job.stage,
    retryable: Boolean(job.selectionId),
  });
  const keyboard = job.selectionId
    ? retryKeyboard(job.selectionId, Number(job.index) || 0)
    : infoKeyboard();

  const surface = job.surface ?? null;
  const chatId = Number(job.chatId);
  let delivered = false;

  if (surface?.messageId && chatId) {
    try {
      if (surface.kind === "text") {
        await api.editMessageText({
          chat_id: chatId,
          message_id: surface.messageId,
          text,
          parse_mode: "HTML",
          disable_web_page_preview: true,
          reply_markup: keyboard,
        });
      } else {
        await api.editMessageCaption({
          chat_id: chatId,
          message_id: surface.messageId,
          caption: text,
          parse_mode: "HTML",
          reply_markup: keyboard,
        });
      }
      delivered = true;
    } catch {
      delivered = false;
    }
  }

  if (!delivered && chatId) {
    await api
      .sendMessage({
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        reply_markup: keyboard,
      })
      .catch(() => {});
  }

  if (job.surface?.messageId && job.surface.kind === "animation") {
    // A stalled GIF keeps looping "downloading" forever — remove the lie.
    await api.deleteMessage({ chat_id: chatId, message_id: job.surface.messageId }).catch(() => {});
  }

  // A queued download that died must not freeze the whole queue.
  if (job.queue && chatId) {
    const queue = await readQueue(chatId).catch(() => null);
    if (queue && Number.isFinite(job.queueIndex)) {
      await patchItem(queue, job.queueIndex, { status: "failed", error: "STALLED" }).catch(() => {});
      await tasks.enqueue("queue_run", { chatId }, { delay: 1 }).catch(() => {});
    }
  }

  await alertOwner(
    "⌛️ <b>Delivery stalled</b>\n" +
      outcomeLine({
        stage: "watch",
        ok: false,
        detail: shorten(`${job.title ?? "media"} — no progress for ${Math.round(idleS)}s`, 200),
        elapsedMs: Date.now() - Number(job.startedAt ?? Date.now()),
      }) +
      `\nlast stage: ${escapeHtml(String(job.stage ?? "?"))}\nidle: ${eta(idleS)}`,
  );

  return { state: "stalled", idleS: Math.round(idleS) };
}
