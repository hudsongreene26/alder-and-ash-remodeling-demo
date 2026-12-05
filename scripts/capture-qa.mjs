// QA captures at true device viewports via the Chrome DevTools Protocol.
// Uses Emulation.setDeviceMetricsOverride, not a window-size flag: headless Chrome enforces a minimum
// window width (~500px), so --window-size=390 renders wider and crops. No npm dependencies
// (Node's built-in fetch + WebSocket, Node 22+).
//
// Usage (with the site running, e.g. `npm run build && npx wrangler dev --local`):
//   npm run qa:capture
// Env overrides:
//   BASE_URL     default http://127.0.0.1:8787
//   QA_DIR       default the brief folder's qa/ (never inside this repo)
//   CHROME_PATH  default: Chrome, then Edge, in their usual Windows locations
//   QA_TAG       optional suffix for the metrics file name (default: today's date)
//
// Output: home-390.png (full page), home-390-viewport.png (shows the sticky call bar),
// home-390-menu-open.png, scaffold-check-390.png, home-768.png, scaffold-check-768.png,
// home-1440.png, scaffold-check-1440.png, viewport-metrics-<tag>.json.
// Exits with code 1 if any page overflows horizontally.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const OUT =
  process.env.QA_DIR ??
  "../brief/qa";
const CHROME =
  process.env.CHROME_PATH ??
  [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find(existsSync);
const TAG = process.env.QA_TAG ?? new Date().toISOString().slice(0, 10);
const PORT = 9333;

const PAGES = ["/", "/scaffold-check/"];
const VIEWPORTS = [
  { w: 390, h: 844, mobile: true },
  { w: 768, h: 1024, mobile: false },
  { w: 1440, h: 900, mobile: false },
];

if (!CHROME) throw new Error("No Chrome or Edge found. Set CHROME_PATH.");
mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = join(tmpdir(), `qa-capture-profile-${Date.now()}`);
const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "about:blank",
], { stdio: "ignore" });
process.on("exit", () => chrome.kill());

let ws;
try {
  // Fail fast if the site is not running.
  await fetch(BASE).catch(() => { throw new Error(`Site not reachable at ${BASE}. Start it first.`); });

  let target;
  for (let i = 0; i < 50 && !target; i++) {
    await sleep(200);
    try {
      target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === "page");
    } catch {}
  }
  if (!target) throw new Error("Chrome did not start (is port 9333 in use?)");

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const pending = new Map();
  const waiters = [];
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method) {
      for (const w of waiters.filter((w) => w.method === msg.method)) {
        w.resolve(msg);
        waiters.splice(waiters.indexOf(w), 1);
      }
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      pending.set(n, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const once = (method) => new Promise((resolve) => waiters.push({ method, resolve }));
  const evaluate = async (expression) =>
    (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;

  await send("Page.enable");
  await send("Runtime.enable");

  const load = async (path, { w, h, mobile }) => {
    await send("Emulation.setDeviceMetricsOverride", {
      width: w, height: h, deviceScaleFactor: 1, mobile, screenWidth: w, screenHeight: h,
    });
    await send("Emulation.setTouchEmulationEnabled", mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    const loaded = once("Page.loadEventFired");
    await send("Page.navigate", { url: BASE + path });
    await loaded;
    // Load lazy images and fonts so full-page captures are complete.
    await evaluate(`(async () => {
      document.querySelectorAll('img[loading="lazy"]').forEach((i) => (i.loading = "eager"));
      await document.fonts.ready;
      await Promise.all([...document.images].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; })));
      return true;
    })()`);
    await sleep(300);
  };

  // With mobile emulation the layout viewport widens to fit wide content, so innerWidth itself can
  // exceed the device width. Overflow = scrollWidth or innerWidth larger than the device width.
  const metrics = (deviceWidth) => evaluate(`(() => {
    const dw = ${deviceWidth}, de = document.documentElement, iw = window.innerWidth;
    const overflow = de.scrollWidth > dw || iw > dw;
    let widest = null;
    if (overflow) {
      let max = 0;
      for (const el of document.querySelectorAll("body *")) {
        const r = el.getBoundingClientRect();
        if (r.right > max) {
          max = r.right;
          widest = { tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 80), right: Math.round(r.right), width: Math.round(r.width) };
        }
      }
    }
    return { deviceWidth: dw, scrollWidth: de.scrollWidth, innerWidth: iw, docHeight: de.scrollHeight, overflow, widest };
  })()`);

  const footerPos = () => evaluate(`(() => {
    const f = document.querySelector(".site-footer");
    if (!f) return null;
    const r = f.getBoundingClientRect();
    return { footerBottom: Math.round(r.bottom + scrollY), docHeight: document.documentElement.scrollHeight, viewport: innerHeight };
  })()`);

  const shot = async (file, fullPage) => {
    const params = { format: "png" };
    if (fullPage) {
      const { cssContentSize } = await send("Page.getLayoutMetrics");
      params.captureBeyondViewport = true;
      params.clip = { x: 0, y: 0, width: cssContentSize.width, height: Math.ceil(cssContentSize.height), scale: 1 };
    }
    const { data } = await send("Page.captureScreenshot", params);
    writeFileSync(join(OUT, file), Buffer.from(data, "base64"));
    return file;
  };

  const report = [];
  for (const vp of VIEWPORTS) {
    for (const path of PAGES) {
      await load(path, vp);
      const name = path === "/" ? "home" : path.replace(/^\/|\/$/g, "").replace(/\//g, "-");
      const m = await metrics(vp.w);
      if (path === "/") m.footer = await footerPos();
      const files = [];
      if (vp.w === 390 && path === "/") {
        files.push(await shot("home-390-viewport.png", false));
        files.push(await shot("home-390.png", true));
        const opened = await evaluate(`(() => { const t = document.querySelector("[data-menu-toggle]"); if (!t) return false; t.click(); return true; })()`);
        if (opened) {
          await sleep(200);
          m.menu = await evaluate(`({ expanded: document.querySelector("[data-menu-toggle]").getAttribute("aria-expanded"), hidden: document.querySelector("[data-menu]").hidden })`);
          m.menuMetrics = await metrics(vp.w);
          files.push(await shot("home-390-menu-open.png", false));
        }
      } else {
        files.push(await shot(`${name}-${vp.w}.png`, true));
      }
      report.push({ path, width: vp.w, mobile: vp.mobile, ...m, files });
    }
  }

  writeFileSync(join(OUT, `viewport-metrics-${TAG}.json`), JSON.stringify(report, null, 2));
  for (const r of report) {
    const extra = r.menuMetrics ? `, menu open ${r.menuMetrics.scrollWidth}/${r.menuMetrics.innerWidth}` : "";
    const foot = r.footer ? `, footer bottom ${r.footer.footerBottom} of ${r.footer.docHeight}` : "";
    console.log(`${String(r.width).padEnd(5)} ${r.path.padEnd(18)} scrollWidth/innerWidth ${r.scrollWidth}/${r.innerWidth}${r.overflow ? "  OVERFLOW " + JSON.stringify(r.widest) : ""}${extra}${foot}`);
  }
  console.log(`Saved to ${OUT}`);
  if (report.some((r) => r.overflow || r.menuMetrics?.overflow)) process.exitCode = 1;
} finally {
  ws?.close();
  chrome.kill();
}
