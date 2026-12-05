// Services + Process QA (Prompt 03), true device viewports through the Chrome DevTools Protocol.
// Usage (site running under `npx wrangler dev --local`):  npm run qa:sections
// Env: BASE_URL (default http://127.0.0.1:8787), QA_DIR (default the brief folder's qa/),
//      QA_ONLY=compare,states,fallbacks,contrast,cls,callbar,keyboard,anchors,weight (subset).
// Comparisons need the Figma renders in QA_DIR: figma-services-desktop-21-121.png, figma-process-desktop-21-151.png,
// figma-services-phone-29-97.png, figma-process-phone-29-124.png.
import { writeFileSync, mkdirSync, existsSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { launch, sleep } from "./lib/cdp.mjs";
import { checkAnimations } from "./check-animations.mjs";

// Stop early if the build lost any scroll-driven animation rule (see scripts/check-animations.mjs).
{
  const guard = checkAnimations();
  if (!guard.ok) {
    console.error("Animation guard FAILED:", guard.error ?? JSON.stringify(guard.results.filter((r) => !r.ok)));
    process.exit(1);
  }
}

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
const report = { generated: new Date().toISOString(), base: BASE };
let port = 9440;
await fetch(BASE).catch(() => { throw new Error(`Site not reachable at ${BASE}. Start it first.`); });

const NO_SMOOTH = `document.documentElement.style.scrollBehavior = "auto"; true`;
const frame = `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); await new Promise((r) => setTimeout(r, 120));`;
const scrollToY = (y) => `(async () => { window.scrollTo({ top: ${y}, behavior: "instant" }); ${frame} return scrollY; })()`;
const topOf = (sel) => `(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect().top + scrollY)`;
// Page coordinates: Page.captureScreenshot's clip is relative to the document, not the viewport.
const rectOf = (sel) => `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height }; })()`;
const PROCESS_STATE = `(() => {
  const line = document.querySelector(".process .brassline");
  const steps = [...document.querySelectorAll(".process__step")];
  return {
    lineClip: getComputedStyle(line).clipPath,
    lineAnimation: getComputedStyle(line).animationName,
    steps: steps.map((s) => ({ opacity: +(+getComputedStyle(s).opacity).toFixed(2), transform: getComputedStyle(s).transform })),
  };
})()`;

// Rewrites every @supports (animation-timeline: scroll()/view()) condition so it can never match: the exact
// code path of a browser without scroll-driven animations (Chrome 158 has no switch to turn them off).
async function rewriteSupports(b) {
  await b.send("Fetch.enable", { patterns: [
    { urlPattern: "*.css", requestStage: "Response" },
    { resourceType: "Document", requestStage: "Response" },   // component styles inlined into the HTML
  ] });
  const state = { rewritten: 0 };
  b.on(async (m) => {
    if (m.method !== "Fetch.requestPaused") return;
    const { requestId, responseHeaders = [], responseStatusCode = 200 } = m.params;
    const body = await b.send("Fetch.getResponseBody", { requestId });
    let css = body.base64Encoded ? Buffer.from(body.body, "base64").toString("utf8") : body.body;
    const re = /@supports\s*\(\s*animation-timeline:\s*(?:scroll|view)\(\)\s*\)/g;
    state.rewritten += (css.match(re) ?? []).length;
    css = css.replace(re, "@supports (animation-timeline: qa-unsupported-value)");
    const headers = responseHeaders.filter((h) => !/^content-(length|encoding)$/i.test(h.name));
    await b.send("Fetch.fulfillRequest", { requestId, responseCode: responseStatusCode, responseHeaders: headers, body: Buffer.from(css).toString("base64") });
  });
  return state;
}

// ---------- 1. Comparisons with the Figma frames ----------
if (want("compare")) {
  const b = await launch({ port: port++ });
  report.compare = {};
  for (const w of [1440, 768, 390]) {
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    await b.evaluate(NO_SMOOTH);
    for (const name of ["services", "process"]) {
      // Put the section at the top of the viewport (fully revealed state), then clip to it.
      await b.evaluate(scrollToY(`${topOf("#" + name)}`));
      if (name === "process") await b.evaluate(`(async () => { ${frame} return 1; })()`);
      const r = await b.evaluate(rectOf("#" + name));
      const file = save(`section-${name}-${w}.png`, await b.screenshot({ clip: { x: 0, y: r.y, width: r.width, height: Math.min(r.height, VP[w].h) } }));
      report.compare[`${name}-${w}`] = { file, height: Math.round(r.height), clippedToViewport: r.height > VP[w].h };
    }
  }
  b.close();

  const pairs = {
    1440: [["figma-services-desktop-21-121.png", "section-services-1440.png", "Services 21:121"], ["figma-process-desktop-21-151.png", "section-process-1440.png", "Process 21:151"]],
    390: [["figma-services-phone-29-97.png", "section-services-390.png", "Services 29:97"], ["figma-process-phone-29-124.png", "section-process-390.png", "Process 29:124"]],
  };
  const sheets = [];
  for (const [w, list] of Object.entries(pairs)) {
    if (!list.every(([f]) => existsSync(join(OUT, f)))) continue;
    const scale = w === "1440" ? 0.5 : 1;
    const html = list.map(([fig, built, label]) => `
      <div class="row"><figure><figcaption>Figma ${label}</figcaption><img src="${fig}" style="width:${w * scale}px"></figure>
      <figure><figcaption>Built, ${w}px viewport</figcaption><img src="${built}" style="width:${w * scale}px"></figure></div>`).join("");
    sheets.push({ file: `section-compare-${w}.png`, width: w === "1440" ? 1520 : 860, html });
  }
  sheets.push({ file: "section-768.png", width: 1620, html: `<div class="row"><figure><figcaption>Services at 768 (phone layout, no tablet frame)</figcaption><img src="section-services-768.png" style="width:768px"></figure><figure><figcaption>Process at 768</figcaption><img src="section-process-768.png" style="width:768px"></figure></div>` });
  const c = await launch({ port: port++ });
  for (const s of sheets) {
    const p = join(OUT, `_${s.file}.html`);
    writeFileSync(p, `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:20px;background:#fff;font:600 14px system-ui;color:#2B2118}.row{display:flex;gap:20px;align-items:flex-start;margin-bottom:24px}figure{margin:0}figcaption{margin-bottom:6px}img{display:block;border:1px solid #ccc}</style>${s.html}`);
    await c.viewport({ w: s.width, h: 900, mobile: false });
    await c.load(pathToFileURL(resolve(p)).href);
    save(s.file, await c.screenshot({ fullPage: true }));
    unlinkSync(p);
  }
  c.close();
  report.compare.sheets = sheets.map((s) => s.file);
}

// ---------- 2. Process band: not yet revealed, mid-reveal, fully revealed ----------
if (want("states")) {
  const b = await launch({ port: port++ });
  report.processStates = {};
  for (const w of [1440, 390]) {
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    await b.evaluate(NO_SMOOTH);
    const vh = VP[w].h;
    const lineTop = await b.evaluate(topOf(".process .brassline"));
    const bandBottom = await b.evaluate(`(${topOf("#process")} + document.querySelector("#process").offsetHeight)`);
    // Scan downward from "line just entering" and record the first positions that match each state.
    const found = {};
    for (let y = Math.round(lineTop - vh + 30); y <= bandBottom; y += 20) {
      await b.evaluate(scrollToY(y));
      const st = await b.evaluate(PROCESS_STATE);
      const ops = st.steps.map((s) => s.opacity);
      const visibleBand = true;
      if (!found.notYet && visibleBand && ops.every((o) => o === 0)) found.notYet = { y, st };
      if (!found.mid && ops.some((o) => o > 0.25 && o < 0.95)) found.mid = { y, st };
      const lineDrawn = st.lineClip === "none" || (st.lineClip.match(/-?[\d.]+/g) ?? []).every((n) => Math.abs(+n) < 0.5);
      if (!found.full && ops.every((o) => o === 1) && lineDrawn) { found.full = { y: y + 20, st }; break; }
    }
    report.processStates[w] = {};
    for (const k of ["notYet", "mid", "full"]) {
      if (!found[k]) { report.processStates[w][k] = "not found"; continue; }
      await b.evaluate(scrollToY(found[k].y));
      const st = await b.evaluate(PROCESS_STATE);
      report.processStates[w][k] = { scrollY: found[k].y, ...st, file: save(`process-${w}-${k}.png`, await b.screenshot()) };
    }
  }
  b.close();
}

// ---------- 3. Fallbacks: JS off, reduced motion, @supports rewritten ----------
if (want("fallbacks")) {
  report.fallbacks = {};
  const modes = [
    ["js-off", async (b) => b.send("Emulation.setScriptExecutionDisabled", { value: true })],
    ["reduced-motion", async (b) => b.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })],
    ["no-timeline", async (b) => rewriteSupports(b)],
  ];
  for (const [mode, setup] of modes) {
    const b = await launch({ port: port++ });
    const extra = await setup(b);
    for (const w of [1440, 390]) {
      await b.viewport(VP[w]);
      await b.load(BASE + "/");
      // At scroll 0 the band is far below the fold: in a fallback it must already be fully drawn and visible.
      const atTop = await b.evaluate(PROCESS_STATE);
      const top = await b.evaluate(topOf("#process"));
      await b.send("Runtime.evaluate", { expression: `window.scrollTo(0, ${top})` });
      await sleep(250);
      const r = await b.evaluate(rectOf("#process"));
      report.fallbacks[`${mode}-${w}`] = {
        ...(extra?.rewritten != null ? { supportsRulesRewritten: extra.rewritten } : {}),
        stateBeforeScrolling: atTop,
        file: save(`process-fallback-${mode}-${w}.png`, await b.screenshot({ clip: { x: 0, y: r.y, width: r.width, height: Math.min(r.height, VP[w].h) } })),
      };
    }
    b.close();
  }
}

