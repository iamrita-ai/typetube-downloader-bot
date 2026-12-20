// Direct file links — any host, not just the supported platforms.
//
// A link like
//   https://du2.devuploads.com/d/<token>/Stuart_Bray_-_Broken_.m4b
// is not a YouTube/Instagram/Drive page: it *is* the file. Sending it to a
// resolver is meaningless, and that is why such links used to end in
// "I could not read that link".
//
// Two ways in:
//   1. the URL ends in a known media/archive extension  -> handle it directly,
//   2. the resolver could not handle the link           -> sniff the content type
// and handle it directly if the server answers with bytes.
//
// A web page (text/html) is never treated as a file, so ordinary links keep
// going through the resolvers.

import { fetch } from "sdk";
import { timeoutSignal } from "./env.js";

/** Extension -> kind. Anything not listed is sniffed from the content type. */
const EXTENSIONS = {
  // video
  mp4: "video", m4v: "video", mkv: "video", webm: "video", mov: "video", avi: "video", ts: "video", m3u8: "video",
  // audio
  mp3: "audio", m4a: "audio", m4b: "audio", aac: "audio", opus: "audio", ogg: "audio", oga: "audio",
  flac: "audio", wav: "audio", mka: "audio", wma: "audio", amr: "audio",
  // image
  jpg: "image", jpeg: "image", png: "image", webp: "image", gif: "image", bmp: "image", heic: "image", avif: "image",
  // everything else is a document
  zip: "document", rar: "document", "7z": "document", tar: "document", gz: "document", xz: "document",
  pdf: "document", epub: "document", mobi: "document", djvu: "document",
  apk: "document", apks: "document", xapk: "document", exe: "document", dmg: "document", iso: "document",
  doc: "document", docx: "document", xls: "document", xlsx: "document", ppt: "document", pptx: "document",
  txt: "document", srt: "document", vtt: "document", json: "document", csv: "document",
};

const KNOWN_HOSTS = [
  "youtube.com", "youtu.be", "instagram.com", "tiktok.com", "twitter.com", "x.com",
  "soundcloud.com", "spotify.com", "facebook.com", "fb.watch", "jiosaavn.com", "saavn.dev",
  "vimeo.com", "dailymotion.com", "reddit.com", "twitch.tv", "pinterest.com", "threads.net",
  "drive.google.com", "docs.google.com",
];

/**
 * Extension of a URL path, lower-cased, ignoring the query string.
 * @param {string} url
 * @returns {string}
 */
export function extensionOf(url) {
  try {
    const path = new URL(String(url)).pathname;
    const match = /\.([a-z0-9]{1,5})$/i.exec(path);
    return match ? match[1].toLowerCase() : "";
  } catch {
    return "";
  }
}

/**
 * Is this URL itself a file? (Extension first, host second — a YouTube link that
 * happens to end in `.php` is still a YouTube link.)
 * @param {string} url
 * @returns {"video"|"audio"|"image"|"document"|null}
 */
export function looksLikeFile(url) {
  const value = String(url ?? "");
  if (!/^https?:\/\//i.test(value)) return null;
  let host = "";
  try {
    host = new URL(value).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
  if (KNOWN_HOSTS.some((known) => host === known || host.endsWith(`.${known}`))) return null;
  const ext = extensionOf(value);
  return ext && EXTENSIONS[ext] ? EXTENSIONS[ext] : null;
}

/**
 * Kind implied by a content type.
 * @param {string} mimeType
 * @returns {"video"|"audio"|"image"|"document"|null}
 */
export function kindFromMime(mimeType) {
  const mime = String(mimeType ?? "").toLowerCase();
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("text/html") || mime.startsWith("application/xhtml")) return null;
  if (mime.startsWith("application/") || mime.startsWith("text/")) return "document";
  return null;
}

/**
 * Filename from `Content-Disposition`, or the last path segment.
 * @param {any} response
 * @param {string} url
 * @returns {string}
 */
export function fileNameFrom(response, url) {
  const disposition = String(response?.headers?.get?.("content-disposition") ?? "");
  const encoded = /filename\*=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1];
  const plain = /filename="?([^";]+)"?/i.exec(disposition)?.[1];
  const candidate = encoded || plain;
  if (candidate) return safeName(decodeURIComponent(candidate));
  try {
    const last = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "");
    if (last) return safeName(last);
  } catch {
    /* fall through */
  }
  return "file";
}

/**
 * @param {string} name
 * @returns {string}
 */
function safeName(name) {
  return String(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim().slice(0, 80) || "file";
}

/**
 * Look at a URL and decide whether it is a downloadable file.
 * HEAD first (cheap); a one-byte ranged GET when the server refuses HEAD.
 * @param {string} url
 * @returns {Promise<{ok: true, kind: string, mimeType: string, filename: string, size: number|null}
 *          | {ok: false, code: string, message: string}>}
 */
export async function probeDirect(url) {
  let response = null;
  let method = "HEAD";
  try {
    response = await fetch(url, { method: "HEAD", headers: { accept: "*/*" }, signal: timeoutSignal(12000) });
  } catch {
    response = null;
  }

  if (!response || !response.ok) {
    method = "GET";
    try {
      response = await fetch(url, {
        headers: { accept: "*/*", range: "bytes=0-0" },
        signal: timeoutSignal(12000),
      });
    } catch (error) {
      return { ok: false, code: "UNREACHABLE", message: String(error?.message ?? error) };
    }
  }

  if (!response || (!response.ok && response.status !== 206)) {
    return { ok: false, code: `HTTP_${response?.status ?? 0}`, message: "the host refused the probe" };
  }

  const mimeType = String(response.headers?.get?.("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const filename = fileNameFrom(response, url);
  const declared = extensionOf(url) || filename.split(".").pop() || "";
  const byExtension = EXTENSIONS[String(declared).toLowerCase()] ?? null;
  const byMime = kindFromMime(mimeType);
  const kind = byExtension ?? byMime;

  if (!kind) {
    return {
      ok: false,
      code: "NOT_A_FILE",
      message: `${method} answered ${mimeType || "no content type"} — that is a page, not a file`,
    };
  }

  return { ok: true, kind, mimeType: mimeType || "application/octet-stream", filename, size: sizeOf(response) };
}

/**
 * @param {any} response
 * @returns {number|null}
 */
function sizeOf(response) {
  const direct = Number(response?.headers?.get?.("content-length"));
  if (Number.isFinite(direct) && direct > 1) return direct;
  const range = /\/(\d+)\s*$/.exec(String(response?.headers?.get?.("content-range") ?? ""));
  if (range) {
    const total = Number(range[1]);
    if (Number.isFinite(total) && total > 0) return total;
  }
  return null;
}

/**
 * A direct link as a normal `resolve` payload, so nothing downstream needs to
 * know the difference.
 * @param {string} url
 * @returns {Promise<{ok: true, data: any, engine: string} | {ok: false, code: string, message: string}>}
 */
export async function resolveDirect(url) {
  const probe = await probeDirect(url);
  if (!probe.ok) return probe;

  let host = "file";
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    /* keep the default */
  }

  const title = probe.filename.replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[._]+/g, " ").trim() || "file";
  return {
    ok: true,
    engine: "direct",
    data: {
      platform: host,
      title,
      duration: 0,
      thumbnail: "",
      videoStreams: [],
      audioStreams: [],
      documents: [
        {
          url,
          mimeType: probe.mimeType,
          filename: probe.filename,
          kind: probe.kind,
          size: probe.size ?? undefined,
        },
      ],
    },
  };
}

export const _internals = { EXTENSIONS, KNOWN_HOSTS };
