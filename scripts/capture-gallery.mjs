// Projects gallery QA (Prompt 04), true device viewports through the Chrome DevTools Protocol.
// Usage (site running under `npx wrangler dev --local`):  npm run qa:gallery
// Env: BASE_URL (default http://127.0.0.1:8787), QA_DIR (default the brief folder's qa/),
//      QA_ONLY=compare,filters,keyboard,fallbacks,contrast,cls,weight,focusrow (subset).
// Comparisons need the Figma renders in QA_DIR (figma-gallery-*.png).
import { writeFileSync, mkdirSync, existsSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { launch, sleep } from "./lib/cdp.mjs";
import { checkAnimations } from "./check-animations.mjs";

{
  const guard = checkAnimations();
  if (!guard.ok) { console.error("Animation guard FAILED:", guard.error ?? JSON.stringify(guard.results.filter((r) => !r.ok))); process.exit(1); }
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
let port = 9480;
await fetch(BASE).catch(() => { throw new Error(`Site not reachable at ${BASE}. Start it first.`); });

const NO_SMOOTH = `document.documentElement.style.scrollBehavior = "auto"; true`;
// Bring the section into view, force its lazy images to load and wait for them.
const READY = `(async () => {
  document.documentElement.style.scrollBehavior = "auto";
  const s = document.getElementById("projects");
  window.scrollTo(0, s.getBoundingClientRect().top + scrollY);
  s.querySelectorAll('img[loading="lazy"]').forEach((i) => (i.loading = "eager"));
  await Promise.all([...s.querySelectorAll("img")].filter((i) => !i.closest("dialog")).map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; })));
  await new Promise((r) => setTimeout(r, 200));
  return true;
})()`;
// Page-coordinate clip of the whole section (Page.captureScreenshot clips in page coordinates).
const SECTION_CLIP = `(() => { const r = document.getElementById("projects").getBoundingClientRect(); return { x: 0, y: r.top + scrollY, width: r.width, height: r.height }; })()`;
const STATE = `(() => {
  const s = document.getElementById("projects");
  const vis = (e) => e && !e.hidden && getComputedStyle(e).display !== "none" && e.offsetParent !== null;
  return {
    url: location.search,
    count: s.querySelector("[data-count]").textContent,
    countNoJsVisible: vis(s.querySelector(".projects__count-nojs")),
    visibleCards: [...s.querySelectorAll("[data-project]")].filter((e) => !e.hidden).map((e) => e.dataset.project),
    pressed: [...s.querySelectorAll("[data-filter]")].filter((c) => c.getAttribute("aria-pressed") === "true").map((c) => c.dataset.filter + "=" + c.dataset.value),
    clearVisible: vis(s.querySelector("[data-clear]")),
    filtersVisible: vis(s.querySelector("[data-filters]")),
    viewButtonsVisible: [...s.querySelectorAll("[data-view-project]")].filter(vis).length,
    empty: vis(s.querySelector("[data-empty]")) ? { title: s.querySelector("[data-empty-title]").textContent, text: s.querySelector("[data-empty-text]").textContent,
      showAll: s.querySelector("[data-show-all]").textContent, ask: s.querySelector("[data-empty-ask]").textContent } : null,
    skeleton: vis(s.querySelector("[data-skeleton]")),
    ariaLive: s.querySelector("[data-count-region]").getAttribute("aria-live"),
  };
})()`;
const clickChip = (group, value) => `(async () => { document.querySelector('[data-filter="${group}"][data-value="${value}"]').click(); await new Promise((r) => setTimeout(r, 80)); return true; })()`;
async function sectionShot(b, file) {
  const clip = await b.evaluate(SECTION_CLIP);
  const data = (await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...clip, scale: 1 } })).data;
  return save(file, data);
}

