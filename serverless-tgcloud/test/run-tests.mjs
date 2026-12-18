#!/usr/bin/env node
// Local test runner: installs a stub `sdk` into node_modules/sdk (never
// committed) so the Serverless modules can be imported and exercised on Node.
//   npm test            -> unit + end-to-end flow tests
// The real platform provides `sdk` itself; nothing here is deployed.

import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const sdkDir = join(root, "node_modules", "sdk");

mkdirSync(sdkDir, { recursive: true });
writeFileSync(
  join(sdkDir, "package.json"),
  `${JSON.stringify({ name: "sdk", version: "0.0.0-local-stub", type: "module", main: "index.js" }, null, 2)}\n`,
);
copyFileSync(join(root, "test", "sdk-stub.mjs"), join(sdkDir, "index.js"));

const child = spawn(process.execPath, ["--test", "test/"], { cwd: root, stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 1));
