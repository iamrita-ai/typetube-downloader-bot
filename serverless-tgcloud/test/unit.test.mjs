// Pure logic: formatting, byte handling, stream selection, routing decisions.

import assert from "node:assert/strict";
import test from "node:test";

import { asBytes, concat, totalLength } from "../tgcloud/lib/bytes.js";
import { decide, estimateSeconds, needsDirectFetch, tooBigMessage } from "../tgcloud/lib/delivery.js";
import {
  bar,
  bytes,
  duration,
  escapeHtml,
  eta,
  mb,
  shorten,
  speed,
} from "../tgcloud/lib/format.js";
import { buildChoices, extensionFor, fileName, normalise } from "../tgcloud/lib/media.js";
import { renderCard, renderQueued, renderStalled, shouldEdit } from "../tgcloud/lib/progress.js";

const MB = 1024 * 1024;

const PAYLOAD = {
  platform: "YouTube",
  id: "abc",
  title: "A <b>great</b> song",
  duration: 95,
  thumbnail: "https://img.test/t.jpg",
  videoStreams: [
    { itag: 18, quality: "360p", mimeType: "video/mp4", url: "https://cdn.test/360.mp4", hasAudio: true, height: 360 },
    { itag: 137, quality: "1080p", mimeType: "video/mp4", url: "https://cdn.test/1080.mp4", hasAudio: false, height: 1080 },
    { itag: 22, quality: "720p", mimeType: "video/mp4", url: "https://cdn.test/720.mp4", hasAudio: true, height: 720 },
  ],
  audioStreams: [
    { itag: 140, bitrate: 128000, mimeType: "audio/mp4", url: "https://cdn.test/a128.m4a" },
    { itag: 251, bitrate: 160000, mimeType: "audio/webm", url: "https://cdn.test/a160.webm" },
  ],
};

test("bytes() picks a readable unit", () => {
  assert.equal(bytes(0), "0 B");
  assert.equal(bytes(512), "512 B");
  assert.equal(bytes(1536), "1.5 KB");
  assert.equal(bytes(4 * MB), "4.0 MB");
  assert.equal(bytes(-1), "—");
});

test("mb() always speaks MB with one decimal", () => {
  assert.equal(mb(4 * MB), "4.0 MB");
  assert.equal(mb(1.5 * MB), "1.5 MB");
  assert.equal(mb(Number.NaN), "—");
});

test("duration() and eta() are clock-shaped", () => {
  assert.equal(duration(95), "1:35");
  assert.equal(duration(3725), "1:02:05");
  assert.equal(duration(0), "0:00");
  assert.equal(eta(12), "12s");
  assert.equal(eta(184), "3m 04s");
  assert.equal(eta(3720), "1h 02m");
  assert.equal(eta(0), "—");
});

test("speed() renders MB/s", () => {
  assert.equal(speed(2.5 * MB), "2.5 MB/s");
  assert.equal(speed(0), "—");
});

test("escapeHtml() neutralises markup and shorten() trims on words", () => {
  assert.equal(escapeHtml("a <b> & c"), "a &lt;b&gt; &amp; c");
  assert.equal(shorten("one two three four", 10), "one two…");
  assert.equal(shorten("short", 10), "short");
});

test("bar() fills proportionally", () => {
  assert.equal(bar(0, 10), "▱▱▱▱▱▱▱▱▱▱");
  assert.equal(bar(0.5, 10), "▰▰▰▰▰▱▱▱▱▱");
  assert.equal(bar(2, 4), "▰▰▰▰");
});

test("concat() honours the declared length and truncates overflow", () => {
  const joined = concat([new Uint8Array([1, 2]), new Uint8Array([3])], 3);
  assert.deepEqual(Array.from(joined), [1, 2, 3]);

  const clipped = concat([new Uint8Array([1, 2, 3])], 2);
  assert.deepEqual(Array.from(clipped), [1, 2]);

  assert.equal(totalLength([new Uint8Array(2), new Uint8Array(5)]), 7);
});

test("asBytes() accepts every chunk shape the runtime may yield", () => {
  assert.equal(asBytes(new Uint8Array([1])).length, 1);
  assert.equal(asBytes(new ArrayBuffer(4)).length, 4);
  assert.equal(asBytes(new Uint8Array([1, 2, 3, 4]).subarray(1, 3)).length, 2);
  assert.throws(() => asBytes("nope"), TypeError);
});

test("normalise() keeps only playable streams", () => {
  const media = normalise(PAYLOAD);
  assert.equal(media.title, "A <b>great</b> song");
  assert.equal(media.duration, 95);
  assert.equal(media.videos.length, 3);
  assert.equal(media.audios.length, 2);
  assert.equal(normalise({}), null);
  assert.equal(normalise({ videoStreams: [{ itag: 1, mimeType: "video/mp4" }] }), null);
});

