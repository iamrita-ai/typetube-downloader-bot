// Turn a TypeTube `resolve` payload into the choices we can actually deliver
// from a Serverless isolate (no ffmpeg: we ship the stream as it is).

/**
 * @typedef {object} Choice
 * @property {number} index position in the keyboard (goes into callback_data)
 * @property {"video"|"audio"} kind
 * @property {string} label button text
 * @property {string} url direct media URL
 * @property {string} mimeType
 * @property {number|null} height
 * @property {number|null} bitrate
 * @property {boolean} hasAudio muxed track? (video only)
 */

/**
 * @typedef {object} Media
 * @property {string} title
 * @property {number} duration seconds (0 when unknown)
 * @property {string} thumbnail
 * @property {string} platform
 * @property {object[]} videos
 * @property {object[]} audios
 * @property {object[]} documents anything else: zip, pdf, apk, images…
 */

/**
 * Normalise the API payload. Returns null when it carries no playable stream.
 * @param {any} payload
 * @returns {Media|null}
 */
export function normalise(payload) {
  if (!payload || typeof payload !== "object") return null;

  const videos = dedupe([
    ...asArray(payload.videoStreams),
    ...pickStreams(payload.bestVideo),
  ]).filter((stream) => typeof stream?.url === "string" && stream.url.startsWith("http"));

  const audios = dedupe([
    ...asArray(payload.audioStreams),
    ...pickStreams(payload.bestAudio),
  ]).filter((stream) => typeof stream?.url === "string" && stream.url.startsWith("http"));

  // Everything that is neither video nor audio (zip, pdf, jpg, apk…) is a
  // document as far as delivery is concerned: sendDocument carries any file.
  const documents = dedupe([
    ...asArray(payload.documents),
    ...asArray(payload.files),
    ...asArray(payload.attachments),
    ...pickStreams(payload.bestDocument),
  ]).filter((stream) => typeof stream?.url === "string" && stream.url.startsWith("http"));

  if (videos.length === 0 && audios.length === 0 && documents.length === 0) return null;
  // A silent video with no audio fallback and no other payload is unplayable here.
  if (videos.length > 0 && !hasAudioTrack(videos) && audios.length === 0 && documents.length === 0) {
    return null;
  }

  return {
    title: String(payload.title ?? "Untitled").trim() || "Untitled",
    duration: toSeconds(payload.duration),
    thumbnail: typeof payload.thumbnail === "string" ? payload.thumbnail : "",
    platform: String(payload.platform ?? "media"),
    videos,
    audios,
    documents,
  };
}

function asArray(value) {
  return Array.isArray(value) ? value.filter((item) => item && item.url) : [];
}

function pickStreams(value) {
  if (!value) return [];
  if (Array.isArray(value)) return asArray(value);
  return typeof value.url === "string" ? [value] : [];
}

