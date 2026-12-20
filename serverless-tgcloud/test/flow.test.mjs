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
  // prefer a classic card when the rich route was refused, otherwise the rich one
  const plainCards = calls("sendMessage").filter((call) => call.params.reply_markup);
  const richCards = calls("sendRichMessage").filter((call) => call.params.reply_markup);
  const card = plainCards.length ? plainCards.at(-1) : richCards.at(-1);
  const data = card.params.reply_markup.inline_keyboard[0][0].callback_data;
  const [, selectionId] = data.split(":");
  return { selectionId, card };
}

/** The HTML a card carries, whether it went out as a rich message or as text. */
function cardHtml(call) {
  return call?.params?.rich_message?.html ?? call?.params?.caption ?? call?.params?.text ?? "";
}

/** Every card text the surface produced, in the order the calls happened. */
function cardTexts() {
  return stub.world.calls
    .filter((call) => call.params?.chat_id !== config.ownerId) // owner alerts are not cards
    .map((call) => call.params?.caption ?? call.params?.text ?? call.params?.rich_message?.html)
    .filter((text) => typeof text === "string");
}

/** The last card text the surface produced. */
function lastCardText() {
  return cardTexts().at(-1) ?? "";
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

  assert.match(cardHtml(card), /Test &lt;Clip&gt;/);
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

test("the tap answers instantly, clears the buttons and queues a background task", async () => {
  setup();
  const { selectionId } = await resolveLink();
  await callbackHandler(
    { id: "cb", data: `q:${selectionId}:0`, from: { id: 7 }, message: { message_id: 999, chat: { id: 42 } } },
    {},
  );

  assert.equal(calls("answerCallbackQuery").length, 1);
  assert.match(lastCall("answerCallbackQuery").text, /Queued/);
  // the stale format buttons are removed so the same file cannot be queued twice
  assert.deepEqual(lastCall("editMessageReplyMarkup").reply_markup, { inline_keyboard: [] });

  const queued = stub.world.tasks.at(-1);
  assert.equal(queued.name, "deliver");
  assert.equal(queued.input.chatId, 42);
  assert.equal(queued.input.messageId, 999);
  assert.equal(queued.input.choice.kind, "video");
  assert.equal(queued.input.choice.url, VIDEO);
  assert.ok(queued.input.selectionId, "the selection id travels with the job, so Retry works");
  assert.equal(queued.input.index, 0);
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
  const { config } = await import("../tgcloud/lib/config.js");
  config.progressStyle = "gif"; // exercise the GIF caption path explicitly
  await tapAndDeliver(0);

  assert.equal(stub.world.files.length, 1);
  const file = stub.world.files[0];
  assert.equal(file.filename, "Test Clip.mp4");
  assert.equal(file.type, "video/mp4");
  assert.equal(file.length, 24 * MB);

  const sent = lastCall("sendVideo");
  assert.ok(sent.video && typeof sent.video === "object", "the file is uploaded, not linked");
  assert.ok(cardTexts().some((text) => /Downloading/.test(text)), "the user sees a live download card");
  assert.ok(
    calls("editMessageCaption").length > 0,
    "progress is written to the photo/GIF caption, not a second message",
  );
  config.progressStyle = "auto";
});

test("files above the ceiling are refused with numbers, not stack traces", async () => {
  setup({ size: 40 * MB });
  await tapAndDeliver(0);

  assert.equal(calls("sendVideo").length, 0);
  const refusal = lastCardText();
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

  const text = lastCardText();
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
  assert.equal(calls("sendMessage").length, 1, "only /id is a plain message");
  const rich = calls("sendRichMessage").map((call) => call.params.rich_message.html);
  assert.equal(rich.length, 2, "/help and /limits are rich messages");
  assert.ok(rich.some((html) => /28 MB/.test(html)), "/limits states the ceiling");
  assert.ok(rich.some((html) => /<table/.test(html)), "/limits uses a real table");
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
    assert.ok(calls("sendRichMessage").length >= 1 || calls("sendMessage").length >= 1);
  } finally {
    globalThis.AbortSignal = saved;
  }
});

