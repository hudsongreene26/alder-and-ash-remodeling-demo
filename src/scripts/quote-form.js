// Quote form (Prompt 06): 3 steps, client-side checks for convenience only, multipart POST /api/quote.
// Loaded on demand by QuoteSection.astro. Answers live in memory only: never localStorage, cookies or the URL.
// Never logs form values. Response contract (Prompt 07 implements it):
//   200 { ok: true, reference, summary: { services[], budget, timing }, photoCount, preview? } -> success
//        preview (demo only, Prompt 08): { owner|customer: { from, to, subject, lines[] } } -> email preview panel
//   422 { ok: false, errors: { field: message } }                                  -> messages under fields
//   429 (Prompt 09)                                                                -> rate-limit message above the buttons
//   403 { ok: false, code: "turnstile" } (Prompt 09)                               -> bot-check message under the widget
//   anything else (5xx incl. 503 siteverify down, network, timeout, non-JSON)      -> server-error state
// Turnstile (Prompt 09): Cloudflare's script loads only when step 3 first opens (never on the first screen) and is
// the page's only third-party request. Send works only once the widget has given a token; the token is single use,
// so the widget is reset after every answer from the server.
import cfg from "../config/quote.config.json";
import { serviceLabels, budgetLabel, timingSummary } from "../lib/quote-labels.js";
import { composePreview } from "../worker/lib/messages.js";
import * as previewCopy from "../data/quote-preview.js";
// Panel CSS as text, added to the page by this module: Astro would otherwise move an imported stylesheet into the
// page head, adding to the first screen. It loads with the form module only.
import previewCss from "../styles/quote-preview.css?raw";

