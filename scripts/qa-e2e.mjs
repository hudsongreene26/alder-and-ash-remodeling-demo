// End-to-end acceptance suite (Prompt 09). Drives the real page in headless Chrome against `wrangler dev --local`
// with Cloudflare's documented Turnstile TEST keys (scripts/lib/turnstile-test.mjs).
// Usage (after `npm run build`):  npm run qa:e2e
//
// Local Workers (each with its own throwaway D1/R2 state and throwaway env file outside the repo, deleted afterwards):
//   main  :8801  demo, always-pass test secret          (cases 1-7, 9, 11)
//   block :8802  demo, always-fail test secret, then the "token already spent" test secret (case 4)
//   down  :8803  demo, siteverify pointed at a closed local port via QA_TURNSTILE_VERIFY_URL (case 7)
//   live  :8804  `--var SITE_MODE:live`, QA_FAKE_DELIVERY=ok (fake working adapter, sends nothing) (cases 8, 9)
// Calls to Cloudflare: the Turnstile widget (test sitekeys) in the browser and siteverify (test secrets) from the
// Worker. Nothing else leaves the machine; no email is sent.
// Writes to the brief folder's qa/: e2e-report.json, e2e-report.md, e2e-wrangler-log.txt and the captures
// e2e-step3-widget-1440.png, e2e-step3-widget-390.png, e2e-widget-error-1440.png, e2e-429-1440.png, e2e-privacy-1440.png.
// Exit code 1 if any case fails.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readdirSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { launch, sleep } from "./lib/cdp.mjs";
import { TEST_SITEKEY, TEST_SECRET, DUMMY_TOKEN, TOKEN_FIELD } from "./lib/turnstile-test.mjs";

const SITE = resolve(import.meta.dirname, "..");
const OUT = process.env.QA_DIR ?? "../brief/qa";
mkdirSync(OUT, { recursive: true });
const TMP = mkdtempSync(join(tmpdir(), "qa-e2e-"));
const isWin = process.platform === "win32";
const cfg = (await import("../src/config/quote.config.json", { with: { type: "json" } })).default;
const MSG = cfg.messages;
const COPY = {
  rateLimited: "You have sent several requests. Please try again later or call (507) 555-0142.",
  turnstile: "We could not check that you are a person. Please try again.",
  server: "Something went wrong. Your answers are still here. Try again or call (507) 555-0142.",
};
const save = (file, data) => { writeFileSync(join(OUT, file), data); return file; };
const rows = [];
const report = { generated: new Date().toISOString(), rows, notes: [] };
let log = "";
const pii = new Set();               // personal-looking strings sent in the run: must never appear in the logs
// Prompt 09b: a token made only of letters, digits and . - _ = + / (the old rule rejected = + /).
const CHARSET_TOKEN = "0.Ab9-cD_eF=gH+iJ/kL0.zZ-9_==+/";
const secrets = new Set([DUMMY_TOKEN, CHARSET_TOKEN, ...Object.values(TEST_SECRET)]);   // tokens and secrets: same rule
const consoleMsgs = [];
const origins = new Set();

// ---------- the real Worker code, bundled for Node (case 8 composes the live emails with it) ----------
const BUNDLE = join(TMP, "notify.mjs");
await build({
  stdin: { contents: `export { deliverLead } from "./src/worker/lib/notify.js"; export { addressOk } from "./src/worker/lib/messages.js"; export { checkTurnstile } from "./src/worker/lib/turnstile.js";`, resolveDir: SITE, loader: "js" },
  bundle: true, format: "esm", platform: "neutral", outfile: BUNDLE, logLevel: "error",
});
const W = await import(pathToFileURL(BUNDLE).href);

// ---------- servers ----------
const servers = {};
const PHOTO_SECRET = randomBytes(32).toString("base64");
[PHOTO_SECRET].forEach((s) => secrets.add(s));
function envFile(name, vars) {
  const p = join(TMP, `${name}.env`);
  for (const v of Object.values(vars)) if (String(v).length >= 20) secrets.add(String(v));
  writeFileSync(p, Object.entries(vars).map(([k, v]) => `${k}=${v}\n`).join(""));
  return p;
}
const salt = () => { const s = randomBytes(32).toString("base64"); secrets.add(s); return s; };
const wranglerCli = (args) => execFileSync(isWin ? "npx.cmd" : "npx", ["wrangler", ...args], { cwd: SITE, encoding: "utf8", shell: isWin, env: { ...process.env, CI: "1" } });
const stateDir = (name) => join(TMP, `state-${name}`);
async function startServer(name, { port, live = false, env }) {
  const state = stateDir(name);
  if (!existsSync(state)) wranglerCli(["d1", "migrations", "apply", "alder-and-ash-leads", "--local", "--persist-to", `"${state}"`]);
  const args = ["wrangler", "dev", "--local", "--port", String(port), "--persist-to", `"${state}"`, "--env-file", `"${env}"`,
    "--show-interactive-dev-session=false", ...(live ? ["--var", "SITE_MODE:live"] : [])];
  const proc = spawn(isWin ? "npx.cmd" : "npx", args, { cwd: SITE, shell: isWin, env: { ...process.env, CI: "1" } });
  proc.stdout.on("data", (d) => { log += String(d); });
  proc.stderr.on("data", (d) => { log += String(d); });
  const base = `http://127.0.0.1:${port}`;
  servers[name] = { proc, base, state, port };
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(base + "/")).ok) return servers[name]; } catch {}
    await sleep(500);
  }
  throw new Error(`wrangler dev (${name}) did not start`);
}
function stopServer(name) {
  const s = servers[name];
  if (!s) return;
  try { isWin ? execFileSync("taskkill", ["/pid", String(s.proc.pid), "/T", "/F"], { stdio: "ignore" }) : s.proc.kill("SIGTERM"); } catch {}
  delete servers[name];
}

// ---------- storage (read-only, straight from the local D1 / R2 files) ----------
const sqliteIn = (dir) => { try { const f = readdirSync(dir).find((x) => /^[0-9a-f]{64}\.sqlite$/.test(x)); return f ? join(dir, f) : null; } catch { return null; } };
function q(name, kind, sql, ...a) {
  const file = sqliteIn(join(stateDir(name), kind === "r2" ? "v3/r2/miniflare-R2BucketObject" : "v3/d1/miniflare-D1DatabaseObject"));
  if (!file) return [];
  const h = new DatabaseSync(file, { readOnly: true });
  try { return h.prepare(sql).all(...a); } finally { h.close(); }
}
const counts = (name) => ({
  leads: q(name, "d1", "SELECT COUNT(*) AS n FROM quote_leads")[0]?.n ?? 0,
  photos: q(name, "d1", "SELECT COUNT(*) AS n FROM quote_photos")[0]?.n ?? 0,
  objects: q(name, "r2", "SELECT COUNT(*) AS n FROM _mf_objects")[0]?.n ?? 0,
});
const lead = (name, ref) => q(name, "d1", "SELECT * FROM quote_leads WHERE reference = ?", ref)[0];
// A tiny D1 stand-in over the local file, for running the Worker's own deliverLead() in Node (case 8). Writes are dropped.
function d1Shim(name) {
  const file = sqliteIn(join(stateDir(name), "v3/d1/miniflare-D1DatabaseObject"));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => { const h = new DatabaseSync(file, { readOnly: true }); try { return h.prepare(sql).get(...args) ?? null; } finally { h.close(); } },
    all: async () => { const h = new DatabaseSync(file, { readOnly: true }); try { return { results: h.prepare(sql).all(...args) }; } finally { h.close(); } },
    run: async () => ({ meta: { changes: 0 } }),
  });
  return { prepare: (sql) => stmt(sql) };
}

