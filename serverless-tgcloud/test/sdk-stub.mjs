// A stand-in for the platform `sdk`, used only by the local test runner.
// It records every Bot API call and serves canned HTTP responses so the whole
// flow (message -> button -> task -> delivery) can be exercised on Node.

/** @type {{calls: any[], http: any[], files: any[], tasks: any[], store: Map<string, any>, config: any}} */
export const world = {
  calls: [],
  http: [],
  files: [],
  tasks: [],
  store: new Map(),
  config: {
    resolveBody: null,
    resolveStatus: 200,
    cdn: {},
    botApiError: null,
    richFails: false,
    resolveByHost: {},
    sendPhotoFails: false,
    widgetFails: false,
    fileContent: null,
    relay: null,
  },
};

export function reset(overrides = {}) {
  world.calls.length = 0;
  world.http.length = 0;
  world.files.length = 0;
  world.tasks.length = 0;
  world.store.clear();
  Object.assign(world.config, {
    resolveBody: null,
    resolveStatus: 200,
    cdn: {},
    botApiError: null,
    richFails: false,
    resolveByHost: {},
    sendPhotoFails: false,
    widgetFails: false,
    fileContent: null,
    relay: null,
    ...overrides,
  });
  globalThis.__TT_STUB__ = world;
}

reset();

// --- Bot API ---------------------------------------------------------------
export class BotApiError extends Error {
  constructor(method, code, description, parameters) {
    super(`${method}: ${description}`);
    this.name = "BotApiError";
    this.method = method;
    this.code = code;
    this.description = description;
    this.parameters = parameters ?? {};
  }
}

let messageIdCursor = 1000;

const BOT_METHODS = [
  "sendMessage",
  "sendRichMessage",
  "editMessageText",
  "editMessageCaption",
  "editMessageReplyMarkup",
  "sendPhoto",
  "sendVideo",
  "sendAudio",
  "sendAnimation",
  "deleteMessage",
  "answerCallbackQuery",
  "getMe",
];

function callBotApi(method, params) {
  world.calls.push({ method, params });
  const configured =
    typeof world.config.botApiError === "function"
      ? world.config.botApiError(method, params)
      : world.config.botApiError;
  const failure = configured;
  if (failure && failure.method === method) {
    const limited = typeof failure.remaining === "number";
    if (!limited || failure.remaining > 0) {
      if (limited) failure.remaining -= 1;
      throw new BotApiError(method, failure.code, failure.description, failure.parameters);
    }
  }
  if (method === "sendWidget" && world.config.widgetFails) {
    throw new BotApiError(method, 400, "Bad Request: widgets are not available");
  }
  if (method === "sendRichMessage" && world.config.richFails) {
    throw new BotApiError(method, 400, "Bad Request: rich messages are not supported");
  }
  if (method === "sendPhoto" && world.config.sendPhotoFails) {
    throw new BotApiError(method, 400, "Bad Request: wrong file identifier/HTTP URL specified");
  }
  if (method === "getFileContent") return world.config.fileContent ?? "";
  if (method === "deleteMessage" || method === "answerCallbackQuery") return true;
  if (
    method === "editMessageReplyMarkup" ||
    method === "editMessageCaption" ||
    method === "editMessageText" ||
    method === "editMessageWidgetData"
  ) {
    return true;
  }
  return { message_id: (messageIdCursor += 1), chat: { id: params?.chat_id } };
}

export const api = new Proxy(
  {},
  {
    get(_target, method) {
      if (typeof method !== "string") return undefined;
      return async (params) => callBotApi(method, params);
    },
  },
);

export { BOT_METHODS };

// --- HTTP ------------------------------------------------------------------
class Response {
  constructor({ status = 200, headers = {}, body = null, text = null, chunks = null }) {
    this.status = status;
    this.ok = status >= 200 && status < 300;
    this.statusText = String(status);
    this.headers = {
      get: (name) => headers[String(name).toLowerCase()] ?? null,
      has: (name) => String(name).toLowerCase() in headers,
      keys: () => Object.keys(headers),
      entries: () => Object.entries(headers),
    };
    this._body = body;
    this._text = text;
    this._chunks = chunks;
    this.bodyUsed = false;
    this._stream = null;
  }

  _consume() {
    if (this.bodyUsed) throw new TypeError("body used already");
    this.bodyUsed = true;
  }

  async text() {
    this._consume();
    if (this._text !== null) return this._text;
    if (this._body !== null) return JSON.stringify(this._body);
    return "";
  }

