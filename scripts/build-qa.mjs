// QA build (npm run build:qa): `astro build` with QA_TEST_SITEKEY=1, so the quote form's Turnstile widget uses
// Cloudflare's always-pass TEST sitekey and works on 127.0.0.1 with the test secrets (scripts/lib/turnstile-test.mjs).
// Never deploy this build: run `npm run build` first (qa:all does that at the end).
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const isWin = process.platform === "win32";
const r = spawnSync(isWin ? "npx.cmd" : "npx", ["astro", "build"], {
  cwd: resolve(import.meta.dirname, ".."), stdio: "inherit", shell: isWin, env: { ...process.env, QA_TEST_SITEKEY: "1" },
});
process.exit(r.status ?? 1);
