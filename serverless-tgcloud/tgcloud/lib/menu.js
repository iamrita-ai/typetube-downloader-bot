// The bot's command menu, published through the Bot API.
// Public commands are visible to everyone; the owner additionally gets the
// maintenance commands in their own chat (BotCommandScopeChat).

import { api } from "sdk";
import { config } from "./config.js";

export const PUBLIC_COMMANDS = Object.freeze([
  { command: "start", description: "Menu and welcome" },
  { command: "help", description: "How to use the bot" },
  { command: "limits", description: "Size limits of this bot" },
  { command: "queue", description: "Status of the links you queued" },
  { command: "cancel", description: "Stop the queue after the current file" },
  { command: "continue", description: "Resume a stopped queue" },
  { command: "id", description: "Your Telegram id" },
  { command: "about", description: "About this bot" },
]);

export const OWNER_COMMANDS = Object.freeze([
  ...PUBLIC_COMMANDS,
  { command: "diag", description: "Owner: engine and API diagnostics" },
  { command: "fileid", description: "Owner: read a file_id for the banner or GIFs" },
  { command: "audience", description: "Owner: how many users started the bot" },
  { command: "broadcast", description: "Owner: send a message to everyone" },
  { command: "syncmenu", description: "Owner: republish this command list" },
]);

/**
 * Publish the menu. Safe to call as often as you like.
 * @returns {Promise<{public: number, owner: number, menuButton: boolean}>}
 */
export async function syncMenu() {
  await api.setMyCommands({ commands: PUBLIC_COMMANDS });

  const owner = Number(config.ownerId) || 0;
  if (owner > 0) {
    await api.setMyCommands({
      commands: OWNER_COMMANDS,
      scope: { type: "chat", chat_id: owner },
    });
  }

  let menuButton = false;
  try {
    await api.setChatMenuButton({ menu_button: { type: "commands" } });
    menuButton = true;
  } catch {
    // Older clients simply ignore it; the command list still works.
  }

  return { public: PUBLIC_COMMANDS.length, owner: owner > 0 ? OWNER_COMMANDS.length : 0, menuButton };
}