// ---------- requests ----------
let ipN = 10;
const nextIp = () => { const ip = `192.0.2.${ipN++}`; pii.add(ip); return ip; };
const JPEG = (n = 3000, fill = 7) => { const b = new Uint8Array(n).fill(fill); b.set([0xff, 0xd8, 0xff, 0xe0]); return b; };
const PNG = (n = 3000) => { const b = new Uint8Array(n).fill(9); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b; };
const WEBP = (n = 3000) => { const b = new Uint8Array(n).fill(3); b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]); return b; };
const BASE_FIELDS = {
  services: ["kitchen"], details: "Replace the cabinets and move the sink.", budget: "25-50k", timing: "1-3-months",
  name: "Taylor Endtoend", email: "taylor.endtoend@example.com", phone: "", contactMethod: "email", consent: "yes", website: "",
};
function body(over = {}, photos = [], token = DUMMY_TOKEN) {
  const f = { ...BASE_FIELDS, ...over };
  const fd = new FormData();
  for (const [k, v] of Object.entries(f)) {
    if (v === undefined) continue;
    for (const x of Array.isArray(v) ? v : [v]) {
      fd.append(k, x);
      if (typeof x === "string" && x.length >= 6 && ["name", "email", "phone", "details", "website"].includes(k)) pii.add(x);
    }
  }
  for (const p of photos) { fd.append("photos", new Blob([p.data], { type: p.type ?? "image/jpeg" }), p.name); pii.add(p.name); }
  if (token !== null) fd.append(TOKEN_FIELD, token);       // null: no token field at all
  return fd;
}
async function post(server, fd, { ip = nextIp() } = {}) {
  const res = await fetch(`${servers[server].base}/api/quote`, { method: "POST", body: fd, headers: { "CF-Connecting-IP": ip } });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, retryAfter: res.headers.get("retry-after") };
}
async function waitFor(fn, ms = 10000) {
  for (let t = 0; t < ms; t += 200) { const v = fn(); if (v) return v; await sleep(200); }
  return fn();
}
const cron = (server, time) => fetch(`${servers[server].base}/cdn-cgi/local/scheduled?cron=${encodeURIComponent("17 * * * *")}&time=${time}`);

// ---------- browser ----------
let cport = 9500;
const VP = { 1440: { w: 1440, h: 900, mobile: false }, 768: { w: 768, h: 1024, mobile: false }, 390: { w: 390, h: 844, mobile: true } };
/** Open the page; optional sitekey override (patched into the page data before the form module loads). */
async function page(server, { w = 1440, sitekey, path = "/" } = {}) {
  const b = await launch({ port: cport++ });
  b.on((m) => {
    if (m.method === "Runtime.exceptionThrown") consoleMsgs.push({ level: "exception", text: m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text });
    if (m.method === "Runtime.consoleAPICalled" && ["error", "warning", "warn", "assert"].includes(m.params.type)) consoleMsgs.push({ level: m.params.type, text: m.params.args.map((a) => a.value ?? a.description).join(" ").slice(0, 300) });
    if (m.method === "Network.requestWillBeSent") { try { origins.add(new URL(m.params.request.url).origin); } catch {} }
  });
  await b.send("Network.enable");
  await b.viewport(VP[w]);
  await b.load(servers[server].base + path);
  if (sitekey) await b.evaluate(`(() => { const c = document.querySelector("[data-q-copy]"); const j = JSON.parse(c.textContent); j.turnstile.sitekey = ${JSON.stringify(sitekey)}; c.textContent = JSON.stringify(j); return true; })()`);
  return b;
}
// Runs inside the page: $ queries the quote section; wait(ms).
const E = (b, js) => b.evaluate(`(async () => { const r = document.getElementById("quote"); const $ = (s) => r.querySelector(s);
  const wait = (ms) => new Promise((x) => setTimeout(x, ms)); ${js} })()`);
const OPEN = `document.documentElement.style.scrollBehavior = "auto"; scrollTo(0, r.getBoundingClientRect().top + scrollY - 40);
  for (let i = 0; i < 100 && r.dataset.qReady !== "true"; i++) await wait(50);
  const c = document.querySelector("[data-callbar]"); if (c) c.style.visibility = "hidden";`;
// A fetch wrapper for /api/quote: sets the test IP header, records statuses / Retry-After / tokens, optionally
// rewrites the outgoing FormData (cases the real form cannot produce).
const WRAP = (ip, mutateSrc = "null") => `window.__e2e = { log: [], tokens: [] };
  { const of = window.fetch; const mutate = ${mutateSrc};
    window.fetch = async (u, o = {}) => {
      if (!String(u).includes("/api/quote")) return of(u, o);
      const h = new Headers(o.headers); h.set("CF-Connecting-IP", ${JSON.stringify(ip)});
      window.__e2e.tokens.push(o.body?.get?.("${TOKEN_FIELD}") ?? null);
      if (mutate) await mutate(o.body);
      const res = await of(u, { ...o, headers: h });
      window.__e2e.log.push({ status: res.status, retryAfter: res.headers.get("retry-after") });
      return res;
    }; }`;
const FILES = (specs) => `(() => { const dt = new DataTransfer();
  for (const s of ${JSON.stringify(specs)}) { const b = s.text != null ? new TextEncoder().encode(s.text) : new Uint8Array(s.size); if (s.head) b.set(s.head); dt.items.add(new File([b], s.name, { type: s.type })); }
  const inp = $("[data-upload-input]"); inp.files = dt.files; inp.dispatchEvent(new Event("change", { bubbles: true })); })();`;
const TO_STEP3 = (f = {}) => `${OPEN}
  $('input[name="services"][value="${f.service ?? "kitchen"}"]').click(); $("[data-q-submit]").click(); await wait(100);
  $("#q-details").value = ${JSON.stringify(f.details ?? "End to end: new counters and a tiled backsplash.")};
  ${f.budget === false ? "" : `$('[data-value="10-25k"]').click(); $('[data-value="asap"]').click();`}
  ${f.photos ? FILES(f.photos) : ""}
  $("[data-q-submit]").click(); await wait(150);`;
const FILL3 = (f = {}) => `$("#q-name").value = ${JSON.stringify(f.name ?? "Morgan Browser")}; $("#q-email").value = ${JSON.stringify(f.email ?? "morgan.browser@example.com")};
  $("#q-phone").value = ${JSON.stringify(f.phone ?? "")}; if (!$("#q-consent").checked) $("#q-consent").click();`;
const WAIT_TOKEN = `for (let i = 0; i < 200 && $("[data-q-submit]").getAttribute("aria-disabled") === "true"; i++) await wait(100);
  const tokenReady = $("[data-q-submit]").getAttribute("aria-disabled") !== "true";`;
const SEND_AND_WAIT = `$("[data-q-submit]").click();
  for (let i = 0; i < 150; i++) { await wait(100); if (!$("[data-q-success]").hidden || !$("[data-q-server-error]").hidden || !$("[data-q-rate-limit]").hidden
    || $("[data-q-ts-err]").textContent || (window.__e2e.log.length && !$("[data-q-submit]").classList.contains("is-busy"))) break; }
  await wait(200);`;
const UI_STATE = `({ step: [...r.querySelectorAll("[data-step]")].find((s) => !s.hidden)?.dataset.step ?? null,
  success: !$("[data-q-success]").hidden, serverError: !$("[data-q-server-error]").hidden, rateLimit: !$("[data-q-rate-limit]").hidden,
  rateText: $("[data-q-rate-limit] .alert__text")?.textContent.replace(/^Error: /, "").trim(), botMsg: $("[data-q-ts-err]").textContent,
  button: $("[data-q-submit]").textContent, ref: ($("[data-q-sum-ref]").textContent.match(/AA-\\d{4,5}/) || [])[0] || null,
  preview: !!document.querySelector(".qpreview"), fetches: window.__e2e?.log ?? [], tokens: (window.__e2e?.tokens ?? []).length,
  name: $("#q-name").value, email: $("#q-email").value, details: $("#q-details").value })`;
