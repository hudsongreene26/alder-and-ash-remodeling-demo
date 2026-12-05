// Quote form QA (Prompt 06), true device viewports through the Chrome DevTools Protocol. No dependencies.
// Usage (site running under `npx wrangler dev --local`):  npm run qa:quote
// Env: BASE_URL (default http://127.0.0.1:8787), QA_DIR (default the brief folder's qa/),
//      QA_ONLY=compare,tests,keyboard,fallbacks,contrast,cls,overflow,html,weight,privacy (subset).
// Comparisons need the Figma renders figma-quote-*.png in QA_DIR.
// The form's server answers (200 / 422 / non-JSON / no server) are simulated with a page-level fetch stub, so these
// UI checks do not depend on the Worker's state. The real endpoint is tested by `npm run qa:worker` (Prompt 07).
import { writeFileSync, readFileSync, readdirSync, mkdirSync, existsSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { launch, sleep } from "./lib/cdp.mjs";
import { checkAnimations } from "./check-animations.mjs";

const guard = checkAnimations();
if (!guard.ok) { console.error("Animation guard FAILED:", guard.error ?? JSON.stringify(guard.results.filter((r) => !r.ok))); process.exit(1); }

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const OUT = process.env.QA_DIR ?? "../brief/qa";
mkdirSync(OUT, { recursive: true });
const ONLY = process.env.QA_ONLY ? process.env.QA_ONLY.split(",") : null;
const want = (k) => !ONLY || ONLY.includes(k);
const VP = {
  1440: { w: 1440, h: 900, mobile: false },
  768: { w: 768, h: 1024, mobile: false },
  390: { w: 390, h: 844, mobile: true },
};
const save = (file, b64) => { writeFileSync(join(OUT, file), Buffer.from(b64, "base64")); return file; };
const report = { generated: new Date().toISOString(), base: BASE, animationGuard: guard.ok ? "pass" : "fail" };
const consoleErrors = [];
let port = 9620;
await fetch(BASE).catch(() => { throw new Error(`Site not reachable at ${BASE}. Start it first.`); });

const COPY = {
  services: "Choose at least one so we know what to plan for.",
  details: "Please add a few words about what you are planning.",
  photoType: "Wrong file type. Please use JPG or PNG.",
  photoSize: "Too large. Photos must be under 8 MB.",
  photoCount: "You can add up to 5 photos.",
  name: "Please add your name.",
  email: "Enter a valid email, like name@example.com.",
  phoneShort: "That phone number looks short. Include the area code.",
  phoneNeeded: "Add a phone number so we can reach you that way.",
  consent: "Please agree so we can reply to you.",
  server: "Something went wrong. Your answers are still here. Try again or call (507) 555-0142.",
};

async function open(w, path = "/", { wait = true } = {}) {
  const b = await launch({ port: port++ });
  b.on((m) => {
    if (m.method === "Runtime.exceptionThrown") consoleErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") consoleErrors.push(m.params.args.map((a) => a.value).join(" "));
  });
  await b.viewport(VP[w]);
  await b.load(BASE + path);
  if (wait) await ready(b);
  return b;
}
// Bring the quote section into view (loads the module) and wait for it.
async function ready(b) {
  await b.evaluate(`(async () => {
    document.documentElement.style.scrollBehavior = "auto";
    const r = document.getElementById("quote");
    window.scrollTo(0, r.getBoundingClientRect().top + scrollY - 40);
    for (let i = 0; i < 100 && r.dataset.qReady !== "true"; i++) await new Promise((x) => setTimeout(x, 50));
    await document.fonts.ready;
    return r.dataset.qReady;
  })()`);
}
const E = (b, js) => b.evaluate(`(async () => { const r = document.getElementById("quote"); const $ = (s) => r.querySelector(s);
  const wait = (ms) => new Promise((x) => setTimeout(x, ms)); ${js} })()`);
// Prompt 09: on step 3, Send works only once the Turnstile widget (Cloudflare's always-pass test sitekey) has given a
// token, so a press on step 3 first waits for it (up to 20 s). Other steps are unchanged.
const TS_WAIT = `if (!r.querySelector('[data-step="3"]').hidden && !$("[data-q-submit]").classList.contains("is-busy"))
  for (let i = 0; i < 200 && $("[data-q-submit]").getAttribute("aria-disabled") === "true"; i++) await wait(100);`;
const SUBMIT = `${TS_WAIT} $("[data-q-submit]").click(); await wait(120);`;
const pick = (key) => `$('input[name="services"][value="${key}"]').click();`;
const file = (name, bytes, type) => `(() => { const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array(${bytes})], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }));
  const inp = $("[data-upload-input]"); inp.files = dt.files; inp.dispatchEvent(new Event("change", { bubbles: true })); })();`;
const setv = (id, v) => `$("#${id}").value = ${JSON.stringify(v)};`;
const STATE = `return {
  step: [...r.querySelectorAll("[data-step]")].find((s) => !s.hidden)?.dataset.step ?? null,
  label: $("[data-q-step-label]").textContent, button: $("[data-q-submit]").textContent,
  focus: document.activeElement.id || document.activeElement.value || document.activeElement.textContent.trim().slice(0, 40),
  serverAlert: !$("[data-q-server-error]").hidden, success: !$("[data-q-success]").hidden,
  errors: [...r.querySelectorAll(".field--error .field__msg, .textarea--error .textarea__msg, .checkbox__err:not([hidden]), #q-services-err:not([hidden]), .upload__meta--error")].map((e) => e.textContent),
  invalid: [...r.querySelectorAll('[aria-invalid="true"]')].map((e) => e.id || e.name),
};`;
const cardClip = (b) => b.evaluate(`(() => { const r = document.querySelector("[data-q-card]").getBoundingClientRect(); return { x: Math.floor(r.left + scrollX), y: Math.floor(r.top + scrollY), width: Math.ceil(r.width), height: Math.ceil(r.height) }; })()`);
const sectionClip = (b) => b.evaluate(`(() => { const r = document.getElementById("quote").getBoundingClientRect(); return { x: 0, y: Math.floor(r.top + scrollY), width: Math.ceil(r.width), height: Math.ceil(r.height) }; })()`);
// The phone call bar is position: fixed, so a beyond-viewport capture paints it over whatever part of the card
// happens to sit under the viewport bottom. Hide it for card / section captures only.
const HIDE_CALLBAR = `(() => { const c = document.querySelector("[data-callbar]"); if (c) c.style.visibility = "hidden"; return true; })()`;
async function shot(b, clip, name) {
  await b.evaluate(HIDE_CALLBAR);
  const c = await clip;
  return save(name, (await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...c, scale: 1 } })).data);
}
const FILL_STEP2 = `${setv("q-details", "New cabinets and counters, and move the sink under the window.")}`;

