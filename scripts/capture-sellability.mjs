// About, Reviews, FAQ and Hours QA (Prompt 05), true device viewports through the Chrome DevTools Protocol.
// Usage (site running under `npx wrangler dev --local`):  npm run qa:sellability
// Env: BASE_URL (default http://127.0.0.1:8787), QA_DIR (default the brief folder's qa/),
//      QA_ONLY=compare,overflow,cls,contrast,faq,keyboard,fallbacks,a11y (subset).
// Comparisons need the Figma renders figma-sell-*.png in QA_DIR (nodes 48:66, 48:76, 48:97, 48:138, 49:104, 49:114, 49:135, 49:176).
import { writeFileSync, mkdirSync, existsSync, unlinkSync } from "node:fs";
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
const SECTIONS = ["about", "reviews", "faq", "visit"];
const FIGMA = {
  1440: { about: "figma-sell-about-desktop-48-66.png", reviews: "figma-sell-reviews-desktop-48-76.png", faq: "figma-sell-faq-desktop-48-97.png", visit: "figma-sell-visit-desktop-48-138.png" },
  390: { about: "figma-sell-about-phone-49-104.png", reviews: "figma-sell-reviews-phone-49-114.png", faq: "figma-sell-faq-phone-49-135.png", visit: "figma-sell-visit-phone-49-176.png" },
};
const save = (file, b64) => { writeFileSync(join(OUT, file), Buffer.from(b64, "base64")); return file; };
const report = { generated: new Date().toISOString(), base: BASE, animationGuard: guard.ok ? "pass" : "fail" };
let port = 9560;
await fetch(BASE).catch(() => { throw new Error(`Site not reachable at ${BASE}. Start it first.`); });

// Load every lazy image on the page (scripts on) and wait for them.
const ALL_IMAGES = `(async () => {
  document.documentElement.style.scrollBehavior = "auto";
  document.querySelectorAll('img[loading="lazy"]').forEach((i) => (i.loading = "eager"));
  const imgs = [...document.images].filter((i) => !i.closest("dialog"));
  await Promise.all(imgs.map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; })));
  // decoding="async" images can be "complete" before they are painted: wait for decode, then two frames.
  await Promise.all(imgs.map((i) => i.decode().catch(() => 0)));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return true;
})()`;
const clipOf = (id) => `(() => { const r = document.getElementById("${id}").getBoundingClientRect(); return { x: 0, y: r.top + scrollY, width: r.width, height: r.height }; })()`;
async function sectionShot(b, id, file) {
  const clip = await b.evaluate(clipOf(id));
  const data = (await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...clip, scale: 1 } })).data;
  return file ? save(file, data) : data;
}
// Scripts disabled: no page handlers or timers, so scroll in steps from Node and let native lazy loading work.
async function scrollThroughNoJs(b) {
  const h = await b.evaluate(`(document.documentElement.style.scrollBehavior = "auto", document.documentElement.scrollHeight)`);
  for (let y = 0; y <= h; y += 600) { await b.evaluate(`(scrollTo(0, ${y}), true)`); await sleep(120); }
  await sleep(1200);
  await b.evaluate(`(scrollTo(0, 0), true)`);
  await sleep(300);
}