const cardClip = `(() => { const r = document.querySelector("[data-q-card]").getBoundingClientRect(); return { x: Math.floor(r.left + scrollX), y: Math.floor(r.top + scrollY), width: Math.ceil(r.width), height: Math.ceil(r.height) }; })()`;
// Chrome does not paint Cloudflare's cross-origin iframe outside the viewport, so the viewport is made tall enough for
// the card and the card is scrolled to the top before the capture (width unchanged).
async function capture(b, file, w = 1440, clipJs = cardClip) {
  const h = await b.evaluate(`Math.ceil(document.querySelector("[data-q-card]").getBoundingClientRect().height) + 48`);
  await b.viewport({ ...VP[w], h: Math.max(VP[w].h, h) });
  await b.evaluate(`(document.documentElement.style.scrollBehavior = "auto", scrollTo(0, document.querySelector("[data-q-card]").getBoundingClientRect().top + scrollY - 24), true)`);
  await sleep(800);
  const clip = await b.evaluate(clipJs);
  save(file, Buffer.from((await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...clip, scale: 1 } })).data, "base64"));
  await b.viewport(VP[w]);
  return file;
}

// ---------- case runner ----------
const cases = [];
function kase(id, name, expected, fn) { cases.push({ id, name, expected, fn }); }
async function run(c) {
  const t0 = Date.now();
  try {
    const r = await c.fn();
    const pass = r.pass !== false;
    rows.push({ id: c.id, case: c.name, expected: c.expected, observed: r.observed, pass, ms: Date.now() - t0, detail: r.detail });
  } catch (e) {
    rows.push({ id: c.id, case: c.name, expected: c.expected, observed: `ERROR: ${String(e?.message ?? e).slice(0, 400)}`, pass: false, ms: Date.now() - t0 });
  }
  const last = rows[rows.length - 1];
  process.stdout.write(`${last.pass ? "PASS" : "FAIL"}  ${last.id}  ${last.case}\n`);
}
const ok = (cond, observed, detail) => ({ pass: Boolean(cond), observed, detail });

// ======================================================================================================
// 1. Valid submission through the real form, two photos
kase("1", "Valid submission with two photos (real form, 1440)",
  "Success UI; 1 D1 row; 2 R2 objects; preview panel; notify_status 'preview'; UI reference = D1 reference", async () => {
    const before = counts("main");
    const b = await page("main");
    try {
      const out = await E(b, `${WRAP(nextIp())} ${TO_STEP3({ photos: [{ name: "e2e-kitchen.jpg", size: 5000, head: [0xff, 0xd8, 0xff, 0xe0], type: "image/jpeg" }, { name: "e2e-wall.png", size: 4000, head: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], type: "image/png" }] })}
        ${FILL3({ name: "Avery Twophotos", email: "avery.twophotos@example.com" })}
        const disabledBeforeToken = $("[data-q-submit]").getAttribute("aria-disabled");
        ${WAIT_TOKEN} ${SEND_AND_WAIT} return { ...${UI_STATE}, disabledBeforeToken, tokenReady };`);
      ["Avery Twophotos", "avery.twophotos@example.com", "e2e-kitchen.jpg", "e2e-wall.png", "End to end: new counters"].forEach((s) => pii.add(s));
      const after = counts("main");
      const row = out.ref ? lead("main", out.ref) : null;
      const delta = { leads: after.leads - before.leads, photos: after.photos - before.photos, objects: after.objects - before.objects };
      const observed = `success=${out.success}, D1 +${delta.leads} row (photo_count ${row?.photo_count}), R2 +${delta.objects}, panel=${out.preview}, notify_status=${row?.notify_status}, UI ${out.ref} = D1 ${row?.reference}; Send aria-disabled before token: ${out.disabledBeforeToken}`;
      return ok(out.success && delta.leads === 1 && delta.objects === 2 && row?.photo_count === 2 && out.preview && row?.notify_status === "preview" && row?.reference === out.ref && out.disabledBeforeToken === "true",
        observed, { out, delta });
    } finally { b.close(); }
  });