test("buildChoices() offers muxed video first, newest first, capped at maxHeight", () => {
  const choices = buildChoices(normalise(PAYLOAD), { maxHeight: 720 });
  assert.deepEqual(
    choices.filter((choice) => choice.kind === "video").map((choice) => choice.label),
    ["🎬 720p", "🎬 360p"],
  );
  // 1080p is filtered by maxHeight, and audio follows the videos
  assert.deepEqual(
    choices.filter((choice) => choice.kind === "audio").map((choice) => choice.label),
    ["🎵 160 kbps", "🎵 128 kbps"],
  );
  assert.deepEqual(choices.map((choice) => choice.index), [0, 1, 2, 3]);
});

test("buildChoices() offers audio when only silent DASH renditions exist", () => {
  const dashOnly = {
    platform: "YouTube",
    title: "clip",
    duration: 60,
    videoStreams: [{ itag: 137, mimeType: "video/mp4", url: "https://cdn.test/v.mp4", hasAudio: false, height: 1080 }],
    audioStreams: [{ itag: 140, bitrate: 128000, mimeType: "audio/mp4", url: "https://cdn.test/a.m4a" }],
  };
  const choices = buildChoices(normalise(dashOnly), { maxHeight: 720 });
  assert.deepEqual(choices.map((choice) => choice.kind), ["audio"]);
});

test("a muxed stream without the hasAudio flag is still offered as video", () => {
  const unflagged = {
    platform: "Instagram",
    title: "reel",
    videoStreams: [{ itag: 22, mimeType: "video/mp4", url: "https://cdn.test/r.mp4", height: 720 }],
  };
  const choices = buildChoices(normalise(unflagged), {});
  assert.equal(choices.length, 1);
  assert.equal(choices[0].kind, "video");
  assert.equal(choices[0].hasAudio, true);
});

test("extensionFor()/fileName() produce a safe filename", () => {
  assert.equal(extensionFor("video/mp4"), "mp4");
  assert.equal(extensionFor("audio/mp4"), "m4a");
  assert.equal(extensionFor("audio/mpeg"), "mp3");
  assert.equal(fileName("My: song/part ?", "audio/mp4"), "My songpart.m4a");
  assert.equal(fileName("", "video/mp4"), "media.mp4");
});

test("decide() routes by size and falls back sensibly", () => {
  assert.equal(decide({ bytes: 5 * MB, urlMaxMb: 19, bufferMaxMb: 28 }).mode, "url");
  assert.equal(decide({ bytes: 20 * MB, urlMaxMb: 19, bufferMaxMb: 28 }).mode, "buffer");
  assert.equal(decide({ bytes: 40 * MB, urlMaxMb: 19, bufferMaxMb: 28 }).mode, "too_big");
  assert.equal(decide({ bytes: null, urlMaxMb: 19, bufferMaxMb: 28 }).mode, "url");
  assert.equal(decide({ bytes: null, urlMaxMb: 19, bufferMaxMb: 28, urlFailed: true }).mode, "buffer");
  assert.equal(decide({ bytes: 5 * MB, urlMaxMb: 19, bufferMaxMb: 28, urlFailed: true }).mode, "buffer");
});

test("needsDirectFetch() flags hosts Telegram cannot fetch", () => {
  assert.equal(needsDirectFetch("https://rr4---sn-u15hn5-5h.googlevideo.com/videoplayback?x=1"), true);
  assert.equal(needsDirectFetch("https://i.ytimg.com/vi/abc/hq.jpg"), true);
  assert.equal(needsDirectFetch("https://lh3.googleusercontent.com/x"), true);
  assert.equal(needsDirectFetch("https://cdn.test/v.mp4"), false);
  assert.equal(needsDirectFetch("not a url"), false);
});

test("decide() streams IP-bound hosts and refuses what it cannot move", () => {
  const small = decide({ bytes: 6 * MB, urlMaxMb: 19, bufferMaxMb: 28, forceBuffer: true });
  assert.equal(small.mode, "buffer", "googlevideo must never use the URL route");

  const unknown = decide({ bytes: null, urlMaxMb: 19, bufferMaxMb: 28, forceBuffer: true });
  assert.equal(unknown.mode, "buffer");

  const huge = decide({ bytes: 60 * MB, urlMaxMb: 19, bufferMaxMb: 28, forceBuffer: true });
  assert.equal(huge.mode, "too_big");
});

test("decide() clamps a wishful bufferMaxMb to what the runtime can move", () => {
  // "just set 2048" is not a thing: ~30 MB is the ceiling of the pipe
  const plan = decide({ bytes: 2048 * MB, urlMaxMb: 19, bufferMaxMb: 2048 });
  assert.equal(plan.mode, "too_big");
  assert.equal(plan.limitBytes, 30 * MB);

  const urlPlan = decide({ bytes: 25 * MB, urlMaxMb: 200, bufferMaxMb: 2048 });
  assert.equal(urlPlan.mode, "buffer", "URL route can never be asked for more than 20 MB");
});

