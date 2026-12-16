// Handles every incoming message.
//  * forward the raw Update to the Python worker (downloads, menus, ETA cards)
//  * answer the cheap static commands locally so the bot feels instant

import { FORWARD_UPDATES } from "../lib/config.js";
import { forwardUpdate } from "../lib/forward.js";

const HELP = [
  "<b>TypeTube Downloader</b>",
  "",
  "Send a media link and the worker will fetch it with a live ETA card.",
  "",
  "/start — welcome",
  "/help — this message",
  "/id — your Telegram id",
].join("\n");

export default async function handler(message, ctx) {
  const text = (message.text || "").trim();

  // Static commands: answered by Telegram, no worker round trip.
  if (text === "/help") {
    await ctx.api.sendMessage({ chat_id: message.chat.id, text: HELP, parse_mode: "HTML" });
    return { handled: "help" };
  }

  if (text === "/id") {
    await ctx.api.sendMessage({
      chat_id: message.chat.id,
      text: `Your id: <code>${message.from.id}</code>`,
      parse_mode: "HTML",
    });
    return { handled: "id" };
  }

  // Everything else belongs to the worker (deep links, links, menus).
  if (FORWARD_UPDATES) {
    const result = await forwardUpdate(ctx.update);
    if (result.ok) return { forwarded: true, status: result.status };

    await ctx.api.sendMessage({
      chat_id: message.chat.id,
      text: "😕 The download worker is not reachable right now. Please try again in a minute.",
    });
    return { forwarded: false, error: result.error };
  }

  await ctx.api.sendMessage({
    chat_id: message.chat.id,
    text: "Send a link and I'll forward it to the download worker.",
  });
  return { handled: "fallback" };
}