// ======================================================================================================
// 2. Each validation error: through the real form where the client lets it through, otherwise the same request
//    with the field changed on its way out (the client blocks it); plus the plain direct POST.
const FIELD_STEP = { services: 1, details: 2, budget: 2, timing: 2, photos: 2, name: 3, email: 3, phone: 3, contactMethod: 3, consent: 3 };
const fieldCases = [
  ["services missing", { services: [] }, null, "services", MSG.services],
  ["services unknown key", { services: ["roof"] }, null, "services", MSG.services],
  ["services duplicated", { services: ["kitchen", "kitchen"] }, null, "services", MSG.services],
  ["services more than 5", { services: ["kitchen", "bathroom", "addition", "basement", "other", "kitchen"] }, null, "services", MSG.services],
  ["details under 10 characters", { details: "too short" }, null, "details", MSG.details],
  ["details over 2000 characters", { details: "x".repeat(2001) }, null, "details", MSG.detailsLong],
  ["budget not an option", { budget: "1m-plus" }, null, "budget", MSG.option],
  ["timing not an option", { timing: "yesterday" }, null, "timing", MSG.option],
  ["name empty", { name: "   " }, null, "name", MSG.name],
  ["name over 100 characters", { name: "N".repeat(101) }, null, "name", MSG.nameLong],
  ["email invalid", { email: "robin@" }, null, "email", MSG.email],
  ["email with a space", { email: "robin tester@example.com" }, null, "email", MSG.email],
  ["email over 254 characters", { email: `${"a".repeat(250)}@example.com` }, null, "email", MSG.email],
  ["phone under 10 digits", { phone: "(507) 555" }, null, "phone", MSG.phoneShort],
  ["phone over 15 digits", { phone: "+1 507 555 0142 0142 99" }, null, "phone", MSG.phoneLong, "form"],
  ["phone with letters", { phone: "507-555-CALL" }, null, "phone", MSG.phoneShort],
  ["contactMethod not an option", { contactMethod: "pigeon" }, null, "contactMethod", MSG.option],
  ["Phone call chosen with no phone", { contactMethod: "phone", phone: "" }, null, "phone", MSG.phoneNeeded],
  ["consent missing", { consent: null }, null, "consent", MSG.consent],
  ["text file renamed .jpg", {}, [{ name: "notes.jpg", text: "just some text, not a photo at all", type: "image/jpeg" }], "photos", MSG.photoType, "form"],
  ["photo of 8 MB + 1 byte", {}, [{ name: "big.jpg", size: cfg.maxPhotoBytes + 1, head: [0xff, 0xd8, 0xff, 0xe0], type: "image/jpeg" }], "photos", MSG.photoSize],
  ["sixth photo", {}, Array.from({ length: 6 }, (_, i) => ({ name: `p${i}.webp`, size: 3000, head: [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], type: "image/webp" })), "photos", MSG.photoCount],
  ["zero-byte photo", {}, [{ name: "empty.jpg", size: 0, type: "image/jpeg" }], "photos", MSG.photoType, "form"],
];
const MSG_OF = {
  services: `$("#q-services-err").hidden ? "" : $("#q-services-err").textContent`,
  details: `$("#q-details").closest(".textarea").classList.contains("textarea--error") ? $("#q-details").closest(".textarea").querySelector(".textarea__msg").textContent : ""`,
  name: `$("#q-name").closest(".field").classList.contains("field--error") ? $("#q-name").closest(".field").querySelector(".field__msg").textContent : ""`,
  email: `$("#q-email").closest(".field").classList.contains("field--error") ? $("#q-email").closest(".field").querySelector(".field__msg").textContent : ""`,
  phone: `$("#q-phone").closest(".field").classList.contains("field--error") ? $("#q-phone").closest(".field").querySelector(".field__msg").textContent : ""`,
  consent: `$(".checkbox__err").hidden ? "" : $(".checkbox__err").textContent`,
  photos: `$(".upload__hint").classList.contains("upload__meta--error") ? $(".upload__hint").textContent : ""`,
  budget: `"(no message slot) aria-invalid=" + [...r.querySelectorAll('[data-q-single="budget"]')].every((c) => c.getAttribute("aria-invalid") === "true")`,
  timing: `"(no message slot) aria-invalid=" + [...r.querySelectorAll('[data-q-single="timing"]')].every((c) => c.getAttribute("aria-invalid") === "true")`,
  contactMethod: `"(no message slot) aria-invalid=" + [...r.querySelectorAll('input[name="contactMethod"]')].every((c) => c.getAttribute("aria-invalid") === "true")`,
};
kase("2", "Each validation error (23 cases from Prompt 07): direct POST and through the page",
  "Direct POST: 422 with that one field's message, nothing stored. Page: the server's message under the right field, form back on that field's step", async () => {
    const lines = [];
    let allOk = true;
    const before = counts("main");
    for (const [label, over, photos, field, message, via = "mutate"] of fieldCases) {
      // a) plain direct POST
      const direct = await post("main", body(Object.fromEntries(Object.entries(over).map(([k, v]) => [k, v === null ? undefined : v])),
        (photos ?? []).map((p) => ({ name: p.name, data: p.text != null ? new TextEncoder().encode(p.text) : (() => { const x = new Uint8Array(p.size); if (p.head) x.set(p.head); return x; })(), type: p.type }))));
      const directOk = direct.status === 422 && JSON.stringify(direct.json) === JSON.stringify({ ok: false, errors: { [field]: message } });
      // b) the page
      const b = await page("main");
      let ui;
      try {
        if (via === "form") {
          ui = await E(b, `${WRAP(nextIp())} ${TO_STEP3({ photos: photos ?? undefined })} ${FILL3({ phone: over.phone })}
            ${WAIT_TOKEN} ${SEND_AND_WAIT} return { ...${UI_STATE}, msg: ${MSG_OF[field]} };`);
        } else {
          const mutate = `async (fd) => { const over = ${JSON.stringify(over)};
            for (const [k, v] of Object.entries(over)) { fd.delete(k); if (v !== null) for (const x of [].concat(v)) fd.append(k, x); }
            const photos = ${JSON.stringify(photos)};
            if (photos) { fd.delete("photos"); for (const s of photos) { const bb = s.text != null ? new TextEncoder().encode(s.text) : new Uint8Array(s.size); if (s.head) bb.set(s.head); fd.append("photos", new File([bb], s.name, { type: s.type })); } } }`;
          ui = await E(b, `${WRAP(nextIp(), mutate)} ${TO_STEP3()} ${FILL3()} ${WAIT_TOKEN} ${SEND_AND_WAIT} return { ...${UI_STATE}, msg: ${MSG_OF[field]} };`);
        }
      } finally { b.close(); }
      const noSlot = ["budget", "timing", "contactMethod"].includes(field);
      const msgOk = noSlot ? ui.msg.endsWith("aria-invalid=true") : ui.msg === message;
      const stepOk = ui.step === String(FIELD_STEP[field]);
      const status = ui.fetches[0]?.status;
      const pass = directOk && status === 422 && msgOk && stepOk;
      if (!pass) allOk = false;
      lines.push({ case: label, via: via === "form" ? "real form" : "page, field changed on the way out", direct: direct.status, page: status, step: ui.step, shown: noSlot ? ui.msg : ui.msg === message ? "exact message" : ui.msg, pass });
    }
    const storedNothing = JSON.stringify(counts("main")) === JSON.stringify(before);
    report.validation = lines;
    const viaForm = lines.filter((l) => l.via === "real form").length;
    return ok(allOk && storedNothing, `${lines.filter((l) => l.pass).length}/${lines.length} pass (${viaForm} through the real form, ${lines.length - viaForm} with the field changed in the outgoing request); nothing stored: ${storedNothing}. Budget, timing and contact method have no message slot in the design: the chips get aria-invalid`, lines);
  });

// ======================================================================================================
// 3. Photo limits in the UI
kase("3", "Wrong file type, oversize file, sixth photo (real form)",
  "Rejected in the UI with the exact copy; only the 5 valid photos are sent and stored", async () => {
    const before = counts("main");
    const b = await page("main");
    try {
      const out = await E(b, `${WRAP(nextIp())} ${TO_STEP3()}
        $("[data-q-back]").click(); await wait(100);
        ${FILES([{ name: "kitchen.heic", size: 3000, type: "image/heic" }, { name: "huge.jpg", size: cfg.maxPhotoBytes + 1, head: [0xff, 0xd8, 0xff, 0xe0], type: "image/jpeg" }])}
        ${FILES(Array.from({ length: 6 }, (_, i) => ({ name: `ok-${i}.jpg`, size: 3000, head: [0xff, 0xd8, 0xff, 0xe0], type: "image/jpeg" })))}
        await wait(100);
        const rowsTxt = [...r.querySelectorAll(".upload__row")].map((x) => ({ name: x.querySelector(".upload__name").textContent, meta: x.querySelector(".upload__meta").textContent }));
        $("[data-q-submit]").click(); await wait(150);
        ${FILL3({ name: "Photo Limits", email: "photo.limits@example.com" })} ${WAIT_TOKEN} ${SEND_AND_WAIT}
        return { rows: rowsTxt, ...${UI_STATE} };`);
      ["Photo Limits", "photo.limits@example.com", "kitchen.heic", "huge.jpg"].forEach((s) => pii.add(s));
      const msg = (n) => out.rows.find((x) => x.name === n)?.meta;
      const after = counts("main");
      const delta = { leads: after.leads - before.leads, objects: after.objects - before.objects };
      const row = out.ref ? lead("main", out.ref) : null;
      const copyOk = msg("kitchen.heic") === MSG.photoType && msg("huge.jpg") === MSG.photoSize && msg("ok-5.jpg") === MSG.photoCount;
      return ok(copyOk && out.success && delta.objects === 5 && row?.photo_count === 5,
        `type: "${msg("kitchen.heic")}"; size: "${msg("huge.jpg")}"; sixth: "${msg("ok-5.jpg")}"; submitted: success=${out.success}, stored photo_count ${row?.photo_count}, R2 +${delta.objects}`, out.rows);
    } finally { b.close(); }
  });