// ---------- 4. Contrast (computed colours against the effective solid background) ----------
if (want("contrast")) {
  const b = await launch({ port: port++ });
  report.contrast = {};
  for (const w of [1440, 390]) {
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    // Reveal everything first so opacity animations do not lower the measured colour.
    await b.evaluate(NO_SMOOTH);
    await b.evaluate(scrollToY(`${topOf("#process")}`));
    report.contrast[w] = await b.evaluate(`(() => {
      const parse = (c) => { const m = c.match(/[\\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 }; };
      const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      const L = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
      const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a > 0) return c; } return { r: 255, g: 255, b: 255, a: 1 }; };
      const items = {
        "services eyebrow": ".services__eyebrow", "services H2": ".services__title", "services intro": ".services__lede",
        "row number": ".srow__num", "row title": ".srow__name", "row description": ".srow__desc", "row arrow": ".srow__arrow",
        "process eyebrow": ".process__eyebrow", "process H2": ".process__title", "step numeral": ".process__num",
        "step title": ".process__step-title", "step description": ".process__desc",
      };
      const out = {};
      for (const [k, sel] of Object.entries(items)) {
        const els = [...document.querySelectorAll(sel)].filter((e) => getComputedStyle(e).display !== "none" && e.offsetParent !== null);
        if (!els.length) { out[k] = "not displayed at this width"; continue; }
        let min = Infinity, sample;
        for (const e of els) {
          const cs = getComputedStyle(e); const fg = parse(cs.color); const bg = bgOf(e);
          const l1 = L(fg), l2 = L(bg); const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
          if (ratio < min) { min = ratio; sample = { color: cs.color, background: \`rgb(\${bg.r}, \${bg.g}, \${bg.b})\`, fontSize: cs.fontSize, fontWeight: cs.fontWeight }; }
        }
        const px = parseFloat(sample.fontSize), bold = +sample.fontWeight >= 700;
        const large = px >= 24 || (bold && px >= 18.66);
        out[k] = { lowest: +min.toFixed(2), need: large ? 3 : 4.5, pass: min >= (large ? 3 : 4.5), ...sample };
      }
      return out;
    })()`);
  }
  b.close();
}

