// Notification tests (Prompt 08): email templates, demo preview, private photo links, delivery failure and retry,
// log privacy, and the preview panel in a real browser. Node's built-in runner + fetch against `wrangler dev --local`.
// Usage (after `npm run build`):  npm run qa:notify
//
// Servers (all local, nothing is sent; since Prompt 09 the only call to Cloudflare is siteverify with the documented
// always-pass TEST secret and dummy token, scripts/lib/turnstile-test.mjs):
//   demo  : SITE_MODE demo (wrangler.jsonc), port 8791, its own throwaway D1/R2 state.
//   live  : `--var SITE_MODE:live`, port 8792, its own state, restarted with different throwaway env files:
//           fake failing adapter -> fake working adapter -> no adapter and no PHOTO_LINK_SECRET.
// Throwaway values (IP_HASH_SALT, PHOTO_LINK_SECRET, QA_FAKE_DELIVERY) live in temporary env files outside the repo,
// are never printed, and are deleted afterwards.
// Writes to the brief folder's qa/: notify-report.json, notify-test-output.txt, notify-wrangler-log.txt,
// notify-snapshots.txt, notify-compare-1440.png, notify-compare-390.png, notify-success-1440.png,
// notify-panel-1440.png, notify-panel-390.png, notify-panel-768.png, notify-demo-success-1440.png.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, mkdirSync, existsSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { launch, sleep } from "./lib/cdp.mjs";
import { checkAnimations } from "./check-animations.mjs";
import { TEST_SECRET, DUMMY_TOKEN, TOKEN_FIELD, WAIT_TOKEN } from "./lib/turnstile-test.mjs";

const SITE = resolve(import.meta.dirname, "..");
const OUT = process.env.QA_DIR ?? "../brief/qa";
mkdirSync(OUT, { recursive: true });
const TMP = mkdtempSync(join(tmpdir(), "qa-notify-"));
const isWin = process.platform === "win32";
const report = { generated: new Date().toISOString(), results: [] };
const pii = new Set();          // every personal-looking string sent or composed in a test: must never appear in the logs
let log = "";
const save = (file, data) => { writeFileSync(join(OUT, file), data); return file; };

// ---------- the real template code, bundled for Node (the same files the Worker and the browser use) ----------
const BUNDLE = join(TMP, "messages.mjs");
await build({
  stdin: { contents: `export * from "./src/worker/lib/messages.js"; export * from "./src/worker/lib/photo-links.js"; export { attempt } from "./src/worker/lib/notify.js";`, resolveDir: SITE, loader: "js" },
  bundle: true, format: "esm", platform: "neutral", outfile: BUNDLE, logLevel: "error",
});
const M = await import(pathToFileURL(BUNDLE).href);