// ======================================================================================================
// 4. Bot cases
kase("4", "Bot cases: no token, bad token, always-fail secret, spent token, letters/digits/.-_=+/ token reaches siteverify; honeypot; real form with a failing check",
  "403 {ok:false, code:\"turnstile\"} and nothing stored; not counted toward the rate limit; honeypot: fake 200, nothing stored; page shows the bot-check message", async () => {
    const r = {};
    const ip = nextIp();
    const before = counts("main");
    r.noToken = await post("main", body({}, [{ name: "bot1.jpg", data: JPEG() }], null), { ip });
    r.emptyToken = await post("main", body({}, [], ""), { ip });
    r.badToken = await post("main", body({}, [], "not a token <script>"), { ip });
    r.longToken = await post("main", body({}, [], "A".repeat(2049)), { ip });
    for (let i = 0; i < 4; i++) await post("main", body({}, [], null), { ip });     // 8 rejected requests from one IP ...
    const afterRejected = await post("main", body(), { ip });                          // ... then a good one still goes through
    const mainAfter = counts("main");
    r.honeypot = await post("main", body({ website: "https://spam.example" }, [{ name: "hp.jpg", data: JPEG() }]));
    const afterHp = counts("main");
    // always-fail secret, then the "token already spent" secret, on the block server
    const bBefore = counts("block");
    r.failSecret = await post("block", body({}, [{ name: "bot2.jpg", data: JPEG() }]));
    // Prompt 09b: a token using letters, digits and . - _ = + / passes our own format check and reaches siteverify.
    // (a) over HTTP to the always-fail secret: 403 from Cloudflare; (b) over HTTP to the "down" Worker (siteverify at a
    // closed local port): 503, which only happens after the fetch is attempted (a format rejection would be 403 first);
    // (c) the Worker's own checkTurnstile() in Node with fetch recorded: one call to siteverify carrying this exact
    // token, reason "failed" (Cloudflare's answer), not "malformed" (ours).
    r.charsetToken = await post("block", body({}, [], CHARSET_TOKEN));
    const charsetDown = await post("down", body({}, [], CHARSET_TOKEN));
    const charsetPath = await (async () => {
      const realFetch = globalThis.fetch, calls = [];
      globalThis.fetch = async (url, init) => { calls.push({ url: String(url), sentToken: init?.body?.get?.("response") === CHARSET_TOKEN }); const res = await realFetch(url, init); calls.at(-1).status = res.status; return res; };
      try {
        const fd = new FormData(); fd.append(TOKEN_FIELD, CHARSET_TOKEN);
        const result = await W.checkTurnstile(fd, { TURNSTILE_SECRET: TEST_SECRET.fail });
        return { result, calls };
      } finally { globalThis.fetch = realFetch; }
    })();
    report.charsetToken = { token: CHARSET_TOKEN, httpBlock: `${r.charsetToken.status} ${r.charsetToken.text}`, httpDown: `${charsetDown.status} ${charsetDown.text}`, checkTurnstile: charsetPath };
    stopServer("block"); await sleep(1500);
    await startServer("block", { port: 8802, env: envFile("block-spent", { IP_HASH_SALT: salt(), TURNSTILE_SECRET: TEST_SECRET.spent }) });
    r.spentToken = await post("block", body());
    const bAfter = counts("block");
    // the real form against the always-fail secret, and the always-fail sitekey in the browser
    const bp = await page("block");
    let formOut, widgetOut;
    try {
      formOut = await E(bp, `${WRAP(nextIp())} ${TO_STEP3()} ${FILL3({ name: "Blocked Visitor", email: "blocked.visitor@example.com" })} ${WAIT_TOKEN} ${SEND_AND_WAIT} return ${UI_STATE};`);
    } finally { bp.close(); }
    const wp = await page("main", { sitekey: TEST_SITEKEY.block });
    try {
      widgetOut = await E(wp, `${TO_STEP3()} ${FILL3()} for (let i = 0; i < 100 && !$("[data-q-ts-err]").textContent; i++) await wait(100); await wait(1500);
        return { msg: $("[data-q-ts-err]").textContent, sendDisabled: $("[data-q-submit]").getAttribute("aria-disabled"), boxH: $("[data-q-ts]").getBoundingClientRect().height };`);
      await wp.evaluate(`(document.querySelector("[data-q-ts]").scrollIntoView({ block: "center" }), true)`);
      await sleep(300);
      report.captures = { ...report.captures, widgetError: await capture(wp, "e2e-widget-error-1440.png") };
    } finally { wp.close(); }
    pii.add("Blocked Visitor"); pii.add("blocked.visitor@example.com");
    const is403 = (x) => x.status === 403 && JSON.stringify(x.json) === JSON.stringify({ ok: false, code: "turnstile" });
    const charsetOk = is403(r.charsetToken) && charsetDown.status === 503
      && charsetPath.result.ok === false && charsetPath.result.reason === "failed" && charsetPath.calls.length === 1
      && charsetPath.calls[0].url === "https://challenges.cloudflare.com/turnstile/v0/siteverify" && charsetPath.calls[0].sentToken && charsetPath.calls[0].status === 200;
    const pass = ["noToken", "emptyToken", "badToken", "longToken", "failSecret", "spentToken"].every((k) => is403(r[k])) && charsetOk
      && mainAfter.leads - before.leads === 1 && afterRejected.status === 200
      && r.honeypot.status === 200 && r.honeypot.json?.ok === true && JSON.stringify(afterHp) === JSON.stringify(mainAfter)
      && bAfter.leads === bBefore.leads && bAfter.objects === bBefore.objects
      && formOut.botMsg === COPY.turnstile && formOut.fetches[0]?.status === 403 && !formOut.serverError && formOut.name === "Blocked Visitor"
      && widgetOut.msg === COPY.turnstile && widgetOut.sendDisabled === "true";
    return ok(pass, `no token ${r.noToken.status}, empty ${r.emptyToken.status}, bad ${r.badToken.status}, 2049 chars ${r.longToken.status}, always-fail secret ${r.failSecret.status}, spent token ${r.spentToken.status}, letters/digits/.-_=+/ token ${r.charsetToken.status} at always-fail secret, ${charsetDown.status} with siteverify down, checkTurnstile() in Node: ${charsetPath.calls.length} siteverify call(s) with this token (HTTP ${charsetPath.calls[0]?.status}), reason "${charsetPath.result.reason}" (all {ok:false,code:"turnstile"}: ${["noToken", "emptyToken", "badToken", "longToken", "failSecret", "spentToken"].every((k) => is403(r[k]))}); nothing stored; after 8 rejected requests the same IP still saves (${afterRejected.status}); honeypot ${r.honeypot.status} ok:${r.honeypot.json?.ok}, nothing stored; real form vs always-fail secret: ${formOut.fetches[0]?.status}, message under widget, answers kept; always-fail sitekey: message shown, Send aria-disabled=${widgetOut.sendDisabled}`,
      { statuses: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, `${v.status} ${v.text}`])), formOut, widgetOut });
  });

// ======================================================================================================
// 5. Rate limit
kase("5", "Rate limit: five saved requests, the sixth through the real form",
  "Sixth shows the 429 message above the step 3 buttons; Retry-After present; answers kept", async () => {
    const ip = nextIp();
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await post("main", body(), { ip })).status);
    const b = await page("main");
    try {
      const out = await E(b, `${WRAP(ip)} ${TO_STEP3()} ${FILL3({ name: "Riley Ratelimit", email: "riley.ratelimit@example.com" })} ${WAIT_TOKEN} ${SEND_AND_WAIT}
        const alert = $("[data-q-rate-limit]"), actions = $(".quote__actions");
        return { ...${UI_STATE}, alertAboveButtons: alert.compareDocumentPosition(actions) === Node.DOCUMENT_POSITION_FOLLOWING && alert.getBoundingClientRect().bottom <= actions.getBoundingClientRect().top,
          role: alert.getAttribute("role") };`);
      pii.add("Riley Ratelimit"); pii.add("riley.ratelimit@example.com");
      await b.evaluate(`(document.querySelector("[data-q-rate-limit]").scrollIntoView({ block: "center" }), true)`);
      await sleep(200);
      report.captures = { ...report.captures, rateLimit: await capture(b, "e2e-429-1440.png") };
      const f = out.fetches[0] ?? {};
      return ok(statuses.join() === "200,200,200,200,200" && f.status === 429 && Number(f.retryAfter) > 0 && out.rateLimit && out.rateText === COPY.rateLimited
        && !out.serverError && out.alertAboveButtons && out.name === "Riley Ratelimit" && out.step === "3",
        `first five: ${statuses.join(", ")}; sixth: ${f.status}, Retry-After ${f.retryAfter} s; message "${out.rateText}" (role=${out.role}) above the buttons: ${out.alertAboveButtons}; server-error state shown: ${out.serverError}; answers kept: ${out.name === "Riley Ratelimit"}; button "${out.button}"`, out);
    } finally { b.close(); }
  });