// ---------- 1. Comparisons + default state ----------
if (want("compare")) {
  const b = await launch({ port: port++ });
  report.compare = {};
  const shots = [
    ["1440", "?service=kitchen", "gallery-filtered-kitchen-1440.png"],
    ["1440", "?service=basement", "gallery-empty-basement-1440.png"],
    ["1440", "?demo=loading", "gallery-loading-1440.png"],
    ["390", "?service=kitchen", "gallery-filtered-kitchen-390.png"],
    ["390", "?service=basement", "gallery-empty-basement-390.png"],
    ["1440", "", "gallery-default-1440.png"],
    ["768", "", "gallery-default-768.png"],
    ["390", "", "gallery-default-390.png"],
  ];
  for (const [w, q, file] of shots) {
    await b.viewport(VP[w]);
    await b.load(BASE + "/" + q);
    await b.evaluate(READY);
    report.compare[file] = { state: await b.evaluate(STATE), file: await sectionShot(b, file) };
  }
  b.close();
  const pairs = [
    ["figma-gallery-filtered-desktop-15-195.png", "gallery-filtered-kitchen-1440.png", "Filtered Kitchen, 1440 vs 15:195", 0.5],
    ["figma-gallery-empty-desktop-15-241.png", "gallery-empty-basement-1440.png", "Empty Basement, 1440 vs 15:241", 0.5],
    ["figma-gallery-loading-desktop-15-299.png", "gallery-loading-1440.png", "Loading (?demo=loading), 1440 vs 15:299", 0.5],
    ["figma-gallery-filtered-phone-15-860.png", "gallery-filtered-kitchen-390.png", "Filtered Kitchen, 390 vs 15:860", 1],
    ["figma-gallery-empty-phone-15-889.png", "gallery-empty-basement-390.png", "Empty Basement, 390 vs 15:889", 1],
  ];
  const c = await launch({ port: port++ });
  report.compare.sheets = [];
  for (const [fig, built, label, scale] of pairs) {
    if (!existsSync(join(OUT, fig))) continue;
    const w = scale === 1 ? 390 : 720;
    const name = "gallery-compare-" + built.replace("gallery-", "");
    const p = join(OUT, `_${name}.html`);
    writeFileSync(p, `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:20px;background:#fff;font:600 14px system-ui;color:#2B2118}.row{display:flex;gap:20px;align-items:flex-start}figure{margin:0}figcaption{margin-bottom:6px}img{display:block;border:1px solid #ccc;width:${w}px}</style>
      <p style="margin:0 0 12px">${label}</p><div class="row"><figure><figcaption>Figma</figcaption><img src="${fig}"></figure><figure><figcaption>Built</figcaption><img src="${built}"></figure></div>`);
    await c.viewport({ w: w * 2 + 80, h: 900, mobile: false });
    await c.load(pathToFileURL(resolve(p)).href);
    report.compare.sheets.push(save(name, await c.screenshot({ fullPage: true })));
    unlinkSync(p);
  }
  c.close();
}

// ---------- 2. Filter combinations, deep links, reload ----------
if (want("filters")) {
  const b = await launch({ port: port++ });
  await b.viewport(VP[1440]);
  await b.load(BASE + "/");
  await b.evaluate(READY);
  const combos = [
    ["Kitchen", "kitchen", "all", 2], ["Bathroom", "bathroom", "all", 2], ["Addition", "addition", "all", 2], ["Basement", "basement", "all", 0],
    ["Kitchen + Mankato", "kitchen", "mankato", 1], ["Bathroom + Saint Peter", "bathroom", "saint-peter", 1],
    ["Addition + New Ulm", "addition", "new-ulm", 1], ["Kitchen + New Ulm", "kitchen", "new-ulm", 0],
  ];
  report.filters = [];
  for (const [label, svc, area, expected] of combos) {
    await b.evaluate(clickChip("service", svc));
    await b.evaluate(clickChip("area", area));
    await b.evaluate(READY);
    const st = await b.evaluate(STATE);
    const file = await sectionShot(b, `gallery-filter-${label.toLowerCase().replace(/[^a-z]+/g, "-")}.png`);
    report.filters.push({ combo: label, expected, shown: st.visibleCards.length, pass: st.visibleCards.length === expected, count: st.count, url: st.url, empty: st.empty?.title ?? null, file });
  }
  report.deepLinks = {};
  for (const q of ["?service=bathroom&area=saint-peter", "?service=roof", "?service=kitchen&area=narnia", "?area=new-ulm"]) {
    await b.load(BASE + "/" + q);
    const first = await b.evaluate(STATE);
    await b.load(BASE + "/" + q);                  // reload keeps the view
    const again = await b.evaluate(STATE);
    report.deepLinks[q] = { count: first.count, visible: first.visibleCards, pressed: first.pressed, urlAfter: first.url, reloadSame: JSON.stringify(first.visibleCards) === JSON.stringify(again.visibleCards) };
  }
  // Clear filters + Show all projects focus behaviour
  await b.load(BASE + "/?service=basement");
  await b.evaluate(`document.querySelector("[data-show-all]").click(), true`);
  report.showAll = await b.evaluate(`({ state: ${STATE}, focused: document.activeElement.dataset.filter + "=" + document.activeElement.dataset.value })`);
  await b.load(BASE + "/?service=kitchen&area=mankato");
  await b.evaluate(`document.querySelector("[data-clear]").click(), true`);
  report.clear = await b.evaluate(`({ state: ${STATE}, focused: document.activeElement.dataset.filter + "=" + document.activeElement.dataset.value })`);
  b.close();
}