// ---------- servers ----------
const servers = {};
const SECRET = randomBytes(32).toString("base64");                 // throwaway PHOTO_LINK_SECRET, never printed
function envFile(name, vars) {
  const p = join(TMP, `${name}.env`);
  writeFileSync(p, Object.entries({ TURNSTILE_SECRET: TEST_SECRET.pass, ...vars }).map(([k, v]) => `${k}=${v}\n`).join(""));
  return p;
}
const wranglerCli = (args) => execFileSync(isWin ? "npx.cmd" : "npx", ["wrangler", ...args], { cwd: SITE, encoding: "utf8", shell: isWin, env: { ...process.env, CI: "1" } });
async function startServer(name, { port, live = false, env }) {
  const state = join(TMP, `state-${live ? "live" : "demo"}`);
  if (!existsSync(state)) wranglerCli(["d1", "migrations", "apply", "alder-and-ash-leads", "--local", "--persist-to", `"${state}"`]);
  const args = ["wrangler", "dev", "--local", "--port", String(port), "--persist-to", `"${state}"`, "--env-file", `"${env}"`,
    "--show-interactive-dev-session=false", ...(live ? ["--var", "SITE_MODE:live"] : [])];
  const proc = spawn(isWin ? "npx.cmd" : "npx", args, { cwd: SITE, shell: isWin, env: { ...process.env, CI: "1" } });
  const tag = (d) => { log += String(d); };
  proc.stdout.on("data", tag);
  proc.stderr.on("data", tag);
  const base = `http://127.0.0.1:${port}`;
  servers[name] = { proc, base, state };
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
const sqliteIn = (dir) => join(dir, readdirSync(dir).find((f) => /^[0-9a-f]{64}\.sqlite$/.test(f)));
const d1 = (state, sql, ...a) => { const h = new DatabaseSync(sqliteIn(join(state, "v3/d1/miniflare-D1DatabaseObject")), { readOnly: true }); try { return h.prepare(sql).all(...a); } finally { h.close(); } };
const d1exec = (state, sql) => wranglerCli(["d1", "execute", "alder-and-ash-leads", "--local", "--persist-to", `"${state}"`, "--command", `"${sql}"`]);
const STATE = { demo: join(TMP, "state-demo"), live: join(TMP, "state-live") };

// ---------- requests ----------
let ipN = 20;
const nextIp = () => `198.51.100.${ipN++}`;
const JPEG = (n = 3000, fill = 7) => { const b = new Uint8Array(n).fill(fill); b.set([0xff, 0xd8, 0xff, 0xe0]); return b; };
const PNG = (n = 3000) => { const b = new Uint8Array(n).fill(9); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b; };
function form(fields, photos = []) {
  const fd = new FormData();
  const f = { services: ["kitchen"], budget: "", timing: "", phone: "", contactMethod: "email", consent: "yes", website: "", ...fields };
  for (const [k, v] of Object.entries(f)) for (const x of Array.isArray(v) ? v : [v]) {
    fd.append(k, x);
    if (typeof x === "string" && x.length >= 6 && ["name", "email", "phone", "details", "website"].includes(k)) pii.add(x);
  }
  photos.forEach((p, i) => { const fn = `visitor-photo-${i}-${Date.now()}.jpg`; pii.add(fn); fd.append("photos", new Blob([p.data], { type: p.type ?? "image/jpeg" }), fn); });
  fd.append(TOKEN_FIELD, DUMMY_TOKEN);
  return fd;
}
async function post(server, fd) {
  const ip = nextIp();
  pii.add(ip);
  const res = await fetch(`${servers[server].base}/api/quote`, { method: "POST", body: fd, headers: { "CF-Connecting-IP": ip } });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
const leadRow = (state, ref) => d1(state, "SELECT * FROM quote_leads WHERE reference = ?", ref)[0];
async function waitFor(fn, ms = 10000) {
  for (let t = 0; t < ms; t += 200) { const v = fn(); if (v) return v; await sleep(200); }
  return fn();
}
async function cron(server, time = Date.now()) {
  const r = await fetch(`${servers[server].base}/cdn-cgi/local/scheduled?cron=${encodeURIComponent("17 * * * *")}&time=${time}`);
  assert.ok(r.ok, `scheduled trigger answered ${r.status}`);
}
const TOKEN_RE = /[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{43}/;

// ---------- checks ----------
const checks = [];
const check = (name, fn) => checks.push({ name, fn });
const snapshots = [];
const snap = (title, msg) => {
  snapshots.push(`=== ${title}\nFrom: ${msg.from}\nTo: ${msg.to}${msg.toDisplay && msg.toDisplay !== msg.to ? `   (preview shows: ${msg.toDisplay})` : ""}\nReply-To: ${msg.replyTo}\nSubject: ${msg.subject}\n--- text\n${msg.text}--- html\n${msg.html}\n`);
  for (const l of msg.lines) pii.add(l.length >= 6 ? l : "");
};

// Sample leads (unit tests: never sent to a server).
const LEAD_A = { reference: "AA-2001", services: ["kitchen"], details: "Replace the cabinets.\nKeep the old floor.", budget: "10-25k", timing: "asap",
  name: "Robin Tester", email: "robin.tester@example.com", phone: "(507) 555-0101", contactMethod: "email", photoCount: 2 };
const LEAD_B = { reference: "AA-2002", services: ["kitchen", "bathroom", "basement"], details: "Three rooms, one plan.", budget: "", timing: "",
  name: "Sam Rivera", email: "sam.rivera@example.com", phone: "", contactMethod: "email", photoCount: 0 };
const LEAD_C = { reference: "AA-2003", services: ["addition"], details: "A sunroom off the kitchen.", budget: "50k-plus", timing: "",
  name: "Dana Caller", email: "dana.caller@example.com", phone: "507-555-0177", contactMethod: "phone", photoCount: 0 };

check("Snapshot: owner + customer, 1 service with 2 photos (demo preview wording, and live with private links)", async () => {
  const o = M.composeOwnerEmail(LEAD_A, { mode: "demo" });
  const c = M.composeCustomerEmail(LEAD_A, { mode: "demo" });
  const links = ["http://127.0.0.1:8792/api/photo/LINK1", "http://127.0.0.1:8792/api/photo/LINK2"];
  const ol = M.composeOwnerEmail(LEAD_A, { mode: "live", photoLinks: links });
  const cl = M.composeCustomerEmail(LEAD_A, { mode: "live" });
  snap("A owner (demo)", o); snap("A customer (demo)", c); snap("A owner (live, links)", ol); snap("A customer (live)", cl);
  assert.equal(o.subject, "New quote request: Kitchen, $10k to $25k (Robin Tester)");
  assert.equal(o.from, "Alder & Ash website <leads@alderandash.example>");
  assert.equal(o.toDisplay, "owner@alderandash.example (demo inbox)");
  assert.equal(o.replyTo, "robin.tester@example.com");
  assert.deepEqual(o.lines, ["Name: Robin Tester", "Email: robin.tester@example.com", "Phone: (507) 555-0101", "Best way to reach: Email",
    "Project: Kitchen", "Details: Replace the cabinets.\nKeep the old floor.", "Budget: $10k to $25k   ·   Start: as soon as possible",
    "Photos: 2 attached", "Photo 1: private link (expires in 24 hours)", "Photo 2: private link (expires in 24 hours)", "Reference: AA-2001",
    "Reply to this email to answer Robin directly."]);
  assert.deepEqual(ol.lines.slice(8, 10), [`Photo 1: ${links[0]}`, `Photo 2: ${links[1]}`]);
  assert.ok(ol.html.includes(`<a href="${links[0]}">${links[0]}</a>`));
  assert.ok(o.html.includes("Details: Replace the cabinets.<br>Keep the old floor."), "line breaks kept");
  assert.equal(c.subject, "We got your request (AA-2001)");
  assert.equal(c.from, "Alder & Ash Remodeling <hello@alderandash.example>");
  assert.equal(c.to, "robin.tester@example.com");
  assert.deepEqual(c.lines, ["Hi Robin,", "Thanks for contacting Alder & Ash Remodeling. We received your kitchen request and will reply within one business day with a time for a free visit.",
    "If it is urgent, call (507) 555-0142.", "On this demo site we delete your details within 7 days. To see or delete them sooner, reply to this email.",
    "Alder & Ash Remodeling (fictional demo business)"]);
  assert.equal(cl.lines[3], "We only use your details to reply to this request and keep them for 12 months. To see or delete them, reply to this email.");
  return { owner: o.lines, customer: c.lines, liveOwnerPhotoLines: ol.lines.slice(8, 10), liveRetention: cl.lines[3] };
});

check("Snapshot: 3 services, no budget, no timing, no phone", async () => {
  const o = M.composeOwnerEmail(LEAD_B, { mode: "demo" });
  const c = M.composeCustomerEmail(LEAD_B, { mode: "demo" });
  snap("B owner (demo)", o); snap("B customer (demo)", c);
  assert.equal(o.subject, "New quote request: Kitchen, Bathroom, Basement (Sam Rivera)");
  assert.deepEqual(o.lines, ["Name: Sam Rivera", "Email: sam.rivera@example.com", "Phone: not given", "Best way to reach: Email",
    "Project: Kitchen, Bathroom, Basement", "Details: Three rooms, one plan.", "Budget and start: not given", "Photos: none",
    "Reference: AA-2002", "Reply to this email to answer Sam directly."]);
  assert.equal(c.lines[1], "Thanks for contacting Alder & Ash Remodeling. We received your kitchen, bathroom and basement request and will reply within one business day with a time for a free visit.");
  return { subject: o.subject, owner: o.lines, customerLine2: c.lines[1] };
});

check("Snapshot: Phone call lead (budget only)", async () => {
  const o = M.composeOwnerEmail(LEAD_C, { mode: "demo" });
  const c = M.composeCustomerEmail(LEAD_C, { mode: "demo" });
  snap("C owner (demo)", o); snap("C customer (demo)", c);
  assert.equal(o.subject, "New quote request: Addition, $50k+ (Dana Caller)");
  assert.deepEqual(o.lines.slice(2, 8), ["Phone: 507-555-0177", "Best way to reach: Phone call", "Project: Addition", "Details: A sunroom off the kitchen.", "Budget: $50k+", "Photos: none"]);
  assert.equal(c.lines[1], "Thanks for contacting Alder & Ash Remodeling. We received your addition request and will reply within one business day with a time for a free visit.");
  return { subject: o.subject, owner: o.lines };
});

check("Subject is cut to 150 whole characters (an emoji at the cut is not split)", async () => {
  const worker = "\u{1F477}\u{1F3FD}\u200D\u2640\uFE0F";               // one grapheme, 5 code points
  const lead = { ...LEAD_B, services: ["kitchen", "bathroom", "addition", "basement", "other"], budget: "25-50k", name: `Alexandria ${worker.repeat(80)}` };
  const o = M.composeOwnerEmail(lead, { mode: "demo" });
  const g = [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(o.subject)];
  assert.equal(g.length, 150);
  assert.ok(o.subject.endsWith(worker), "ends on a whole emoji");
  assert.ok(!/[\uD800-\uDBFF]$/.test(o.subject));
  return { graphemes: g.length, codeUnits: o.subject.length, start: o.subject.slice(0, 90) + "…" };
});

check("First-name rules: emoji, accented and decomposed names, 40-character cap, no usable word", async () => {
  const cases = {
    "Zo\u00eb \u00c5ngstr\u00f6m": "Zo\u00eb",
    "Jos\u00e9-Mar\u00eda L\u00f3pez": "Jos\u00e9-Mar\u00eda",
    "Zoe\u0308 Decomposed": "Zoe\u0308",                                 // combining mark kept with its letter
    "\u{1F477}\u{1F3FD}\u200D\u2640\uFE0F Builder": "\u{1F477}\u{1F3FD}\u200D\u2640\uFE0F Builder",   // first word has no letter: whole name
    [`Ana${"\u{1F477}\u{1F3FD}\u200D\u2640\uFE0F".repeat(45)} Lee`]: `Ana${"\u{1F477}\u{1F3FD}\u200D\u2640\uFE0F".repeat(37)}`,
    [`${"\u00e9".repeat(50)}`]: "\u00e9".repeat(40),
    "  Jordan   Lee ": "Jordan",
  };
  const out = {};
  for (const [name, want] of Object.entries(cases)) {
    out[name.slice(0, 24)] = M.firstName(name);
    assert.equal(M.firstName(name), want, `firstName(${JSON.stringify(name.slice(0, 20))})`);
  }
  const c = M.composeCustomerEmail({ ...LEAD_A, name: "Zo\u00eb \u00c5ngstr\u00f6m" }, { mode: "demo" });
  assert.equal(c.lines[0], "Hi Zo\u00eb,");
  return out;
});

check("HTML escaping: <script>, <img onerror>, quotes, ampersands and javascript: in name and details come out inert", async () => {
  const lead = { ...LEAD_A, name: `<script>alert(1)</script> O'Brien & "Co"`, details: `<img src=x onerror=alert(1)> "quoted" & javascript:alert(1)\n<a href="javascript:alert(2)">x</a>` };
  const o = M.composeOwnerEmail(lead, { mode: "live", photoLinks: ["http://127.0.0.1:8792/api/photo/LINK1", "http://127.0.0.1:8792/api/photo/LINK2"] });
  const c = M.composeCustomerEmail(lead, { mode: "live" });
  snap("Escaping: owner (live)", o); snap("Escaping: customer (live)", c);
  const tagsIn = (h) => [...new Set([...h.matchAll(/<\/?([a-z!][a-z0-9]*)/gi)].map((m) => m[1].toLowerCase()))].sort();
  for (const h of [o.html, c.html]) {
    // Only the template's own tags exist; visitor text such as "<img ... onerror=" is escaped text, not markup.
    assert.ok(tagsIn(h).every((t) => ["!doctype", "html", "head", "meta", "body", "p", "br", "a"].includes(t)), `tags: ${tagsIn(h)}`);
    assert.ok(!/<a href="javascript/i.test(h));
    const hrefs = [...h.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    assert.ok(hrefs.every((u) => u.startsWith("http://127.0.0.1:8792/api/photo/")), `only photo links: ${hrefs}`);
    assert.ok(!/<img|<link|@import|url\(|<style/i.test(h), "no images, fonts or styles");
  }
  assert.ok(o.html.includes("&lt;script&gt;alert(1)&lt;/script&gt; O&#39;Brien &amp; &quot;Co&quot;"));
  assert.ok(o.html.includes("&lt;img src=x onerror=alert(1)&gt; &quot;quoted&quot; &amp; javascript:alert(1)<br>&lt;a href=&quot;javascript:alert(2)&quot;&gt;x&lt;/a&gt;"));
  assert.ok(o.text.includes(`Name: <script>alert(1)</script> O'Brien & "Co"`), "plain text body keeps the text as typed");
  report.escapingHtml = o.html;
  return { tagsInOwnerHtml: tagsIn(o.html), tagsInCustomerHtml: tagsIn(c.html), ownerHtml: o.html, customerHtml: c.html };
});

check("CRLF and 'Bcc:' in the name create no header (Subject, From, To, Reply-To are single lines)", async () => {
  const lead = { ...LEAD_A, name: "Mallory\r\nBcc: victim@example.net\r\nX-Evil: 1", email: "mallory@example.com\r\nBcc: x@y.z" };
  const o = M.composeOwnerEmail(lead, { mode: "live", photoLinks: [] });
  const c = M.composeCustomerEmail(lead, { mode: "live" });
  const headerBlock = (m) => [`From: ${m.from}`, `To: ${m.to}`, `Reply-To: ${m.replyTo}`, `Subject: ${m.subject}`].join("\r\n");
  for (const m of [o, c]) {
    for (const k of ["from", "to", "replyTo", "subject"]) assert.ok(!/[\r\n\u2028\u2029]/.test(m[k]), `${k} is one line`);
    const lines = headerBlock(m).split(/\r\n|\n|\r/);
    assert.equal(lines.length, 4);
    assert.ok(!lines.some((l) => /^(Bcc|X-Evil):/i.test(l)), "no injected header line");
  }
  assert.equal(o.subject, "New quote request: Kitchen, $10k to $25k (Mallory Bcc: victim@example.net X-Evil: 1)");
  return { ownerHeaders: headerBlock(o).split("\r\n"), customerHeaders: headerBlock(c).split("\r\n") };
});

check("An address with whitespace, CR, LF, '<', '>' or a comma is not repaired: delivery says invalid_address and the adapter is never called", async () => {
  let calls = 0;
  const spy = { name: "spy", deliver: async () => { calls++; return { ok: true }; } };
  const bad = {
    space: "robin tester@example.com", tab: "robin\t@example.com", cr: "robin@example.com\rBcc: x@y.z", lf: "robin@example.com\nBcc: x@y.z",
    lt: "robin<@example.com", gt: "robin>@example.com", comma: "robin@example.com,victim@example.net", mailboxForm: "Robin <robin@example.com>",
  };
  const out = {};
  for (const [label, email] of Object.entries(bad)) {
    pii.add(email);
    const owner = M.composeOwnerEmail({ ...LEAD_A, email }, { mode: "live", photoLinks: [] });        // the visitor's email is Reply-To
    const customer = M.composeCustomerEmail({ ...LEAD_A, email }, { mode: "live" });                 // ... and To
    out[label] = { owner: await M.attempt(spy, owner), customer: await M.attempt(spy, customer) };
    assert.deepEqual(out[label], { owner: { ok: false, code: "invalid_address" }, customer: { ok: false, code: "invalid_address" } }, label);
  }
  assert.equal(calls, 0, "nothing handed to the adapter");
  const good = M.composeCustomerEmail(LEAD_A, { mode: "live" });
  assert.deepEqual(await M.attempt(spy, good), { ok: true });
  assert.equal(calls, 1, "a clean address (with config display-name From / Reply-To) is delivered");
  return { rejected: Object.keys(out), adapterCallsForBad: 0, cleanAddress: "delivered (fake)" };
});

// ---------- demo Worker ----------
let demoRef;
check("Demo mode: a saved submission's 200 has `preview` (same text as the compose functions), stored as 'preview', no photo token", async () => {
  const fields = { services: ["kitchen", "bathroom"], details: "Demo preview test:\nnew vanity and tile.", budget: "25-50k", timing: "1-3-months",
    name: "Quinn Preview", email: "quinn.preview@example.com", phone: "(507) 555-0123" };
  const r = await post("demo", form(fields, [{ data: JPEG() }]));
  assert.equal(r.status, 200, r.text);
  assert.ok(r.json.preview, "preview present");
  const expected = M.composePreview({ reference: r.json.reference, ...fields, contactMethod: "email", photoCount: 1 });
  assert.deepEqual(r.json.preview, expected, "identical to the compose functions");
  assert.ok(!TOKEN_RE.test(r.text) && !r.text.includes("/api/photo/"), "no photo link token in the response");
  assert.ok(r.json.preview.owner.lines.includes("Photo 1: private link (expires in 24 hours)"));
  const row = leadRow(STATE.demo, r.json.reference);
  assert.deepEqual({ status: row.notify_status, attempts: row.notify_attempts, error: row.notify_error, mode: row.mode }, { status: "preview", attempts: 0, error: "", mode: "demo" });
  demoRef = r.json.reference;
  return { reference: r.json.reference, preview: r.json.preview, stored: { notify_status: row.notify_status, notify_attempts: row.notify_attempts } };
});

check("Demo mode: honeypot 200 has no preview", async () => {
  const r = await post("demo", form({ details: "Bot text here, ignore.", name: "Bot Name", email: "bot@example.com", website: "https://spam.example" }));
  assert.equal(r.status, 200);
  assert.equal(r.json.preview, undefined);
  assert.equal(r.json.ok, true);
  return r.json;
});

// ---------- live Worker: fake failing adapter ----------
const live = {};
check("Live mode (SITE_MODE=live, fake failing adapter): 200 with the reference, no preview, lead kept unchanged, notify 'failed' with attempts 1", async () => {
  const fields = { services: ["addition"], details: "Live failure test: a sunroom\nwith glass doors.", budget: "50k-plus", timing: "just-planning",
    name: "Morgan Livetest", email: "morgan.livetest@example.com", phone: "(507) 555-0144", contactMethod: "text" };
  const r = await post("live", form(fields, [{ data: JPEG(4000, 3) }, { data: PNG(), type: "image/png" }]));
  assert.equal(r.status, 200, r.text);
  assert.match(r.json.reference, /^AA-\d{4,5}$/);
  assert.equal(r.json.preview, undefined, "no preview in live mode");
  const row = await waitFor(() => { const x = leadRow(STATE.live, r.json.reference); return x?.notify_attempts >= 1 && x; });
  assert.equal(row.mode, "live");
  assert.deepEqual({ s: row.notify_status, a: row.notify_attempts, e: row.notify_error }, { s: "failed", a: 1, e: "owner:fake_fail" });
  assert.deepEqual({ name: row.name, email: row.email, details: row.details, phone: row.phone, photos: row.photo_count },
    { name: fields.name, email: fields.email, details: fields.details, phone: fields.phone, photos: 2 }, "lead not lost or altered");
  live.failRef = r.json.reference;
  live.failId = row.id;
  live.photos = d1(STATE.live, "SELECT id, r2_key, content_type, bytes FROM quote_photos WHERE lead_id = ? ORDER BY id", row.id);
  return { response: r.json, stored: { notify_status: row.notify_status, notify_attempts: row.notify_attempts, notify_error: row.notify_error, expires_at: row.expires_at, created_at: row.created_at } };
});

check("Live: a second lead (no photos) to use for the photo route's 'other lead' case", async () => {
  const r = await post("live", form({ services: ["other"], details: "Second live lead for the photo test.", name: "Avery Otherlead", email: "avery.other@example.com" }));
  assert.equal(r.status, 200, r.text);
  const row = await waitFor(() => { const x = leadRow(STATE.live, r.json.reference); return x?.notify_attempts >= 1 && x; });
  live.otherId = row.id;
  live.otherRef = r.json.reference;
  return { reference: r.json.reference, notify_status: row.notify_status };
});

const PHOTO_HEADERS = { "content-security-policy": "default-src 'none'; sandbox", "cache-control": "private, no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex, nofollow" };
check("Photo route: a valid link serves the bytes with every header (GET and HEAD)", async () => {
  const [p1, p2] = live.photos;
  const base = servers.live.base;
  const t1 = await M.makePhotoToken(SECRET, { lead: live.failId, photo: p1.id, expires: Date.now() + 3600e3 });
  const t2 = await M.makePhotoToken(SECRET, { lead: live.failId, photo: p2.id, expires: Date.now() + 3600e3 });
  pii.add(t1); pii.add(t2);
  const r = await fetch(`${base}/api/photo/${t1}`);
  const body = new Uint8Array(await r.arrayBuffer());
  assert.equal(r.status, 200);
  assert.deepEqual([...body], [...JPEG(4000, 3)], "same bytes as uploaded");
  const h = Object.fromEntries(r.headers);
  assert.equal(h["content-type"], "image/jpeg");
  assert.equal(h["content-disposition"], 'inline; filename="photo-1.jpg"');
  for (const [k, v] of Object.entries(PHOTO_HEADERS)) assert.equal(h[k], v, k);
  const r2 = await fetch(`${base}/api/photo/${t2}`);
  assert.equal(r2.headers.get("content-type"), "image/png");
  assert.equal(r2.headers.get("content-disposition"), 'inline; filename="photo-2.png"');
  await r2.arrayBuffer();
  const head = await fetch(`${base}/api/photo/${t1}`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  live.validToken = t1;
  return { status: r.status, bytes: body.length, headers: Object.fromEntries(["content-type", "content-disposition", ...Object.keys(PHOTO_HEADERS)].map((k) => [k, h[k]])), png: r2.headers.get("content-disposition"), head: head.status };
});

check("Photo route: tampered signature, tampered payload, expired, other lead's photo id, bad format, deleted photo: all the same plain 404; POST is 405", async () => {
  const base = servers.live.base;
  const [p1, p2] = live.photos;
  const get = async (t, init) => { const r = await fetch(`${base}/api/photo/${t}`, init); return { status: r.status, body: await r.text(), type: r.headers.get("content-type"), allow: r.headers.get("allow") }; };
  const valid = live.validToken;
  const [pay, sig] = valid.split(".");
  const flip = (s) => (s[5] === "A" ? s.slice(0, 5) + "B" + s.slice(6) : s.slice(0, 5) + "A" + s.slice(6));
  const forged = Buffer.from(JSON.stringify({ l: live.failId, p: p2.id, e: Date.now() + 3600e3 })).toString("base64url");
  const cases = {
    tamperedSignature: `${pay}.${flip(sig)}`,
    tamperedPayload: `${forged}.${sig}`,
    signedWithOtherSecret: await M.makePhotoToken("not-the-secret", { lead: live.failId, photo: p1.id, expires: Date.now() + 3600e3 }),
    expired: await M.makePhotoToken(SECRET, { lead: live.failId, photo: p1.id, expires: Date.now() - 1000 }),
    otherLeadsPhotoId: await M.makePhotoToken(SECRET, { lead: live.otherId, photo: p1.id, expires: Date.now() + 3600e3 }),
    badFormat: "not-a-token",
    empty: "",
  };
  const out = {};
  for (const [k, t] of Object.entries(cases)) out[k] = await get(t);
  // Deleted photo: remove its row (as the cleanup job would), then the old valid link.
  d1exec(STATE.live, `DELETE FROM quote_photos WHERE id = ${p2.id}`);
  out.deletedPhoto = await get(await M.makePhotoToken(SECRET, { lead: live.failId, photo: p2.id, expires: Date.now() + 3600e3 }));
  const ref404 = out.tamperedSignature;
  for (const [k, v] of Object.entries(out)) assert.deepEqual({ status: v.status, body: v.body, type: v.type }, { status: 404, body: ref404.body, type: ref404.type }, k);
  assert.equal(ref404.body, "Not found");
  const post = await get(valid, { method: "POST" });
  const del = await get(valid, { method: "DELETE" });
  assert.equal(post.status, 405);
  assert.equal(post.allow, "GET, HEAD");
  assert.equal(del.status, 405);
  return { notFound: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, `${v.status} ${v.type} "${v.body}"`])), post: `${post.status} Allow: ${post.allow}`, delete: del.status };
});

check("Retry: two more failures give up after the third attempt and log notify_giveup with the reference", async () => {
  await cron("live");
  const second = await waitFor(() => { const x = leadRow(STATE.live, live.failRef); return x.notify_attempts >= 2 && x; });
  assert.equal(second.notify_status, "failed");
  await cron("live");
  const third = await waitFor(() => { const x = leadRow(STATE.live, live.failRef); return x.notify_attempts >= 3 && x; });
  assert.deepEqual({ s: third.notify_status, a: third.notify_attempts }, { s: "failed", a: 3 });
  await sleep(400);
  const give = log.match(new RegExp(`\\{"evt":"notify_giveup","ref":"${live.failRef}"[^}]*\\}`));
  assert.ok(give, "notify_giveup logged");
  await cron("live");
  await sleep(1500);
  assert.equal(leadRow(STATE.live, live.failRef).notify_attempts, 3, "not retried after giving up");
  return { attempts: [1, second.notify_attempts, third.notify_attempts], giveupLog: give[0], afterFourthRun: 3 };
});

check("Retry: a lead that failed once is sent on the second try (fake working adapter), recorded 'sent' with attempts 2", async () => {
  const r = await post("live", form({ services: ["bathroom"], details: "Retry success test: new shower.", name: "Riley Retry", email: "riley.retry@example.com" }));
  assert.equal(r.status, 200, r.text);
  const first = await waitFor(() => { const x = leadRow(STATE.live, r.json.reference); return x?.notify_attempts >= 1 && x; });
  assert.deepEqual({ s: first.notify_status, a: first.notify_attempts }, { s: "failed", a: 1 });
  stopServer("live");
  await sleep(1500);
  await startServer("live", { port: 8792, live: true, env: envFile("live-ok", { IP_HASH_SALT: randomBytes(32).toString("base64"), PHOTO_LINK_SECRET: SECRET, QA_FAKE_DELIVERY: "ok" }) });
  await cron("live");
  const row = await waitFor(() => { const x = leadRow(STATE.live, r.json.reference); return x.notify_status === "sent" && x; });
  assert.deepEqual({ s: row.notify_status, a: row.notify_attempts, e: row.notify_error }, { s: "sent", a: 2, e: "" });
  assert.equal(leadRow(STATE.live, live.failRef).notify_attempts, 3, "the given-up lead stays given up");
  return { reference: r.json.reference, before: { status: first.notify_status, attempts: first.notify_attempts }, after: { status: row.notify_status, attempts: row.notify_attempts } };
});

check("Live mode with no adapter and no PHOTO_LINK_SECRET: 'failed' / 'not_configured', logged loudly; photo links not made; photo route 404", async () => {
  stopServer("live");
  await sleep(1500);
  await startServer("live", { port: 8792, live: true, env: envFile("live-none", { IP_HASH_SALT: randomBytes(32).toString("base64") }) });
  const before = log.length;
  const r = await post("live", form({ services: ["basement"], details: "No adapter test: finish the basement.", name: "Jesse Noadapter", email: "jesse.noadapter@example.com" }, [{ data: JPEG() }]));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.preview, undefined);
  const row = await waitFor(() => { const x = leadRow(STATE.live, r.json.reference); return x?.notify_attempts >= 1 && x; });
  assert.deepEqual({ s: row.notify_status, a: row.notify_attempts, e: row.notify_error }, { s: "failed", a: 1, e: "owner:not_configured" });
  await sleep(500);
  const logs = log.slice(before);
  assert.ok(new RegExp(`"evt":"notify","ref":"${r.json.reference}","code":"no_photo_secret"`).test(logs), "missing secret logged");
  assert.ok(new RegExp(`"evt":"notify","ref":"${r.json.reference}","status":"failed","code":"owner:not_configured","attempt":1`).test(logs), "not_configured logged");
  const photoRes = await fetch(`${servers.live.base}/api/photo/${live.validToken}`);
  assert.equal(photoRes.status, 404, "route fails closed without the secret");
  assert.equal(await photoRes.text(), "Not found");
  return { stored: { notify_status: row.notify_status, notify_error: row.notify_error, notify_attempts: row.notify_attempts },
    logLines: logs.match(/\{"evt":"(notify|photo)"[^}]*\}/g), photoRouteWithoutSecret: photoRes.status };
});

// ---------- the panel in a real browser (demo Worker) ----------
const consoleErrors = [];
let cport = 9480;
async function browser(w) {
  const b = await launch({ port: cport++ });
  b.on((m) => {
    if (m.method === "Runtime.exceptionThrown") consoleErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") consoleErrors.push(m.params.args.map((a) => a.value).join(" "));
    if (m.method === "Log.entryAdded" && m.params.entry.level === "error") consoleErrors.push(`${m.params.entry.source}: ${m.params.entry.text} ${m.params.entry.url ?? ""}`);
  });
  await b.send("Log.enable");
  await b.viewport({ 1440: { w: 1440, h: 900, mobile: false }, 768: { w: 768, h: 1024, mobile: false }, 390: { w: 390, h: 844, mobile: true } }[w]);
  return b;
}
const OBS = `window.__ls = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__ls.push({ v: e.value, t: e.startTime, input: e.hadRecentInput, nodes: (e.sources || []).map((s) => s.node && (s.node.className || s.node.nodeName)) }); }).observe({ type: "layout-shift", buffered: true });`;
// Fill the real form and submit it through the real UI; returns once the success state shows.
const SUBMIT = (f) => `(async () => {
  document.documentElement.style.scrollBehavior = "auto";
  const r = document.getElementById("quote"); scrollTo(0, r.getBoundingClientRect().top + scrollY - 40);
  for (let i = 0; i < 100 && r.dataset.qReady !== "true"; i++) await new Promise((x) => setTimeout(x, 50));
  const $ = (s) => r.querySelector(s); const wait = (ms) => new Promise((x) => setTimeout(x, ms));
  const c = document.querySelector("[data-callbar]"); if (c) c.style.visibility = "hidden";
  $('input[value="${f.service}"]').click(); $("[data-q-submit]").click(); await wait(100);
  $("#q-details").value = ${JSON.stringify(f.details)};
  ${f.budget ? `$('[data-value="${f.budget}"]').click();` : ""} ${f.timing ? `$('[data-value="${f.timing}"]').click();` : ""}
  ${f.photo ? `const jpeg = new Uint8Array(4096); jpeg.set([0xff, 0xd8, 0xff, 0xe0]); const dt = new DataTransfer(); dt.items.add(new File([jpeg], "kitchen.jpg", { type: "image/jpeg" }));
  const inp = $("[data-upload-input]"); inp.files = dt.files; inp.dispatchEvent(new Event("change", { bubbles: true }));` : ""}
  $("[data-q-submit]").click(); await wait(100);
  $("#q-name").value = ${JSON.stringify(f.name)}; $("#q-email").value = ${JSON.stringify(f.email)}; $("#q-phone").value = ${JSON.stringify(f.phone ?? "")}; $("#q-consent").click();
  ${WAIT_TOKEN}
  window.__submitAt = performance.now();
  $("[data-q-submit]").click();
  for (let i = 0; i < 100 && $("[data-q-success]").hidden && $("[data-q-server-error]").hidden; i++) await wait(100);
  await wait(400);
  return { success: !$("[data-q-success]").hidden, focused: document.activeElement === $("[data-q-success-heading]"),
    ref: ($("[data-q-sum-ref]").textContent.match(/AA-\\d{4,5}/) || [])[0] || null };
})()`;
const clipOf = (sel) => `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.floor(r.left + scrollX), y: Math.floor(r.top + scrollY), width: Math.ceil(r.width), height: Math.ceil(r.height) }; })()`;
const shot = async (b, sel, file) => { const clip = await b.evaluate(clipOf(sel)); save(file, Buffer.from((await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...clip, scale: 1 } })).data, "base64")); return { file, ...clip }; };
const PANEL_TEXT = `(() => { const p = document.querySelector(".qpreview"); if (!p) return null; const card = (i) => { const c = p.querySelectorAll(".qpreview__card")[i];
  const h = [...c.querySelectorAll(".qpreview__hdr")].map((x) => x.textContent);
  return { from: h[0].replace(/^From: /, ""), to: h[1].replace(/^To: /, ""), subject: h[2].replace(/^Subject: /, ""), lines: [...c.querySelectorAll(".qpreview__line")].map((x) => x.textContent) }; };
  return { owner: card(0), customer: card(1) }; })()`;