// ======================================================================================================
// 6. Interactive challenge
kase("6", "Interactive challenge (test sitekey that forces it), solved headless",
  "Send stays unavailable until the challenge is solved; then the request goes through", async () => {
    const b = await page("main", { sitekey: TEST_SITEKEY.interactive });
    try {
      await E(b, `${WRAP(nextIp())} ${TO_STEP3()} ${FILL3({ name: "Ira Interactive", email: "ira.interactive@example.com" })} $("[data-q-ts]").scrollIntoView({ block: "center" }); return true;`);
      pii.add("Ira Interactive"); pii.add("ira.interactive@example.com");
      await sleep(5000);
      const waiting = await E(b, `$("[data-q-submit]").click(); await wait(300); return { disabled: $("[data-q-submit]").getAttribute("aria-disabled"), fetches: window.__e2e.log.length };`);
      // Click the challenge's checkbox (inside Cloudflare's iframe) with a real mouse event at its position.
      const rect = await b.evaluate(`(() => { const r = document.querySelector("[data-q-ts]").getBoundingClientRect(); return { x: r.left, y: r.top, h: r.height }; })()`);
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", { type, x: rect.x + 30, y: rect.y + rect.h / 2, button: "left", clickCount: 1 });
      const out = await E(b, `${WAIT_TOKEN} ${SEND_AND_WAIT} return { ...${UI_STATE}, tokenReady };`);
      return ok(waiting.disabled === "true" && waiting.fetches === 0 && out.tokenReady && out.success,
        `before solving (5 s): Send aria-disabled=${waiting.disabled}, pressing it sent ${waiting.fetches} requests; after a mouse click on the checkbox: token=${out.tokenReady}, submitted: success=${out.success} (${out.ref})`, { waiting, out });
    } finally { b.close(); }
  });

// ======================================================================================================
// 7. Server down, siteverify down
kase("7", "siteverify down, and the Worker down (real form)",
  "siteverify down: direct POST 503, nothing stored, page shows the server-error state; Worker down: server-error state; answers kept in both", async () => {
    const before = counts("down");
    const direct = await post("down", body());
    const b = await page("down");
    let viaPage;
    try {
      viaPage = await E(b, `${WRAP(nextIp())} ${TO_STEP3()} ${FILL3({ name: "Sam Siteverify", email: "sam.siteverify@example.com" })} ${WAIT_TOKEN} ${SEND_AND_WAIT} return ${UI_STATE};`);
    } finally { b.close(); }
    pii.add("Sam Siteverify"); pii.add("sam.siteverify@example.com");
    const after = counts("down");
    // Worker down: fill the form against main, stop main, then press Send.
    const p = await page("main");
    let down;
    try {
      await E(p, `${WRAP(nextIp())} ${TO_STEP3()} ${FILL3({ name: "Dana Downtime", email: "dana.downtime@example.com" })} ${WAIT_TOKEN} return true;`);
      pii.add("Dana Downtime"); pii.add("dana.downtime@example.com");
      stopServer("main");
      await sleep(1500);
      down = await E(p, `$("[data-q-submit]").click(); for (let i = 0; i < 200 && $("[data-q-server-error]").hidden; i++) await wait(100); return ${UI_STATE};`);
    } finally { p.close(); }
    const svOk = direct.status === 503 && after.leads === before.leads && viaPage.fetches[0]?.status === 503 && viaPage.serverError && viaPage.name === "Sam Siteverify" && viaPage.botMsg === "";
    const downOk = down.serverError && down.name === "Dana Downtime" && down.email === "dana.downtime@example.com" && down.button === "Try again";
    return ok(svOk && downOk, `siteverify down: direct POST ${direct.status} ${direct.text}, nothing stored; page: ${viaPage.fetches[0]?.status}, server-error state ${viaPage.serverError}, answers kept ${viaPage.name === "Sam Siteverify"}. Worker down: server-error state ${down.serverError}, answers kept ${down.name === "Dana Downtime"}, button "${down.button}"`, { direct: direct.text, viaPage, down });
  });

// ======================================================================================================
// 8. Live mode, fake working adapter
let liveRef;
kase("8", "Live mode with the fake working adapter (test env only)",
  "200 without preview; notify_status 'sent'; owner email composed with working private photo links; customer email to the visitor", async () => {
    const photos = [{ name: "live-a.jpg", data: JPEG(4000, 11) }, { name: "live-b.png", data: PNG(3500) }];
    const r = await post("live", body({ name: "Lee Liveowner", email: "lee.liveowner@example.com", details: "Live mode test: new basement bathroom." }, photos));
    liveRef = r.json?.reference;
    const row = await waitFor(() => { const x = lead("live", liveRef); return x?.notify_status === "sent" && x; });
    // Run the Worker's own deliverLead() in Node over the same D1 data and secret, with a capturing adapter.
    const captured = [];
    const capture = { name: "capture", deliver: async (m) => { captured.push(m); return { ok: true }; } };
    await W.deliverLead({ DB: d1Shim("live"), PHOTO_LINK_SECRET: PHOTO_SECRET }, row.id, { now: Date.now(), origin: servers.live.base, adapter: capture });
    const [owner, customer] = captured;
    const links = [...(owner?.text ?? "").matchAll(/http:\/\/127\.0\.0\.1:8804\/api\/photo\/[A-Za-z0-9._-]+/g)].map((m) => m[0]);
    links.forEach((l) => secrets.add(l.split("/").pop()));
    const fetched = [];
    for (const [i, l] of links.entries()) {
      const res = await fetch(l);
      const bytes = new Uint8Array(await res.arrayBuffer());
      fetched.push({ status: res.status, type: res.headers.get("content-type"), sameBytes: bytes.length === photos[i].data.length && bytes.every((v, j) => v === photos[i].data[j]) });
    }
    const pass = r.status === 200 && r.json.preview === undefined && row?.notify_status === "sent" && row.notify_attempts === 1
      && links.length === 2 && fetched.every((f) => f.status === 200 && f.sameBytes) && owner.replyTo === "lee.liveowner@example.com" && owner.addressesOk
      && customer?.to === "lee.liveowner@example.com" && customer.addressesOk && /We received your kitchen request/.test(customer.text);
    return ok(pass, `200, preview in response: ${r.json?.preview !== undefined}; notify_status ${row?.notify_status} (attempts ${row?.notify_attempts}); owner email: ${links.length} photo links, fetched ${fetched.map((f) => `${f.status} ${f.type}${f.sameBytes ? " same bytes" : " DIFFERENT"}`).join(", ")}; Reply-To is the visitor; customer email to the visitor: ${customer?.to === "lee.liveowner@example.com"}`,
      { reference: liveRef, ownerSubject: owner?.subject, customerSubject: customer?.subject, fetched });
  });

// ======================================================================================================
// 9. Cleanup and retry with a shifted clock
kase("9", "cleanupExpired and retryFailedNotifications, one run each with a shifted clock",
  "Demo Worker +8 days: every expired lead and its photos deleted. Live Worker +2 hours: a 'failed' lead is retried and sent", async () => {
    const mainBefore = counts("main");
    await cron("main", Date.now() + 8 * 86400000);
    await waitFor(() => counts("main").leads === 0, 15000);
    const mainAfter = counts("main");
    // Mark the live lead as failed once (through Wrangler, not by editing files), then run the hourly job 2 hours ahead.
    wranglerCli(["d1", "execute", "alder-and-ash-leads", "--local", "--persist-to", `"${stateDir("live")}"`, "--command",
      `"UPDATE quote_leads SET notify_status = 'failed', notify_attempts = 1, notify_error = 'owner:fake_fail' WHERE reference = '${liveRef}'"`]);
    await cron("live", Date.now() + 2 * 3600000);
    const row = await waitFor(() => { const x = lead("live", liveRef); return x?.notify_status === "sent" && x.notify_attempts === 2 && x; }, 15000);
    await sleep(500);
    const cleanupLog = log.match(/\{"evt":"cleanup","status":200[^}]*"deleted":[1-9][^}]*\}/g)?.pop();
    const retryLog = log.match(/\{"evt":"notify_retry","status":200[^}]*"retried":1[^}]*\}/g)?.pop();
    return ok(mainAfter.leads === 0 && mainAfter.objects === 0 && mainBefore.leads > 0 && row?.notify_attempts === 2,
      `demo: ${mainBefore.leads} leads / ${mainBefore.objects} R2 objects -> ${mainAfter.leads} / ${mainAfter.objects} (${cleanupLog}); live: failed lead -> ${row?.notify_status}, attempts ${row?.notify_attempts} (${retryLog})`, { mainBefore, mainAfter, cleanupLog, retryLog });
  });