// ---------- 1. Built states next to the Figma frames ----------
if (want("compare")) {
  report.compare = {};
  const states = {
    home: { setup: "", clip: "section" },
    "step1-error": { setup: SUBMIT },
    step2: { setup: `${pick("kitchen")} ${SUBMIT} $('[data-value="25-50k"]').click(); $('[data-value="1-3-months"]').click(); ${file("kitchen-before.jpg", 1887437, "image/jpeg")} await wait(60);` },
    "step2-errors": { setup: `${pick("kitchen")} ${SUBMIT} ${file("kitchen-wide-shot.heic", 2400000, "image/heic")} ${SUBMIT}` },
    step3: { setup: `${pick("kitchen")} ${SUBMIT} ${FILL_STEP2} ${SUBMIT} $("#q-consent").click(); $("[data-q-submit]").blur();` },
    "step3-errors": { setup: `${pick("kitchen")} ${SUBMIT} ${FILL_STEP2} ${SUBMIT} ${setv("q-name", "Jordan Lee")} ${setv("q-email", "jordan@")} ${setv("q-phone", "(507) 555")} ${SUBMIT} $("[data-q-submit]").blur();`, },
    submitting: { path: "/?demo=submitting" },
    "server-error": { path: "/?demo=server-error" },
    success: { path: "/?demo=success" },
  };
  for (const w of ["1440", "390", "768"]) {
    report.compare[w] = {};
    for (const [name, s] of Object.entries(states)) {
      const b = await open(w, s.path ?? "/");
      if (s.setup) await E(b, s.setup + " return true;");
      await sleep(150);
      await b.evaluate(`(document.activeElement?.blur?.(), window.getSelection()?.removeAllRanges(), true)`);
      const fileName = `quote-${name}-${w}.png`;
      report.compare[w][name] = { file: await shot(b, s.clip === "section" ? sectionClip(b) : cardClip(b), fileName), state: await E(b, STATE) };
      if (name === "home") report.compare[w]["home-section"] = await sectionClip(b);
      b.close();
    }
  }
  // Sheets: Figma | built, one stacked sheet per width.
  const pairs = {
    1440: [["home", "figma-quote-home-desktop-21-251.png"], ["step1-error", "figma-quote-step1-error-14-30.png"], ["step2", "figma-quote-step2-14-85.png"],
      ["step2-errors", "figma-quote-step2-errors-14-170.png"], ["step3", "figma-quote-step3-14-247.png"], ["step3-errors", "figma-quote-step3-errors-14-333.png"],
      ["submitting", "figma-quote-submitting-14-411.png"], ["server-error", "figma-quote-server-error-14-483.png"], ["success", "figma-quote-success-14-556.png"]],
    390: [["home", "figma-quote-home-phone-29-188.png"], ["step1-error", "figma-quote-step1-error-14-30.png"], ["step2", "figma-quote-step2-phone-15-678.png"],
      ["step2-errors", "figma-quote-step2-errors-14-170.png"], ["step3", "figma-quote-step3-14-247.png"], ["step3-errors", "figma-quote-step3-errors-phone-15-750.png"],
      ["submitting", "figma-quote-submitting-14-411.png"], ["server-error", "figma-quote-server-error-14-483.png"], ["success", "figma-quote-success-phone-15-812.png"]],
    768: Object.keys(states).map((k) => [k, null]),
  };
  const c = await launch({ port: port++ });
  report.compare.sheets = [];
  for (const w of ["1440", "390", "768"]) {
    const rows = pairs[w].map(([state, fig]) => {
      const node = fig ? fig.match(/(\d+-\d+)\.png$/)[1].replace("-", ":") : "";
      const figW = fig && /phone|29-188/.test(fig) ? 390 : state === "home" && w === "1440" ? 1440 : 640;
      const builtW = state === "home" ? (w === "1440" ? 1440 : Number(w)) : w === "1440" ? 560 : Number(w) - 40;
      const scale = state === "home" && w === "1440" ? 0.5 : 1;
      const figCell = fig && existsSync(join(OUT, fig)) ? `<figure><figcaption>Figma ${node}${figW === 640 ? " (desktop frame)" : ""}</figcaption><img src="${fig}" style="width:${figW * scale}px"></figure>` : "";
      return `<p class="h">${state} at ${w}</p><div class="row">${figCell}<figure><figcaption>Built</figcaption><img src="quote-${state}-${w}.png" style="width:${builtW * scale}px"></figure></div>`;
    }).join("");
    const p = join(OUT, `_quote-${w}.html`);
    writeFileSync(p, `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:20px;background:#fff;font:600 14px system-ui;color:#2B2118}.row{display:flex;gap:24px;align-items:flex-start;margin-bottom:28px}figure{margin:0}figcaption{margin-bottom:6px;font-weight:500}.h{margin:0 0 8px}img{display:block;border:1px solid #ccc}</style>${rows}`);
    await c.viewport({ w: w === "1440" ? 1500 : w === "390" ? 900 : 860, h: 900, mobile: false });
    await c.load(pathToFileURL(resolve(p)).href);
    report.compare.sheets.push(save(`quote-compare-${w}.png`, await c.screenshot({ fullPage: true })));
    unlinkSync(p);
  }
  c.close();
}