const SAMPLE = { service: "kitchen", details: "New cabinets and counters, and move the sink under the window.", budget: "25-50k", timing: "1-3-months",
  name: "Jordan Lee", email: "jordan@example.com", phone: "(507) 555-0199", photo: true };
[SAMPLE.name, SAMPLE.email, SAMPLE.phone, SAMPLE.details].forEach((s) => pii.add(s));

const ui = {};
check("UI 1440: the panel renders from the real response (createElement/textContent), focus stays on the success heading, Tab reaches the panel", async () => {
  const b = await browser(1440);
  try {
    await b.send("Page.addScriptToEvaluateOnNewDocument", { source: OBS });
    await b.load(servers.demo.base + "/");
    const res = await b.evaluate(SUBMIT(SAMPLE));
    assert.ok(res.success && res.ref, JSON.stringify(res));
    assert.ok(res.focused, "success heading keeps focus");
    const panel = await b.evaluate(PANEL_TEXT);
    const expected = M.composePreview({ reference: res.ref, services: ["kitchen"], details: SAMPLE.details, budget: SAMPLE.budget, timing: SAMPLE.timing,
      name: SAMPLE.name, email: SAMPLE.email, phone: SAMPLE.phone, contactMethod: "email", photoCount: 1 });
    assert.deepEqual(panel, expected, "panel text = response preview = compose functions");
    const note = await b.evaluate(`(() => { const n = document.querySelector(".quote__demo-note"); return n && !n.hidden ? n.textContent : null; })()`);
    assert.equal(note, "Demo: no email was sent. The emails it would send are shown below.");
    // Layout shift across the success transition (from the final click to 1.5 s later).
    await sleep(1100);
    const cls = await b.evaluate(`(() => { const s = window.__ls.filter((e) => e.t >= window.__submitAt); return { all: +s.reduce((a, e) => a + e.v, 0).toFixed(4), excludingInput: +s.filter((e) => !e.input).reduce((a, e) => a + e.v, 0).toFixed(4), shifts: s }; })()`);
    // Screenshots before the keyboard test, so the panel's focus ring is not in the comparison.
    const panelShot = await shot(b, ".qpreview", "notify-panel-1440.png");
    const successShot = await shot(b, "[data-q-card]", "notify-success-1440.png");
    // Keyboard: Tab from the focused success heading.
    const order = [];
    for (let i = 0; i < 4; i++) {
      await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      order.push(await b.evaluate(`(() => { const a = document.activeElement; return a.matches(".qpreview") ? "PANEL section (" + a.getAttribute("aria-labelledby") + ", focus-visible: " + a.matches(":focus-visible") + ")" : (a.textContent || a.tagName).trim().slice(0, 40); })()`));
      if (order.at(-1).startsWith("PANEL")) break;
    }
    assert.ok(order.at(-1).startsWith("PANEL"), `Tab order: ${order.join(" -> ")}`);
    // Accessibility tree of the panel.
    const { nodes } = await b.send("Accessibility.getFullAXTree");
    const { root } = await b.send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await b.send("DOM.querySelector", { nodeId: root.nodeId, selector: ".qpreview" });
    const { node } = await b.send("DOM.describeNode", { nodeId });
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const top = nodes.find((n) => n.backendDOMNodeId === node.backendNodeId);
    const ax = [];
    const walk = (n, d) => { if (!n) return; const role = n.role?.value; const name = n.name?.value ?? "";
      if (!n.ignored && !["generic", "none", "InlineTextBox"].includes(role)) ax.push(`${"  ".repeat(d)}${role}${name ? ` "${name.slice(0, 70)}"` : ""}${n.properties?.find((p) => p.name === "level") ? ` level ${n.properties.find((p) => p.name === "level").value.value}` : ""}`);
      for (const c of n.childIds ?? []) walk(byId.get(c), n.ignored || ["generic", "none"].includes(role) ? d : d + 1); };
    walk(top, 0);
    assert.match(ax[0], /^region "What the owner and the customer would receive"/);
    // innerHTML / nodes check inside the panel: no element types other than the ones the script makes.
    const tags = await b.evaluate(`[...new Set([...document.querySelectorAll(".qpreview *")].map((e) => e.tagName))]`);
    assert.deepEqual(tags.sort(), ["DIV", "H3", "H4", "P"]);
    ui.ref1440 = res.ref;
    ui.cls1440 = cls;
    return { reference: res.ref, focusOnSuccessHeading: res.focused, tabOrder: order, cls, axTree: ax, panelTags: tags, panel: panelShot, success: successShot };
  } finally { b.close(); }
});