const FIELD_STEP = { services: 1, details: 2, budget: 2, timing: 2, photos: 2, name: 3, email: 3, phone: 3, contactMethod: 3, consent: 3 };
// Docs checked 2026-11-28: developers.cloudflare.com/turnstile/get-started/client-side-rendering/ (explicit rendering;
// load api.js from this exact URL, never proxied or cached).
const TURNSTILE_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const TOKEN_FIELD = "cf-turnstile-response";
const MAX_AUTO_RESETS = 3;
const STEP_KEYS = { 1: ["services"], 2: ["details"], 3: ["name", "email", "phone", "consent"] };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** @param {HTMLElement} root */
export function init(root) {
  const copy = JSON.parse(root.querySelector("[data-q-copy]").textContent);
  const $ = (sel) => root.querySelector(sel);
  const $$ = (sel) => [...root.querySelectorAll(sel)];
  const form = $("[data-q-form]");
  const lock = $("[data-q-lock]");
  const submitBtn = $("[data-q-submit]");
  const backBtn = $("[data-q-back]");
  const status = $("[data-q-status]");
  const sr = $("[data-q-sr]");
  const serverAlert = $("[data-q-server-error]");
  const rateAlert = $("[data-q-rate-limit]");
  const bot = $("[data-q-ts]");
  const botErr = $("[data-q-ts-err]");
  const progress = $("[data-q-progress]");
  const stepLabel = $("[data-q-step-label]");
  const bar = $("[data-q-bar]");
  const success = $("[data-q-success]");
  const upload = $("[data-upload]");
  const uploadList = $("[data-upload-list]");
  const drop = $("[data-upload-drop]");
  const fileInput = $("[data-upload-input]");
  const uploadHint = upload.querySelector(".upload__hint");
  const uploadHintText = uploadHint.textContent;

  const state = { step: 1, budget: "", timing: "", photos: [], sending: false, failed: false, preview: false, nextId: 1 };
  const live = new Set();   // fields that showed an error: re-checked when they lose focus / change

  // ---------- field access ----------
  const services = () => $$('input[name="services"]');
  const val = (name) => (form.elements.namedItem(name)?.value ?? "");
  const contactMethod = () => $('input[name="contactMethod"]:checked')?.value ?? cfg.defaultContactMethod;
  const consent = () => $("#q-consent");

  /** Per-field error plumbing: controls to mark, where the message goes, how to show it. */
  const targets = {
    services: { controls: services, show: (m) => groupMsg($("#q-services-err"), m) },
    details: { controls: () => [$("#q-details")], show: (m) => hintMsg($("#q-details"), "textarea", m) },
    name: { controls: () => [$("#q-name")], show: (m) => hintMsg($("#q-name"), "field", m) },
    email: { controls: () => [$("#q-email")], show: (m) => hintMsg($("#q-email"), "field", m) },
    phone: { controls: () => [$("#q-phone")], show: (m) => hintMsg($("#q-phone"), "field", m) },
    consent: { controls: () => [consent()], show: (m) => checkboxMsg(m) },
    photos: { controls: () => [fileInput], show: (m) => photosMsg(m) },
    budget: { controls: () => $$('[data-q-single="budget"]'), show: () => {} },
    timing: { controls: () => $$('[data-q-single="timing"]'), show: () => {} },
    contactMethod: { controls: () => $$('input[name="contactMethod"]'), show: () => {} },
  };

  function groupMsg(el, m) { el.textContent = m; el.hidden = !m; }
  function hintMsg(control, kind, m) {
    const box = control.closest(`.${kind}`);
    const msg = box.querySelector(`.${kind}__msg`);
    if (msg.dataset.hint === undefined) msg.dataset.hint = msg.textContent;
    msg.textContent = m || msg.dataset.hint;
    box.classList.toggle(`${kind}--error`, Boolean(m));
  }
  function checkboxMsg(m) {
    const box = consent().closest(".checkbox");
    const msg = box.querySelector(".checkbox__err");
    msg.textContent = m; msg.hidden = !m;
    box.classList.toggle("checkbox--error", Boolean(m));
  }
  function photosMsg(m) {
    uploadHint.textContent = m || uploadHintText;
    uploadHint.classList.toggle("upload__meta--error", Boolean(m));
    upload.classList.toggle("upload--error", Boolean(m) || state.photos.some((p) => p.error));
  }

  function setError(key, message) {
    const t = targets[key];
    if (!t) return false;
    t.show(message || "");
    for (const c of t.controls()) {
      if (message) c.setAttribute("aria-invalid", "true"); else c.removeAttribute("aria-invalid");
    }
    if (message) live.add(key);
    return true;
  }

  // ---------- validators (convenience only; the Worker validates again) ----------
  const check = {
    services: () => (services().some((i) => i.checked) ? "" : copy.errors.services),
    details: () => (val("details").trim().length >= cfg.detailsMin ? "" : copy.errors.details),
    name: () => (val("name").trim() ? "" : copy.errors.name),
    email: () => (EMAIL_RE.test(val("email").trim()) ? "" : copy.errors.email),
    phone: () => {
      const raw = val("phone").trim();
      if (!raw) return contactMethod() === "email" ? "" : copy.errors.phoneNeeded;
      return raw.replace(/\D/g, "").length >= cfg.phoneMinDigits ? "" : copy.errors.phoneShort;
    },
    consent: () => (consent().checked ? "" : copy.errors.consent),
  };

  /** Validate one step; show every error; return the keys that failed, in page order. */
  function validateStep(n) {
    const bad = [];
    for (const key of STEP_KEYS[n]) {
      const m = check[key]();
      setError(key, m);
      if (m) bad.push(key);
    }
    return bad;
  }
  const focusFirst = (key) => targets[key].controls()[0]?.focus();

  // Re-check a field when it loses focus (text fields) or changes (choices), only after its first error.
  form.addEventListener("focusout", (e) => {
    const key = { "q-details": "details", "q-name": "name", "q-email": "email", "q-phone": "phone" }[e.target.id];
    if (key && live.has(key)) setError(key, check[key]());
  });
  form.addEventListener("change", (e) => {
    const t = e.target;
    if (t.name === "services" && live.has("services")) setError("services", check.services());
    if (t.name === "consent" && live.has("consent")) setError("consent", check.consent());
    if (t.name === "contactMethod" && live.has("phone")) setError("phone", check.phone());
  });

  // ---------- steps ----------
  function showStep(n, { focus = true } = {}) {
    state.step = n;
    for (const body of $$("[data-step]")) body.hidden = Number(body.dataset.step) !== n;
    stepLabel.textContent = copy.stepLabel.replace("{n}", String(n));
    bar.style.setProperty("--fill", `${(n / 3) * 100}%`);
    backBtn.hidden = n === 1 || state.sending;
    submitBtn.textContent = n < 3 ? copy.continue : state.failed ? copy.tryAgain : copy.send;
    if (n === 3) renderTurnstile();
    syncSend();
    if (focus) $(`[data-step="${n}"] [data-q-heading]`).focus();
  }

  backBtn.addEventListener("click", () => { if (!state.sending && state.step > 1) showStep(state.step - 1); });

  // ---------- single-select chips (budget, timing): pressed buttons, can be unselected ----------
  form.addEventListener("click", (e) => {
    const chip = e.target.closest?.("[data-q-single]");
    if (!chip || state.sending) return;
    const group = chip.dataset.qSingle;
    const on = chip.getAttribute("aria-pressed") !== "true";
    for (const c of $$(`[data-q-single="${group}"]`)) c.setAttribute("aria-pressed", String(c === chip && on));
    state[group] = on ? chip.dataset.value : "";
  });

  // Enter toggles checkbox chips and the consent box, and picks a radio, like Space does.
  form.addEventListener("keydown", (e) => {
    const t = e.target;
    if (e.key === "Enter" && t instanceof HTMLInputElement && (t.type === "checkbox" || t.type === "radio")) {
      e.preventDefault();
      if (t.type === "checkbox" || !t.checked) t.click();
    }
  });

  // ---------- photos: held in memory, sent with the final submit ----------
  const extOk = (name) => cfg.photoExtensions.some((x) => name.toLowerCase().endsWith(x));
  const typeOk = (f) => (f.type ? cfg.photoTypes.includes(f.type) : extOk(f.name));
  const mb = (bytes) => `${Math.max(0.1, Math.round((bytes / 1048576) * 10) / 10).toFixed(1)} MB`;
  const validPhotos = () => state.photos.filter((p) => !p.error);

  function addFiles(list) {
    const notes = [];
    for (const file of list) {
      let error = "";
      if (!typeOk(file)) error = copy.errors.photoType;
      else if (file.size > cfg.maxPhotoBytes) error = copy.errors.photoSize;
      else if (validPhotos().length >= cfg.maxPhotos) error = copy.errors.photoCount;
      state.photos.push({ id: state.nextId++, file, name: file.name, size: file.size, error });
      notes.push(`${file.name}: ${error || copy.added}`);
    }
    renderPhotos();
    if (live.has("photos")) setError("photos", "");
    announce(notes.join(". "));
  }

  function renderPhotos() {
    uploadList.replaceChildren(...state.photos.map((p) => {
      const li = document.createElement("li");
      li.className = "upload__row";
      li.dataset.photoId = String(p.id);
      const thumb = document.createElement("span");
      thumb.className = "upload__thumb";
      thumb.setAttribute("aria-hidden", "true");
      const text = document.createElement("span");
      text.className = "upload__text";
      const name = document.createElement("span");
      name.className = "upload__name";
      name.textContent = p.name;
      const meta = document.createElement("span");
      meta.className = p.error ? "upload__meta upload__meta--error" : "upload__meta";
      meta.textContent = p.error || `${mb(p.size)}  ·  ${copy.added}`;
      text.append(name, meta);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "upload__remove";
      btn.textContent = copy.remove;
      btn.setAttribute("aria-label", `${copy.remove} ${p.name}`);
      btn.dataset.removePhoto = String(p.id);
      li.append(thumb, text, btn);
      return li;
    }));
    const hasRows = state.photos.length > 0;
    upload.classList.toggle("upload--empty", !hasRows);
    upload.classList.toggle("upload--filled", hasRows);
    upload.classList.toggle("upload--error", state.photos.some((p) => p.error));
    drop.hidden = validPhotos().length >= cfg.maxPhotos;
  }

  uploadList.addEventListener("click", (e) => {
    const btn = e.target.closest?.("[data-remove-photo]");
    if (!btn || state.sending) return;
    const i = state.photos.findIndex((p) => String(p.id) === btn.dataset.removePhoto);
    if (i < 0) return;
    const [removed] = state.photos.splice(i, 1);
    renderPhotos();
    // Focus: the next row's Remove, else the previous one, else the drop zone.
    const buttons = [...uploadList.querySelectorAll("[data-remove-photo]")];
    (buttons[i] ?? buttons[i - 1] ?? fileInput).focus();
    announce(`${removed.name}: ${copy.remove}`);
  });

  fileInput.addEventListener("change", () => {
    if (fileInput.files?.length) addFiles([...fileInput.files]);
    fileInput.value = "";       // the same file can be chosen again after Remove
  });
  for (const type of ["dragenter", "dragover"]) {
    upload.addEventListener(type, (e) => { if (state.sending || drop.hidden) return; e.preventDefault(); upload.classList.add("is-dragover"); });
  }
  upload.addEventListener("dragleave", (e) => { if (!upload.contains(e.relatedTarget)) upload.classList.remove("is-dragover"); });
  upload.addEventListener("drop", (e) => {
    upload.classList.remove("is-dragover");
    if (state.sending || drop.hidden) return;
    e.preventDefault();
    if (e.dataTransfer?.files?.length) addFiles([...e.dataTransfer.files]);
  });

  function announce(text) { sr.textContent = ""; if (text) requestAnimationFrame(() => { sr.textContent = text; }); }

  // ---------- submit ----------
  function handleSubmit() {
    if (state.sending) return;                                   // double-press does nothing
    if (state.step < 3) {
      const bad = validateStep(state.step);
      if (bad.length) { focusFirst(bad[0]); return; }
      showStep(state.step + 1);
      return;
    }
    const bad = validateStep(3);
    if (bad.length) { focusFirst(bad[0]); return; }
    if (needsToken()) { renderTurnstile(); return; }            // Send works only once the bot check has a token
    send();
  }
  form.addEventListener("submit", (e) => { e.preventDefault(); handleSubmit(); });

  function setSending(on) {
    state.sending = on;
    lock.disabled = on;
    backBtn.hidden = on || state.step === 1;
    submitBtn.classList.toggle("is-busy", on);
    if (on) submitBtn.setAttribute("aria-disabled", "true"); else submitBtn.removeAttribute("aria-disabled");
    submitBtn.textContent = on ? copy.sending : state.failed ? copy.tryAgain : copy.send;
    status.textContent = on ? copy.sendingStatus : "";
    if (!on) syncSend();
  }

  // ---------- Turnstile bot check (Prompt 09) ----------
  const ts = { on: Boolean(copy.turnstile && bot), token: "", id: null, loading: null, autoResets: 0, problemTimer: 0 };
  function needsToken() { return ts.on && !state.preview && state.step === 3 && !ts.token; }
  function syncSend() {
    if (state.sending) return;
    if (needsToken()) submitBtn.setAttribute("aria-disabled", "true"); else submitBtn.removeAttribute("aria-disabled");
  }
  function botMsg(m) { if (botErr) botErr.textContent = m; }
  function loadTurnstile() {
    return (ts.loading ??= new Promise((resolve, reject) => {
      if (window.turnstile) { resolve(window.turnstile); return; }
      const s = document.createElement("script");
      s.src = TURNSTILE_SRC;
      s.async = true;
      s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("no turnstile")));
      s.onerror = () => reject(new Error("turnstile script failed"));
      document.head.append(s);
    }).catch(() => { ts.loading = null; botProblem(); return null; }));
  }
  async function renderTurnstile() {
    if (!ts.on || ts.id !== null) return;
    const t = await loadTurnstile();
    if (!t || ts.id !== null) return;
    ts.id = t.render(bot, {
      sitekey: copy.turnstile.sitekey,
      size: "flexible",              // full card width (at least 300px), 65px tall: the reserved box
      theme: "light",
      "response-field": false,       // the token goes into the FormData built in buildFormData()
      "refresh-expired": "manual",   // expiry and errors show our message, then this code resets the widget
      "refresh-timeout": "manual",
      retry: "never",
      // A new token does not clear the message: it stays until the next Send, so it can be read and heard.
      callback: (token) => { ts.token = token; ts.autoResets = 0; syncSend(); },
      "error-callback": () => { botProblem(); return true; },   // true: handled here (no console warning)
      "expired-callback": () => botProblem(),
      "timeout-callback": () => botProblem(),
    });
  }
  /** The widget errored or its token expired: say so under it and reset it (a few times in a row at most). */
  function botProblem() {
    ts.token = "";
    syncSend();
    botMsg(copy.errors.turnstile);
    clearTimeout(ts.problemTimer);
    if (ts.id !== null && ts.autoResets < MAX_AUTO_RESETS) {
      ts.autoResets++;
      ts.problemTimer = setTimeout(resetTurnstile, 1500);
    }
  }
  /** A token is single use: after every server answer the widget makes a new one. */
  function resetTurnstile() {
    ts.token = "";
    syncSend();
    if (ts.id !== null) { try { window.turnstile.reset(ts.id); } catch { /* widget gone: next Send renders it again */ } }
  }

  function buildFormData() {
    const fd = new FormData();
    for (const i of services()) if (i.checked) fd.append("services", i.value);
    fd.append("details", val("details").trim());
    fd.append("budget", state.budget);
    fd.append("timing", state.timing);
    fd.append("name", val("name").trim());
    fd.append("email", val("email").trim());
    fd.append("phone", val("phone").trim());
    fd.append("contactMethod", contactMethod());
    fd.append("consent", consent().checked ? "yes" : "");
    fd.append("website", val("website"));
    if (ts.on && ts.token) fd.append(TOKEN_FIELD, ts.token);
    for (const p of validPhotos()) if (p.file) fd.append("photos", p.file, p.name);
    return fd;
  }

  async function send() {
    serverAlert.hidden = true;
    rateAlert.hidden = true;
    botMsg("");
    if (state.preview) { showServerError(); return; }          // ?demo= previews never submit anything
    setSending(true);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.submitTimeoutMs);
    let res, data;
    try {
      res = await fetch("/api/quote", { method: "POST", body: buildFormData(), signal: controller.signal, headers: { Accept: "application/json" } });
      try { data = JSON.parse(await res.text()); } catch { data = undefined; }
    } catch {
      res = undefined;
    } finally {
      clearTimeout(timer);
    }
    if (res?.status === 200 && data?.ok === true) { setSending(false); showSuccess(data); return; }
    if (ts.on) resetTurnstile();                                // the token was used (or may have been)
    if (res?.status === 429) { showRateLimit(); return; }
    if (res?.status === 403 && data?.code === "turnstile") { setSending(false); botMsg(copy.errors.turnstile); return; }
    if (res?.status === 422 && data && typeof data.errors === "object" && data.errors) {
      setSending(false);
      if (showServerFieldErrors(data.errors)) return;
    }
    showServerError();
  }

  function showServerError() {
    state.failed = true;
    setSending(false);
    serverAlert.hidden = false;                                  // role="alert": announced when shown
    submitBtn.textContent = copy.tryAgain;
  }

  function showRateLimit() {
    state.failed = true;
    setSending(false);
    rateAlert.hidden = false;                                    // role="alert": announced when shown
    submitBtn.textContent = copy.tryAgain;
  }

  function showServerFieldErrors(errors) {
    const keys = Object.keys(errors).filter((k) => targets[k] && typeof errors[k] === "string");
    if (!keys.length) return false;
    for (const k of keys) setError(k, errors[k]);
    const first = keys.sort((a, b) => FIELD_STEP[a] - FIELD_STEP[b])[0];
    showStep(FIELD_STEP[first], { focus: false });
    focusFirst(first);
    return true;
  }

  // ---------- success ----------
  function showSuccess(data, answers = currentAnswers()) {
    const first = answers.name.split(/\s+/)[0] || answers.name;
    const sum = data.summary && typeof data.summary === "object" ? data.summary : {};
    const svc = serviceLabels(Array.isArray(sum.services) ? sum.services : answers.services);
    const budget = budgetLabel(sum.budget ?? answers.budget);
    const timing = timingSummary(sum.timing ?? answers.timing);
    const parts = [svc.join(", "), budget, timing].filter(Boolean);
    const n = Number.isFinite(data.photoCount) ? data.photoCount : answers.photoCount;
    $("[data-q-success-heading]").textContent = copy.success.heading.replace("{first}", first);
    $("[data-q-success-body]").textContent = copy.success.body.replace("{email}", answers.email);
    $("[data-q-sum-line]").textContent = parts.join("  ·  ");
    $("[data-q-sum-photos]").textContent = n > 0 ? (n === 1 ? copy.success.photos.one : copy.success.photos.other.replace("{n}", String(n))) : "";
    $("[data-q-sum-ref]").textContent = data.reference ? copy.success.reference.replace("{ref}", String(data.reference)) : "";
    const preview = validPreview(data.preview);
    demoNote.hidden = !preview;
    form.hidden = true;
    progress.hidden = true;
    serverAlert.hidden = true;
    rateAlert.hidden = true;
    success.hidden = false;
    renderPreview(preview);
    $("[data-q-success-heading]").focus();          // focus stays on the success heading; the panel comes next in tab order
  }

  // ---------- demo email preview (Prompt 08). Built with createElement + textContent only (no HTML parsing). ----------
  const P = previewCopy.preview;
  if (!document.getElementById("q-preview-css")) {
    const style = el("style", "", previewCss);
    style.id = "q-preview-css";
    document.head.append(style);
  }
  const demoNote = el("p", "quote__demo-note", previewCopy.demoNote);
  demoNote.hidden = true;
  $("[data-q-success] .quote__summary").after(demoNote);
  let panel = null;

  function el(tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function validPreview(p) {
    const ok = (m) => m && typeof m === "object" && ["from", "to", "subject"].every((k) => typeof m[k] === "string")
      && Array.isArray(m.lines) && m.lines.every((l) => typeof l === "string");
    return p && ok(p.owner) && ok(p.customer) ? p : null;
  }
  function card(eyebrow, m) {
    const c = el("div", "qpreview__card");
    const headers = el("div", "qpreview__headers");
    headers.append(el("p", "qpreview__hdr", P.from + m.from), el("p", "qpreview__hdr", P.to + m.to),
      el("p", "qpreview__hdr qpreview__hdr--subject", P.subject + m.subject));
    const rule = el("div", "qpreview__rule");
    rule.setAttribute("aria-hidden", "true");
    c.append(el("h4", "qpreview__card-eyebrow", eyebrow), headers, rule, ...m.lines.map((l) => el("p", "qpreview__line", l)));
    return c;
  }
  function renderPreview(p) {
    panel?.remove();
    panel = null;
    if (!p) return;
    panel = el("section", "qpreview");
    panel.setAttribute("aria-labelledby", "q-preview-title");
    panel.tabIndex = 0;                              // the next stop after the success card, so keyboard users reach it
    const inner = el("div", "container qpreview__inner");
    const title = el("h3", "qpreview__title", P.heading);
    title.id = "q-preview-title";
    const cards = el("div", "qpreview__cards");
    cards.append(card(P.owner, p.owner), card(P.customer, p.customer));
    inner.append(el("p", "qpreview__eyebrow", P.eyebrow), title, el("p", "qpreview__intro", P.intro), cards);
    panel.append(inner);
    root.querySelector(".quote__inner").after(panel);
  }
  // Gone if the form is reset (a reload starts without it anyway).
  form.addEventListener("reset", () => { renderPreview(null); demoNote.hidden = true; });
  function currentAnswers() {
    return {
      name: val("name").trim(), email: val("email").trim(),
      services: services().filter((i) => i.checked).map((i) => i.value),
      budget: state.budget, timing: state.timing, photoCount: validPhotos().length,
    };
  }

  // ---------- ?demo= previews (QA only, demo mode only, never linked) ----------
  const demo = new URLSearchParams(location.search).get("demo");
  if (root.dataset.mode === "demo" && ["submitting", "server-error", "success"].includes(demo)) {
    const s = copy.demoSample;
    state.preview = true;
    for (const i of services()) i.checked = s.services.includes(i.value);
    form.elements.namedItem("details").value = s.details;
    for (const g of ["budget", "timing"]) {
      state[g] = s[g];
      for (const c of $$(`[data-q-single="${g}"]`)) c.setAttribute("aria-pressed", String(c.dataset.value === s[g]));
    }
    state.photos.push({ id: state.nextId++, file: null, name: s.photo.name, size: s.photo.bytes, error: "" });
    renderPhotos();
    form.elements.namedItem("name").value = s.name;
    form.elements.namedItem("email").value = s.email;
    form.elements.namedItem("phone").value = s.phone;
    consent().checked = true;
    showStep(3, { focus: false });
    if (demo === "submitting") setSending(true);
    else if (demo === "server-error") showServerError();
    // The preview sample is composed by the same functions as the Worker's real emails. Nothing is sent.
    else showSuccess({ ok: true, reference: s.reference, summary: { services: s.services, budget: s.budget, timing: s.timing }, photoCount: 1,
      preview: composePreview(previewCopy.previewSample) });
  }

  return { handleSubmit };
}
