// Google Drive (and Docs/Sheets/Slides) support.
//
// Drive is not a "platform" the resolver knows: a `drive.google.com/file/d/<id>`
// URL is an HTML page, not a stream. Two things make it work here:
//   1. the page is turned into a direct-download URL (`drive.usercontent.google.com`),
//      including the `confirm`/`uuid` token Google demands for files over ~100 MB,
//   2. the result is handed to the normal pipeline as a *document*, so the same
//      routing (≤19 MB by URL, ≤28 MB streamed, refuse above) applies.
//
// Docs/Sheets/Slides are exported server-side by Google, so they need no download
// at all: /export?format=… answers with a real file.

import { fetch } from "sdk";
import { timeoutSignal } from "./env.js";

const ID_PATTERNS = [
  /\/file\/d\/([\w-]{10,})/,
  /\/document\/d\/([\w-]{10,})/,
  /\/spreadsheets\/d\/([\w-]{10,})/,
  /\/presentation\/d\/([\w-]{10,})/,
  /[?&]id=([\w-]{10,})/,
];

/** Which Google product a URL points at. */
const EXPORTS = {
  document: { format: "docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  spreadsheets: { format: "xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  presentation: { format: "pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
};

/**
 * @param {string} url
 * @returns {boolean}
 */
export function isGoogleDrive(url) {
  return /^https?:\/\/(drive|docs)\.google\.com\//i.test(String(url ?? ""));
}

/**
 * @param {string} url
 * @returns {{id: string, product: string|null, kind: "file"|"export"|"folder"}|null}
 */
export function parseDriveUrl(url) {
  const value = String(url ?? "");
  if (!isGoogleDrive(value)) return null;
  if (/\/drive\/folders\//i.test(value)) return { id: "", product: null, kind: "folder" };
  const product = /\/document\/d\//i.test(value)
    ? "document"
    : /\/spreadsheets\/d\//i.test(value)
      ? "spreadsheets"
      : /\/presentation\/d\//i.test(value)
        ? "presentation"
        : null;
  for (const pattern of ID_PATTERNS) {
    const match = pattern.exec(value);
    if (match) return { id: match[1], product, kind: product ? "export" : "file" };
  }
  return null;
}

/**
 * The URL that actually returns bytes, for a given file id and (optional) tokens.
 * @param {string} id
 * @param {{confirm?: string, uuid?: string}} [tokens]
 * @returns {string}
 */
export function directUrl(id, tokens = {}) {
  const params = new URLSearchParams({ id, export: "download" });
  if (tokens.confirm) params.set("confirm", tokens.confirm);
  if (tokens.uuid) params.set("uuid", tokens.uuid);
  return `https://drive.usercontent.google.com/download?${params.toString()}`;
}

/**
 * Ask Google for the confirmation tokens it uses on files over ~100 MB.
 * Returns `{confirm, uuid}` when the page asks for them, `{}` otherwise.
 * @param {string} initialUrl
 * @returns {Promise<{confirm?: string, uuid?: string, filename?: string}>}
 */
export async function confirmTokens(initialUrl) {
  let response;
  try {
    response = await fetch(initialUrl, { headers: { accept: "text/html,*/*" }, signal: timeoutSignal(15000) });
  } catch {
    return {};
  }
  const disposition = response.headers?.get?.("content-disposition") ?? "";
  const filename = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1];
  const isHtml = String(response.headers?.get?.("content-type") ?? "").includes("text/html");
  if (!isHtml) {
    return filename ? { filename: decodeURIComponent(filename) } : {};
  }
  const html = await response.text().catch(() => "");
  const confirm = /name="confirm"\s+value="([^"]+)"/i.exec(html)?.[1] ?? /confirm=([0-9A-Za-z_-]{4,})/.exec(html)?.[1];
  const uuid = /name="uuid"\s+value="([^"]+)"/i.exec(html)?.[1];
  const name = /<title>([^<]+)<\/title>/i.exec(html)?.[1];
  return {
    ...(confirm ? { confirm } : {}),
    ...(uuid ? { uuid } : {}),
    ...(filename ? { filename } : name && !/Google Drive/i.test(name) ? { filename: name } : {}),
  };
}

/**
 * Turn a Drive/Docs link into the same `resolve` payload shape the rest of the
 * bot already understands, so no downstream code needs to know about Drive.
 * @param {string} url
 * @returns {Promise<{ok: true, data: any, engine: string}
 *          | {ok: false, code: string, message: string}>}
 */
export async function resolveDrive(url) {
  const parsed = parseDriveUrl(url);
  if (!parsed) return { ok: false, code: "NOT_DRIVE", message: "not a Google Drive link" };
  if (parsed.kind === "folder") {
    return {
      ok: false,
      code: "DRIVE_FOLDER",
      message: "Folders cannot be downloaded — open the file and share its link.",
    };
  }

  if (parsed.kind === "export" && parsed.product) {
    const spec = EXPORTS[parsed.product];
    return {
      ok: true,
      engine: "google-export",
      data: {
        platform: "Google Docs",
        title: `${parsed.product} ${parsed.id.slice(0, 6)}`,
        duration: 0,
        thumbnail: "",
        videoStreams: [],
        audioStreams: [],
        documents: [
          {
            url: `https://docs.google.com/${parsed.product}/d/${parsed.id}/export?format=${spec.format}`,
            mimeType: spec.mimeType,
            filename: `${parsed.product}.${spec.format}`,
            kind: "document",
          },
        ],
      },
    };
  }

  const first = directUrl(parsed.id);
  const tokens = await confirmTokens(first);
  const finalUrl = tokens.confirm || tokens.uuid ? directUrl(parsed.id, tokens) : first;

  return {
    ok: true,
    engine: "google-drive",
    data: {
      platform: "Google Drive",
      title: tokens.filename ? tokens.filename.replace(/\.[a-z0-9]{1,5}$/i, "") : `drive-${parsed.id.slice(0, 6)}`,
      duration: 0,
      thumbnail: "",
      videoStreams: [],
      audioStreams: [],
      documents: [
        {
          url: finalUrl,
          mimeType: mimeFromName(tokens.filename) ?? "application/octet-stream",
          filename: tokens.filename ?? `drive-${parsed.id.slice(0, 6)}`,
          kind: "document",
        },
      ],
    },
  };
}

/**
 * @param {string|undefined} name
 * @returns {string|null}
 */
function mimeFromName(name) {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(String(name ?? ""))?.[1]?.toLowerCase();
  const map = {
    zip: "application/zip",
    rar: "application/vnd.rar",
    "7z": "application/x-7z-compressed",
    pdf: "application/pdf",
    apk: "application/vnd.android.package-archive",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif",
    mp4: "video/mp4",
    mkv: "video/x-matroska",
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    txt: "text/plain",
  };
  return ext ? map[ext] ?? null : null;
}

export const _internals = { mimeFromName, ID_PATTERNS };