check("UI 390 and 768: panel stacks, no sideways scroll at 390 / 768 / 1440; visitor markup in the name stays text", async () => {
  const out = {};
  for (const w of [390, 768]) {
    const b = await browser(w);
    try {
      await b.load(servers.demo.base + "/");
      const f = w === 390 ? SAMPLE : { ...SAMPLE, name: `<img src=x onerror="window.__pwned=1"> <b>Bold</b> & "Co"`, email: "markup.test@example.com",
        details: `<script>window.__pwned=2</script> line one\nline two`, photo: false };
      [f.name, f.email, f.details].forEach((s) => pii.add(s));
      const res = await b.evaluate(SUBMIT(f));
      assert.ok(res.success, JSON.stringify(res));
      out[w] = await b.evaluate(`({ scrollWidth: document.documentElement.scrollWidth, innerWidth, pass: document.documentElement.scrollWidth <= innerWidth,
        cardsSideBySide: (() => { const c = document.querySelectorAll(".qpreview__card"); return c[0].getBoundingClientRect().top === c[1].getBoundingClientRect().top; })(),
        pwned: window.__pwned ?? null, injectedImg: !!document.querySelector(".qpreview img, .qpreview script, .qpreview b") })`);
      assert.ok(out[w].pass, `sideways scroll at ${w}`);
      assert.equal(out[w].cardsSideBySide, false, `cards stack at ${w}`);
      assert.equal(out[w].pwned, null);
      assert.equal(out[w].injectedImg, false);
      if (w === 768) {
        const name = await b.evaluate(`document.querySelector(".qpreview__line").textContent`);
        assert.equal(name, `Name: <img src=x onerror="window.__pwned=1"> <b>Bold</b> & "Co"`);
        out[w].firstLineShownAsText = name;
      }
      out[w].panel = await shot(b, ".qpreview", `notify-panel-${w}.png`);
      if (w === 390) out[w].success = await shot(b, "[data-q-card]", "notify-success-390.png");
    } finally { b.close(); }
  }
  const b = await browser(1440);
  try {
    await b.load(servers.demo.base + "/?demo=success");
    await b.evaluate(`(async () => { for (let i = 0; i < 100 && !document.querySelector(".qpreview"); i++) await new Promise((x) => setTimeout(x, 50)); })()`);
    out[1440] = await b.evaluate(`({ scrollWidth: document.documentElement.scrollWidth, innerWidth, pass: document.documentElement.scrollWidth <= innerWidth,
      cardsSideBySide: (() => { const c = document.querySelectorAll(".qpreview__card"); return c[0].getBoundingClientRect().top === c[1].getBoundingClientRect().top; })() })`);
    assert.ok(out[1440].pass);
    assert.equal(out[1440].cardsSideBySide, true, "side by side from 1024");
  } finally { b.close(); }
  return out;
});