// ---------- 5. CLS during a full scroll + console errors ----------
if (want("cls")) {
  const b = await launch({ port: port++ });
  const errors = [];
  b.on((m) => {
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.text);
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(m.params.args.map((a) => a.value).join(" "));
    if (m.method === "Log.entryAdded" && m.params.entry.level === "error") errors.push(m.params.entry.text);
  });
  await b.send("Log.enable");
  await b.send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__cls = 0; window.__shifts = [];
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) { window.__cls += e.value; window.__shifts.push({ v: e.value, nodes: (e.sources || []).map((s) => s.node && (s.node.className || s.node.nodeName)) }); } })
      .observe({ type: "layout-shift", buffered: true });` });
  report.cls = {};
  for (const w of [1440, 390]) {
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    await b.evaluate(NO_SMOOTH);
    report.cls[w] = await b.evaluate(`(async () => {
      const max = document.documentElement.scrollHeight - innerHeight;
      for (let y = 0; y <= max; y += 50) { window.scrollTo({ top: y, behavior: "instant" }); await new Promise((r) => requestAnimationFrame(r)); }
      window.scrollTo({ top: max, behavior: "instant" }); await new Promise((r) => setTimeout(r, 300));
      return { cls: window.__cls, shifts: window.__shifts, pageHeight: document.documentElement.scrollHeight };
    })()`);
  }
  report.consoleErrors = errors;
  b.close();
}

// ---------- 6. Phone call bar + target sizes ----------
if (want("callbar")) {
  report.callbar = {};
  for (const mode of ["animated", "js-off"]) {
    const b = await launch({ port: port++ });
    if (mode === "js-off") await b.send("Emulation.setScriptExecutionDisabled", { value: true });
    await b.viewport(VP[390]);
    await b.load(BASE + "/");
    const positions = { top: "0", services: topOf("#services"), footer: "document.documentElement.scrollHeight" };
    report.callbar[mode] = {};
    for (const [k, expr] of Object.entries(positions)) {
      await b.send("Runtime.evaluate", { expression: `document.documentElement.style.scrollBehavior = "auto"; window.scrollTo(0, ${expr})` });
      await sleep(450);
      const info = await b.evaluate(`(() => {
        const bar = document.querySelector("[data-callbar]"); const cs = getComputedStyle(bar); const br = bar.getBoundingClientRect();
        const shown = cs.display !== "none" && cs.visibility !== "hidden" && br.top < innerHeight - 1;
        const overlap = (sel) => { const e = document.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect();
          const inView = r.bottom > 0 && r.top < innerHeight; return { inView, top: Math.round(r.top), bottom: Math.round(r.bottom), coveredByBar: shown && inView && r.bottom > br.top }; };
        const demo = document.querySelector(".site-footer__demo");
        return { scrollY: Math.round(scrollY), barShown: shown, barTop: Math.round(br.top), state: bar.dataset.state,
          disclosure: overlap(".hero__disclosure"), footerLastLine: overlap(".site-footer__demo") };
      })()`);
      report.callbar[mode][k] = { ...info, file: save(`callbar-390-${mode}-${k}.png`, await b.screenshot()) };
    }
    b.close();
  }
  const b = await launch({ port: port++ });
  report.targets = {};
  for (const w of [390, 1440]) {
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    report.targets[w] = await b.evaluate(`[...document.querySelectorAll(".site-footer a, .pill__brand, .srow__link, .strip__link, .pill__links a, .hero__ctas a")]
      .filter((a) => a.offsetParent !== null)
      .map((a) => { const r = a.getBoundingClientRect(); const row = a.closest(".srow"); const hr = row ? row.getBoundingClientRect() : r;
        return { link: (a.getAttribute("aria-label") || a.textContent).trim().replace(/\\s+/g, " ").slice(0, 32), href: a.getAttribute("href"), height: Math.round(hr.height), width: Math.round(hr.width) }; })`);
  }
  b.close();
}

// ---------- 7. Keyboard: tab order and a focused Services row ----------
if (want("keyboard")) {
  const b = await launch({ port: port++ });
  await b.viewport(VP[1440]);
  await b.load(BASE + "/");
  const order = [];
  let shot = null;
  for (let i = 0; i < 40; i++) {
    await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await sleep(60);
    const a = await b.evaluate(`(() => { const e = document.activeElement; if (!e || e === document.body) return null;
      return { tag: e.tagName.toLowerCase(), text: (e.getAttribute("aria-label") || e.textContent).trim().replace(/\\s+/g, " ").slice(0, 40), href: e.getAttribute("href"), cls: String(e.className).split(" ")[0], focusVisible: e.matches(":focus-visible") }; })()`);
    if (!a) break;
    if (order.length && a.text === order[0].text && a.href === order[0].href) break;
    order.push(a);
    if (!shot && a.cls === "srow__name") {
      await sleep(200);
      const r = await b.evaluate(`(() => { const r = document.activeElement.closest(".srow").getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height }; })()`);
      const ring = await b.evaluate(`(() => { const cs = getComputedStyle(document.activeElement.closest(".srow")); return cs.outlineStyle + " " + cs.outlineWidth + " " + cs.outlineColor + " offset " + cs.outlineOffset; })()`);
      shot = { ring, file: save("focus-services-row-1440.png", await b.screenshot({ clip: { x: r.x - 40, y: r.y - 24, width: r.width + 80, height: r.height + 48 } })) };
    }
  }
  report.keyboard = { order, focusedRow: shot };
  b.close();
}

// ---------- 8. Anchor landings (#services, #process) ----------
if (want("anchors")) {
  const b = await launch({ port: port++ });
  report.anchors = {};
  for (const w of [1440, 390]) {
    await b.viewport(VP[w]);
    for (const id of ["services", "process", "projects", "quote"]) {
      await b.load(BASE + "/");
      report.anchors[`${id}-${w}`] = await b.evaluate(`(async () => {
        document.documentElement.style.scrollBehavior = "auto";
        location.hash = "#${id}"; await new Promise((r) => setTimeout(r, 300));
        const sec = document.getElementById("${id}"); const h = sec.querySelector("h2");
        const pill = document.querySelector(".pill").getBoundingClientRect();
        const target = (h || sec).getBoundingClientRect();
        return { sectionTop: Math.round(sec.getBoundingClientRect().top), headingTop: h ? Math.round(target.top) : null,
          pillBottom: Math.round(pill.bottom), pillOverlapsHeading: h ? pill.bottom > target.top && pill.top < target.bottom : null };
      })()`);
    }
  }
  b.close();
}

// ---------- 9. Weight: first screen and full page at 1440 ----------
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
  const sum = () => [...reqs.values()].filter((r) => r.bytes != null && !r.url.startsWith("data:"));
  const first = sum();
  const firstKB = +(first.reduce((s, r) => s + r.bytes, 0) / 1024).toFixed(1);
  await b.evaluate(`(async () => { document.documentElement.style.scrollBehavior = "auto"; const max = document.documentElement.scrollHeight;
    for (let y = 0; y <= max; y += 300) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } return true; })()`);
  await sleep(800);
  const all = sum();
  report.weight = {
    firstScreenKB: firstKB,
    fullPageKB: +(all.reduce((s, r) => s + r.bytes, 0) / 1024).toFixed(1),
    requests: all.map((r) => ({ file: r.url.replace(BASE, ""), type: r.type, kb: +(r.bytes / 1024).toFixed(1) })),
  };
  b.close();
}

writeFileSync(join(OUT, ONLY ? "sections-report-partial.json" : "sections-report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
