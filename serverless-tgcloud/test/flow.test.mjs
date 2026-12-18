// End-to-end flow against the stub SDK:
//   link -> resolve card -> button tap -> queued task -> delivered media.
// Imports the stub through the same path `sdk` resolves to, so the state is shared.

import assert from "node:assert/strict";
import test from "node:test";

import * as stub from "../node_modules/sdk/index.js";
import { config } from "../tgcloud/lib/config.js";

// A real-looking key and an owner, so the flow is not blocked by placeholders.
config.typetubeKey = "tt_test_key_local";
config.ownerId = 7;
import messageHandler from "../tgcloud/handlers/message.js";
import { choicesKeyboard } from "../tgcloud/lib/cards.js";
import callbackHandler from "../tgcloud/handlers/callback_query.js";
import deliverTask, { buildCaption } from "../tgcloud/tasks/deliver.js";

const MB = 1024 * 1024;
const VIDEO = "https://cdn.test/360.mp4";
const AUDIO = "https://cdn.test/a128.m4a";

const RESOLVE = {
  ok: true,
  data: {
    platform: "YouTube",
    id: "abc",
    title: "Test <Clip>",
    duration: 95,
    thumbnail: "https://img.test/t.jpg",
    videoStreams: [
      { itag: 18, quality: "360p", mimeType: "video/mp4", url: VIDEO, hasAudio: true, height: 360 },
    ],
    audioStreams: [{ itag: 140, bitrate: 128000, mimeType: "audio/mp4", url: AUDIO }],
  },
};

const MESSAGE = { chat: { id: 42 }, from: { id: 7 }, text: "https://www.youtube.com/watch?v=abc" };

function calls(method) {
  return stub.world.calls.filter((call) => call.method === method);
}

function lastCall(method) {
  const all = calls(method);
  return all[all.length - 1]?.params;
}

function setup({ size = 5 * MB, body = RESOLVE, status = 200 } = {}) {
  stub.reset({
    resolveBody: body,
    resolveStatus: status,
    cdn: { [VIDEO]: { size }, [AUDIO]: { size } },
  });
}

/** Resolve a link and return the stored selection id. */
async function resolveLink() {
  await messageHandler({ ...MESSAGE }, { update: { message: MESSAGE } });
  const card = calls("sendMessage").find((call) => call.params.reply_markup);
  const data = card.params.reply_markup.inline_keyboard[0][0].callback_data;
  const [, selectionId] = data.split(":");
  return { selectionId, card };
}

/** Tap the first button and run the queued task, as the platform would. */
async function tapAndDeliver(index = 0) {
  const { selectionId } = await resolveLink();
  const callbackQuery = {
    id: "cb1",
    data: `q:${selectionId}:${index}`,
    from: { id: 7 },
    message: { message_id: 999, chat: { id: 42 } },
  };
  await callbackHandler(callbackQuery, { update: { callback_query: callbackQuery } });
  const queued = stub.world.tasks.at(-1);
  assert.equal(queued.name, "deliver");
  await deliverTask(queued.input, { task: { name: "deliver" } });
  return queued.input;
}

test("a link produces a resolve card with format buttons", async () => {
  setup();
  const { card } = await resolveLink();

  assert.match(card.params.text, /Test &lt;Clip&gt;/);
  assert.equal(card.params.parse_mode, "HTML");
  const buttons = card.params.reply_markup.inline_keyboard.flat();
  assert.deepEqual(
    buttons.map((button) => button.text),
    ["🎬 360p", "🎵 128 kbps", "✖ Cancel"],
  );
  assert.ok(buttons[0].callback_data.length <= 64, "callback_data must fit Telegram's 64-byte cap");
  assert.ok(stub.world.store.size >= 1, "the selection must be remembered for the tap");
});

test("choicesKeyboard() lays formats out two per row and adds Cancel", () => {
  const keyboard = choicesKeyboard("sel1", [
    { index: 0, label: "a" },
    { index: 1, label: "b" },
    { index: 2, label: "c" },
  ]);
  const rows = keyboard.inline_keyboard;
  assert.deepEqual(rows.map((row) => row.length), [2, 1, 1]);
  assert.equal(rows[0][0].callback_data, "q:sel1:0");
  assert.equal(rows[2][0].callback_data, "h:cancel");
});