check("UI ?demo=success: shows the panel with the built-in Jordan Lee sample (AA-1042) and sends nothing", async () => {
  const b = await browser(1440);
  try {
    const reqs = [];
    await b.send("Network.enable");
    b.on((m) => { if (m.method === "Network.requestWillBeSent") reqs.push(`${m.params.request.method} ${new URL(m.params.request.url).pathname}`); });
    await b.load(servers.demo.base + "/?demo=success#quote");
    await b.evaluate(`(async () => { for (let i = 0; i < 100 && !document.querySelector(".qpreview"); i++) await new Promise((x) => setTimeout(x, 50)); })()`);
    await sleep(500);
    const panel = await b.evaluate(PANEL_TEXT);
    const sample = M.composePreview({ reference: "AA-1042", services: ["kitchen"], details: SAMPLE.details, budget: "25-50k", timing: "1-3-months",
      name: "Jordan Lee", email: "jordan@example.com", phone: "(507) 555-0199", contactMethod: "email", photoCount: 1 });
    assert.deepEqual(panel, sample);
    const api = reqs.filter((r) => r.includes("/api/"));
    assert.deepEqual(api, [], "no API request");
    const s = await shot(b, ".qpreview", "notify-demo-success-1440.png");
    return { apiRequests: api, owner: panel.owner, customer: panel.customer, file: s.file };
  } finally { b.close(); }
});