// ---------- 2. Behaviour tests (pass / fail) ----------
if (want("tests")) {
  const tests = [];
  const t = (name, pass, detail) => tests.push({ name, pass: Boolean(pass), detail });
  const fresh = (w = "1440", path = "/") => open(w, path);

  let b = await fresh();
  let s = await E(b, `${SUBMIT} ${STATE}`);
  t("No service chosen blocks Continue", s.step === "1" && s.errors.includes(COPY.services) && s.focus === "kitchen", s);
  s = await E(b, `${pick("kitchen")} ${SUBMIT} ${STATE}`);
  t("One service continues to step 2", s.step === "2" && s.label === "STEP 2 OF 3" && s.focus === "Tell us about it", s);
  b.close();

  b = await fresh();
  s = await E(b, `${pick("kitchen")} ${pick("bathroom")} ${pick("other")} ${SUBMIT} const n = r.querySelectorAll('input[name="services"]:checked').length; ${STATE.replace("return {", "return { checked: n,")}`);
  t("Several services continue to step 2", s.step === "2" && s.checked === 3, s);
  s = await E(b, `${setv("q-details", "too short")} ${SUBMIT} ${STATE}`);
  t("Details under 10 characters are rejected", s.step === "2" && s.errors.includes(COPY.details) && s.focus === "q-details", s);
  s = await E(b, `$('[data-value="10-25k"]').click(); $('[data-value="10-25k"]').click(); $('[data-value="asap"]').click(); $('[data-value="asap"]').click();
    const pressed = r.querySelectorAll('[data-q-single][aria-pressed="true"]').length; ${setv("q-details", "Ten chars!")} ${SUBMIT} ${STATE.replace("return {", "return { pressed,")}`);
  t("Budget and timing are optional and can be unselected", s.pressed === 0 && s.step === "3", s);
  b.close();

  b = await fresh();
  s = await E(b, `${pick("kitchen")} ${SUBMIT} ${file("wide.heic", 2400000, "image/heic")} await wait(60);
    return { rows: [...r.querySelectorAll(".upload__row")].map((x) => x.textContent), error: r.querySelector(".upload").classList.contains("upload--error") };`);
  t("Wrong file type rejected with the exact copy", s.rows.some((x) => x.includes(COPY.photoType)) && s.error, s);
  s = await E(b, `${file("huge.jpg", 9 * 1048576, "image/jpeg")} await wait(60); return { rows: [...r.querySelectorAll(".upload__row")].map((x) => x.textContent) };`);
  t("Oversize file rejected with the exact copy", s.rows.some((x) => x.includes("huge.jpg") && x.includes(COPY.photoSize)), s);
  s = await E(b, `for (let i = 1; i <= 5; i++) { ${file("p.jpg", 300000, "image/jpeg").replace('"p.jpg"', '`p${i}.jpg`')} await wait(20); }
    const dropHidden = r.querySelector("[data-upload-drop]").hidden;
    ${file("p6.png", 300000, "image/png")} await wait(60);
    return { dropHiddenAt5: dropHidden, rows: [...r.querySelectorAll(".upload__row")].map((x) => x.textContent), metaSample: r.querySelectorAll(".upload__meta")[2]?.textContent };`);
  t("Sixth photo rejected with the exact copy (drop zone hidden at 5)", s.dropHiddenAt5 && s.rows.some((x) => x.includes("p6.png") && x.includes(COPY.photoCount)), s);
  t("Added photo row reads \"size · Added\"", /^\d+\.\d MB  ·  Added$/.test(s.metaSample ?? ""), s.metaSample);
  b.close();

  b = await fresh();
  await E(b, `${pick("kitchen")} ${SUBMIT} ${FILL_STEP2} ${SUBMIT} return true;`);
  s = await E(b, `${setv("q-name", "Jordan Lee")} ${setv("q-email", "jordan@")} $("#q-consent").click(); ${SUBMIT} ${STATE}`);
  t("Invalid email rejected", s.errors.includes(COPY.email) && s.focus === "q-email", s);
  s = await E(b, `${setv("q-email", "jordan@example.com")} ${setv("q-phone", "(507) 555")} ${SUBMIT} ${STATE}`);
  t("Short phone rejected", s.errors.includes(COPY.phoneShort) && s.focus === "q-phone", s);
  s = await E(b, `${setv("q-phone", "")} $('input[name="contactMethod"][value="phone"]').click(); ${SUBMIT} ${STATE}`);
  t("Phone call chosen with no phone rejected", s.errors.includes(COPY.phoneNeeded) && s.focus === "q-phone", s);
  s = await E(b, `$('input[name="contactMethod"][value="email"]').click(); $("#q-consent").click(); ${SUBMIT} ${STATE}`);
  t("Consent unchecked rejected", s.errors.includes(COPY.consent) && s.focus === "q-consent", s);
  s = await E(b, `${setv("q-name", "")} ${SUBMIT} ${STATE}`);
  t("Empty name rejected", s.errors.includes(COPY.name) && s.focus === "q-name", s);
  b.close();

  b = await fresh();
  s = await E(b, `${pick("kitchen")} ${SUBMIT} ${FILL_STEP2} $('[data-value="25-50k"]').click(); ${file("kitchen.jpg", 1887437, "image/jpeg")} ${SUBMIT} ${STATE}`);
  t("Valid path reaches step 3", s.step === "3" && s.label === "STEP 3 OF 3" && s.button === "Send request" && s.focus === "How can we reach you?", s);
  s = await E(b, `${setv("q-name", "Jordan Lee")} $("[data-q-back]").click(); await wait(60);
    const s2 = { details: $("#q-details").value, budget: r.querySelector('[data-q-single][aria-pressed="true"]')?.dataset.value, photos: r.querySelectorAll(".upload__row").length };
    $("[data-q-back]").click(); await wait(60);
    const s1 = { kitchen: $('input[value="kitchen"]').checked };
    ${SUBMIT} ${SUBMIT} return { s2, s1, nameKept: $("#q-name").value, step: [...r.querySelectorAll("[data-step]")].find((x) => !x.hidden).dataset.step };`);
  t("Back keeps every answer", s.s2.details.startsWith("New cabinets") && s.s2.budget === "25-50k" && s.s2.photos === 1 && s.s1.kitchen && s.nameKept === "Jordan Lee" && s.step === "3", s);

  // Send with no server reachable (network failure): the server-error state must show with answers intact.
  s = await E(b, `${setv("q-email", "jordan@example.com")} $("#q-consent").click();
    window.__calls = []; window.fetch = (u, o) => { window.__calls.push({ url: String(u), method: o.method, keys: [...o.body.keys()], hasPhoto: o.body.getAll("photos").length, honeypot: o.body.has("website") }); return Promise.reject(new TypeError("Failed to fetch")); };
    ${SUBMIT} for (let i = 0; i < 60 && $("[data-q-server-error]").hidden; i++) await wait(100);
    ${STATE.replace("return {", "return { calls: window.__calls, kept: { name: $('#q-name').value, email: $('#q-email').value, details: $('#q-details').value }, alertText: $('[data-q-server-error] .alert__text').textContent, locked: $('[data-q-lock]').disabled,")}`);
  t("Send with no server shows the server-error state, answers intact", s.serverAlert && s.button === "Try again" && s.kept.name === "Jordan Lee" && s.kept.details.startsWith("New") && s.alertText.endsWith(COPY.server) && !s.locked, s);
  t("Submit is a multipart POST to /api/quote with every field, photos and the honeypot",
    s.calls[0]?.method === "POST" && /\/api\/quote$/.test(s.calls[0]?.url) && ["services", "details", "budget", "timing", "name", "email", "phone", "contactMethod", "consent", "website", "photos"].every((k) => s.calls[0].keys.includes(k)) && s.calls[0].hasPhoto === 1, s.calls[0]);
  s = await E(b, `${SUBMIT} for (let i = 0; i < 60 && window.__calls.length < 2; i++) await wait(100); await wait(400); ${STATE.replace("return {", "return { calls: window.__calls.length,")}`);
  t("Try again sends again", s.calls === 2 && s.serverAlert && s.button === "Try again", s);
  s = await E(b, `window.__n = 0; window.fetch = (u, o) => { window.__n++; return new Promise((res) => setTimeout(() => res(new Response("x", { status: 503 })), 800)); };
    ${TS_WAIT} $("[data-q-submit]").click(); $("[data-q-submit]").click(); await wait(50); $("[data-q-submit]").click();
    const during = { button: $("[data-q-submit]").textContent, status: $("[data-q-status]").textContent, locked: $("[data-q-lock]").disabled, ariaDisabled: $("[data-q-submit]").getAttribute("aria-disabled"), backHidden: $("[data-q-back]").hidden };
    await wait(1200); return { calls: window.__n, during };`);
  t("Double-press does nothing (one request while sending)", s.calls === 1 && s.during.button === "Sending…" && s.during.locked && s.during.ariaDisabled === "true", s);

  // Contract handling with a page-level stub (no server code).
  s = await E(b, `window.fetch = async () => new Response(JSON.stringify({ ok: false, errors: { email: "This email looks wrong.", services: "Pick a service." } }), { status: 422 });
    ${SUBMIT} await wait(200); ${STATE}`);
  t("422 shows the messages and returns to the step with the first error", s.step === "1" && s.errors.includes("Pick a service.") && s.focus === "kitchen", s);
  s = await E(b, `${SUBMIT} ${SUBMIT} window.fetch = async () => new Response("<html>oops</html>", { status: 200 }); ${SUBMIT} await wait(200); ${STATE}`);
  t("Non-JSON response shows the server-error state", s.serverAlert && s.step === "3", s);
  s = await E(b, `${setv("q-email", "jordan@example.com")} window.fetch = async () => new Response(JSON.stringify({ ok: true, reference: "AA-2001", summary: { services: ["kitchen", "bathroom"], budget: "25-50k", timing: "asap" }, photoCount: 2 }), { status: 200 });
    ${SUBMIT} await wait(200); return { success: !$("[data-q-success]").hidden, heading: $("[data-q-success-heading]").textContent, body: $("[data-q-success-body]").textContent,
      line: $("[data-q-sum-line]").textContent, photos: $("[data-q-sum-photos]").textContent, ref: $("[data-q-sum-ref]").textContent, focus: document.activeElement.textContent };`);
  t("200 shows success with the person's first name, email, summary and reference",
    s.success && s.heading === "Thanks, Jordan. We got your request." && s.body.includes("jordan@example.com") && s.line === "Kitchen, Bathroom  ·  $25k to $50k  ·  start as soon as possible" && s.photos === "2 photos attached" && s.ref === "Reference: AA-2001 (demo)" && s.focus === s.heading, s);
  b.close();

  // ?demo= previews: sample data, never a request.
  for (const demo of ["submitting", "server-error", "success"]) {
    b = await launch({ port: port++ });
    await b.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__fetches = 0; const f = window.fetch; window.fetch = (...a) => { if (String(a[0]).includes("/api/")) window.__fetches++; return f(...a); };` });
    await b.viewport(VP[1440]);
    await b.load(`${BASE}/?demo=${demo}`);
    await ready(b);
    await sleep(300);
    s = await E(b, `return { fetches: window.__fetches, button: $("[data-q-submit]").textContent, status: $("[data-q-status]").textContent, alert: !$("[data-q-server-error]").hidden,
      success: !$("[data-q-success]").hidden, heading: $("[data-q-success-heading]").textContent, line: $("[data-q-sum-line]").textContent, photos: $("[data-q-sum-photos]").textContent, ref: $("[data-q-sum-ref]").textContent,
      name: $("#q-name").value, locked: $("[data-q-lock]").disabled };`);
    if (demo === "server-error") s.afterTryAgain = await E(b, `${SUBMIT} await wait(300); return { fetches: window.__fetches, alert: !$("[data-q-server-error]").hidden };`);
    const ok = demo === "submitting" ? s.button === "Sending…" && s.locked && s.status.startsWith("Sending your request")
      : demo === "server-error" ? s.alert && s.button === "Try again" && s.name === "Jordan Lee" && s.afterTryAgain.fetches === 0
      : s.success && s.heading === "Thanks, Jordan. We got your request." && s.line === "Kitchen  ·  $25k to $50k  ·  start in 1 to 3 months" && s.photos === "1 photo attached" && s.ref === "Reference: AA-1042 (demo)";
    t(`?demo=${demo} opens that state and sends nothing`, ok && s.fetches === 0, s);
    b.close();
  }

  // data-quote-service pre-selection (module not loaded yet at the top of the page).
  b = await open("1440", "/", { wait: false });
  s = await b.evaluate(`(async () => { document.documentElement.style.scrollBehavior = "auto";
    const loadedBefore = document.getElementById("quote").dataset.qReady === "true";
    document.querySelector('.strip [data-quote-service="kitchen"]').click(); await new Promise((x) => setTimeout(x, 300));
    return { loadedBefore, hash: location.hash, kitchen: document.querySelector('input[name="services"][value="kitchen"]').checked }; })()`);
  t("Hero strip item pre-selects its service", !s.loadedBefore && s.kitchen && s.hash === "#quote", s);
  s = await b.evaluate(`(async () => { document.querySelector('.srow__link[data-quote-service="bathroom"]').click(); await new Promise((x) => setTimeout(x, 200));
    return { checked: [...document.querySelectorAll('input[name="services"]:checked')].map((i) => i.value) }; })()`);
  t("Services row pre-selects its service", s.checked.includes("bathroom"), s);
  b.close();
  b = await open("1440", "/?service=basement", { wait: false });
  s = await b.evaluate(`(async () => { await new Promise((x) => setTimeout(x, 300)); const a = document.querySelector("[data-empty-ask]");
    const attr = a.dataset.quoteService; a.click(); await new Promise((x) => setTimeout(x, 300));
    return { attr, text: a.textContent, basement: document.querySelector('input[name="services"][value="basement"]').checked }; })()`);
  t("Gallery \"Ask about a basement\" pre-selects Basement", s.attr === "basement" && s.basement, s);
  b.close();

  report.tests = { passed: tests.filter((x) => x.pass).length, total: tests.length, list: tests };
}

// ---------- 3. Keyboard only + accessibility tree ----------
if (want("keyboard")) {
  const b = await open("1440");
  const key = async (k, code = k, vk = 0) => {
    await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, ...(k === " " ? { text: " " } : k === "Enter" ? { text: String.fromCharCode(13) } : {}) });
    await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
    await sleep(90);
  };
  const tab = () => key("Tab", "Tab", 9);
  const type = async (text) => { await b.send("Input.insertText", { text }); await sleep(60); };
  const active = `(() => { const e = document.activeElement; const r = document.getElementById("quote");
    const lbl = e.labels?.[0]?.textContent?.trim() || e.getAttribute("aria-label") || e.textContent.trim();
    return { tag: e.tagName.toLowerCase(), type: e.type ?? null, id: e.id || null, name: e.name || null, value: e.value && e.type !== "textarea" ? e.value : null, label: (lbl || "").replace(/\\s+/g, " ").slice(0, 60),
      inQuote: r.contains(e), focusVisible: e.matches(":focus-visible") || !!e.closest(".chip, .checkbox, .upload")?.matches(":focus-within") }; })()`;
  const order = async (max = 30) => { const out = []; for (let i = 0; i < max; i++) { await tab(); const a = await b.evaluate(active); if (!a.inQuote) break; out.push(a); } return out; };
  const kb = {};
  await b.evaluate(`(() => { const h = document.getElementById("quote-title"); h.tabIndex = -1; h.focus(); return true; })()`);
  kb.step1Order = await order(10);
  // Space on Kitchen, Enter on Bathroom, Space again on Bathroom
  await b.evaluate(`document.querySelector('input[value="kitchen"]').focus(), true`);
  await key(" ", "Space", 32);
  await b.evaluate(`document.querySelector('input[value="bathroom"]').focus(), true`);
  await key("Enter", "Enter", 13);
  kb.chipsAfterSpaceEnter = await b.evaluate(`[...document.querySelectorAll('input[name="services"]:checked')].map((i) => i.value)`);
  const chipRect = await b.evaluate(`(() => { const r = document.activeElement.closest(".chip").getBoundingClientRect(); return { x: r.x + scrollX - 10, y: r.y + scrollY - 10, width: r.width + 20, height: r.height + 20 }; })()`);
  kb.chipFocusShot = save("quote-kb-chip-focus-1440.png", (await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...chipRect, scale: 1 } })).data);
  await key("Enter", "Enter", 13);       // Enter on the chip toggles it off again
  kb.bathroomAfterSecondEnter = await b.evaluate(`document.querySelector('input[value="bathroom"]').checked`);
  // Continue with Enter on the button: focus goes to the step 2 heading
  await b.evaluate(`document.querySelector("[data-q-submit]").focus(), true`);
  await key("Enter", "Enter", 13);
  kb.afterContinue = await b.evaluate(active);
  kb.step2Order = await order(20);
  // Failed Continue on step 2: focus to the first invalid control
  await b.evaluate(`document.querySelector("[data-q-submit]").focus(), true`);
  await key("Enter", "Enter", 13);
  kb.afterFailedContinue = await b.evaluate(active);
  await type("New cabinets and counters, please.");
  // Remove button focus: add two photos, remove the first from the keyboard
  await b.evaluate(`(() => { const dt = new DataTransfer(); for (const n of ["a.jpg", "b.jpg"]) dt.items.add(new File([new Uint8Array(1000)], n, { type: "image/jpeg" }));
    const i = document.querySelector("[data-upload-input]"); i.files = dt.files; i.dispatchEvent(new Event("change", { bubbles: true })); document.querySelector("[data-remove-photo]").focus(); return true; })()`);
  await key("Enter", "Enter", 13);
  kb.afterRemoveFirst = await b.evaluate(active);
  const remRect = await b.evaluate(`(() => { const r = document.querySelector(".upload").getBoundingClientRect(); return { x: r.x + scrollX - 10, y: r.y + scrollY - 10, width: r.width + 20, height: r.height + 20 }; })()`);
  kb.removeFocusShot = save("quote-kb-remove-focus-1440.png", (await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...remRect, scale: 1 } })).data);
  await key("Enter", "Enter", 13);
  kb.afterRemoveLast = await b.evaluate(active);
  await b.evaluate(`document.querySelector("[data-q-submit]").focus(), true`);
  await key("Enter", "Enter", 13);
  kb.afterContinueToStep3 = await b.evaluate(active);
  kb.step3Order = await order(20);
  // Checkbox: Space and Enter
  await b.evaluate(`document.getElementById("q-consent").focus(), true`);
  await key(" ", "Space", 32);
  const c1 = await b.evaluate(`document.getElementById("q-consent").checked`);
  await key("Enter", "Enter", 13);
  const c2 = await b.evaluate(`document.getElementById("q-consent").checked`);
  kb.consentSpaceThenEnter = [c1, c2];
  const cbRect = await b.evaluate(`(() => { const r = document.querySelector(".checkbox").getBoundingClientRect(); return { x: r.x + scrollX - 10, y: r.y + scrollY - 14, width: r.width + 20, height: r.height + 28 }; })()`);
  kb.checkboxFocusShot = save("quote-kb-checkbox-focus-1440.png", (await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...cbRect, scale: 1 } })).data);
  // Failed Send: focus to the first invalid control (name is empty)
  await b.evaluate(`document.querySelector("[data-q-submit]").focus(), true`);
  await key("Enter", "Enter", 13);
  kb.afterFailedSend = await b.evaluate(active);
  await b.evaluate(`(document.getElementById("q-email").value = "jordan@", document.getElementById("q-phone").value = "(507) 555", document.getElementById("q-consent").checked = false, true)`);
  await b.evaluate(`document.querySelector("[data-q-submit]").focus(), true`);
  await key("Enter", "Enter", 13);

  // Accessibility tree helpers
  const val = (n, k) => n[k]?.value;
  const prop = (n, k) => n.properties?.find((p) => p.name === k)?.value?.value;
  const axQuote = async () => {
    const { nodes } = await b.send("Accessibility.getFullAXTree");
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const describe = (n, depth = 0) => {
      if (!n) return [];
      if (n.ignored) return (n.childIds ?? []).flatMap((id) => describe(byId.get(id), depth));
      const role = val(n, "role");
      if (role === "InlineTextBox" || role === "StaticText") return [];
      const flags = ["invalid", "required", "checked", "pressed", "disabled", "live", "focusable"].map((k) => prop(n, k) != null && prop(n, k) !== false && prop(n, k) !== "false" ? `${k}=${prop(n, k)}` : "").filter((x) => x && x !== "focusable=true").join(" ");
      const desc = val(n, "description") ? ` desc="${val(n, "description")}"` : "";
      const line = `${"  ".repeat(depth)}${role} "${(val(n, "name") ?? "").replace(/\s+/g, " ")}"${desc}${flags ? " " + flags : ""}`;
      return [line, ...(n.childIds ?? []).flatMap((id) => describe(byId.get(id), depth + 1))];
    };
    const region = nodes.find((n) => !n.ignored && val(n, "role") === "region" && val(n, "name") === "Tell us what you are planning");
    return describe(region).filter((l) => !/^\s*(generic|paragraph|none|LineBreak) ""\s*$/.test(l));
  };
  kb.axStep3Errors = await axQuote();
  kb.step3ErrorsShot = save("quote-kb-step3-errors-1440.png", await (async () => { const c = await cardClip(b); return (await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...c, scale: 1 } })).data; })());
  b.close();
  const s = await open("1440", "/?demo=success");
  await sleep(300);
  kb.successFocus = await s.evaluate(`document.activeElement.textContent`);
  const bAx = s;
  const { nodes } = await bAx.send("Accessibility.getFullAXTree");
  const v = (n, k) => n[k]?.value;
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const desc = (n, d = 0) => !n ? [] : n.ignored ? (n.childIds ?? []).flatMap((id) => desc(byId.get(id), d))
    : ["StaticText", "InlineTextBox"].includes(v(n, "role")) ? [] : [`${"  ".repeat(d)}${v(n, "role")} "${(v(n, "name") ?? "").replace(/\s+/g, " ")}"`, ...(n.childIds ?? []).flatMap((id) => desc(byId.get(id), d + 1))];
  kb.axSuccess = desc(nodes.find((n) => !n.ignored && v(n, "role") === "region" && v(n, "name") === "Tell us what you are planning")).filter((l) => !/^\s*(generic|paragraph|none) ""\s*$/.test(l));
  s.close();
  report.keyboard = kb;
}

// ---------- 4. Fallbacks: JS off, reduced motion ----------
if (want("fallbacks")) {
  report.fallbacks = {};
  for (const w of ["1440", "390"]) {
    const b = await launch({ port: port++ });
    await b.send("Emulation.setScriptExecutionDisabled", { value: true });
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    await b.evaluate(`(document.documentElement.style.scrollBehavior = "auto", window.scrollTo(0, document.getElementById("quote").getBoundingClientRect().top + scrollY - 40), true)`);
    await sleep(500);
    const st = await b.evaluate(`(() => { const r = document.getElementById("quote"); const vis = (e) => e && getComputedStyle(e).display !== "none";
      const p = r.querySelector(".quote__nojs");
      return { htmlClass: document.documentElement.className, fallbackVisible: vis(p), fallbackText: p.textContent.trim(), links: [...p.querySelectorAll("a")].map((a) => a.getAttribute("href")),
        cardVisible: vis(r.querySelector("[data-q-card]")), focusableInCard: [...r.querySelectorAll("[data-q-card] a, [data-q-card] button, [data-q-card] input, [data-q-card] textarea")].filter((e) => e.offsetParent !== null).length }; })()`);
    report.fallbacks[`js-off-${w}`] = { ...st, file: await shot(b, sectionClip(b), `quote-js-off-${w}.png`) };
    b.close();
  }
  for (const w of ["1440", "390"]) {
    const shots = {};
    for (const mode of ["no-preference", "reduce"]) {
      const b = await launch({ port: port++ });
      await b.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: mode }] });
      await b.viewport(VP[w]);
      await b.load(BASE + "/");
      await ready(b);
      await E(b, `${pick("kitchen")} ${SUBMIT} $("[data-q-submit]").blur(); return true;`);
      await sleep(200);
      await b.evaluate(HIDE_CALLBAR);
      const c = await cardClip(b);
      shots[mode] = (await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...c, scale: 1 } })).data;
      if (mode === "reduce") {
        save(`quote-reduced-motion-step2-${w}.png`, shots[mode]);
        shots.anims = await b.evaluate(`document.getAnimations().filter((a) => a.effect?.target?.closest?.("#quote")).length`);
        shots.transitions = await b.evaluate(`getComputedStyle(document.querySelector("[data-q-bar] .brassline__fill")).transitionDuration`);
      }
      b.close();
    }
    // Reduced motion drops the hero's scroll track, so the card sits ~1080px higher on the page and text can
    // rasterise a level or two differently. Report the pixel difference rather than a bare yes / no.
    const d = await launch({ port: port++ });
    const diff = await d.evaluate(`(async () => {
      const load = (s) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.src = "data:image/png;base64," + s; });
      const [a, b] = await Promise.all([load(${JSON.stringify(shots["no-preference"])}), load(${JSON.stringify(shots.reduce)})]);
      if (a.width !== b.width || a.height !== b.height) return { sameSize: false };
      const g = (i) => { const cv = new OffscreenCanvas(i.width, i.height); const x = cv.getContext("2d"); x.drawImage(i, 0, 0); return x.getImageData(0, 0, i.width, i.height).data; };
      const A = g(a), B = g(b); let n = 0, m = 0;
      for (let p = 0; p < A.length; p += 4) { const dd = Math.max(Math.abs(A[p] - B[p]), Math.abs(A[p + 1] - B[p + 1]), Math.abs(A[p + 2] - B[p + 2])); if (dd) { n++; if (dd > m) m = dd; } }
      return { sameSize: true, diffPixels: n, ofPixels: a.width * a.height, maxChannelDiff: m };
    })()`);
    d.close();
    report.fallbacks[`reduced-motion-${w}`] = { file: `quote-reduced-motion-step2-${w}.png`, vsNormal: diff, animationsInQuote: shots.anims, progressTransition: shots.transitions };
  }
}

// ---------- 5. Contrast (computed colours) ----------
if (want("contrast")) {
  report.contrast = {};
  const measure = (items) => `(() => {
    const parse = (c) => { const m = c.match(/[\\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 }; };
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const L = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    const ratio = (a, b) => { const x = L(a), y = L(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a > 0) return c; } return { r: 255, g: 255, b: 255 }; };
    const out = {};
    for (const [k, [sel, kind, need]] of Object.entries(${JSON.stringify(items)})) {
      const e = [...document.querySelectorAll(sel)].find((x) => x.getClientRects().length);
      if (!e) { out[k] = { missing: sel }; continue; }
      const cs = getComputedStyle(e);
      const fg = parse(kind === "border" ? cs.borderTopColor : kind === "bg" ? cs.backgroundColor : kind === "placeholder" ? getComputedStyle(e, "::placeholder").color : cs.color);
      const bg = kind === "border" || kind === "bg" ? bgOf(e.parentElement) : bgOf(e);
      const r = ratio(fg, bg);
      out[k] = { ratio: +r.toFixed(2), need, pass: r >= need, fg: "rgb(" + fg.r + "," + fg.g + "," + fg.b + ")", bg: "rgb(" + bg.r + "," + bg.g + "," + bg.b + ")" };
    }
    return out;
  })()`;
  const b = await open("1440");
  await E(b, `${SUBMIT} return true;`);
  report.contrast.step1 = await b.evaluate(measure({
    "Progress label STEP n OF 3 (dark brass on white)": ["[data-q-step-label]", "text", 4.5],
    "Info Alert text (ink on sand)": ["[data-demo-banner] .alert__text", "text", 4.5],
    "Info Alert icon (ink circle on sand)": ["[data-demo-banner] .alert__icon", "bg", 3],
    "Error text (red on white)": ["#q-services-err", "text", 4.5],
    "Chip unselected text (ink on white)": [".chip__face", "text", 4.5],
    "Chip outline (walnut on white, 3:1)": [".chip__face", "border", 3],
    "Section eyebrow (dark brass on sand)": [".quote__eyebrow", "text", 4.5],
    "Section lede (muted on sand)": [".quote__lede--long", "text", 4.5],
  }));
  await E(b, `${pick("kitchen")} ${SUBMIT} ${file("x.heic", 1000, "image/heic")} ${SUBMIT} return true;`);
  report.contrast.step2 = await b.evaluate(measure({
    "Chip selected text (cream on walnut)": ['input:checked + .chip__face, [aria-pressed="true"] .chip__face', "text", 4.5],
    "Textarea outline, error (red on white, 3:1)": [".textarea--error .textarea__input", "border", 3],
    "Field hint (muted on white)": [".textarea__msg", "text", 4.5],
    "Upload row error (red on white)": [".upload__meta--error", "text", 4.5],
    "Upload Remove (dark brass on white)": [".upload__remove", "text", 4.5],
  }));
  await E(b, `${FILL_STEP2} ${SUBMIT} ${SUBMIT} return true;`);
  report.contrast.step3 = await b.evaluate(measure({
    "Field outline, default (border-field on white, 3:1)": ["#q-phone", "border", 3],
    "Field outline, error (red on white, 3:1)": ["#q-email", "border", 3],
    "Field error text (red on white)": [".field--error .field__msg", "text", 4.5],
    "Placeholder (muted on white)": ["#q-phone", "placeholder", 4.5],
    "Checkbox box, error (red on white, 3:1)": [".checkbox--error .checkbox__box", "border", 3],
    "Checkbox label, error (red on white)": [".checkbox--error .checkbox__label", "text", 4.5],
  }));
  b.close();
  const e = await open("1440", "/?demo=server-error");
  report.contrast.serverError = await e.evaluate(measure({ "Server error Alert text (ink on error tint)": ["[data-q-server-error] .alert__text", "text", 4.5], "Server error Alert outline": ["[data-q-server-error]", "border", 3] }));
  e.close();
  const s = await open("1440", "/?demo=success");
  report.contrast.success = await s.evaluate(measure({
    "Success heading (ink on white)": ["[data-q-success-heading]", "text", 3],
    "Success body (muted on white)": ["[data-q-success-body]", "text", 4.5],
    "Summary text (ink on sand panel)": ["[data-q-sum-line]", "text", 4.5],
    "Check badge (ink on brass)": [".quote__badge", "text", 3],
  }));
  s.close();
  const sub = await open("1440", "/?demo=submitting");
  report.contrast.submitting = await sub.evaluate(measure({ "Sending status line (muted on white)": ["[data-q-status]", "text", 4.5] }));
  sub.close();
}

// ---------- 6. CLS: full scroll, and across step changes (click and keyboard) ----------
if (want("cls")) {
  report.cls = {};
  const OBS = `window.__ls = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__ls.push({ v: e.value, input: e.hadRecentInput, nodes: (e.sources || []).map((s) => s.node && (s.node.className || s.node.nodeName)) }); }).observe({ type: "layout-shift", buffered: true });`;
  for (const w of ["1440", "390"]) {
    const b = await launch({ port: port++ });
    await b.send("Page.addScriptToEvaluateOnNewDocument", { source: OBS });
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    const scroll = await b.evaluate(`(async () => { document.documentElement.style.scrollBehavior = "auto";
      const max = () => document.documentElement.scrollHeight - innerHeight;
      for (let y = 0; y <= max(); y += 50) { window.scrollTo({ top: y, behavior: "instant" }); await new Promise((r) => requestAnimationFrame(r)); }
      await new Promise((r) => setTimeout(r, 600)); const c = window.__ls.filter((s) => !s.input); return { cls: +c.reduce((a, s) => a + s.v, 0).toFixed(5), shifts: c }; })()`);
    await ready(b);
    const before = await b.evaluate(`window.__ls.length`);
    const click = async (sel) => {
      const pt = await b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      await b.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
      await b.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
      await sleep(700);
    };
    await click("[data-q-submit]");                                  // step 1 error
    await click('input[value="kitchen"] + .chip__face');
    await click("[data-q-submit]");                                  // to step 2
    await b.evaluate(`(document.getElementById("q-details").value = "New cabinets and counters, please.", true)`);
    await click("[data-q-submit]");                                  // to step 3
    await click("[data-q-back]");                                    // back to 2
    await b.evaluate(`document.querySelector("[data-q-submit]").focus(), true`);
    await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await sleep(700);                                                // keyboard to step 3
    const steps = await b.evaluate(`(() => { const s = window.__ls.slice(${before});
      return { allShifts: +s.reduce((a, x) => a + x.v, 0).toFixed(5), excludedAsRecentInput: +s.filter((x) => x.input).reduce((a, x) => a + x.v, 0).toFixed(5),
        countedByCls: +s.filter((x) => !x.input).reduce((a, x) => a + x.v, 0).toFixed(5), entries: s.length }; })()`);
    report.cls[w] = { fullScroll: scroll, stepChanges: steps };
    b.close();
  }
}

// ---------- 7. Sideways scrolling ----------
if (want("overflow")) {
  report.overflow = {};
  for (const w of ["390", "768", "1440"]) {
    const b = await open(w);
    const base = await b.evaluate(`({ scrollWidth: document.documentElement.scrollWidth, innerWidth })`);
    await E(b, `${pick("kitchen")} ${SUBMIT} ${file("a-very-long-file-name-for-a-kitchen-photo-taken-on-a-phone-2026-11-27.jpg", 2000, "image/jpeg")} ${FILL_STEP2} ${SUBMIT} ${setv("q-email", "x")} ${SUBMIT} return true;`);
    const step3 = await b.evaluate(`({ scrollWidth: document.documentElement.scrollWidth, innerWidth })`);
    report.overflow[w] = { home: { ...base, pass: base.scrollWidth <= base.innerWidth }, step3Errors: { ...step3, pass: step3.scrollWidth <= step3.innerWidth } };
    b.close();
  }
}

// ---------- 8. Built HTML ----------
if (want("html")) {
  const dist = resolve("dist");
  report.html = {};
  for (const page of ["index.html", "privacy/index.html"]) {
    const html = readFileSync(join(dist, page), "utf8");
    report.html[page] = {
      noindex: /<meta name="robots" content="noindex, nofollow"/.test(html),
      h1Count: (html.match(/<h1[\s>]/g) || []).length,
      thirdPartyUrls: [...html.matchAll(/(?:src|href|action|srcset)="(https?:\/\/[^"]+)"/g)].map((m) => m[1]),
      quoteServiceAttrs: (html.match(/data-quote-service="/g) || []).length,
      formNovalidate: page === "index.html" ? /<form[^>]*novalidate/.test(html) : undefined,
    };
  }
  const headers = readFileSync(resolve("public/_headers"), "utf8");
  report.html.xRobotsHeader = /X-Robots-Tag: noindex, nofollow/.test(headers);
  // Prompt 09: exactly one third-party origin is allowed anywhere in the built site (HTML, CSS, JS):
  // Cloudflare Turnstile, loaded by the quote form module when step 3 opens. Anything else fails the check.
  const ALLOWED = ["https://challenges.cloudflare.com"];
  const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? files(join(dir, d.name)) : [join(dir, d.name)]);
  const found = {};
  for (const f of files(dist).filter((x) => /\.(html|js|css|mjs)$/.test(x))) {
    for (const m of readFileSync(f, "utf8").matchAll(/https?:\/\/[A-Za-z0-9.-]+(?::\d+)?/g)) {
      if (m[0] === "http://www.w3.org") continue;   // SVG / XML namespace identifiers, never requested
      (found[m[0]] ??= new Set()).add(f.slice(dist.length + 1).replace(/\\/g, "/"));
    }
  }
  report.html.originsInBuild = Object.fromEntries(Object.entries(found).map(([o, s]) => [o, [...s]]));
  report.html.onlyAllowedThirdParty = Object.keys(found).every((o) => ALLOWED.includes(o));
  report.html.turnstileOnlyInFormModule = (found[ALLOWED[0]] ? [...found[ALLOWED[0]]] : []).every((f) => /^_astro\/quote-form\.[\w-]+\.js$/.test(f));
  report.html.pass = report.html.onlyAllowedThirdParty && report.html.turnstileOnlyInFormModule
    && ["index.html", "privacy/index.html"].every((p) => report.html[p].noindex && report.html[p].thirdPartyUrls.length === 0);
}

// ---------- 9. Weight at 1440: first screen and full page ----------
if (want("weight")) {
  const b = await launch({ port: port++ });
  const reqs = new Map();
  await b.send("Network.enable");
  await b.send("Network.setCacheDisabled", { cacheDisabled: true });
  b.on((m) => {
    if (m.method === "Network.requestWillBeSent") reqs.set(m.params.requestId, { url: m.params.request.url, type: m.params.type });
    if (m.method === "Network.loadingFinished" && reqs.has(m.params.requestId)) reqs.get(m.params.requestId).bytes = m.params.encodedDataLength;
  });
  await b.viewport(VP[1440]);
  await b.load(BASE + "/");
  await sleep(800);
  const list = () => [...reqs.values()].filter((r) => r.bytes != null && !r.url.startsWith("data:"));
  const first = list();
  await b.evaluate(`(async () => { document.documentElement.style.scrollBehavior = "auto"; const max = document.documentElement.scrollHeight;
    for (let y = 0; y <= max; y += 300) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 80)); } return true; })()`);
  await sleep(1200);
  const all = list();
  const kb = (l) => +(l.reduce((s, r) => s + r.bytes, 0) / 1024).toFixed(1);
  const scripts = (l) => l.filter((r) => r.type === "Script").map((r) => ({ file: r.url.split("/").pop(), kb: +(r.bytes / 1024).toFixed(1) }));
  report.weight = { firstScreenKB: kb(first), firstScreenScripts: scripts(first), fullPageKB: kb(all), allScripts: scripts(all), baselineBeforePrompt06KB: 270.9 };
  b.close();
}

// ---------- 10. /privacy and the footer link ----------
if (want("privacy")) {
  report.privacy = {};
  for (const w of ["1440", "390"]) {
    const b = await open(w, "/privacy", { wait: false });
    report.privacy[w] = { file: save(`quote-privacy-${w}.png`, await b.screenshot({ fullPage: true })),
      info: await b.evaluate(`({ h1: document.querySelector("h1").textContent, h2: [...document.querySelectorAll("main h2")].map((h) => h.textContent), robots: document.querySelector('meta[name="robots"]').content, overflow: document.documentElement.scrollWidth > innerWidth })`) };
    b.close();
  }
  const b = await open("1440", "/", { wait: false });
  const link = await b.evaluate(`(() => { const a = [...document.querySelectorAll(".site-footer__links a")].find((x) => x.textContent === "Privacy"); return a ? a.getAttribute("href") : null; })()`);
  const loaded = b.once("Page.loadEventFired");
  await b.evaluate(`([...document.querySelectorAll(".site-footer__links a")].find((x) => x.textContent === "Privacy").click(), true)`);
  await loaded;
  report.privacy.footerLink = { href: link, landedOn: await b.evaluate(`location.pathname`), h1: await b.evaluate(`document.querySelector("h1").textContent`) };
  const consent = await open("1440", "/?demo=server-error");
  report.privacy.consentLink = await consent.evaluate(`document.querySelector("#q-consent").closest(".checkbox").querySelector("a").getAttribute("href")`);
  consent.close();
  b.close();
}

report.consoleErrors = consoleErrors;
writeFileSync(join(OUT, ONLY ? "quote-report-partial.json" : "quote-report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ tests: report.tests ? `${report.tests.passed}/${report.tests.total}` : "-", failed: report.tests?.list.filter((x) => !x.pass).map((x) => x.name), consoleErrors }, null, 2));