function dedupe(streams) {
  const seen = new Set();
  const out = [];
  for (const stream of streams) {
    const key = `${stream.itag ?? ""}|${stream.mimeType ?? ""}|${stream.url.slice(-48)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(stream);
  }
  return out;
}

function toSeconds(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/** A muxed (video+audio) stream is the only kind we can send as a playable
 *  video without ffmpeg. Platforms that omit the flag are assumed muxed —
 *  DASH-only renditions are the ones that say `hasAudio: false` explicitly. */
export function hasAudioTrack(videos) {
  return videos.some((stream) => stream?.hasAudio !== false);
}

/**
 * Build the keyboard choices: up to 4 video renditions (muxed first) and up to
 * 2 audio renditions, best first.
 * @param {Media} media
 * @param {{maxHeight?: number}} [options]
 * @returns {Choice[]}
 */
export function buildChoices(media, options = {}) {
  const maxHeight = Number(options.maxHeight) || 720;
  const choices = [];

  const muxed = media.videos
    .filter((stream) => stream.hasAudio !== false)
    .map((stream) => ({ ...stream, height: heightOf(stream) }))
    .filter((stream) => stream.height === null || stream.height <= maxHeight)
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0));

  for (const stream of muxed.slice(0, 4)) {
    choices.push({
      kind: "video",
      label: `🎬 ${stream.height ? `${stream.height}p` : (stream.quality ?? "video")}`,
      url: stream.url,
      mimeType: stream.mimeType ?? "video/mp4",
      height: stream.height,
      bitrate: null,
      hasAudio: true,
    });
  }

  const audios = media.audios
    .map((stream) => ({ ...stream, kbps: bitrateKbps(stream) }))
    .sort((a, b) => (b.kbps ?? 0) - (a.kbps ?? 0));

  for (const stream of audios.slice(0, 2)) {
    choices.push({
      kind: "audio",
      label: `🎵 ${stream.kbps ? `${stream.kbps} kbps` : "audio"}`,
      url: stream.url,
      mimeType: stream.mimeType ?? "audio/mpeg",
      height: null,
      bitrate: stream.kbps,
      hasAudio: true,
    });
  }

  // Documents last: they are the "everything else" bucket (zip, pdf, apk, image).
  const documents = media.documents ?? [];
  for (const stream of documents.slice(0, 3)) {
    const kind = classify(stream);
    choices.push({
      kind,
      label: documentLabel(stream),
      url: stream.url,
      mimeType: String(stream.mimeType ?? "application/octet-stream"),
      filename: String(stream.filename ?? stream.name ?? ""),
      height: null,
      bitrate: null,
      hasAudio: false,
    });
  }

  return choices.map((choice, index) => ({ ...choice, index }));
}

/**
 * The pick a queue makes without asking: best muxed video at or below
 * `maxHeight`, else the best audio, else the first document.
 * @param {Choice[]} choices
 * @param {{maxHeight?: number}} [options]
 * @returns {Choice|null}
 */
export function defaultChoice(choices, options = {}) {
  const maxHeight = Number(options.maxHeight) || 720;
  const videos = choices.filter((choice) => choice.kind === "video");
  const withinCap = videos.filter((choice) => !choice.height || choice.height <= maxHeight);
  if (withinCap.length) return withinCap[0];
  if (videos.length) return videos[videos.length - 1];
  const audio = choices.find((choice) => choice.kind === "audio");
  if (audio) return audio;
  return choices[0] ?? null;
}

/**
 * What this stream should be delivered as.
 * @param {any} stream
 * @returns {"video"|"audio"|"image"|"document"}
 */
export function classify(stream) {
  const declared = String(stream?.kind ?? "").toLowerCase();
  if (declared === "video" || declared === "audio" || declared === "image" || declared === "document") {
    return declared;
  }
  const mime = String(stream?.mimeType ?? "").toLowerCase();
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("image/")) return "image";
  const name = String(stream?.filename ?? stream?.name ?? "").toLowerCase();
  if (/\.(mp4|mkv|webm|mov)$/.test(name)) return "video";
  if (/\.(mp3|m4a|opus|ogg|flac|wav)$/.test(name)) return "audio";
  if (/\.(jpe?g|png|webp|gif|heic)$/.test(name)) return "image";
  return "document";
}

/**
 * Icon + label for a document/image choice.
 * @param {any} stream
 * @returns {string}
 */
function documentLabel(stream) {
  const kind = classify(stream);
  const icon = kind === "video" ? "🎬" : kind === "audio" ? "🎵" : kind === "image" ? "🖼" : "📄";
  const name = String(stream?.filename ?? stream?.name ?? "").trim();
  const mime = String(stream?.mimeType ?? "");
  const pretty = name || mime.split("/").pop() || "file";
  return `${icon} ${pretty}`.slice(0, 40);
}

function heightOf(stream) {
  const direct = Number(stream?.height);
  if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
  const fromResolution = /^(\d+)x(\d+)$/.exec(String(stream?.resolution ?? ""));
  if (fromResolution) return Number(fromResolution[2]);
  const fromQuality = /^(\d{3,4})p?$/.exec(String(stream?.quality ?? ""));
  if (fromQuality) return Number(fromQuality[1]);
  return null;
}

function bitrateKbps(stream) {
  const n = Number(stream?.bitrate);
  if (!Number.isFinite(n) || n <= 0) return null;
  // TypeTube reports bits per second.
  return Math.round(n / 1000);
}

/**
 * File extension for a mime type.
 * @param {string} mimeType
 * @returns {string}
 */
export function extensionFor(mimeType) {
  const value = String(mimeType ?? "").toLowerCase();
  if (value.includes("webm")) return "webm";
  if (value.includes("m4a") || value.includes("mp4a")) return "m4a";
  // audio/mp4 is an .m4a container, video/mp4 is an .mp4
  if (value.includes("mp4")) return value.startsWith("audio/") ? "m4a" : "mp4";
  if (value.includes("mpeg") || value.includes("mp3")) return "mp3";
  if (value.includes("ogg") || value.includes("opus")) return "ogg";
  if (value.includes("wav")) return "wav";
  if (value.includes("flac")) return "flac";
  if (value.includes("zip")) return "zip";
  if (value.includes("pdf")) return "pdf";
  if (value.includes("jpeg")) return "jpg";
  if (value.includes("png")) return "png";
  if (value.includes("webp")) return "webp";
  if (value.includes("gif")) return "gif";
  if (value.includes("json")) return "json";
  if (value.includes("msword")) return "doc";
  if (value.includes("wordprocessingml")) return "docx";
  if (value.includes("spreadsheetml")) return "xlsx";
  if (value.includes("presentationml")) return "pptx";
  if (value.includes("text/plain")) return "txt";
  return "bin";
}

/**
 * Safe, short filename for the uploaded file.
 * @param {string} title
 * @param {string} mimeType
 * @returns {string}
 */
export function fileName(title, mimeType, explicit) {
  const given = String(explicit ?? "").trim();
  if (given) {
    const safe = given.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim().slice(0, 80);
    if (safe) return /\.[a-z0-9]{1,5}$/i.test(safe) ? safe : `${safe}.${extensionFor(mimeType)}`;
  }
  const base = String(title ?? "media")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60) || "media";
  return `${base}.${extensionFor(mimeType)}`;
}