test("estimateSeconds() and tooBigMessage() speak plainly", () => {
  assert.equal(estimateSeconds(0), 0);
  assert.equal(estimateSeconds(3 * MB), 3);
  assert.match(tooBigMessage({ megabytes: 40, ceilingMb: 28, kind: "video" }), /40\.0 MB/);
  assert.match(tooBigMessage({ megabytes: 40, ceilingMb: 28, kind: "video" }), /audio option/);
  assert.match(tooBigMessage({ megabytes: 40, ceilingMb: 28, kind: "audio" }), /self-hosted mode/);
});

test("renderCard() shows MB done/total, percent, speed and ETA", () => {
  const card = renderCard({
    title: "clip",
    stage: "download",
    done: 2 * MB,
    total: 8 * MB,
    startedAt: 0,
    now: 2000,
  });
  assert.match(card, /Downloading/);
  assert.match(card, /25%/);
  assert.match(card, /2\.0 MB \/ 8\.0 MB/);
  assert.match(card, /MB\/s/);
  assert.match(card, /ETA/);
});

test("renderCard() hides the ETA while the size is unknown", () => {
  const card = renderCard({ title: "clip", stage: "download", done: 1024, total: 0, startedAt: 0, now: 1000 });
  assert.match(card, /calculating/);
  assert.doesNotMatch(card, /of 0/);
});

test("renderCard() switches to the upload stage", () => {
  const card = renderCard({ title: "clip", stage: "upload", done: MB, total: MB, startedAt: 0, now: 1000 });
  assert.match(card, /Uploading/);
  assert.doesNotMatch(card, /Downloading/);
  // an upload ETA is knowable from the size, so the user gets one instead of a spinner
  assert.match(card, /ETA/);
});

test("renderCard() shows elapsed time, so a slow job never looks dead", () => {
  const card = renderCard({ title: "clip", stage: "download", done: 0, total: 0, startedAt: 0, now: 42000 });
  assert.match(card, /42s elapsed/);
  assert.match(card, /calculating/);
});

test("renderStalled() offers a way forward and blames nobody", () => {
  const text = renderStalled({ title: "clip", elapsedSeconds: 300 });
  assert.match(text, /taking too long/);
  assert.match(text, /Retry/);
  assert.doesNotMatch(text, /Error|http|typetube/i);
});

test("shouldEdit() throttles flood-prone edits", () => {
  assert.equal(shouldEdit({ lastEditAt: 0, now: 1000, intervalSeconds: 3 }), true);
  assert.equal(shouldEdit({ lastEditAt: 1000, now: 2000, intervalSeconds: 3 }), false);
  assert.equal(shouldEdit({ lastEditAt: 1000, now: 4500, intervalSeconds: 3 }), true);
});

test("renderQueued() avoids promising a size it does not know", () => {
  const text = renderQueued({ title: "clip", kind: "video", size: null, etaSeconds: 0 });
  assert.match(text, /Preparing video/);
  assert.match(text, /checking size/);
});

test("config.js exports the legacy v1 names, so a stray forward.js cannot break push", async () => {
  const cfg = await import("../tgcloud/lib/config.js");
  assert.equal(typeof cfg.FORWARD_TIMEOUT_MS, "number");
  assert.equal(cfg.FORWARD_TIMEOUT_MS, 4000);
  assert.equal(cfg.FORWARD_TIMEOUT_MS, cfg.config.forwardTimeoutMs);
  assert.equal(typeof cfg.WORKER_URL, "string");
  assert.equal(typeof cfg.WEBHOOK_SECRET, "string");
  assert.equal(cfg.FORWARD_UPDATES, false);
  // v1 handlers imported these too
  for (const name of ["BOT_USERNAME", "URL_DELIVERY_MAX_MB", "BUFFER_MAX_MB", "OWNER_ID"]) {
    assert.ok(name in cfg, `missing legacy export ${name}`);
  }
});

test("a v1 forward.js module still loads against the current config", async () => {
  // exactly what the old front door imported; written next to the real config
  const { writeFileSync, rmSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { dirname, join } = await import("node:path");
  const here = dirname(fileURLToPath(import.meta.url));
  const file = join(here, ".legacy-forward.tmp.mjs");
  writeFileSync(
    file,
    `import { FORWARD_TIMEOUT_MS, WEBHOOK_SECRET, WORKER_URL } from "../tgcloud/lib/config.js";
export default { FORWARD_TIMEOUT_MS, WEBHOOK_SECRET, WORKER_URL };`,
  );
  try {
    const mod = await import(`${file}?v=${Date.now()}`);
    assert.equal(mod.default.FORWARD_TIMEOUT_MS, 4000);
    assert.equal(mod.default.WORKER_URL, "");
    assert.equal(mod.default.WEBHOOK_SECRET, "");
  } finally {
    rmSync(file, { force: true });
  }
});
