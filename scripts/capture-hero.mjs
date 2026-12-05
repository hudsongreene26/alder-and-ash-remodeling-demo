// Hero QA (Prompt 02): true-viewport captures of the scroll reveal at 0/33/66/100%, side-by-side with the
// Figma storyboards, fallback captures, measured text contrast on the photo, CLS during a full scroll,
// and first-screen transfer weight. No npm dependencies.
//
// Usage (site running under `npx wrangler dev --local`):
//   npm run qa:hero
// Env: BASE_URL (default http://127.0.0.1:8787), QA_DIR (default the brief folder's qa/),
//      STORYBOARD_DESKTOP / STORYBOARD_PHONE: PNG exports of Figma nodes 25:52 and 29:290 (for comparisons).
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
const SB_DESKTOP = process.env.STORYBOARD_DESKTOP ?? join(OUT, "figma-storyboard-desktop-25-52.png");
const SB_PHONE = process.env.STORYBOARD_PHONE ?? join(OUT, "figma-storyboard-phone-29-290.png");
mkdirSync(OUT, { recursive: true });

const VIEWPORTS = { 1440: { w: 1440, h: 900, mobile: false }, 390: { w: 390, h: 844, mobile: true } };
const STATES = [0, 0.33, 0.66, 1];
const CREAM = "#F6F0E6";
const save = (file, b64) => { writeFileSync(join(OUT, file), Buffer.from(b64, "base64")); return file; };
const report = { generated: new Date().toISOString(), base: BASE };
// QA_ONLY=states,contrast,cls,fallbacks,console runs a subset (report then goes to hero-report-partial.json).
const ONLY = process.env.QA_ONLY ? process.env.QA_ONLY.split(",") : null;
const want = (k) => !ONLY || ONLY.includes(k);

await fetch(BASE).catch(() => { throw new Error(`Site not reachable at ${BASE}. Start it first.`); });

// ---------- helpers that run in the page ----------
const MODE = `(() => {
  const hero = document.querySelector(".hero");
  return {
    animated: getComputedStyle(hero).position === "sticky",
    supportsTimeline: CSS.supports("animation-timeline: scroll()"),
    reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
    js: document.documentElement.classList.contains("js"),
    trackHeight: document.querySelector(".hero-track").offsetHeight,
    heroHeight: hero.offsetHeight,
    beforeVisible: getComputedStyle(document.querySelector(".hero__before")).display !== "none",
    labelVisible: getComputedStyle(document.querySelector(".hero__state")).display !== "none",
    cueVisible: [...document.querySelectorAll(".hero__cue")].some((c) => getComputedStyle(c).display !== "none"),
  };
})()`;
const setProgress = (p) => `(async () => {
  const t = document.querySelector(".hero-track");
  const top = t.getBoundingClientRect().top + scrollY;
  const range = Math.max(0, t.offsetHeight - innerHeight);
  window.scrollTo({ top: Math.round(top + ${p} * range), behavior: "instant" });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await new Promise((r) => setTimeout(r, 120));
  const after = getComputedStyle(document.querySelector(".hero__after")).clipPath;
  return { scrollY, range, after };
})()`;
const NO_SMOOTH = `document.documentElement.style.scrollBehavior = "auto"; true`;

// ---------- 1. Animated states + comparisons ----------
if (want("states")) {
  const b = await launch({ port: 9333 });
  report.states = {};
  for (const [w, vp] of Object.entries(VIEWPORTS)) {
    await b.viewport(vp);
    await b.load(BASE + "/");
    await b.evaluate(NO_SMOOTH);
    const mode = await b.evaluate(MODE);
    report.states[w] = { mode, shots: [] };
    for (const p of STATES) {
      const pos = await b.evaluate(setProgress(p));
      const file = save(`hero-${w}-${Math.round(p * 100)}.png`, await b.screenshot());
      report.states[w].shots.push({ progress: p, ...pos, file });
    }
  }
  b.close();
}