  async json() {
    return JSON.parse(await this.text());
  }

  get body() {
    if (!this._stream) {
      const self = this;
      this._stream = (async function* generate() {
        for (const chunk of self._chunks ?? []) yield chunk;
      })();
    }
    return this._stream;
  }
}

export async function fetch(url, init = {}) {
  const method = String(init?.method ?? "GET").toUpperCase();
  world.http.push({ url, method, headers: init?.headers ?? {} });

  if (String(url).includes("/relay")) {
    const relay = world.config.relay ?? { status: 202, body: { ok: true, max_mb: 2000 } };
    return new Response({
      status: relay.status ?? 202,
      headers: { "content-type": "application/json" },
      body: relay.body ?? { ok: true },
    });
  }

  if (url.includes("/resolve") || url.includes("/auth/token")) {
    const cfg = world.config;
    const host = String(url).split("/")[2] ?? "";
    const perHost = cfg.resolveByHost?.[host];
    if (perHost) {
      if (perHost.status && perHost.status !== 200) {
        const error = { success: false, error: { code: perHost.code ?? "UNAUTHORIZED", message: "bad key" } };
        return new Response({ status: perHost.status, headers: { "content-type": "application/json" }, body: error });
      }
      return new Response({
        status: 200,
        headers: { "content-type": "application/json" },
        body: perHost.body ?? { ok: true, data: { token: "tok_1" } },
      });
    }
    if (cfg.resolveStatus !== 200) {
      const error = { success: false, error: { code: "UNAUTHORIZED", message: "bad key" } };
      return new Response({ status: cfg.resolveStatus, headers: { "content-type": "application/json" }, body: error });
    }
    return new Response({
      status: 200,
      headers: { "content-type": "application/json" },
      body: cfg.resolveBody ?? { ok: true, data: { token: "tok_1" } },
    });
  }

  const entry = world.config.cdn[url] ?? {};
  const size = entry.size ?? 0;
  const meta = {
    ...(entry.type ? { "content-type": entry.type } : {}),
    ...(entry.disposition ? { "content-disposition": entry.disposition } : {}),
  };

  if (method === "HEAD") {
    const headers = { ...(size ? { "content-length": String(size) } : {}), ...meta };
    return new Response({ status: entry.status ?? 200, headers });
  }

  if (size === 0) {
    const headers = { ...(entry.contentRange ? { "content-range": entry.contentRange } : {}), ...meta };
    return new Response({ status: 206, headers, chunks: [new Uint8Array(1)] });
  }

  const chunkSize = entry.chunkSize ?? 1 << 20;
  const chunks = [];
  let remaining = size;
  while (remaining > 0) {
    const n = Math.min(chunkSize, remaining);
    chunks.push(new Uint8Array(n).fill(7));
    remaining -= n;
  }
  return new Response({
    status: 200,
    headers: { "content-length": String(size), ...meta },
    chunks,
  });
}

// --- storage ---------------------------------------------------------------
function makeStore() {
  return {
    async get(key) {
      return world.store.has(key) ? world.store.get(key) : null;
    },
    async getMany(keys) {
      return keys.map((key) => (world.store.has(key) ? world.store.get(key) : null));
    },
    async set(key, value) {
      world.store.set(key, value);
      return true;
    },
    async add(key, value) {
      if (world.store.has(key)) return false;
      world.store.set(key, value);
      return true;
    },
    async replace(key, value) {
      if (!world.store.has(key)) return false;
      world.store.set(key, value);
      return true;
    },
    async delete(key) {
      return world.store.delete(key);
    },
    async incr(key, delta = 1) {
      const next = (world.store.get(key) ?? 0) + delta;
      world.store.set(key, next);
      return next;
    },
    async compareAndSwap(key, expected, value) {
      const current = world.store.has(key) ? world.store.get(key) : null;
      if (current !== expected) return { ok: false, value: current };
      world.store.set(key, value);
      return { ok: true, value };
    },
  };
}

export const kv = makeStore();
export const cache = makeStore();

// --- tasks -----------------------------------------------------------------
export const tasks = {
  async enqueue(name, input, options) {
    world.tasks.push({ name, input, options: options ?? {} });
    return undefined;
  },
};

// --- files -----------------------------------------------------------------
export class InputFile {
  constructor(bytes, filename, extra = {}) {
    this.bytes = bytes;
    this.filename = filename;
    this.type = extra.type ?? "application/octet-stream";
    world.files.push({ filename, type: this.type, length: bytes.length });
  }
}