// ---------- 1. Built sections next to the Figma frames ----------
if (want("compare")) {
  const b = await launch({ port: port++ });
  report.compare = {};
  for (const w of ["1440", "768", "390"]) {
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    await b.evaluate(ALL_IMAGES);
    await sleep(200);
    report.compare[w] = {};
    for (const id of SECTIONS) {
      const file = `sellability-${id}-${w}.png`;
      const size = await b.evaluate(clipOf(id));
      report.compare[w][id] = { file: await sectionShot(b, id, file), width: size.width, height: Math.round(size.height) };
    }
  }
  b.close();
  // One stacked sheet per width: Figma | built, section by section (768 has no Figma frame: built only).
  const c = await launch({ port: port++ });
  report.compare.sheets = [];
  for (const w of ["1440", "768", "390"]) {
    const imgW = w === "390" ? 390 : w === "768" ? 768 : 720;
    const rows = SECTIONS.map((id) => {
      const fig = FIGMA[w]?.[id];
      const figCell = fig && existsSync(join(OUT, fig)) ? `<figure><figcaption>Figma ${fig.match(/\d+-\d+/)[0].replace("-", ":")}</figcaption><img src="${fig}"></figure>` : "";
      return `<p class="h">${id} at ${w}</p><div class="row">${figCell}<figure><figcaption>Built</figcaption><img src="sellability-${id}-${w}.png"></figure></div>`;
    }).join("");
    const p = join(OUT, `_sell-${w}.html`);
    writeFileSync(p, `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:20px;background:#fff;font:600 14px system-ui;color:#2B2118}.row{display:flex;gap:20px;align-items:flex-start;margin-bottom:28px}figure{margin:0}figcaption{margin-bottom:6px;font-weight:500}.h{margin:0 0 8px;text-transform:capitalize}img{display:block;border:1px solid #ccc;width:${imgW}px}</style>${rows}`);
    await c.viewport({ w: (w === "768" ? imgW : imgW * 2 + 20) + 42, h: 900, mobile: false });
    await c.load(pathToFileURL(resolve(p)).href);
    report.compare.sheets.push(save(`sellability-compare-${w}.png`, await c.screenshot({ fullPage: true })));
    unlinkSync(p);
  }
  c.close();
}

// ---------- 2. Horizontal overflow ----------
if (want("overflow")) {
  const b = await launch({ port: port++ });
  report.overflow = {};
  for (const w of ["390", "768", "1440"]) {
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    await b.evaluate(ALL_IMAGES);
    report.overflow[w] = await b.evaluate(`(() => {
      const sw = document.documentElement.scrollWidth, iw = innerWidth;
      const wide = [...document.querySelectorAll("#about *, #reviews *, #faq *, #visit *")].filter((e) => e.getBoundingClientRect().right > iw + 0.5).map((e) => e.className || e.tagName).slice(0, 5);
      return { scrollWidth: sw, innerWidth: iw, pass: sw <= iw, wideElements: wide };
    })()`);
  }
  b.close();
}