// ======================================================================================================
// 11. Quality (run before 7, which stops the main Worker)
kase("11", "Quality: contrast, sideways scroll, CLS with the widget, console, third-party origins, keyboard and screen reader, first-screen weight",
  "Contrast >= 4.5; no sideways scroll at 390/768/1440; CLS 0 while the widget loads; no console errors (Turnstile test-key notes listed); only challenges.cloudflare.com besides the site; widget reachable by keyboard; first screen unchanged", async () => {
    const res = { widths: {} };
    const parse = (c) => c.match(/[\d.]+/g).slice(0, 3).map(Number);
    const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const ratio = (a, b) => { const [x, y] = [lum(parse(a)), lum(parse(b))].sort((m, n) => n - m); return +((x + 0.05) / (y + 0.05)).toFixed(2); };
    for (const w of [390, 768, 1440]) {
      const b = await page("main", { w });
      try {
        await b.evaluate(`window.__ls = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__ls.push({ v: e.value, input: e.hadRecentInput, t: e.startTime }); }).observe({ type: "layout-shift", buffered: true }); true`);
        const out = await E(b, `${WRAP(nextIp())} ${TO_STEP3()} const t3 = performance.now(); ${FILL3()} ${WAIT_TOKEN} await wait(1500);
          const box = $("[data-q-ts]").getBoundingClientRect();
          const shifts = window.__ls.filter((s) => s.t >= t3);
          $("[data-q-rate-limit]").hidden = false; $("[data-q-ts-err]").textContent = ${JSON.stringify(COPY.turnstile)};
          const sw = document.documentElement.scrollWidth;
          const card = getComputedStyle($("[data-q-card]")).backgroundColor;
          const err = getComputedStyle($("[data-q-ts-err]")).color;
          const alertText = getComputedStyle($("[data-q-rate-limit] .alert__text")).color, alertBg = getComputedStyle($("[data-q-rate-limit]")).backgroundColor;
          const scriptBeforeStep3 = window.__scriptAtStart;
          return { tokenReady, boxH: box.height, boxW: box.width, cardW: $("[data-q-card]").getBoundingClientRect().width,
            clsWidgetLoad: +shifts.filter((s) => !s.input).reduce((a, s) => a + s.v, 0).toFixed(5), shiftsAll: +shifts.reduce((a, s) => a + s.v, 0).toFixed(5),
            scrollWidth: sw, innerWidth, card, err, alertText, alertBg };`);
        res.widths[w] = { ...out, contrastBotMsg: ratio(out.err, out.card), contrastRateAlert: ratio(out.alertText, out.alertBg), sideways: out.scrollWidth > out.innerWidth };
        if (w !== 768) {
          await E(b, `$("[data-q-rate-limit]").hidden = true; $("[data-q-ts-err]").textContent = ""; $("[data-q-ts]").scrollIntoView({ block: "center" }); return true;`);
          await sleep(300);
          report.captures = { ...report.captures, [`step3Widget${w}`]: await capture(b, `e2e-step3-widget-${w}.png`, w) };
        }
      } finally { b.close(); }
    }
    // Keyboard and screen reader (1440, interactive sitekey so the widget has a control to operate).
    const k = await page("main", { sitekey: TEST_SITEKEY.interactive });
    try {
      await E(k, `${TO_STEP3()} ${FILL3()} $("#q-consent").focus(); return true;`);
      await sleep(5000);
      const seq = [];
      const desc = `(() => { const a = document.activeElement; if (a?.closest?.("[data-q-ts]")) return "Turnstile widget (iframe)"; return (a?.id ? "#" + a.id : "") || a?.textContent?.trim().slice(0, 30) || a?.tagName; })()`;
      seq.push(await k.evaluate(desc));
      for (let i = 0; i < 6; i++) {
        await k.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
        await k.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
        await sleep(250);
        seq.push(await k.evaluate(desc));
      }
      // Back to the widget and press Space on its checkbox.
      await k.evaluate(`(document.querySelector("#q-consent").focus(), true)`);
      const tabs = seq.indexOf("Turnstile widget (iframe)");
      for (let i = 0; i < tabs; i++) {
        await k.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
        await k.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
        await sleep(250);
      }
      await k.send("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " });
      await k.send("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
      const afterSpace = await E(k, `${WAIT_TOKEN} return { tokenReady };`);
      const { root } = await k.send("DOM.getDocument", { depth: -1, pierce: true });
      const iframes = [];
      (function walk(n) { if (n.nodeName === "IFRAME") { const a = {}; for (let i = 0; i < (n.attributes ?? []).length; i += 2) a[n.attributes[i]] = n.attributes[i + 1]; iframes.push({ title: a.title, src: (a.src ?? "").slice(0, 60) }); } for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? []), ...(n.contentDocument ? [n.contentDocument] : [])]) walk(c); })(root);
      const live = await E(k, `return { botMsgLive: $("[data-q-ts-err]").getAttribute("aria-live"), rateRole: $("[data-q-rate-limit]").getAttribute("role") };`);
      res.keyboard = { tabOrderFromConsent: seq, spaceOnWidgetGivesToken: afterSpace.tokenReady, widgetIframes: iframes, ...live };
    } finally { k.close(); }
    // First screen: no Turnstile request before step 3; weight unchanged.
    const f = await launch({ port: cport++ });
    try {
      const reqs = new Map();
      await f.send("Network.enable");
      await f.send("Network.setCacheDisabled", { cacheDisabled: true });
      f.on((m) => {
        if (m.method === "Network.requestWillBeSent") reqs.set(m.params.requestId, { url: m.params.request.url, type: m.params.type });
        if (m.method === "Network.loadingFinished" && reqs.has(m.params.requestId)) reqs.get(m.params.requestId).bytes = m.params.encodedDataLength;
      });
      await f.viewport(VP[1440]);
      await f.load(servers.main.base + "/");
      await sleep(800);
      const first = [...reqs.values()].filter((x) => x.bytes != null && !x.url.startsWith("data:"));
      await f.evaluate(`(async () => { document.documentElement.style.scrollBehavior = "auto"; const max = document.documentElement.scrollHeight;
        for (let y = 0; y <= max; y += 300) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 80)); } return true; })()`);
      await sleep(1500);
      const all = [...reqs.values()];
      res.firstScreen = { kb: +(first.reduce((s, x) => s + x.bytes, 0) / 1024).toFixed(1), baselinePrompt08KB: 277.7,
        turnstileOnFirstScreen: first.some((x) => x.url.includes("challenges.cloudflare.com")), turnstileAfterFullScrollWithoutStep3: all.some((x) => x.url.includes("challenges.cloudflare.com")) };
    } finally { f.close(); }
    // Cookies after the whole widget flow (any origin, incl. Cloudflare's iframe).
    const c = await page("main");
    try {
      await E(c, `${TO_STEP3()} ${WAIT_TOKEN} return true;`);
      await sleep(1500);
      res.cookiesAfterWidget = (await c.send("Network.getAllCookies")).cookies.map((x) => `${x.domain} ${x.name}`);
    } finally { c.close(); }
    const third = [...origins].filter((o) => !/^http:\/\/127\.0\.0\.1:\d+$/.test(o) && !o.startsWith("data:"));
    res.thirdPartyOrigins = third;
    const allowedConsole = (m) => /turnstile|challenges\.cloudflare\.com|testing only|private access token/i.test(m.text);
    res.console = { allowed: consoleMsgs.filter(allowedConsole), other: consoleMsgs.filter((m) => !allowedConsole(m)) };
    report.quality = res;
    const W3 = Object.values(res.widths);
    const pass = W3.every((x) => x.tokenReady && x.boxH === 65 && !x.sideways && x.clsWidgetLoad === 0 && x.contrastBotMsg >= 4.5 && x.contrastRateAlert >= 4.5)
      && third.every((o) => o === "https://challenges.cloudflare.com") && res.console.other.length === 0
      && res.keyboard.tabOrderFromConsent.includes("Turnstile widget (iframe)") && !res.firstScreen.turnstileOnFirstScreen && !res.firstScreen.turnstileAfterFullScrollWithoutStep3;
    return ok(pass, `contrast: bot message ${W3.map((x) => x.contrastBotMsg).join("/")}, 429 alert ${W3.map((x) => x.contrastRateAlert).join("/")} (390/768/1440); sideways scroll: ${W3.map((x) => x.sideways).join("/")}; widget box ${W3.map((x) => `${x.boxW}x${x.boxH}`).join(", ")}; CLS while the widget loads: ${W3.map((x) => x.clsWidgetLoad).join("/")}; third-party origins: ${third.join(", ") || "none"}; cookies after the check: ${res.cookiesAfterWidget.length ? res.cookiesAfterWidget.join(", ") : "none"}; console: ${res.console.other.length} errors, ${res.console.allowed.length} Turnstile notes; Tab from consent: ${res.keyboard.tabOrderFromConsent.join(" > ")}; Space on the widget gives a token: ${res.keyboard.spaceOnWidgetGivesToken}; first screen ${res.firstScreen.kb} KB (Prompt 08: 277.7), Turnstile on first screen: ${res.firstScreen.turnstileOnFirstScreen}, after a full scroll without opening step 3: ${res.firstScreen.turnstileAfterFullScrollWithoutStep3}`, res);
  });