// ---------- 3. Keyboard only + accessibility tree ----------
if (want("keyboard")) {
  const b = await launch({ port: port++ });
  await b.viewport(VP[1440]);
  await b.load(BASE + "/");
  await b.evaluate(READY);
  const key = async (k, code = k, vk = 0) => {
    await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, ...(k === " " ? { text: " " } : k === "Enter" ? { text: String.fromCharCode(13) } : {}) });
    await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
    await sleep(80);
  };
  const tab = () => key("Tab", "Tab", 9);
  const active = `(() => { const e = document.activeElement; return { text: (e.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 50), tag: e.tagName.toLowerCase(), pressed: e.getAttribute("aria-pressed"), inSection: !!e.closest("#projects"), focusVisible: e.matches(":focus-visible") }; })()`;
  // Start just before the section: focus the last Process-band-adjacent element by focusing the section heading.
  await b.evaluate(`(() => { const h = document.getElementById("projects-title"); h.tabIndex = -1; h.focus(); return true; })()`);
  const order = [];
  for (let i = 0; i < 30; i++) { await tab(); const a = await b.evaluate(active); if (!a.inSection) break; order.push(a); }
  // Toggle "Kitchen" with Space, "Mankato area" with Enter
  await b.evaluate(`document.querySelector('[data-filter="service"][data-value="kitchen"]').focus(), true`);
  await key(" ", "Space", 32);
  const afterSpace = await b.evaluate(STATE);
  const chipRect = await b.evaluate(`(() => { const r = document.activeElement.getBoundingClientRect(); return { x: r.x + scrollX - 12, y: r.y + scrollY - 12, width: r.width + 24, height: r.height + 24 }; })()`);
  const chipFocus = save("gallery-focus-chip-1440.png", (await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...chipRect, scale: 1 } })).data);
  await b.evaluate(`document.querySelector('[data-filter="area"][data-value="mankato"]').focus(), true`);
  await key("Enter", "Enter", 13);
  const afterEnter = await b.evaluate(STATE);
  // Accessibility tree helpers. Ignored wrapper nodes are skipped but their children are kept.
  const val = (n, k) => n[k]?.value;
  const prop = (n, k) => n.properties?.find((p) => p.name === k)?.value?.value;
  const axSnapshot = async () => {
    const { nodes } = await b.send("Accessibility.getFullAXTree");
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const describe = (n, depth = 0) => {
      if (!n) return [];
      if (n.ignored) return (n.childIds ?? []).flatMap((id) => describe(byId.get(id), depth));
      const line = `${"  ".repeat(depth)}${val(n, "role")} "${val(n, "name") ?? ""}"${prop(n, "pressed") != null ? ` pressed=${prop(n, "pressed")}` : ""}${prop(n, "live") ? ` live=${prop(n, "live")}` : ""}${prop(n, "modal") ? " modal" : ""}`;
      return [line, ...(n.childIds ?? []).flatMap((id) => describe(byId.get(id), depth + 1))].slice(0, 40);
    };
    const find = (pred) => nodes.filter((n) => !n.ignored && pred(n));
    return { find, describe };
  };
  // Chip groups and the live count line, read with the page in its normal (non-modal) state.
  const ax1 = await axSnapshot();
  const chipGroups = ax1.find((n) => val(n, "role") === "group" && /^(service|location)$/i.test(val(n, "name") ?? ""))
    .map((g) => ax1.describe(g).filter((l) => !/StaticText|InlineTextBox/.test(l)).join("\n"));
  const countLine = ax1.find((n) => prop(n, "live") === "polite")
    .map((l) => ax1.describe(l).filter((x) => !/InlineTextBox/.test(x)).join("\n"));
  // Open the lightbox from the keyboard and close it with Escape
  await b.evaluate(`document.querySelector('[data-project]:not([hidden]) [data-view-project]').focus(), true`);
  const opener = await b.evaluate(active);
  await key("Enter", "Enter", 13);
  await sleep(300);
  const dialogState = await b.evaluate(`(() => { const d = document.querySelector("[data-lightbox]"); const img = d.querySelector("img");
    return { open: d.open, focused: document.activeElement.textContent.trim(), focusVisible: document.activeElement.matches(":focus-visible"),
      title: d.querySelector("#lightbox-title").textContent, labelledby: d.getAttribute("aria-labelledby"), img: { alt: img.alt, width: img.getAttribute("width"), height: img.getAttribute("height"), sizes: img.sizes, current: (img.currentSrc || "").split("/").pop() },
      pageOverflow: getComputedStyle(document.documentElement).overflow, closeSize: (() => { const r = d.querySelector("[data-lb-close]").getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })() }; })()`);
  const lightboxShot = save("gallery-lightbox-focus-close-1440.png", await b.screenshot());
  // The open dialog (the page behind it is inert while it is modal, so it leaves the tree).
  const ax2 = await axSnapshot();
  const axTree = {
    chipGroups,
    countLine,
    dialog: ax2.find((n) => val(n, "role") === "dialog").map((d) => ax2.describe(d).filter((l) => !/InlineTextBox/.test(l)).join("\n")),
    pageInertWhileOpen: ax2.find((n) => val(n, "role") === "group" && /^(service|location)$/i.test(val(n, "name") ?? "")).length === 0,
  };
  await key("Escape", "Escape", 27);
  await sleep(250);
  const afterEsc = await b.evaluate(`({ open: document.querySelector("[data-lightbox]").open, focused: document.activeElement.textContent.trim().replace(/\\s+/g, " "), pageOverflow: getComputedStyle(document.documentElement).overflow })`);
  report.keyboard = { tabOrder: order, afterSpace: { pressed: afterSpace.pressed, count: afterSpace.count }, afterEnter: { pressed: afterEnter.pressed, count: afterEnter.count },
    chipFocusShot: chipFocus, opener, dialog: dialogState, lightboxShot, afterEscape: afterEsc, axTree };
  b.close();
}