// Comparison sheets: Figma storyboard state next to the built state, one image per width.
if (want("states")) {
  const sheets = [];
  const crop = (src, x, y, cw, ch, scale) =>
    `<div class="crop" style="width:${cw * scale}px;height:${ch * scale}px;background:url('${src}') -${x * scale}px -${y * scale}px / ${scale === 1 ? "auto" : `calc(var(--sbw) * ${scale})`} no-repeat"></div>`;
  if (existsSync(SB_DESKTOP)) {
    const src = pathToFileURL(resolve(SB_DESKTOP)).href;
    const rows = STATES.map((p, i) => `
      <div class="row"><div class="lab">${Math.round(p * 100)}%</div>
        <figure><figcaption>Figma 25:52 (720x430, half scale)</figcaption>${crop(src, 40 + 752 * i, 68, 720, 430, 1)}</figure>
        <figure><figcaption>Built, 1440x900 viewport (shown at 50%)</figcaption><img src="hero-1440-${Math.round(p * 100)}.png" width="720" height="450"></figure>
      </div>`).join("");
    sheets.push({ file: "hero-compare-1440.png", w: 1560, html: rows, sbw: "3056px" });
  }
  if (existsSync(SB_PHONE)) {
    const src = pathToFileURL(resolve(SB_PHONE)).href;
    const figs = STATES.map((p, i) => `<figure><figcaption>Figma 29:290, ${Math.round(p * 100)}% (2x of 195x422)</figcaption>${crop(src, 40 + 227 * i, 68, 195, 422, 2)}</figure>`).join("");
    const built = STATES.map((p) => `<figure><figcaption>Built 390x844, ${Math.round(p * 100)}%</figcaption><img src="hero-390-${Math.round(p * 100)}.png" width="390" height="844"></figure>`).join("");
    sheets.push({ file: "hero-compare-390.png", w: 1680, html: `<div class="grid">${figs}</div><div class="grid">${built}</div>`, sbw: "956px" });
  }
  if (sheets.length) {
    const b = await launch({ port: 9334 });
    for (const s of sheets) {
      const html = `<!doctype html><meta charset="utf-8"><style>
        :root{--sbw:${s.sbw}} body{margin:0;padding:20px;background:#fff;font:600 14px system-ui;color:#2B2118}
        .row{display:flex;gap:20px;align-items:flex-start;margin-bottom:24px}.lab{width:50px;font-size:20px}
        .grid{display:flex;gap:20px;margin-bottom:24px} figure{margin:0} figcaption{margin-bottom:6px}
        img,.crop{display:block;border:1px solid #ccc}</style>${s.html}`;
      const htmlPath = join(OUT, `_${s.file}.html`);
      writeFileSync(htmlPath, html);
      await b.viewport({ w: s.w, h: 1000, mobile: false });
      await b.load(pathToFileURL(htmlPath).href);
      save(s.file, await b.screenshot({ fullPage: true }));
      unlinkSync(htmlPath); // keep the folder tidy: the PNG is the deliverable
    }
    b.close();
    report.comparisons = sheets.map((s) => s.file);
  } else {
    report.comparisons = "storyboard PNGs not found; set STORYBOARD_DESKTOP / STORYBOARD_PHONE";
  }
}