// ======================================================================================================
// 10. Log search over the whole run
kase("10", "Log search: the whole run's Wrangler logs",
  "No names, emails, phones, details, filenames, IPs, Turnstile tokens, secrets or photo tokens in the Worker's logs", async () => {
    await sleep(500);
    save("e2e-wrangler-log.txt", log);
    // Wrangler's dev server prints one access line per request with the request path ("[wrangler:info] GET /api/photo/<token>"):
    // that is the dev server, not the Worker. Every other line is checked for tokens; personal data is checked everywhere.
    const lines = log.split(/\r?\n/);
    const access = lines.filter((l) => /^\[wrangler:info\] (GET|HEAD|POST|PUT|DELETE|PATCH|OPTIONS) \//.test(l));
    const worker = lines.filter((l) => !access.includes(l)).join("\n");
    const personal = [...pii].filter((s) => log.includes(s));
    const tokenHits = [...secrets].filter((s) => worker.includes(s));
    const evts = log.match(/\{"evt":"[a-z_]+"[^}]*\}/g) ?? [];
    const fields = new Set(evts.flatMap((l) => Object.keys(JSON.parse(l))));
    const allowed = ["evt", "status", "code", "ms", "ref", "photos", "attempt", "deleted", "photosDeleted", "hashesCleared", "retried", "sent", "failed", "gaveUp"];
    const turnstileLines = evts.filter((e) => e.includes("turnstile"));
    const pass = personal.length === 0 && tokenHits.length === 0 && [...fields].every((f) => allowed.includes(f)) && turnstileLines.length > 0
      && turnstileLines.every((l) => /"code":"turnstile(_unavailable)?"/.test(l));
    return ok(pass, `searched ${pii.size} personal strings and ${secrets.size} tokens/secrets: found ${personal.length} / ${tokenHits.length}; log fields: ${[...fields].join(", ")}; Turnstile lines log only code "turnstile" or "turnstile_unavailable" (${turnstileLines.length} lines)`,
      { personal, tokenHits: tokenHits.length, sampleTurnstileLines: turnstileLines.slice(0, 3), accessLinesWithPhotoPaths: access.filter((l) => l.includes("/api/photo/")).length });
  });

// ======================================================================================================
// Privacy page capture (not a numbered case)
async function privacyCapture() {
  await startServer("main", { port: 8801, env: envFile("main2", { IP_HASH_SALT: salt(), PHOTO_LINK_SECRET: PHOTO_SECRET, TURNSTILE_SECRET: TEST_SECRET.pass }) });
  const b = await page("main", { path: "/privacy" });
  try {
    const text = await b.evaluate(`document.querySelector("main").innerText`);
    report.captures = { ...report.captures, privacy: save("e2e-privacy-1440.png", Buffer.from(await b.screenshot({ fullPage: true }), "base64")) };
    report.privacyText = text.split("\n").filter((l) => /bot check|Turnstile|Cloudflare|cookies|other companies/i.test(l));
  } finally { b.close(); stopServer("main"); }
}

// ---------- run ----------
const order = ["1", "2", "3", "4", "5", "6", "8", "9", "11", "7", "10"];
let failed = false;
try {
  await Promise.all([
    startServer("main", { port: 8801, env: envFile("main", { IP_HASH_SALT: salt(), PHOTO_LINK_SECRET: PHOTO_SECRET, TURNSTILE_SECRET: TEST_SECRET.pass }) }),
    startServer("block", { port: 8802, env: envFile("block", { IP_HASH_SALT: salt(), TURNSTILE_SECRET: TEST_SECRET.fail }) }),
    startServer("down", { port: 8803, env: envFile("down", { IP_HASH_SALT: salt(), TURNSTILE_SECRET: TEST_SECRET.pass, QA_TURNSTILE_VERIFY_URL: "http://127.0.0.1:9/siteverify" }) }),
    startServer("live", { port: 8804, live: true, env: envFile("live", { IP_HASH_SALT: salt(), PHOTO_LINK_SECRET: PHOTO_SECRET, TURNSTILE_SECRET: TEST_SECRET.pass, QA_FAKE_DELIVERY: "ok" }) }),
  ]);
  for (const id of order) await run(cases.find((c) => c.id === id));
  await privacyCapture();
} catch (e) {
  report.fatal = String(e?.stack ?? e).slice(0, 1500);
  failed = true;
} finally {
  for (const n of Object.keys(servers)) stopServer(n);
  try { rmSync(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
  catch { report.tempLeftBehind = "temporary state could not be deleted (locked); it holds only test data and throwaway values"; }
  rows.sort((a, b) => Number(a.id) - Number(b.id));
  const passed = rows.filter((r) => r.pass).length;
  report.summary = `${passed}/${rows.length} passed`;
  save("e2e-report.json", JSON.stringify(report, null, 2));
  const esc = (s) => String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");
  save("e2e-report.md", [`# End-to-end acceptance (Prompt 09)`, ``, `${report.generated}. ${report.summary}. Local \`wrangler dev\` with Cloudflare's Turnstile test keys; details in e2e-report.json.`, ``,
    `| # | Case | Expected | Observed | Result |`, `|---|---|---|---|---|`,
    ...rows.map((r) => `| ${r.id} | ${esc(r.case)} | ${esc(r.expected)} | ${esc(r.observed)} | ${r.pass ? "PASS" : "FAIL"} |`),
    ...(report.fatal ? ["", `Fatal: ${esc(report.fatal)}`] : []), ""].join("\n"));
  console.log(report.summary);
  if (failed || passed !== rows.length || rows.length !== order.length) process.exitCode = 1;
}