// ---------- 4. Fallbacks: JS off, reduced motion ----------
if (want("fallbacks")) {
  report.fallbacks = {};
  for (const w of ["1440", "390"]) {
    const b = await launch({ port: port++ });
    await b.send("Emulation.setScriptExecutionDisabled", { value: true });
    await b.viewport(VP[w]);
    await b.load(BASE + "/?service=kitchen");     // a filter URL must not hide anything without JS
    // With scripts disabled, page event handlers and timers never run, so READY's onload waits would hang:
    // scroll synchronously and let native lazy loading fetch the images while Node waits.
    await b.evaluate(`(document.documentElement.style.scrollBehavior = "auto", window.scrollTo(0, document.getElementById("projects").getBoundingClientRect().top + scrollY), true)`);
    await sleep(1800);
    const st = await b.evaluate(`(() => { const s = document.getElementById("projects"); const vis = (e) => e && getComputedStyle(e).display !== "none";
      return { cards: [...s.querySelectorAll("[data-project]")].filter((e) => !e.hidden && vis(e)).length, countText: [...s.querySelectorAll(".projects__count > span")].filter(vis).map((e) => e.textContent).join(""),
        filtersVisible: vis(s.querySelector("[data-filters]")), clearVisible: vis(s.querySelector("[data-clear]")) && !s.querySelector("[data-clear]").hidden,
        viewButtonsVisible: [...s.querySelectorAll("[data-view-project]")].filter(vis).length }; })()`);
    report.fallbacks[`js-off-${w}`] = { ...st, file: await sectionShot(b, `gallery-fallback-js-off-${w}.png`) };
    b.close();
  }
  const b = await launch({ port: port++ });
  await b.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  for (const w of ["1440", "390"]) {
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    await b.evaluate(READY);
    const r = await b.evaluate(`(() => { const m = document.querySelector("[data-project] .gcard__media").getBoundingClientRect(); return { x: m.x + m.width / 2, y: m.y + m.height / 2 }; })()`);
    await b.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: r.y });
    await sleep(300);
    const hover = await b.evaluate(`(() => { const m = document.querySelector("[data-project] .gcard__media"); return { transform: getComputedStyle(m).transform, shadowOpacity: getComputedStyle(m, "::after").opacity }; })()`);
    await b.evaluate(`document.querySelector("[data-view-project]").click(), true`);
    await sleep(100);
    const fade = await b.evaluate(`(() => { const d = document.querySelector("[data-lightbox]"); return { open: d.open, animation: getComputedStyle(d).animationName, duration: getComputedStyle(d).animationDuration }; })()`);
    report.fallbacks[`reduced-motion-${w}`] = { hover, lightbox: fade, file: save(`gallery-fallback-reduced-motion-${w}.png`, await b.screenshot()) };
    await b.evaluate(`document.querySelector("[data-lightbox]").close(), true`);
  }
  // Normal motion, for comparison
  const n = await launch({ port: port++ });
  await n.viewport(VP[1440]);
  await n.load(BASE + "/");
  await n.evaluate(READY);
  const r2 = await n.evaluate(`(() => { const m = document.querySelector("[data-project] .gcard__media").getBoundingClientRect(); return { x: m.x + m.width / 2, y: m.y + m.height / 2 }; })()`);
  await n.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r2.x, y: r2.y });
  await sleep(400);
  report.fallbacks["normal-motion-1440"] = await n.evaluate(`(() => { const m = document.querySelector("[data-project] .gcard__media"); return { transform: getComputedStyle(m).transform, shadowOpacity: getComputedStyle(m, "::after").opacity }; })()`);
  n.close();
  b.close();
}