check("UI contrast pairs (computed colours, WCAG 2.x)", async () => {
  const b = await browser(1440);
  try {
    await b.load(servers.demo.base + "/?demo=success#quote");
    await b.evaluate(`(async () => { for (let i = 0; i < 100 && !document.querySelector(".qpreview"); i++) await new Promise((x) => setTimeout(x, 50)); })()`);
    const items = {
      "Panel eyebrow (brass-small on page cream)": [".qpreview__eyebrow", "text", 4.5],
      "Panel heading (ink on page cream)": [".qpreview__title", "text", 3],
      "Panel intro (muted on page cream)": [".qpreview__intro", "text", 4.5],
      "Card eyebrow (brass-small on white)": [".qpreview__card-eyebrow", "text", 4.5],
      "From / To lines (muted on white)": [".qpreview__hdr", "text", 4.5],
      "Subject line (ink on white)": [".qpreview__hdr--subject", "text", 4.5],
      "Body paragraphs (ink on white)": [".qpreview__line", "text", 4.5],
      "Success demo line (muted on white)": [".quote__demo-note", "text", 4.5],
      "Card border (border-default on page cream; decorative, no 3:1 need)": [".qpreview__card", "border", 1],
    };
    const r = await b.evaluate(`(() => {
      const parse = (c) => { const m = c.match(/[\\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 }; };
      const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      const L = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
      const ratio = (a, b) => { const x = L(a), y = L(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
      const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a > 0) return c; } return { r: 255, g: 255, b: 255 }; };
      const out = {};
      for (const [k, [sel, kind, need]] of Object.entries(${JSON.stringify(items)})) {
        const e = document.querySelector(sel); if (!e) { out[k] = { missing: sel }; continue; }
        const cs = getComputedStyle(e); const fg = parse(kind === "border" ? cs.borderTopColor : cs.color);
        const bg = kind === "border" ? bgOf(e.parentElement) : bgOf(e); const r = ratio(fg, bg);
        out[k] = { ratio: +r.toFixed(2), need, pass: r >= need, fg: "rgb(" + fg.r + "," + fg.g + "," + fg.b + ")", bg: "rgb(" + bg.r + "," + bg.g + "," + bg.b + ")" };
      }
      return out; })()`);
    for (const [k, v] of Object.entries(r)) assert.ok(v.pass, `${k}: ${JSON.stringify(v)}`);
    return r;
  } finally { b.close(); }
});

