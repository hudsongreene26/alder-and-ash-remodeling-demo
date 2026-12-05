// Minimal Chrome DevTools Protocol client for QA scripts. No npm dependencies (Node 22+: fetch + WebSocket).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findChrome() {
  return (
    process.env.CHROME_PATH ??
    [
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    ].find(existsSync)
  );
}

/**
 * Launch headless Chrome and connect to its first page.
 * @param {{ port?: number, extraArgs?: string[] }} opts
 */
export async function launch({ port = 9333, extraArgs = [] } = {}) {
  const chromePath = findChrome();
  if (!chromePath) throw new Error("No Chrome or Edge found. Set CHROME_PATH.");
  const profile = join(tmpdir(), `qa-cdp-profile-${Date.now()}-${port}`);
  mkdirSync(profile, { recursive: true });
  const proc = spawn(chromePath, [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, ...extraArgs, "about:blank",
  ], { stdio: "ignore" });

  let target;
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(200);
    try {
      target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page");
    } catch {}
  }
  if (!target) { proc.kill(); throw new Error(`Chrome did not start (port ${port} in use?)`); }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    else if (msg.method) for (const l of [...listeners]) l(msg);
  });

  // Every call times out (default 30s) so a stuck step fails loudly instead of hanging the whole run.
  const send = (method, params = {}, timeoutMs = 30000) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      const timer = setTimeout(() => { pending.delete(n); reject(new Error(`${method}: no reply after ${timeoutMs}ms`)); }, timeoutMs);
      pending.set(n, (m) => { clearTimeout(timer); m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result); });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const once = (method) =>
    new Promise((resolve) => {
      const l = (msg) => { if (msg.method === method) { listeners.delete(l); resolve(msg); } };
      listeners.add(l);
    });
  const on = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error("evaluate: " + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
    return r.result.value;
  };

  await send("Page.enable");
  await send("Runtime.enable");

  /** Set a device viewport (true emulation, not a window size). */
  const viewport = async ({ w, h, mobile }) => {
    await send("Emulation.setDeviceMetricsOverride", {
      width: w, height: h, deviceScaleFactor: 1, mobile, screenWidth: w, screenHeight: h,
    });
    await send("Emulation.setTouchEmulationEnabled", mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  };

  /** Navigate and wait for load, fonts and every image (lazy ones forced eager when allImages). */
  const load = async (url, { allImages = false } = {}) => {
    const loaded = once("Page.loadEventFired");
    await send("Page.navigate", { url });
    await loaded;
    await evaluate(`(async () => {
      ${allImages ? `document.querySelectorAll('img[loading="lazy"]').forEach((i) => (i.loading = "eager"));` : ""}
      await document.fonts.ready;
      await Promise.all([...document.images].filter((i) => ${allImages} || i.loading !== "lazy")
        .map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; })));
      return true;
    })()`);
    await sleep(250);
  };

  /** PNG screenshot, viewport or full page. Returns base64. */
  const screenshot = async ({ fullPage = false, clip } = {}) => {
    const params = { format: "png" };
    if (clip) params.clip = { ...clip, scale: 1 };
    else if (fullPage) {
      const { cssContentSize } = await send("Page.getLayoutMetrics");
      params.captureBeyondViewport = true;
      params.clip = { x: 0, y: 0, width: cssContentSize.width, height: Math.ceil(cssContentSize.height), scale: 1 };
    }
    return (await send("Page.captureScreenshot", params)).data;
  };

  const close = () => { try { ws.close(); } catch {} proc.kill(); };
  process.setMaxListeners(50);
  process.on("exit", () => proc.kill());
  return { send, once, on, evaluate, viewport, load, screenshot, close };
}
