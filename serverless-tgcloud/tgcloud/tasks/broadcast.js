// Owner broadcast: one task page per run, then the task re-enqueues itself.
// Tasks run at most once and cannot loop, so the cursor travels in `input`.

import { api, tasks } from "sdk";
import { config } from "../lib/config.js";
import { forgetUser, page } from "../lib/audience.js";
import { alertOwner } from "../lib/owner.js";

export default async function broadcast(input) {
  const text = String(input?.text ?? "").trim();
  const cursor = Number(input?.cursor ?? 0);
  const sent = Number(input?.sent ?? 0);
  const failed = Number(input?.failed ?? 0);

  if (!text) {
    await alertOwner("❌ <b>broadcast</b>: empty text, nothing sent.");
    return;
  }

  const batch = await page(cursor, Number(config.broadcastChunk) || 20);
  if (batch.ids.length === 0) {
    await finish(sent, failed, batch.total);
    return;
  }

  let delivered = sent;
  let failedCount = failed;
  let blocked = 0;

  for (const id of batch.ids) {
    try {
      await api.sendMessage({
        chat_id: id,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      });
      delivered += 1;
    } catch (error) {
      const code = Number(error?.code ?? error?.status ?? 0);
      if (code === 403) {
        await forgetUser(id).catch(() => {});
        blocked += 1;
      } else if (code === 429) {
        // Let Telegram tell us when to continue; the cursor does not advance
        // past this slice, so nobody is skipped.
        const wait = Number(error?.parameters?.retry_after) || 5;
        await tasks.enqueue(
          "broadcast",
          { ...input, cursor, sent: delivered, failed: failedCount },
          { delay: Math.round(wait) },
        );
        return;
      } else {
        failedCount += 1;
      }
    }
  }

  if (!batch.done) {
    await tasks.enqueue("broadcast", { ...input, cursor: batch.next, sent: delivered, failed: failedCount });
    return;
  }

  await finish(delivered, failedCount, batch.total, blocked);
}

/**
 * @param {number} sent
 * @param {number} failed
 * @param {number} total
 * @param {number} [blocked]
 * @returns {Promise<void>}
 */
async function finish(sent, failed, total, blocked = 0) {
  await alertOwner(
    [
      "📣 <b>Broadcast finished</b>",
      `audience: ${total}`,
      `delivered: ${sent}`,
      failed ? `failed: ${failed}` : "",
      blocked ? `removed (blocked the bot): ${blocked}` : "",
      `owner: ${config.ownerId || "unset"}`,
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

export const _internals = { page };
