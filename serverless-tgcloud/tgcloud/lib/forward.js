// Fire an Update at the Python worker and return fast.
// The worker validates the secret header before touching the payload.

import { FORWARD_TIMEOUT_MS, WEBHOOK_SECRET, WORKER_URL } from "./config.js";

/**
 * @param {object} update raw Telegram Update
 * @returns {Promise<{ok: boolean, status?: number, error?: string}>}
 */
export async function forwardUpdate(update) {
  if (!WORKER_URL || !WORKER_URL.startsWith("http")) {
    return { ok: false, error: "WORKER_URL is not configured" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FORWARD_TIMEOUT_MS);

  try {
    const response = await fetch(WORKER_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": WEBHOOK_SECRET,
      },
      body: JSON.stringify(update),
      signal: controller.signal,
    });
    return { ok: response.ok, status: response.status };
  } catch (error) {
    return { ok: false, error: String(error) };
  } finally {
    clearTimeout(timer);
  }
}
