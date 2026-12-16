# TypeTube Node bridge

Lets the Python bot use the **JavaScript** SDK
[`typetube`](https://github.com/botstelegram7-cmyk/typetube) — the **no-API-key**
engine that sits between the keyed TypeTube engine and yt-dlp.

```
TypeTube (Python SDK, API key)  →  typetube (Node SDK, public tier)  →  yt-dlp
```

The public cluster grants access automatically per IP (currently ~60 resolves/min
and ~1,500 resolves/day) — no key, no signup. That is why it is the ideal second
line of defence: if the keyed engine is down or unconfigured, downloads keep
working.

## Why a separate Node process?

`typetube` on npm is JavaScript-only and has no CLI entry point. So the bot spawns
one short-lived `node` process per job and talks to it over **NDJSON on stdout**:

```
in  (argv[2]): {"url":"…","kind":"video","quality":"720p","output":"/tmp/x/video.mp4"}
out (stdout) : {"type":"meta","title":"…","duration":212,…}
               {"type":"progress","downloaded":10485760,"total":52428800,"percent":20,"speed":3145728}
               {"type":"done","output":"/tmp/x/video.mp4","size":52428800,…}
```

Exit codes: `0` ok · `1` engine error · `2` policy rejection (too large / too long) ·
`3` terminated (user cancel).

The Python side maps those events into the same `Progress` object the ETA card
uses, so the user sees identical output regardless of which engine did the work.

## Install

```bash
# Docker: already done by the Dockerfile
npm install --omit=dev --prefix bridge/typetube_node

# Termux / VPS / local
pkg install nodejs            # Android
sudo apt install nodejs npm   # Debian/Ubuntu
cd bridge/typetube_node && npm install --omit=dev
```

Without `node` (or without `node_modules`), the engine reports itself unavailable,
`/engines` explains why, and the chain simply continues to yt-dlp.

## Manual test

```bash
node bridge/typetube_node/index.mjs '{"url":"https://youtu.be/dQw4w9WgXcQ","kind":"audio","output":"/tmp/test.m4a"}'
```