check("Comparison sheets: Figma 15:161 | built panel at 1440; Figma 61:515 | built panel 390 | built success card 390; Figma 14:556 | built success card", async () => {
  const sheet = async (file, cells, width) => {
    const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:20px;background:#fff;font:600 14px system-ui;color:#2B2118}.row{display:flex;gap:24px;align-items:flex-start}figure{margin:0}figcaption{margin-bottom:6px}img{display:block;border:1px solid #ccc}</style><div class="row">${cells.map(([cap, src, w]) => `<figure><figcaption>${cap}</figcaption><img src="${src}" style="width:${w}px"></figure>`).join("")}</div>`;
    const p = join(OUT, `_${file}.html`);
    writeFileSync(p, html);
    const c = await launch({ port: cport++ });
    try { await c.viewport({ w: width, h: 900, mobile: false }); await c.load(pathToFileURL(p).href); return save(file, Buffer.from(await c.screenshot({ fullPage: true }), "base64")); }
    finally { c.close(); unlinkSync(p); }
  };
  const need = ["figma-preview-panel-15-161.png", "figma-preview-panel-phone-61-515.png", "figma-success-14-556.png", "figma-success-phone-15-812.png"];
  for (const f of need) assert.ok(existsSync(join(OUT, f)), `missing ${f} (export it from Figma first)`);
  return {
    sheets: [
      await sheet("notify-compare-1440.png", [["Figma 15:161 (desktop, 50%)", "figma-preview-panel-15-161.png", 720], ["Built panel at 1440 after a real demo submit (50%)", "notify-panel-1440.png", 720]], 1520),
      await sheet("notify-compare-390.png", [["Figma 61:515 (phone)", "figma-preview-panel-phone-61-515.png", 390], ["Built panel at 390", "notify-panel-390.png", 390],
        ["Figma 15:812 (phone success)", "figma-success-phone-15-812.png", 390], ["Built success card at 390", "notify-success-390.png", 350]], 1700),
      await sheet("notify-compare-success-1440.png", [["Figma 14:556 (success, desktop)", "figma-success-14-556.png", 640], ["Built success card at 1440", "notify-success-1440.png", 560]], 1300),
    ],
  };
});