// ---------- 2. Contrast: sample the rendered pixels behind the cream text ----------
if (want("contrast")) {
  const b = await launch({ port: 9335 });
  report.contrast = {};
  for (const [w, vp] of Object.entries(VIEWPORTS)) {
    await b.viewport(vp);
    await b.load(BASE + "/");
    await b.evaluate(NO_SMOOTH);
    report.contrast[w] = [];
    // QA_EXTRA_CSS: optional trial CSS (e.g. overlay values) injected before sampling, for tuning only.
    if (process.env.QA_EXTRA_CSS) await b.evaluate(`(() => { const st = document.createElement("style"); st.textContent = ${JSON.stringify(process.env.QA_EXTRA_CSS)}; document.head.append(st); return true; })()`);
    for (const p of [0, 0.5, 1]) {
      await b.evaluate(setProgress(p));
      // Line boxes of each text element (tight to the text), then hide text and the brass tape.
      const rects = await b.evaluate(`(() => {
        const out = {};
        for (const [k, sel] of Object.entries({ eyebrow: ".hero__eyebrow", headline: ".hero__title", subcopy: ".hero__sub" })) {
          const el = document.querySelector(sel); const r = document.createRange(); r.selectNodeContents(el);
          out[k] = [...r.getClientRects()].filter((q) => q.width > 1).map((q) => ({ x: q.x, y: q.y, w: q.width, h: q.height }));
        }
        const st = document.createElement("style"); st.id = "__qa_hide";
        st.textContent = ".hero__eyebrow,.hero__title,.hero__sub,.hero__sub *{color:transparent!important;text-shadow:none!important}.hero__tape-rail{visibility:hidden!important}";
        document.head.append(st);
        return out;
      })()`);
      await sleep(80);
      const shot = await b.screenshot();
      await b.evaluate(`document.getElementById("__qa_hide").remove(), true`);
      const res = await b.evaluate(`(async () => {
        const img = new Image(); img.src = "data:image/png;base64,${shot}"; await img.decode();
        const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
        const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0);
        const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
        const L = (r, gg, bb) => 0.2126 * lin(r) + 0.7152 * lin(gg) + 0.0722 * lin(bb);
        const Lc = L(0xF6, 0xF0, 0xE6);
        const rects = ${JSON.stringify(rects)};
        const out = {};
        for (const [k, list] of Object.entries(rects)) {
          const lum = [];
          for (const q of list) {
            const x = Math.max(0, Math.floor(q.x)), y = Math.max(0, Math.floor(q.y));
            const ww = Math.min(c.width - x, Math.ceil(q.w)), hh = Math.min(c.height - y, Math.ceil(q.h));
            if (ww <= 0 || hh <= 0) continue;
            const d = g.getImageData(x, y, ww, hh).data;
            for (let i = 0; i < d.length; i += 4) lum.push(L(d[i], d[i + 1], d[i + 2]));
          }
          lum.sort((a, z) => a - z);
          const ratio = (l) => (Lc + 0.05) / (l + 0.05);
          out[k] = {
            pixels: lum.length,
            worstPixel: +ratio(lum[lum.length - 1]).toFixed(2),
            p99: +ratio(lum[Math.floor(lum.length * 0.99)]).toFixed(2),
            median: +ratio(lum[Math.floor(lum.length * 0.5)]).toFixed(2),
          };
        }
        return out;
      })()`);
      report.contrast[w].push({ progress: p, ...res });
    }
  }
  b.close();
}

