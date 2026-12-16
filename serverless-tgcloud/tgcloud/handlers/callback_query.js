// Inline buttons created by the worker are answered by the worker too.

import { FORWARD_UPDATES } from "../lib/config.js";
import { forwardUpdate } from "../lib/forward.js";

export default async function handler(callbackQuery, ctx) {
  if (FORWARD_UPDATES) {
    return forwardUpdate(ctx.update);
  }

  await ctx.api.answerCallbackQuery({
    callback_query_id: callbackQuery.id,
    text: "This button is handled by the download worker.",
    show_alert: false,
  });
  return { handled: "noop" };
}