check("Source check: no innerHTML in the form and panel code", async () => {
  const files = ["src/scripts/quote-form.js", "src/components/sections/QuoteSection.astro", "src/worker/lib/messages.js"];
  const hits = files.flatMap((f) => readFileSync(join(SITE, f), "utf8").split("\n").map((l, i) => [f, i + 1, l]).filter(([, , l]) => /innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(l)));
  assert.deepEqual(hits, []);
  return { grep: "innerHTML|outerHTML|insertAdjacentHTML|document.write", files, matches: hits.length };
});

check("Logs from the whole run: no test names, emails, phones, details, filenames or IPs anywhere; no photo tokens in the Worker's own log lines", async () => {
  await sleep(500);
  save("notify-wrangler-log.txt", log);
  const needles = [...pii].filter((s) => s && s.length >= 6);
  const tokens = needles.filter((s) => TOKEN_RE.test(s));
  const personal = needles.filter((s) => !TOKEN_RE.test(s));
  const found = personal.filter((s) => log.includes(s));
  assert.deepEqual(found, [], "personal data in the log");
  // Wrangler's dev server prints one access line per request ("[wrangler:info] GET /api/photo/<token> 200 OK"):
  // that is the request URL, not the Worker's logging. Everything else (the Worker's console output) must hold no token.
  const access = log.split(/\r?\n/).filter((l) => /^\[wrangler:info\] (GET|HEAD|POST|PUT|DELETE|PATCH|OPTIONS) \//.test(l));
  const workerLines = log.split(/\r?\n/).filter((l) => !access.includes(l));
  const tokenInWorkerLines = workerLines.filter((l) => TOKEN_RE.test(l) || tokens.some((t) => l.includes(t)));
  assert.deepEqual(tokenInWorkerLines, [], "photo token in the Worker's own logs");
  report.accessLogTokenLines = access.filter((l) => l.includes("/api/photo/")).length;
  const evts = log.match(/\{"evt":"[a-z_]+"[^}]*\}/g) ?? [];
  const fields = new Set(evts.flatMap((l) => Object.keys(JSON.parse(l))));
  const allowed = ["evt", "status", "code", "ms", "ref", "photos", "attempt", "deleted", "photosDeleted", "hashesCleared", "retried", "sent", "failed", "gaveUp"];
  assert.ok([...fields].every((f) => allowed.includes(f)), [...fields].join(","));
  return { searchedPersonalStrings: personal.length, searchedTokens: tokens.length, sample: personal.filter((s) => !/^[A-Z][a-z]+( [a-z]+)*:/.test(s)).slice(0, 14),
    found, tokenInWorkerLines: 0, photoUrlsInWranglerAccessLines: report.accessLogTokenLines, logFields: [...fields], eventLines: evts.length };
});

check("No console errors in any browser page", async () => {
  assert.deepEqual(consoleErrors, []);
  return { consoleErrors };
});

// ---------- run ----------
test("Notifications (Prompt 08)", async (t) => {
  const guard = checkAnimations();
  report.animationGuard = guard.ok ? "pass" : "fail";
  await startServer("demo", { port: 8791, env: envFile("demo", { IP_HASH_SALT: randomBytes(32).toString("base64"), PHOTO_LINK_SECRET: SECRET }) });
  await startServer("live", { port: 8792, live: true, env: envFile("live-fail", { IP_HASH_SALT: randomBytes(32).toString("base64"), PHOTO_LINK_SECRET: SECRET, QA_FAKE_DELIVERY: "fail" }) });
  try {
    for (const c of checks) {
      await t.test(c.name, async () => {
        try { report.results.push({ name: c.name, pass: true, detail: await c.fn() }); }
        catch (e) { report.results.push({ name: c.name, pass: false, detail: String(e?.message ?? e).slice(0, 1500) }); throw e; }
      });
    }
  } finally {
    for (const n of Object.keys(servers)) stopServer(n);
    save("notify-snapshots.txt", snapshots.join("\n"));
    try { rmSync(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
    catch { report.tempLeftBehind = "temporary state could not be deleted (locked); it holds only test data and throwaway secrets"; }
    const passed = report.results.filter((r) => r.pass).length;
    report.summary = `${passed}/${report.results.length} passed`;
    save("notify-report.json", JSON.stringify(report, null, 2));
    save("notify-test-output.txt", report.results.map((r) => `${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.pass ? "" : "\n      " + r.detail}`).join("\n") + `\n\n${report.summary}\n`);
  }
});