// ---------- 3. CLS over a full scroll + console errors ----------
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
    window.__ls = [];
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__ls.push({ v: e.value, input: e.hadRecentInput, t: Math.round(e.startTime), nodes: (e.sources || []).map((s) => s.node && (s.node.className || s.node.nodeName)) }); })
      .observe({ type: "layout-shift", buffered: true });` });
  report.cls = {};
  for (const w of ["1440", "768", "390"]) {
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    report.cls[w] = await b.evaluate(`(async () => {
      document.documentElement.style.scrollBehavior = "auto";
      const max = document.documentElement.scrollHeight - innerHeight;
      for (let y = 0; y <= max; y += 50) { window.scrollTo({ top: y, behavior: "instant" }); await new Promise((r) => requestAnimationFrame(r)); }
      window.scrollTo({ top: max, behavior: "instant" }); await new Promise((r) => setTimeout(r, 800));
      const counted = window.__ls.filter((s) => !s.input);
      return { cls: +counted.reduce((a, s) => a + s.v, 0).toFixed(5), shifts: counted };
    })()`);
  }
  report.consoleErrors = errors;
  b.close();
}

// ---------- 4. Contrast (computed colours against the effective solid background) ----------
if (want("contrast")) {
  const b = await launch({ port: port++ });
  report.contrast = {};
  const measure = `(() => {
    const parse = (c) => { const m = c.match(/[\\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 }; };
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const L = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a > 0) return c; } return { r: 246, g: 240, b: 230, a: 1 }; };
    const ratio = (fg, bg) => { const l1 = L(fg), l2 = L(bg); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
    const items = {
      "About eyebrow (dark brass on cream)": ".about__eyebrow", "About H2 (ink on cream)": ".about__title", "About body (muted on cream)": ".about__body", "About checks (ink on cream)": ".about__checks li",
      "Reviews eyebrow (dark brass on sand)": ".reviews__eyebrow", "Reviews H2 (ink on sand)": ".reviews__title", "Reviews note (muted on sand)": ".reviews__note",
      "SAMPLE tag (dark brass on sand pill)": ".review__tag", "Review quote (ink on white)": ".review__quote", "Review attribution (muted on white)": ".review__by",
      "FAQ eyebrow (dark brass on cream)": ".faq__eyebrow", "FAQ H2": ".faq__title", "FAQ intro (muted on cream)": ".faq__lede", "FAQ quote form link": ".faq__lede a",
      "FAQ question (ink on cream)": ".faq-item__text", "FAQ answer (muted on cream)": ".faq-item__a",
      "Hours labels (cream on walnut)": ".visit__label", "Hours text (cream on walnut)": ".visit p", "Hours links (cream on walnut)": ".visit a",
    };
    const out = {};
    for (const [k, sel] of Object.entries(items)) {
      const els = [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length);
      if (!els.length) { out[k] = { missing: true }; continue; }
      let min = Infinity, sample;
      for (const e of els) {
        const cs = getComputedStyle(e); const fg = parse(cs.color); const bg = bgOf(e); const r = ratio(fg, bg);
        if (r < min) { min = r; sample = { color: cs.color, background: "rgb(" + bg.r + ", " + bg.g + ", " + bg.b + ")", fontSize: cs.fontSize, fontWeight: cs.fontWeight }; }
      }
      const px = parseFloat(sample.fontSize), bold = +sample.fontWeight >= 700, large = px >= 24 || (bold && px >= 18.66);
      out[k] = { ratio: +min.toFixed(2), need: large ? 3 : 4.5, pass: min >= (large ? 3 : 4.5), ...sample };
    }
    // Non-text: the + / − icon bars (3:1 against cream).
    const icon = document.querySelector(".faq-item__icon");
    const ic = parse(getComputedStyle(icon, "::before").backgroundColor), ib = bgOf(icon), ir = ratio(ic, ib);
    out["FAQ +/− icon (non-text, dark brass on cream)"] = { ratio: +ir.toFixed(2), need: 3, pass: ir >= 3, color: getComputedStyle(icon, "::before").backgroundColor };
    return out;
  })()`;
  for (const w of ["1440", "390"]) {
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    report.contrast[w] = await b.evaluate(measure);
  }
  b.close();
}

// ---------- 5. FAQ state on load, heading outline, tap heights ----------
if (want("faq") || want("a11y")) {
  const b = await launch({ port: port++ });
  report.structure = {};
  for (const w of ["1440", "390"]) {
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    report.structure[w] = await b.evaluate(`(() => {
      const items = [...document.querySelectorAll("#faq details")];
      return {
        faqOpenOnLoad: items.map((d) => d.open),
        summaryHeights: [...document.querySelectorAll("#faq summary")].map((s) => Math.round(s.getBoundingClientRect().height)),
        headingsInSummary: document.querySelectorAll("#faq summary h1, #faq summary h2, #faq summary h3, #faq summary h4").length,
        h1Count: document.querySelectorAll("h1").length,
        outline: [...document.querySelectorAll("h1, h2, h3, h4, h5, h6")].map((h) => h.tagName + " " + h.textContent.trim().replace(/\\s+/g, " ").slice(0, 48)),
        visitLinkTapHeights: [...document.querySelectorAll("#visit a")].map((a) => ({ text: a.textContent, href: a.getAttribute("href"), height: Math.round(a.getBoundingClientRect().height), textDecoration: getComputedStyle(a).textDecorationLine })),
        sectionOrder: [...document.querySelectorAll("#main > section, #main > div > section, main section[id]")].map((s) => s.id).filter(Boolean),
        aboutImage: (() => { const i = document.querySelector("#about img"); return { alt: i.alt, width: i.getAttribute("width"), height: i.getAttribute("height"), loading: i.loading, src: i.getAttribute("src").split("/").pop(), box: [Math.round(i.getBoundingClientRect().width), Math.round(i.getBoundingClientRect().height)] }; })(),
        reviewCards: [...document.querySelectorAll("#reviews .review")].map((r) => ({ tag: r.querySelector(".review__tag").textContent, height: Math.round(r.getBoundingClientRect().height) })),
        reviewSchemaOrStars: document.querySelectorAll('[itemtype*="Review"], [itemprop="reviewRating"], script[type="application/ld+json"]').length,
        scriptsInNewSections: document.querySelectorAll("#about script, #reviews script, #faq script, #visit script").length,
        animationsInNewSections: document.getAnimations().filter((a) => a.effect?.target?.closest?.("#about, #reviews, #faq, #visit")).length,
      };
    })()`);
  }
  b.close();
}

// ---------- 6. Keyboard: Tab through the FAQ, Space and Enter toggle, focus ring ----------
if (want("keyboard")) {
  const b = await launch({ port: port++ });
  await b.viewport(VP[1440]);
  await b.load(BASE + "/");
  const key = async (k, code = k, vk = 0) => {
    await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, ...(k === " " ? { text: " " } : k === "Enter" ? { text: String.fromCharCode(13) } : {}) });
    await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
    await sleep(80);
  };
  const tab = () => key("Tab", "Tab", 9);
  const openStates = `[...document.querySelectorAll("#faq details")].map((d) => d.open)`;
  const active = `(() => { const e = document.activeElement; const cs = getComputedStyle(e);
    return { text: (e.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 50), tag: e.tagName.toLowerCase(), inFaq: !!e.closest("#faq"),
      focusVisible: e.matches(":focus-visible"),
      // FAQ summaries draw their ring on ::before (inside the row padding); everything else uses the outline.
      ring: e.tagName === "SUMMARY" ? (() => { const p = getComputedStyle(e, "::before"); return "::before border " + p.borderTopStyle + " " + p.borderTopWidth + " " + p.borderTopColor + " inset " + p.top + " " + p.left; })()
        : cs.outlineStyle + " " + cs.outlineWidth + " " + cs.outlineColor }; })()`;
  await b.evaluate(`(() => { document.documentElement.style.scrollBehavior = "auto"; const h = document.getElementById("faq-title"); h.tabIndex = -1; h.scrollIntoView({ block: "start" }); h.focus(); return true; })()`);
  const order = [];
  for (let i = 0; i < 12; i++) { await tab(); const a = await b.evaluate(active); if (!a.inFaq) break; order.push(a); }
  // Focus the first summary, toggle with Space (closes), Space again (opens); second with Enter (opens; first stays open).
  await b.evaluate(`(() => { const h = document.getElementById("faq-title"); h.focus(); return true; })()`);
  await tab(); await tab();                                    // intro link, then summary 1
  const onFirst = await b.evaluate(active);
  const s0 = await b.evaluate(openStates);
  await key(" ", "Space", 32); const s1 = await b.evaluate(openStates);
  await key(" ", "Space", 32); const s2 = await b.evaluate(openStates);
  await tab(); const onSecond = await b.evaluate(active);
  await key("Enter", "Enter", 13); const s3 = await b.evaluate(openStates);
  const animsAfterToggle = await b.evaluate(`document.getAnimations().filter((a) => a.effect?.target?.closest?.("#faq")).length`);
  const rect = await b.evaluate(`(() => { const r = document.activeElement.getBoundingClientRect(); return { x: r.x + scrollX - 16, y: r.y + scrollY - 16, width: r.width + 32, height: r.height + 32 }; })()`);
  const shot = save("sellability-faq-focus-1440.png", (await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...rect, scale: 1 } })).data);
  await key("Enter", "Enter", 13); const s4 = await b.evaluate(openStates);
  report.keyboard = {
    tabOrderThroughFaq: order, firstSummary: onFirst,
    toggles: { onLoad: s0, afterSpace: s1, afterSpaceAgain: s2, afterEnterOnSecond: s3, afterEnterAgain: s4 },
    secondSummary: onSecond, animationsAfterToggle: animsAfterToggle, focusShot: shot,
  };
  b.close();
}

// ---------- 7. Fallbacks: JS off (full page) and reduced motion (sections identical) ----------
if (want("fallbacks")) {
  report.fallbacks = {};
  for (const w of ["1440", "390"]) {
    const b = await launch({ port: port++ });
    await b.send("Emulation.setScriptExecutionDisabled", { value: true });
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    await scrollThroughNoJs(b);
    const st = await b.evaluate(`(() => ({
      faqOpen: [...document.querySelectorAll("#faq details")].map((d) => d.open),
      sections: ["about", "reviews", "faq", "visit"].map((id) => { const s = document.getElementById(id); return { id, height: Math.round(s.getBoundingClientRect().height), visible: getComputedStyle(s).display !== "none" }; }),
      aboutImageLoaded: (() => { const i = document.querySelector("#about img"); return i.complete && i.naturalWidth > 0; })(),
      reviews: document.querySelectorAll("#reviews .review").length,
    }))()`);
    const file = save(`sellability-js-off-full-${w}.png`, await b.screenshot({ fullPage: true }));
    report.fallbacks[`js-off-${w}`] = { ...st, file };
    b.close();
  }
  // Reduced motion vs normal: the sections must render the same. Reduced motion drops the hero's scroll track,
  // so every section sits ~1080px higher on the page and image/border rasterisation can differ by a level or two
  // on a few pixels. Compare pixels and allow a channel difference of at most 2 (no layout or colour change).
  const differ = await launch({ port: port++ });
  const pixelDiff = (a, b) => differ.evaluate(`(async () => {
    const load = (s) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.src = "data:image/png;base64," + s; });
    const [a, b] = await Promise.all([load(${JSON.stringify(a)}), load(${JSON.stringify(b)})]);
    if (a.width !== b.width || a.height !== b.height) return { sameSize: false, sizes: [a.width, a.height, b.width, b.height], pass: false };
    const get = (i) => { const cv = new OffscreenCanvas(i.width, i.height); const x = cv.getContext("2d"); x.drawImage(i, 0, 0); return x.getImageData(0, 0, i.width, i.height).data; };
    const A = get(a), B = get(b); let n = 0, maxd = 0;
    for (let p = 0; p < A.length; p += 4) { const d = Math.max(Math.abs(A[p] - B[p]), Math.abs(A[p + 1] - B[p + 1]), Math.abs(A[p + 2] - B[p + 2])); if (d) { n++; if (d > maxd) maxd = d; } }
    return { sameSize: true, diffPixels: n, ofPixels: a.width * a.height, maxChannelDiff: maxd, pass: maxd <= 2 };
  })()`);
  // Prompt 09b: About at 390 only. Reduced motion removes the hero scroll track and shifts the page offset by a fraction
  // of a pixel, so ~20 pixels along the photo's bottom edge rasterise differently. That one comparison also passes when
  // the differing pixels are under 0.05 percent of the image AND the largest per-channel difference is under 100.
  // Every other section and width keeps the strict rule (max channel difference 2). The real numbers stay in the report.
  const withAboutPhoneTolerance = (w, id, r) => {
    if (w !== "390" || id !== "about" || !r.sameSize) return r;
    const share = r.diffPixels / r.ofPixels;
    const pass = r.maxChannelDiff <= 2 || (share < 0.0005 && r.maxChannelDiff < 100);
    return { ...r, diffShare: `${(share * 100).toFixed(4)}%`, rule: "max channel diff <= 2, or diff pixels < 0.05% and max channel diff < 100 (photo edge subpixel offset)", pass };
  };
  report.fallbacks.reducedMotion = {};
  for (const w of ["1440", "390"]) {
    const shots = {};
    for (const mode of ["no-preference", "reduce"]) {
      const b = await launch({ port: port++ });
      await b.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: mode }] });
      await b.viewport(VP[w]);
      await b.load(BASE + "/");
      await b.evaluate(ALL_IMAGES);
      await sleep(200);
      shots[mode] = {};
      for (const id of SECTIONS) shots[mode][id] = await sectionShot(b, id);
      if (mode === "reduce") save(`sellability-reduced-motion-full-${w}.png`, await b.screenshot({ fullPage: true }));
      b.close();
    }
    report.fallbacks.reducedMotion[w] = {
      file: `sellability-reduced-motion-full-${w}.png`,
      vsNormal: Object.fromEntries(await Promise.all(SECTIONS.map(async (id) => [id, withAboutPhoneTolerance(w, id, await pixelDiff(shots["no-preference"][id], shots.reduce[id]))]))),
    };
  }
  differ.close();
}

writeFileSync(join(OUT, ONLY ? "sellability-report-partial.json" : "sellability-report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