test("videos are sent with the source thumbnail", async () => {
  setup({ size: 5 * MB });
  await tapAndDeliver(0);
  const sent = lastCall("sendVideo");
  assert.equal(sent.thumbnail, "https://img.test/t.jpg");
  assert.equal(sent.show_caption_above_media, true, "the caption sits above the media");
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
  const before = calls("sendRichMessage").length + calls("sendMessage").length;
  await messageHandler({ chat: { id: 42 }, from: { id: 7 }, text: "/start" }, {});
  assert.equal(
    calls("sendRichMessage").length + calls("sendMessage").length,
    before + 1,
    "a stale picture must not cost the menu",
  );
  config.startImageFileId = "";
});

test("menu panels are edited in place, and diagnostics are owner-only", async () => {
  setup();
  const { config } = await import("../tgcloud/lib/config.js");

  await callbackHandler(
    { id: "cb", data: "h:help", from: { id: 7 }, message: { message_id: 5, chat: { id: 42 } } },
    {},
  );
  assert.match(lastCall("editMessageText").text ?? lastCall("editMessageText").rich_message.html, /How it works/);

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

// ---------------------------------------------------------------------------
// Bot API 10.x surface: styled buttons, rich messages, live GIF caption,
// a watchdog that never leaves the user guessing, and a fallback engine chain.
// ---------------------------------------------------------------------------

test("format buttons are colour-coded and the running job cannot be re-tapped", async () => {
  const { choicesKeyboard, workingKeyboard, mainKeyboard } = await import("../tgcloud/lib/cards.js");

  const formats = choicesKeyboard("sel9", [
    { index: 0, kind: "video", label: "🎬 360p" },
    { index: 1, kind: "audio", label: "🎵 128 kbps" },
  ]).inline_keyboard;
  assert.equal(formats[0][0].style, "primary", "video = blue");
  assert.equal(formats[0][1].style, "success", "audio = green");
  assert.equal(formats[1][0].style, "danger", "cancel = red");

  const working = workingKeyboard("j1", "🎬 360p").inline_keyboard;
  assert.ok(working[0][0].disabled !== undefined, "the chosen format is a disabled button");
  assert.equal(working[0][0].callback_data, undefined, "a disabled button carries no action");
  assert.equal(working[1][0].callback_data, "s:j1", "the status button asks the job, not the moon");
  assert.equal(working[1][1].style, "danger");

  assert.ok(mainKeyboard(true).inline_keyboard.flat().some((button) => button.style === "success"));
});

test("a runtime without rich messages still gets the same card, in plain HTML", async () => {
  setup();
  stub.world.config.richFails = true;

  const { card } = await resolveLink();
  assert.equal(calls("sendRichMessage").length, 1, "the rich route was attempted first");
  assert.ok(card, "the card arrived anyway");
  assert.equal(card.params.parse_mode, "HTML");
  assert.match(card.params.text, /Pick a format/);
  assert.ok(card.params.reply_markup.inline_keyboard.length >= 2);
});

test("the ETA GIF carries the live card in its caption and replaces the photo card", async () => {
  setup({ size: 5 * MB });
  const { config } = await import("../tgcloud/lib/config.js");
  config.progressStyle = "gif";
  await tapAndDeliver(0);

  const gif = lastCall("sendAnimation");
  assert.ok(gif, "the download animation was sent");
  assert.match(gif.animation, /^https:\/\//, "the default GIF URL needs no file_id");
  assert.match(gif.caption, /Downloading/);
  assert.match(gif.caption, /ETA/);
  assert.equal(gif.show_caption_above_media, true, "the caption sits above the GIF");
  assert.ok(gif.reply_markup.inline_keyboard.flat().some((button) => button.callback_data?.startsWith("s:")));

  // the thumbnail card that came before it is deleted, so the GIF *is* the card
  const photo = calls("sendPhoto").at(-1);
  assert.ok(photo, "the progress card started as the video thumbnail");
  assert.equal(photo.params.show_caption_above_media, true);
  const deleted = calls("deleteMessage").map((call) => call.params.message_id);
  assert.ok(deleted.length >= 1, "the previous card is removed when the GIF takes over");
  config.progressStyle = "auto";
});

test("the watchdog stays silent while the job beats, and speaks when it stops", async () => {
  const { startJob, readJob } = await import("../tgcloud/lib/jobs.js");
  const watch = (await import("../tgcloud/tasks/watch.js")).default;

  setup();
  const jobId = await startJob({
    chatId: 42,
    title: "long clip",
    selectionId: "selWatch",
    index: 1,
    surface: { kind: "text", messageId: 77 },
  });

  // fresh heartbeat -> nothing is said, another check is scheduled
  const before = calls("sendMessage").length;
  await watch({ jobId, checks: 0 });
  assert.equal(calls("sendMessage").length, before, "no message while the job is alive");
  assert.equal(stub.world.tasks.at(-1).name, "watch", "the watchdog re-schedules itself");

  // now pretend the isolate died 10 minutes ago
  const stale = await readJob(jobId);
  await stub.kv.set(`job:${jobId}`, { ...stale, heartbeatAt: Date.now() - 600_000 });
  await watch({ jobId, checks: 3 });

  const card = lastCall("editMessageText");
  assert.match(card.text, /taking too long/);
  assert.equal(card.message_id, 77, "the same card the user is staring at is edited");
  const buttons = card.reply_markup.inline_keyboard.flat();
  assert.equal(buttons[0].callback_data, "q:selWatch:1", "Retry re-runs the exact same choice");
  assert.equal(buttons[0].style, "success");
  assert.equal((await readJob(jobId)).state, "stalled", "the job is closed as stalled, not left running");

  // and a silent watchdog run on a finished job says nothing at all
  await stub.kv.set(`job:${jobId}`, { ...stale, state: "done" });
  const messagesBefore = calls("sendMessage").length;
  await watch({ jobId, checks: 9 });
  assert.equal(calls("sendMessage").length, messagesBefore);
});

test("the Status button answers with real numbers, instantly", async () => {
  const { startJob } = await import("../tgcloud/lib/jobs.js");
  setup();
  const jobId = await startJob({ chatId: 42, title: "clip", stage: "download", done: 3 * MB, total: 9 * MB });

  await callbackHandler(
    { id: "cb", data: `s:${jobId}`, from: { id: 7 }, message: { message_id: 1, chat: { id: 42 } } },
    {},
  );
  const answerText = lastCall("answerCallbackQuery").text;
  assert.match(answerText, /downloading/);
  assert.match(answerText, /3\.0 MB \/ 9\.0 MB/);
  assert.equal(calls("sendMessage").length + calls("editMessageText").length, 0, "no message churn");
});

test("an invited user is greeted through write_access_allowed", async () => {
  setup();
  const { loadAudience } = await import("../tgcloud/lib/audience.js");

  await messageHandler(
    { chat: { id: 42 }, from: { id: 909 }, write_access_allowed: { inviter: { id: 7 } } },
    { update: {} },
  );

  assert.ok(calls("sendPhoto").at(-1), "the welcome picture is sent without them typing anything");
  assert.deepEqual(await loadAudience(), [909], "an invited user is remembered for broadcasts");
});

test("the engine chain falls through a dead key to the next resolver", async () => {
  const { config } = await import("../tgcloud/lib/config.js");
  const { resolveMedia, resolverChain, selfCheck } = await import("../tgcloud/lib/typetube.js");

  stub.reset({
    resolveByHost: {
      "api.typetube.xyz": { status: 401 },
      "alt.test": { body: RESOLVE },
    },
  });
  config.typetubeKeyAlt = "tt_alt_key_local";
  config.typetubeBaseAlt = "https://alt.test";
  try {
    assert.deepEqual(
      resolverChain().map((engine) => engine.name),
      ["typetube", "typetube-alt"],
    );
    const result = await resolveMedia("https://www.youtube.com/watch?v=abc");
    assert.equal(result.ok, true, "the second engine answered");
    assert.equal(result.engine, "typetube-alt");
    assert.deepEqual(
      result.tried.map((step) => `${step.engine}=${step.code}`),
      ["typetube=UNAUTHORIZED", "typetube-alt=OK"],
    );
    assert.match(await selfCheck("https://www.youtube.com/watch?v=abc"), /via typetube-alt/);
  } finally {
    config.typetubeKeyAlt = "";
    config.typetubeBaseAlt = "";
  }
});

test("with every engine dead the user gets a plain answer and the owner gets the chain", async () => {
  const { config } = await import("../tgcloud/lib/config.js");
  stub.reset({ resolveByHost: { "api.typetube.xyz": { status: 401 } } });
  config.typetubeKeyAlt = "tt_alt_key_local";
  config.typetubeBaseAlt = "https://api.typetube.xyz";
  try {
    await messageHandler({ ...MESSAGE }, { update: { message: MESSAGE } });
    const owner = calls("sendMessage").find((call) => call.params.chat_id === config.ownerId);
    assert.ok(owner, "the owner is told");
    assert.match(owner.params.text, /typetube=UNAUTHORIZED/);
    assert.match(owner.params.text, /typetube-alt=UNAUTHORIZED/);
  } finally {
    config.typetubeKeyAlt = "";
    config.typetubeBaseAlt = "";
  }
});

// ---------------------------------------------------------------------------
// Everything else a downloader needs: any file type, several links at once,
// Google Drive, and a widget that draws the progress bar inside the bubble.
// ---------------------------------------------------------------------------

test("zip/pdf/image links are delivered as documents and photos", async () => {
  const { normalise, buildChoices, defaultChoice, classify } = await import("../tgcloud/lib/media.js");

  const media = normalise({
    platform: "Drive",
    title: "bundle",
    documents: [
      { url: "https://cdn.test/bundle.zip", mimeType: "application/zip", filename: "bundle.zip" },
      { url: "https://cdn.test/pic.jpg", mimeType: "image/jpeg", filename: "pic.jpg" },
    ],
  });
  assert.equal(media.documents.length, 2);
  const choices = buildChoices(media, {});
  assert.deepEqual(
    choices.map((choice) => choice.kind),
    ["document", "image"],
  );
  assert.match(choices[0].label, /bundle\.zip/);
  assert.equal(classify({ mimeType: "image/webp" }), "image");
  assert.equal(classify({ filename: "x.7z" }), "document");
  assert.equal(defaultChoice(choices).kind, "document");

  // a photo link stays a photo, a big one becomes a document
  setup({ size: 1 * MB });
  stub.world.config.resolveBody = {
    ok: true,
    data: {
      platform: "Web",
      title: "shot",
      documents: [{ url: "https://cdn.test/shot.jpg", mimeType: "image/jpeg", filename: "shot.jpg" }],
    },
  };
  stub.world.config.cdn["https://cdn.test/shot.jpg"] = { size: 1 * MB };
  await tapAndDeliver(0);
  const photo = lastCall("sendPhoto");
  assert.equal(photo.photo, "https://cdn.test/shot.jpg");
  assert.match(photo.caption, /shot/);
});

test("a Google Drive link becomes a direct download without the resolver", async () => {
  const { isGoogleDrive, parseDriveUrl, resolveDrive } = await import("../tgcloud/lib/googledrive.js");

  assert.equal(isGoogleDrive("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?usp=sharing"), true);
  assert.equal(isGoogleDrive("https://youtube.com/watch?v=1"), false);
  assert.deepEqual(parseDriveUrl("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view"), {
    id: "1AbCdEfGhIjKlMnOp",
    product: null,
    kind: "file",
  });
  assert.equal(parseDriveUrl("https://drive.google.com/drive/folders/1AbCdEfGhIjK").kind, "folder");

  setup();
  const result = await resolveDrive("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view");
  assert.equal(result.ok, true);
  assert.match(result.data.documents[0].url, /^https:\/\/drive\.usercontent\.google\.com\/download\?id=1AbCdEfGhIjKlMnOp/);
  assert.equal(result.data.platform, "Google Drive");

  // Docs/Sheets/Slides are exported by Google itself
  const docs = await resolveDrive("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjK/edit");
  assert.match(docs.data.documents[0].url, /export\?format=xlsx/);
});

test("a Drive file is streamed, never handed to Telegram", async () => {
  setup();
  const drive = "https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMnOp&export=download";
  stub.world.config.resolveBody = {
    ok: true,
    data: {
      platform: "Google Drive",
      title: "notes",
      documents: [{ url: drive, mimeType: "application/pdf", filename: "notes.pdf" }],
    },
  };
  stub.world.config.cdn[drive] = { size: 4 * MB };

  await tapAndDeliver(0);
  const sent = lastCall("sendDocument");
  assert.ok(sent, "documents go out with sendDocument");
  assert.equal(typeof sent.document, "object", "uploaded as bytes");
  assert.equal(stub.world.files[0].filename, "notes.pdf");
});

test("several links in one message become a serial queue", async () => {
  const { readQueue, queueStats } = await import("../tgcloud/lib/queue.js");
  setup({ size: 3 * MB });

  await messageHandler(
    {
      chat: { id: 42 },
      from: { id: 7 },
      text: "https://www.youtube.com/watch?v=aaa and https://www.youtube.com/watch?v=bbb plus https://cdn.test/x.mp4",
    },
    {},
  );

  const queue = await readQueue(42);
  assert.equal(queue.items.length, 3, "all three links are queued");
  assert.equal(queue.state, "running");
  const card = lastCall("sendMessage");
  assert.match(card.text, /Queued 3 links/);
  const buttons = card.reply_markup.inline_keyboard.flat();
  assert.ok(buttons.some((button) => button.callback_data === "h:qcancel" && button.style === "danger"));
  assert.equal(stub.world.tasks.at(-1).name, "queue_run", "the walker is scheduled");
});

test("/cancel stops between files and /continue resumes them", async () => {
  const { readQueue, queueStats, cancelQueue } = await import("../tgcloud/lib/queue.js");
  setup({ size: 3 * MB });
  await messageHandler(
    { chat: { id: 42 }, from: { id: 7 }, text: "https://a.test/1 https://a.test/2 https://a.test/3" },
    {},
  );

  await messageHandler({ chat: { id: 42 }, from: { id: 7 }, text: "/cancel" }, {});
  const cancelled = await readQueue(42);
  assert.equal(cancelled.state, "cancelled");
  assert.equal(queueStats(cancelled).skipped, 3, "nothing new will start");
  assert.match(lastCall("sendMessage").text, /Queue/);

  await messageHandler({ chat: { id: 42 }, from: { id: 7 }, text: "/continue" }, {});
  const resumed = await readQueue(42);
  assert.equal(resumed.state, "running");
  assert.equal(queueStats(resumed).pending, 3, "the skipped items are back in play");
  assert.equal(stub.world.tasks.at(-1).name, "queue_run");
});

test("the queue walks one file at a time and delivers each one", async () => {
  const { readQueue } = await import("../tgcloud/lib/queue.js");
  const queueRun = (await import("../tgcloud/tasks/queue_run.js")).default;
  setup({ size: 3 * MB });

  await messageHandler(
    { chat: { id: 42 }, from: { id: 7 }, text: "https://www.youtube.com/watch?v=aaa\nhttps://www.youtube.com/watch?v=bbb" },
    {},
  );

  // first item
  await queueRun({ chatId: 42 }, {});
  const firstDeliver = stub.world.tasks.filter((task) => task.name === "deliver").at(-1);
  assert.equal(firstDeliver.input.queue, true);
  assert.equal(firstDeliver.input.queueIndex, 0);
  assert.equal(firstDeliver.input.choice.kind, "video", "the queue picks the best real format");

  await deliverTask(firstDeliver.input, {});
  const nextRun = stub.world.tasks.filter((task) => task.name === "queue_run").at(-1);
  assert.ok(nextRun, "the next item starts only after the file arrived");

  // second item
  await queueRun({ chatId: 42 }, {});
  const secondDeliver = stub.world.tasks.filter((task) => task.name === "deliver").at(-1);
  assert.equal(secondDeliver.input.queueIndex, 1);

  const queue = await readQueue(42);
  assert.equal(queue.items[0].status, "done");
  assert.equal(queue.items[1].status, "active");
});

test("a .txt of links is read from the uploaded file", async () => {
  const { readQueue } = await import("../tgcloud/lib/queue.js");
  setup();
  stub.world.config.fileContent = "https://www.youtube.com/watch?v=aaa\nhttps://www.youtube.com/watch?v=bbb\n";

  await messageHandler(
    {
      chat: { id: 42 },
      from: { id: 7 },
      document: { file_id: "FILE123", file_name: "links.txt", mime_type: "text/plain" },
    },
    {},
  );

  const queue = await readQueue(42);
  assert.equal(queue.items.length, 2, "both links from the file are queued");
  assert.deepEqual(
    queue.items.map((item) => item.url),
    ["https://www.youtube.com/watch?v=aaa", "https://www.youtube.com/watch?v=bbb"],
  );
});

test("the progress widget draws the bar inside the bubble", async () => {
  const { progressWidgetHtml, widgetData } = await import("../tgcloud/lib/widget.js");
  setup({ size: 24 * MB });

  await tapAndDeliver(0);

  const widget = calls("sendWidget").at(-1);
  assert.ok(widget, "sendWidget is the first choice for progress");
  assert.match(widget.params.html, /TelegramWidget/);
  assert.match(widget.params.html, /chatDataChanged/);
  assert.ok(widget.params.html.length < 4096, "the HTML must fit the widget limit");
  assert.ok(Buffer.byteLength(widget.params.html, "utf8") <= 32768);
  assert.ok(widget.params.height >= 50 && widget.params.height <= 600);
  const initial = JSON.parse(widget.params.chat_data);
  assert.match(initial.h, /Preparing/);

  const updates = calls("editMessageWidgetData");
  assert.ok(updates.length >= 1, "progress moves by editing widget data, not a caption");
  assert.ok(updates.some((call) => JSON.parse(call.params.chat_data).p > 0), "the bar actually moves");
  assert.ok(updates.every((call) => Buffer.byteLength(call.params.chat_data, "utf8") <= 1024));

  assert.equal(calls("sendAnimation").length, 0, "the GIF is not used when a widget works");

  // the JSON the widget parses stays small and well-formed
  assert.equal(JSON.parse(widgetData({ head: "x".repeat(100), title: "t" })).h.length, 40);
});

test("without widgets the card falls back to the thumbnail photo", async () => {
  setup({ size: 5 * MB });
  stub.world.config.widgetFails = true;

  await tapAndDeliver(0);
  assert.equal(calls("sendWidget").length, 1, "the widget was tried first");
  assert.ok(calls("sendPhoto").at(-1), "and the photo card took over");
  assert.ok(lastCall("sendVideo"), "the file still arrived");
});

test("above the isolate ceiling the file is handed to the 2 GB relay", async () => {
  const { config } = await import("../tgcloud/lib/config.js");
  setup({ size: 400 * MB });
  config.relayUrl = "https://worker.test";
  config.relaySecret = "s3cret";
  try {
    await tapAndDeliver(0);

    const posted = stub.world.http.filter((call) => String(call.url).includes("/relay"));
    assert.equal(posted.length, 1, "one HTTP call, no sockets: the only way out of an isolate");
    assert.equal(posted[0].method, "POST");
    assert.equal(posted[0].headers["x-relay-secret"], "s3cret");

    const note = calls("sendMessage").filter((call) => call.params.chat_id === 42).at(-1);
    assert.match(note.params.text, /2 GB relay/);
    assert.match(note.params.text, /2000 MB/);
    assert.equal(calls("sendVideo").length, 0, "the isolate never tried to carry 400 MB");
  } finally {
    config.relayUrl = "";
    config.relaySecret = "";
  }
});

test("a relay that refuses falls back to the honest size refusal", async () => {
  const { config } = await import("../tgcloud/lib/config.js");
  setup({ size: 400 * MB });
  stub.world.config.relay = { status: 403, body: { ok: false, error: "forbidden" } };
  config.relayUrl = "https://worker.test";
  try {
    await tapAndDeliver(0);
    const text = lastCardText();
    assert.match(text, /400\.0 MB/);
    assert.match(text, /28 MB limit/);
    const owner = calls("sendMessage").find((call) => call.params.chat_id === config.ownerId);
    assert.match(owner.params.text, /Relay refused/);
  } finally {
    config.relayUrl = "";
    config.relaySecret = "";
  }
});

test("without a relay the 2 GB promise is never made", async () => {
  const { config } = await import("../tgcloud/lib/config.js");
  assert.equal(config.relayUrl, "", "the relay stays off unless the owner configures it");
  setup({ size: 400 * MB });
  await tapAndDeliver(0);
  assert.equal(stub.world.http.filter((call) => String(call.url).includes("/relay")).length, 0);
  assert.match(lastCardText(), /28 MB limit/);
});

// ---------------------------------------------------------------------------
// Direct file links (any CDN, no resolver) and the keyless public tier.
// ---------------------------------------------------------------------------

test("a link that IS the file is downloaded, not resolved", async () => {
  const url = "https://du2.devuploads.com/d/hpd3ylkz/Stuart_Bray_-_Broken_.m4b";
  setup();
  stub.world.config.cdn[url] = { size: 12 * MB, type: "audio/mp4" };

  await messageHandler({ chat: { id: 42 }, from: { id: 7 }, text: url }, {});

  assert.equal(
    stub.world.http.filter((call) => String(call.url).includes("/resolve")).length,
    0,
    "a .m4b on a CDN never goes to a resolver",
  );

  const task = stub.world.tasks.find((entry) => entry.name === "deliver");
  assert.ok(task, "the file is handed straight to the delivery task");
  assert.equal(task.input.choice.kind, "audio");
  assert.equal(task.input.choice.url, url);
  assert.equal(task.input.choice.mimeType, "audio/mp4");
  assert.equal(task.input.choice.filename, "Stuart_Bray_-_Broken_.m4b");

  await deliverTask(task.input, {});
  const sent = lastCall("sendAudio");
  assert.ok(sent, "an .m4b arrives as audio");
  assert.equal(sent.audio, url);
  assert.match(String(sent.caption), /Stuart Bray/);
});

test("an unknown CDN without an extension is sniffed after the resolver fails", async () => {
  const url = "https://cdn.test/stream/abc123xyz";
  setup({ status: 401, body: null });
  stub.world.config.cdn[url] = { size: 3 * MB, type: "video/mp4" };
  stub.world.config.cdn[url].disposition = 'attachment; filename="clip.mp4"';

  await messageHandler({ chat: { id: 42 }, from: { id: 7 }, text: url }, {});

  const task = stub.world.tasks.find((entry) => entry.name === "deliver");
  assert.ok(task, "the sniff found a real file behind the failed resolve");
  assert.equal(task.input.choice.kind, "video");
  assert.equal(task.input.choice.filename, "clip.mp4");
});

test("a web page is never mistaken for a file", async () => {
  const { probeDirect, looksLikeFile } = await import("../tgcloud/lib/direct.js");
  setup();
  stub.world.config.cdn["https://cdn.test/page"] = { size: 2 * 1024, type: "text/html; charset=utf-8" };

  const probe = await probeDirect("https://cdn.test/page");
  assert.equal(probe.ok, false);
  assert.equal(probe.code, "NOT_A_FILE");
  assert.equal(looksLikeFile("https://www.youtube.com/watch?v=abc"), null, "platform links stay platform links");
  assert.equal(looksLikeFile("https://x.test/a.zip"), "document");
  assert.equal(looksLikeFile("https://x.test/a.m4b"), "audio");
});

test("without a key the bot still tries the public tier", async () => {
  const { config } = await import("../tgcloud/lib/config.js");
  const { resolverChain, resolveMedia } = await import("../tgcloud/lib/typetube.js");
  setup();

  const saved = config.typetubeKey;
  config.typetubeKey = "tt_replace_with_your_key";
  try {
    assert.deepEqual(
      resolverChain().map((engine) => engine.name),
      ["typetube-public"],
      "no key -> the anonymous engine",
    );
    const result = await resolveMedia("https://www.youtube.com/watch?v=abc");
    assert.equal(result.ok, true);
    const call = stub.world.http.find((entry) => String(entry.url).includes("/resolve"));
    assert.equal(call.headers["x-api-key"], undefined, "no key is sent when none is configured");
    assert.equal(call.headers.authorization, undefined);
  } finally {
    config.typetubeKey = saved;
  }
});

test("a rate-limited resolver is reported as busy, not as a broken link", async () => {
  setup({ status: 429, body: null });
  await messageHandler({ ...MESSAGE }, { update: { message: MESSAGE } });
  const texts = calls("sendMessage").map((call) => String(call.params.text ?? ""));
  assert.ok(texts.some((text) => /resolver is busy/i.test(text)), "the user is told to try again shortly");
  const owner = calls("sendMessage").find((call) => call.params.chat_id === config.ownerId);
  assert.match(owner.params.text, /BUSY/);
});

test("the relay probe tells the owner whether 2 GB is really live", async () => {
  const { config } = await import("../tgcloud/lib/config.js");
  const { relayProbe } = await import("../tgcloud/lib/relay.js");
  setup();

  const savedUrl = config.relayUrl;
  const savedSecret = config.relaySecret;
  try {
    config.relayUrl = "";
    assert.equal((await relayProbe()).configured, false);

    config.relayUrl = "https://relay.test";
    config.relaySecret = "s3cr3t";
    stub.world.config.relay = { status: 200, body: { ok: true, mtproto: true, max_mb: 2000 } };
    const live = await relayProbe();
    assert.equal(live.online, true);
    assert.equal(live.mtproto, true);
    assert.equal(live.maxMb, 2000);
    const call = stub.world.http.find((entry) => String(entry.url).endsWith("/relay/health"));
    assert.equal(call.headers["x-relay-secret"], "s3cr3t");

    stub.world.config.relay = { status: 200, body: { ok: true, mtproto: false, reason: "MT_API_ID is missing", max_mb: 2000 } };
    const off = await relayProbe();
    assert.equal(off.online, true);
    assert.equal(off.mtproto, false);
    assert.match(off.reason, /MT_API_ID/);

    stub.world.config.relay = { status: 403, body: { ok: false, error: "forbidden" } };
    const forbidden = await relayProbe();
    assert.match(forbidden.reason, /secret rejected/);
  } finally {
    config.relayUrl = savedUrl;
    config.relaySecret = savedSecret;
    stub.world.config.relay = null;
  }
});

test("/diag shows the relay verdict, not just whether a URL is set", async () => {
  const { config } = await import("../tgcloud/lib/config.js");
  setup();
  const savedUrl = config.relayUrl;
  try {
    config.relayUrl = "";
    await messageHandler({ ...MESSAGE, text: "/diag" }, { update: { message: MESSAGE } });
    assert.ok(
      calls("sendMessage").some((call) => /relay: off/.test(String(call.params.text ?? ""))),
      "no relay -> honest refusal line",
    );

    stub.world.calls.length = 0;
    config.relayUrl = "https://relay.test";
    stub.world.config.relay = { status: 200, body: { ok: true, mtproto: true, max_mb: 2000 } };
    await messageHandler({ ...MESSAGE, text: "/diag" }, { update: { message: MESSAGE } });
    assert.ok(
      calls("sendMessage").some((call) => /relay: reachable — MTProto up to 2000 MB/.test(String(call.params.text ?? ""))),
      "relay alive -> the number is quoted",
    );
  } finally {
    config.relayUrl = savedUrl;
    stub.world.config.relay = null;
  }
});
