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
import messageHandler, { keyboardFor } from "../tgcloud/handlers/message.js";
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
    ["🎬 360p", "🎵 128 kbps"],
  );
  assert.ok(buttons[0].callback_data.length <= 64, "callback_data must fit Telegram's 64-byte cap");
  assert.ok(stub.world.store.size >= 1, "the selection must be remembered for the tap");
});

test("keyboardFor() lays buttons out two per row", () => {
  const rows = keyboardFor("sel1", [
    { index: 0, label: "a" },
    { index: 1, label: "b" },
    { index: 2, label: "c" },
  ]);
  assert.deepEqual(rows.map((row) => row.length), [2, 1]);
  assert.equal(rows[0][0].callback_data, "q:sel1:0");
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
  assert.ok(throttled.some((text) => /give me a few seconds/.test(text)));
});

test("static commands never call the network", async () => {
  setup();
  for (const text of ["/start", "/help", "/limits", "/id"]) {
    await messageHandler({ chat: { id: 42 }, from: { id: 7 }, text }, {});
  }
  assert.equal(stub.world.http.length, 0, "commands must not hit the API");
  assert.equal(calls("sendMessage").length, 4);
  assert.match(calls("sendMessage")[2].params.text, /28 MB/, "/limits states the ceiling");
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