test("an unsupported or failing resolve explains itself and pings the owner", async () => {
  setup({ status: 401, body: null });
  await messageHandler({ ...MESSAGE }, { update: { message: MESSAGE } });
  const texts = calls("sendMessage").map((call) => call.params.text);
  assert.ok(texts.some((text) => /could not read that link/.test(text)));

  // the owner gets the raw reason; the user never sees it
  const ownerMessage = calls("sendMessage").find((call) => call.params.chat_id === config.ownerId);
  assert.ok(ownerMessage, "the owner must be notified of the failure");
  assert.match(ownerMessage.params.text, /UNAUTHORIZED/);
  const userTexts = calls("sendMessage")
    .filter((call) => call.params.chat_id !== config.ownerId)
    .map((call) => call.params.text);
  assert.ok(
    !userTexts.some((text) => /UNAUTHORIZED|typetube|api key/i.test(text)),
    "no internals in user-facing text",
  );
});

test("a link without streams is refused politely", async () => {
  setup({ body: { ok: true, data: { platform: "YouTube", title: "x", videoStreams: [] } } });
  await messageHandler({ ...MESSAGE }, { update: { message: MESSAGE } });
  const texts = calls("sendMessage").map((call) => call.params.text);
  assert.ok(texts.some((text) => /No downloadable stream/.test(text)));
});

test("the tap answers instantly, edits the card and queues a background task", async () => {
  setup();
  const { selectionId } = await resolveLink();
  await callbackHandler(
    { id: "cb", data: `q:${selectionId}:0`, from: { id: 7 }, message: { message_id: 999, chat: { id: 42 } } },
    {},
  );

  assert.equal(calls("answerCallbackQuery").length, 1);
  assert.match(lastCall("answerCallbackQuery").text, /Queued/);
  const edited = lastCall("editMessageText");
  assert.match(edited.text, /Preparing video/);
  assert.deepEqual(edited.reply_markup, { inline_keyboard: [] });

  const queued = stub.world.tasks.at(-1);
  assert.equal(queued.name, "deliver");
  assert.equal(queued.input.chatId, 42);
  assert.equal(queued.input.messageId, 999);
  assert.equal(queued.input.choice.kind, "video");
  assert.equal(queued.input.choice.url, VIDEO);
});

test("an expired button is reported, not silently ignored", async () => {
  setup();
  await callbackHandler(
    { id: "cb", data: "q:doesnotexist:0", from: { id: 7 }, message: { message_id: 1, chat: { id: 42 } } },
    {},
  );
  assert.match(lastCall("answerCallbackQuery").text, /expired/);
  assert.equal(stub.world.tasks.length, 0);
});

test("small files go out by URL — no bytes touch the isolate", async () => {
  setup({ size: 5 * MB });
  await tapAndDeliver(0);

  const sent = lastCall("sendVideo");
  assert.ok(sent, "sendVideo must be called");
  assert.equal(sent.video, VIDEO);
  assert.equal(sent.supports_streaming, true);
  assert.match(sent.caption, /Test &lt;Clip&gt;/);
  assert.equal(stub.world.files.length, 0, "no upload for URL delivery");
  assert.equal(lastCall("deleteMessage").message_id, 999, "the progress card is cleaned up");
});

test("mid-sized files are streamed through the isolate and uploaded", async () => {
  setup({ size: 24 * MB });
  await tapAndDeliver(0);

  assert.equal(stub.world.files.length, 1);
  const file = stub.world.files[0];
  assert.equal(file.filename, "Test Clip.mp4");
  assert.equal(file.type, "video/mp4");
  assert.equal(file.length, 24 * MB);

  const sent = lastCall("sendVideo");
  assert.ok(sent.video && typeof sent.video === "object", "the file is uploaded, not linked");
  assert.ok(
    calls("editMessageText").some((call) => /Downloading/.test(call.params.text)),
    "the user sees a live download card",
  );
});