// ---------- 3. CLS during a full scroll ----------
if (want("cls")) {
  const b = await launch({ port: 9336 });
  report.cls = {};
  await b.send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__cls = 0; window.__shifts = [];
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) { window.__cls += e.value; window.__shifts.push(e.value); } })
      .observe({ type: "layout-shift", buffered: true });` });
  for (const [w, vp] of Object.entries(VIEWPORTS)) {
    await b.viewport(vp);
    await b.load(BASE + "/");
    await b.evaluate(NO_SMOOTH);
    const r = await b.evaluate(`(async () => {
      const max = document.documentElement.scrollHeight - innerHeight;
      for (let y = 0; y <= max; y += 60) { window.scrollTo({ top: y, behavior: "instant" }); await new Promise((r) => requestAnimationFrame(r)); }
      window.scrollTo({ top: max, behavior: "instant" });
      await new Promise((r) => setTimeout(r, 300));
      window.scrollTo({ top: 0, behavior: "instant" });
      await new Promise((r) => setTimeout(r, 300));
      return { cls: window.__cls, shifts: window.__shifts.length, scrolled: max };
    })()`);
    report.cls[w] = r;
  }
  b.close();
}

// ---------- 4. Network: first-screen weight, and which images each state fetches ----------
async function firstScreen(b, vp, label) {
  const reqs = new Map();
  await b.send("Network.enable");
  await b.send("Network.setCacheDisabled", { cacheDisabled: true });
  const off = b.on((m) => {
    if (m.method === "Network.requestWillBeSent") reqs.set(m.params.requestId, { url: m.params.request.url, type: m.params.type });
    if (m.method === "Network.loadingFinished" && reqs.has(m.params.requestId)) reqs.get(m.params.requestId).bytes = m.params.encodedDataLength;
  });
  await b.viewport(vp);
  await b.load(BASE + "/");
  await sleep(800);
  off();
  await b.send("Network.disable");
  const list = [...reqs.values()].filter((r) => r.bytes != null && !r.url.startsWith("data:"));
  const total = list.reduce((s, r) => s + r.bytes, 0);
  const images = list.filter((r) => r.type === "Image").map((r) => ({ file: r.url.replace(BASE, ""), kb: +(r.bytes / 1024).toFixed(1) }));
  return { label, totalKB: +(total / 1024).toFixed(1), requests: list.length, images,
    byType: Object.fromEntries(Object.entries(list.reduce((a, r) => ((a[r.type] = (a[r.type] ?? 0) + r.bytes), a), {})).map(([k, v]) => [k, +(v / 1024).toFixed(1)])) };
}

// ---------- 5. Fallbacks ----------
report.fallbacks = {};
report.weight = {};
if (want("fallbacks")) {
  // (normal) weight at 1440 and 390
  const b = await launch({ port: 9337 });
  report.weight["1440"] = await firstScreen(b, VIEWPORTS[1440], "animated, 1440x900");
  report.weight["390"] = await firstScreen(b, VIEWPORTS[390], "animated, 390x844");

  // (a) JavaScript disabled
  await b.send("Emulation.setScriptExecutionDisabled", { value: true });
  for (const [w, vp] of Object.entries(VIEWPORTS)) {
    const net = await firstScreen(b, vp, `js-off ${w}`);
    const mode = await b.evaluate(MODE);
    report.fallbacks[`js-off-${w}`] = { mode, images: net.images, file: save(`hero-fallback-js-off-${w}.png`, await b.screenshot()) };
  }
  await b.send("Emulation.setScriptExecutionDisabled", { value: false });

  // (b) prefers-reduced-motion: reduce
  await b.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  for (const [w, vp] of Object.entries(VIEWPORTS)) {
    const net = await firstScreen(b, vp, `reduced-motion ${w}`);
    const mode = await b.evaluate(MODE);
    report.fallbacks[`reduced-motion-${w}`] = { mode, images: net.images, file: save(`hero-fallback-reduced-motion-${w}.png`, await b.screenshot()) };
  }
  b.close();
}
if (want("fallbacks")) {
  // (c) No animation-timeline support. Chrome 158 has no switch to turn the feature off, so the served CSS is
  // rewritten on the fly: the hero's @supports (animation-timeline: scroll()) condition becomes one no browser
  // supports. This exercises exactly the code path of a browser without scroll-driven animations.
  const b = await launch({ port: 9338 });
  await b.send("Fetch.enable", { patterns: [{ urlPattern: "*.css", requestStage: "Response" }] });
  let rewritten = 0;
  b.on(async (m) => {
    if (m.method !== "Fetch.requestPaused") return;
    const { requestId, responseHeaders = [], responseStatusCode = 200 } = m.params;
    const body = await b.send("Fetch.getResponseBody", { requestId });
    let css = body.base64Encoded ? Buffer.from(body.body, "base64").toString("utf8") : body.body;
    const re = /@supports\s*\(\s*animation-timeline:\s*scroll\(\)\s*\)/g;
    const n = (css.match(re) ?? []).length;
    css = css.replace(re, "@supports (animation-timeline: qa-unsupported-value)");
    rewritten += n;
    await b.send("Fetch.fulfillRequest", { requestId, responseCode: responseStatusCode, responseHeaders, body: Buffer.from(css).toString("base64") });
  });
  for (const [w, vp] of Object.entries(VIEWPORTS)) {
    const net = await firstScreen(b, vp, `no-timeline ${w}`);
    const mode = await b.evaluate(MODE);
    report.fallbacks[`no-timeline-${w}`] = { method: "CSS @supports condition rewritten to an unsupported value", conditionsRewritten: rewritten, mode, images: net.images, file: save(`hero-fallback-no-timeline-${w}.png`, await b.screenshot()) };
  }
  b.close();
}

// ---------- 6. Console errors on a normal load ----------
if (want("console")) {
  const b = await launch({ port: 9339 });
  const errors = [];
  b.on((m) => {
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.text);
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(m.params.args.map((a) => a.value).join(" "));
  });
  await b.send("Log.enable");
  b.on((m) => { if (m.method === "Log.entryAdded" && m.params.entry.level === "error") errors.push(m.params.entry.text + " " + (m.params.entry.url ?? "")); });
  for (const vp of Object.values(VIEWPORTS)) { await b.viewport(vp); await b.load(BASE + "/"); }
  report.consoleErrors = errors;
  b.close();
}

writeFileSync(join(OUT, ONLY ? "hero-report-partial.json" : "hero-report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