// ---------- 5. Contrast (computed colours against the effective solid background) ----------
if (want("contrast")) {
  const b = await launch({ port: port++ });
  report.contrast = {};
  const measure = `(() => {
    const parse = (c) => { const m = c.match(/[\\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 }; };
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const L = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a > 0) return c; } return { r: 246, g: 240, b: 230, a: 1 }; };
    const items = {
      "eyebrow": ".projects__eyebrow", "H2": ".projects__title", "count line": ".projects__count-js", "clear filters": "[data-clear]",
      "disclosure": ".projects__disclosure", "filter label": ".projects__filter-label",
      "chip unselected": '[data-filter][aria-pressed="false"] .chip__face', "chip selected": '[data-filter][aria-pressed="true"] .chip__face',
      "card service tag": ".gcard__service", "card area": ".gcard__loc", "card title": ".gcard__title", "view project": ".gcard__view",
      "empty H3": "[data-empty-title]", "empty text": "[data-empty-text]", "empty Show all": "[data-show-all]", "empty Ask": "[data-empty-ask]",
      "lightbox service": ".lightbox__service", "lightbox area": ".lightbox__loc", "lightbox title": ".lightbox__title", "lightbox note": ".lightbox__note", "lightbox Close": "[data-lb-close]",
    };
    const out = {};
    for (const [k, sel] of Object.entries(items)) {
      const els = [...document.querySelectorAll(sel)].filter((e) => getComputedStyle(e).display !== "none" && e.getClientRects().length);
      if (!els.length) continue;
      let min = Infinity, sample;
      for (const e of els) {
        const cs = getComputedStyle(e); const fg = parse(cs.color); const bg = bgOf(e);
        const l1 = L(fg), l2 = L(bg); const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        if (ratio < min) { min = ratio; sample = { color: cs.color, background: "rgb(" + bg.r + ", " + bg.g + ", " + bg.b + ")", fontSize: cs.fontSize, fontWeight: cs.fontWeight }; }
      }
      const px = parseFloat(sample.fontSize), bold = +sample.fontWeight >= 700, large = px >= 24 || (bold && px >= 18.66);
      out[k] = { lowest: +min.toFixed(2), need: large ? 3 : 4.5, pass: min >= (large ? 3 : 4.5), ...sample };
    }
    return out;
  })()`;
  await b.viewport(VP[1440]);
  for (const q of ["?service=kitchen", "?service=basement", "?service=kitchen&area=new-ulm"]) {
    await b.load(BASE + "/" + q);
    await b.evaluate(READY);
    if (q === "?service=kitchen") { await b.evaluate(`document.querySelector("[data-view-project]").click(), true`); await sleep(250); }
    report.contrast[q] = await b.evaluate(measure);
  }
  b.close();
}