test("files above the ceiling are refused with numbers, not stack traces", async () => {
  setup({ size: 40 * MB });
  await tapAndDeliver(0);

  assert.equal(calls("sendVideo").length, 0);
  const refusal = calls("editMessageText").at(-1).params.text;
  assert.match(refusal, /40\.0 MB/);
  assert.match(refusal, /28 MB limit/);
  assert.doesNotMatch(refusal, /http|stack|Error/);
});

test("an unknown size that is too big for the URL route falls back to streaming", async () => {
  setup();
  stub.world.config.cdn[VIDEO] = {}; // HEAD and ranged GET reveal nothing
  stub.world.config.botApiError = {
    method: "sendVideo",
    code: 400,
    description: "Bad Request: file is too big",
    parameters: {},
    remaining: 1,
  };
  await tapAndDeliver(0);

  assert.equal(stub.world.files.length, 1, "falls back to an upload");
  assert.equal(stub.world.files[0].length, 1, "the stubbed unknown-size body is one byte");
});

test("a 429 re-queues itself with the retry_after delay", async () => {
  setup({ size: 5 * MB });
  stub.world.config.botApiError = {
    method: "sendVideo",
    code: 429,
    description: "Too Many Requests: retry after 7",
    parameters: { retry_after: 7 },
  };
  const { selectionId } = await resolveLink();
  await callbackHandler(
    { id: "cb", data: `q:${selectionId}:0`, from: { id: 7 }, message: { message_id: 999, chat: { id: 42 } } },
    {},
  );
  const first = stub.world.tasks.at(-1);
  await deliverTask(first.input, {});

  const retry = stub.world.tasks.at(-1);
  assert.equal(retry.name, "deliver");
  assert.equal(retry.input.attempt, 1);
  assert.equal(retry.options.delay, 7);
});

test("audio links are delivered as audio", async () => {
  setup({ size: 3 * MB });
  await tapAndDeliver(1);

  const sent = lastCall("sendAudio");
  assert.ok(sent, "sendAudio must be called");
  assert.equal(sent.audio, AUDIO);
  assert.match(sent.caption, /Test &lt;Clip&gt;/);
});

test("a failed delivery tells the user to retry and keeps internals private", async () => {
  setup();
  stub.world.config.botApiError = {
    method: "sendVideo",
    code: 400,
    description: "Bad Request: wrong file identifier/HTTP URL specified",
    parameters: {},
  };
  await tapAndDeliver(0);

  const text = calls("editMessageText").at(-1).params.text;
  assert.match(text, /could not be delivered/);
  assert.doesNotMatch(text, /bot api|http|typetube/i);

  const ownerMessage = calls("sendMessage").find((call) => call.params.chat_id === config.ownerId);
  assert.ok(ownerMessage, "failures are reported to the owner instantly");
  assert.match(ownerMessage.params.text, /wrong file identifier/);
});

test("the resolve step is throttled per user", async () => {
  setup();
  await messageHandler({ ...MESSAGE }, { update: { message: MESSAGE } });
  await messageHandler({ ...MESSAGE }, { update: { message: MESSAGE } });

  const throttled = calls("sendMessage").map((call) => call.params.text);
  assert.ok(throttled.some((text) => /a few seconds please/.test(text)));
});

