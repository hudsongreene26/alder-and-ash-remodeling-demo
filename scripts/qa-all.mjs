// Every QA script in one command (Prompt 09):  npm run qa:all
// Prints one PASS/FAIL line per script and nothing else; details stay in each script's report files in the brief
// folder's qa/, and each script's console output goes to qa/qa-all-logs/<script>.log.
// Order: build:qa (test sitekey), the two static checks, the browser capture scripts against one local `wrangler dev --local` on :8787
// (throwaway state and env file outside the repo, Cloudflare's documented always-pass Turnstile TEST secret), then
// the suites that start their own Workers (qa:worker, qa:notify, qa:e2e), then a normal build so dist/ holds the real
// sitekey again ("dist sitekey" line).
// A script FAILS when it exits non-zero, or when its JSON report holds a failed check: `pass: false` anywhere,
// tests passed below total, or a non-empty consoleErrors list. Exit code 1 if any line is FAIL.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { TEST_SECRET } from "./lib/turnstile-test.mjs";

const SITE = resolve(import.meta.dirname, "..");
const OUT = process.env.QA_DIR ?? "../brief/qa";
const LOGS = join(OUT, "qa-all-logs");
mkdirSync(LOGS, { recursive: true });
const isWin = process.platform === "win32";
const npm = isWin ? "npm.cmd" : "npm";
const PORT = 8787;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run one npm script; returns { code, ms }. Output goes to the log file only. */
function runScript(name, env = {}) {
  return new Promise((done) => {
    const t0 = Date.now();
    const p = spawn(npm, ["run", name], { cwd: SITE, shell: isWin, env: { ...process.env, ...env } });
    let out = "";
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { out += d; });
    p.on("close", (code) => { writeFileSync(join(LOGS, `${name.replace(":", "-")}.log`), out); done({ code, ms: Date.now() - t0 }); });
  });
}

/** Failed checks inside a JSON report written by this run. */
function reportProblems(file, since) {
  const p = join(OUT, file);
  if (!existsSync(p)) return [`${file} missing`];
  if (statSync(p).mtimeMs < since) return [`${file} not updated`];
  const problems = [];
  const walk = (v, path) => {
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}[${i}]`)); return; }
    if (!v || typeof v !== "object") return;
    if (v.pass === false) problems.push(`${path || "report"}: pass false`);
    if (Array.isArray(v.consoleErrors) && v.consoleErrors.length) problems.push(`${path}.consoleErrors: ${v.consoleErrors.length}`);
    if (v.tests && typeof v.tests.passed === "number" && v.tests.passed !== v.tests.total) problems.push(`tests ${v.tests.passed}/${v.tests.total}`);
    for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
  };
  walk(JSON.parse(readFileSync(p, "utf8")), "");
  return problems;
}

let anyFail = false;
function line(name, ok, note = "") {
  if (!ok) anyFail = true;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(16)}${note}`);
}
async function step(name, { report, env } = {}) {
  const since = Date.now();
  const { code, ms } = await runScript(name, env);
  const problems = report ? reportProblems(report, since) : [];
  const ok = code === 0 && problems.length === 0;
  line(name, ok, `${(ms / 1000).toFixed(0)} s${report ? `  (${report})` : ""}${ok ? "" : `  exit ${code}${problems.length ? `; ${problems.slice(0, 3).join("; ")}` : ""}`}`);
}

// ---------- local server for the capture scripts ----------
const TMP = mkdtempSync(join(tmpdir(), "qa-all-"));
let server;
async function startServer() {
  const env = join(TMP, "test.env");
  writeFileSync(env, `IP_HASH_SALT=${randomBytes(32).toString("base64")}\nPHOTO_LINK_SECRET=${randomBytes(32).toString("base64")}\nTURNSTILE_SECRET=${TEST_SECRET.pass}\n`);
  const state = join(TMP, "state");
  execFileSync(isWin ? "npx.cmd" : "npx", ["wrangler", "d1", "migrations", "apply", "alder-and-ash-leads", "--local", "--persist-to", `"${state}"`],
    { cwd: SITE, shell: isWin, stdio: "ignore", env: { ...process.env, CI: "1" } });
  server = spawn(isWin ? "npx.cmd" : "npx", ["wrangler", "dev", "--local", "--port", String(PORT), "--persist-to", `"${state}"`, "--env-file", `"${env}"`,
    "--show-interactive-dev-session=false"], { cwd: SITE, shell: isWin, stdio: "ignore", env: { ...process.env, CI: "1" } });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(BASE + "/")).ok) return true; } catch {}
    await sleep(500);
  }
  return false;
}
function stopServer() {
  if (!server) return;
  try { isWin ? execFileSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" }) : server.kill("SIGTERM"); } catch {}
  server = undefined;
}

try {
  await step("build:qa");      // test sitekey in the page (Cloudflare's always-pass key works on 127.0.0.1)
  await step("check:sync");
  await step("check:animations");
  const up = await startServer();
  line("wrangler dev", up, up ? `  ${BASE} (for the capture scripts)` : "  did not start");
  if (up) {
    await step("qa:capture");
    await step("qa:hero", { report: "hero-report.json" });
    await step("qa:sections", { report: "sections-report.json" });
    await step("qa:gallery", { report: "gallery-report.json" });
    await step("qa:sellability", { report: "sellability-report.json" });
    await step("qa:quote", { report: "quote-report.json" });
  }
  stopServer();
  await step("qa:worker", { report: "worker-report.json" });
  await step("qa:notify", { report: "notify-report.json" });
  await step("qa:e2e", { report: "e2e-report.json" });
} finally {
  stopServer();
  // Leave dist/ deployable: a normal build with the real sitekey, checked, so a deploy after QA never ships the test key.
  await step("build");
  const html = existsSync(join(SITE, "dist/index.html")) ? readFileSync(join(SITE, "dist/index.html"), "utf8") : "";
  const key = html.match(/"sitekey":"([^"]+)"/)?.[1] ?? "none";
  line("dist sitekey", key !== "none" && !/^[123]x0{20}/.test(key), `  ${key} (dist/ ready to deploy)`);
  try { rmSync(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch {}
}
process.exitCode = anyFail ? 1 : 0;