// ---------- 6. CLS: full scroll and while clicking through the filters ----------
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
  for (const w of ["1440", "390"]) {
    await b.viewport(VP[w]);
    await b.load(BASE + "/");
    await b.evaluate(NO_SMOOTH);
    const scroll = await b.evaluate(`(async () => {
      const max = document.documentElement.scrollHeight - innerHeight;
      for (let y = 0; y <= max; y += 50) { window.scrollTo({ top: y, behavior: "instant" }); await new Promise((r) => requestAnimationFrame(r)); }
      window.scrollTo({ top: max, behavior: "instant" }); await new Promise((r) => setTimeout(r, 500));
      const counted = window.__ls.filter((s) => !s.input); return { cls: counted.reduce((a, s) => a + s.v, 0), shifts: counted };
    })()`);
    // Now click through the filters with real mouse clicks (so hadRecentInput is set as in real use).
    await b.evaluate(READY);
    const before = await b.evaluate(`window.__ls.length`);
    for (const [g, v] of [["service", "kitchen"], ["area", "mankato"], ["service", "basement"], ["service", "all"], ["area", "all"], ["service", "addition"], ["service", "all"]]) {
      const pt = await b.evaluate(`(() => { const c = document.querySelector('[data-filter="${g}"][data-value="${v}"]'); c.scrollIntoView({ block: "center" }); const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      await b.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
      await b.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
      await sleep(700);                              // past the 500 ms input window
    }
    const filt = await b.evaluate(`(() => { const s = window.__ls.slice(${before});
      return { allShifts: +s.reduce((a, x) => a + x.v, 0).toFixed(5), excludedAsRecentInput: +s.filter((x) => x.input).reduce((a, x) => a + x.v, 0).toFixed(5),
        countedByCls: +s.filter((x) => !x.input).reduce((a, x) => a + x.v, 0).toFixed(5), entries: s.length }; })()`);
    report.cls[w] = { fullScroll: { cls: +scroll.cls.toFixed(5), shifts: scroll.shifts }, filters: filt };
  }
  report.consoleErrors = errors;
  b.close();
}

// ---------- 7. Weight at 1440: first screen and full page ----------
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
  report.weight = {
    firstScreenKB: kb(first), firstScreenImages: first.filter((r) => r.type === "Image").map((r) => r.url.split("/").pop()),
    fullPageKB: kb(all), galleryImages: all.filter((r) => r.type === "Image" && /project-/.test(r.url)).map((r) => ({ file: r.url.split("/").pop(), kb: +(r.bytes / 1024).toFixed(1) })),
  };
  b.close();
}

// ---------- 8. Prompt 03 follow-up: Services row focus ring ----------
if (want("focusrow")) {
  const b = await launch({ port: port++ });
  await b.viewport(VP[1440]);
  await b.load(BASE + "/");
  await b.evaluate(`(() => { const l = document.querySelector(".srow__link"); l.scrollIntoView({ block: "center" }); return true; })()`);
  // Real keyboard focus so :focus-visible applies: focus the element before it, then Tab.
  await b.evaluate(`(() => { const sec = document.getElementById("services-title"); sec.tabIndex = -1; sec.focus(); return true; })()`);
  await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await sleep(200);
  const info = await b.evaluate(`(() => { const row = document.activeElement.closest(".srow"); const cs = getComputedStyle(row);
    const rr = row.getBoundingClientRect(); const off = parseFloat(cs.outlineOffset), w = parseFloat(cs.outlineWidth);
    const ring = { left: rr.left - off - w, right: rr.right + off + w, top: rr.top - off - w, bottom: rr.bottom + off + w };
    const num = row.querySelector(".srow__num").getBoundingClientRect(); const arrow = row.querySelector(".srow__arrow").getBoundingClientRect();
    return { focused: document.activeElement.textContent, ring: cs.outlineStyle + " " + cs.outlineWidth + " " + cs.outlineColor + " offset " + cs.outlineOffset,
      gapNumberToRing: Math.round(num.left - (ring.left + w)), gapArrowToRing: Math.round((ring.right - w) - arrow.right),
      clip: { x: ring.left + scrollX - 16, y: ring.top + scrollY - 16, width: ring.right - ring.left + 32, height: ring.bottom - ring.top + 32 } }; })()`);
  info.file = save("focus-services-row-1440.png", (await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...info.clip, scale: 1 } })).data);
  report.focusRow = info;
  b.close();
}

writeFileSync(join(OUT, ONLY ? "gallery-report-partial.json" : "gallery-report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