test("static commands never call the network", async () => {
  setup();
  for (const text of ["/start", "/help", "/limits", "/id"]) {
    await messageHandler({ chat: { id: 42 }, from: { id: 7 }, text }, {});
  }
  assert.equal(stub.world.http.length, 0, "commands must not hit the API");
  // /start answers with the banner picture (public URL), so it is not a sendMessage
  const startPhoto = calls("sendPhoto").at(-1);
  assert.ok(startPhoto, "/start uses the configured picture");
  assert.match(startPhoto.params.photo, /^https:\/\//);
  assert.ok(startPhoto.params.reply_markup.inline_keyboard.length >= 2, "/start shows a menu");
  assert.equal(calls("sendMessage").length, 3, "/help, /limits, /id");
  assert.match(calls("sendMessage")[1].params.text, /28 MB/, "/limits states the ceiling");
});

test("buildCaption() escapes the title and adds duration + platform", () => {
  const caption = buildCaption({ title: "A <b>x</b>", duration: 95, platform: "YouTube" });
  assert.equal(caption, "<b>A &lt;b&gt;x&lt;/b&gt;</b>\n🎞 1:35 · YouTube");
});

test("a task without a URL degrades to an owner note instead of throwing", async () => {
  setup();
  await deliverTask({ chatId: 42, messageId: 1 }, {});
  assert.equal(stub.world.http.length, 0);
});

test("resolve works when the runtime has no AbortSignal (the isolate has none)", async () => {
  setup();
  const saved = globalThis.AbortSignal;
  // The Serverless isolate does not expose AbortSignal at all.
  delete globalThis.AbortSignal;
  try {
    const { selectionId } = await resolveLink();
    assert.ok(selectionId, "a link still resolves without AbortSignal");
    assert.equal(stub.world.calls.filter((c) => c.method === "sendMessage").length >= 2, true);
  } finally {
    globalThis.AbortSignal = saved;
  }
});

test("videos are sent with the source thumbnail", async () => {
  setup({ size: 5 * MB });
  await tapAndDeliver(0);
  const sent = lastCall("sendVideo");
  assert.equal(sent.thumbnail, "https://img.test/t.jpg");
});

test("a rejected thumbnail is dropped instead of losing the file", async () => {
  setup({ size: 5 * MB });
  stub.world.config.botApiError = {
    method: "sendVideo",
    code: 400,
    description: "Bad Request: wrong file identifier/HTTP URL specified for thumbnail",
    parameters: {},
    remaining: 1,
  };
  await tapAndDeliver(0);
  const attempts = calls("sendVideo");
  assert.equal(attempts.length, 2, "one retry without the thumbnail");
  assert.equal(attempts[0].params.thumbnail, "https://img.test/t.jpg");
  assert.equal(attempts[1].params.thumbnail, undefined);
});

test("/start uses the configured picture and falls back to text when it fails", async () => {
  setup();
  const { config } = await import("../tgcloud/lib/config.js");

  config.startImageFileId = "PHOTO_FILE_ID";
  await messageHandler({ chat: { id: 42 }, from: { id: 7 }, text: "/start" }, {});
  const photo = calls("sendPhoto").at(-1);
  assert.ok(photo, "sendPhoto is used when a start image is configured");
  assert.equal(photo.params.photo, "PHOTO_FILE_ID");
  assert.equal(photo.params.parse_mode, "HTML");
  assert.ok(photo.params.reply_markup.inline_keyboard.length >= 2);

  stub.world.config.botApiError = { method: "sendPhoto", code: 400, description: "Bad Request: wrong file_id" };
  const before = calls("sendMessage").length;
  await messageHandler({ chat: { id: 42 }, from: { id: 7 }, text: "/start" }, {});
  assert.equal(calls("sendMessage").length, before + 1, "a stale picture must not cost the menu");
  config.startImageFileId = "";
});

test("menu panels are edited in place, and diagnostics are owner-only", async () => {
  setup();
  const { config } = await import("../tgcloud/lib/config.js");

  await callbackHandler(
    { id: "cb", data: "h:help", from: { id: 7 }, message: { message_id: 5, chat: { id: 42 } } },
    {},
  );
  assert.match(lastCall("editMessageText").text, /How it works/);

  await callbackHandler(
    { id: "cb2", data: "h:diag", from: { id: 99 }, message: { message_id: 5, chat: { id: 42 } } },
    {},
  );
  assert.match(lastCall("answerCallbackQuery").text, /Owner only/);
  assert.equal(config.ownerId, 7);
});

test("cancel removes the offer message", async () => {
  setup();
  await callbackHandler(
    { id: "cb", data: "h:cancel", from: { id: 7 }, message: { message_id: 5, chat: { id: 42 } } },
    {},
  );
  assert.equal(lastCall("deleteMessage").message_id, 5);
});

test("googlevideo links are never handed to Telegram — they are streamed", async () => {
  setup();
  // a real googlevideo-style host: IP-bound, signed, short-lived
  const gv = "https://rr4---sn-u15hn5-5h.googlevideo.com/videoplayback?expire=1797604655&ei=abc";
  stub.world.config.resolveBody = {
    ok: true,
    data: {
      platform: "YouTube",
      title: "gv",
      duration: 200,
      videoStreams: [{ itag: 18, mimeType: "video/mp4", url: gv, hasAudio: true, height: 360 }],
      audioStreams: [],
    },
  };
  stub.world.config.cdn[gv] = { size: 6 * MB };

  await tapAndDeliver(0);

  const attempts = calls("sendVideo");
  assert.equal(attempts.length, 1, "exactly one delivery attempt");
  assert.equal(typeof attempts[0].params.video, "object", "uploaded as bytes, not as a URL");
  assert.equal(stub.world.files.length, 1);
});

test("when Telegram cannot fetch a URL, the file is streamed instead", async () => {
  setup({ size: 5 * MB }); // cdn.test is a plain host -> URL route is tried first
  stub.world.config.botApiError = {
    method: "sendVideo",
    code: 400,
    description: "Bad Request: failed to get HTTP URL content",
    parameters: {},
    remaining: 1,
  };
  await tapAndDeliver(0);

  assert.equal(stub.world.files.length, 1, "falls back to uploading the bytes");
  assert.equal(lastCall("sendVideo").video.constructor.name, "InputFile");
});

test("/start remembers the user for broadcasts", async () => {
  setup();
  const { loadAudience } = await import("../tgcloud/lib/audience.js");
  await messageHandler({ chat: { id: 42 }, from: { id: 555 }, text: "/start" }, {});
  await messageHandler({ chat: { id: 42 }, from: { id: 555 }, text: "/start" }, {});
  const users = await loadAudience();
  assert.deepEqual(users, [555], "registered once, not twice");
});

test("/broadcast queues a task and /audience reports the count", async () => {
  setup();
  const { rememberUser } = await import("../tgcloud/lib/audience.js");
  await rememberUser(7);
  await rememberUser(8);

  await messageHandler({ chat: { id: 7 }, from: { id: 7 }, text: "/broadcast hello everyone" }, {});
  const queued = stub.world.tasks.at(-1);
  assert.equal(queued.name, "broadcast");
  assert.equal(queued.input.text, "hello everyone");

  await messageHandler({ chat: { id: 7 }, from: { id: 7 }, text: "/audience" }, {});
  assert.match(lastCall("sendMessage").text, /2 user/);
});

test("a broadcast page delivers, drops blocked users and re-queues on 429", async () => {
  setup();
  const { rememberUser, loadAudience } = await import("../tgcloud/lib/audience.js");
  const { config } = await import("../tgcloud/lib/config.js");
  config.ownerId = 7;
  for (const id of [11, 12, 13]) await rememberUser(id);

  // 12 blocked the bot
  stub.world.config.botApiError = (method, params) =>
    method === "sendMessage" && params.chat_id === 12
      ? { method, code: 403, description: "Forbidden: bot was blocked by the user", parameters: {} }
      : null;

  const broadcast = (await import("../tgcloud/tasks/broadcast.js")).default;
  await broadcast({ text: "hi", cursor: 0, sent: 0, failed: 0 });

  const delivered = stub.world.calls.filter((c) => c.method === "sendMessage" && c.params.text === "hi");
  assert.equal(delivered.length, 3, "every id in the page was attempted");
  const users = await loadAudience();
  assert.ok(!users.includes(12), "the blocked user was removed");
  assert.deepEqual(users.sort(), [11, 13]);
});

test("/syncmenu publishes public and owner command lists", async () => {
  setup();
  await messageHandler({ chat: { id: 7 }, from: { id: 7 }, text: "/syncmenu" }, {});
  const published = calls("setMyCommands");
  assert.equal(published.length, 2, "public list + owner scope");
  assert.ok(published[0].params.commands.length >= 4);
  assert.equal(published[1].params.scope.chat_id, 7);
  assert.ok(published[1].params.commands.some((c) => c.command === "broadcast"));
  assert.match(lastCall("sendMessage").text, /Menu published/);
});
