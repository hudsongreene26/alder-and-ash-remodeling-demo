// POST /api/quote (Prompt 07). Contract: src/scripts/quote-form.js and prompts/prompt-07-quote-endpoint.md.
// Order: Origin -> content type -> Content-Length -> rate limit -> parse -> honeypot -> Turnstile (siteverify)
//        -> validate -> store (R2 then D1, all or nothing) -> notifications (never fail the request).
// Prompt 09 adds: 403 { ok: false, code: "turnstile" } (missing or failed bot check, nothing stored) and
//                 503 { ok: false } (siteverify unreachable or erroring; the form shows its server-error state).
// Logs only: reference, status, an error code, photo count, timing (lib/log.js).
//
// Response contract (additive in Prompt 08):
//   200 { ok: true, reference, summary: { services[], budget, timing }, photoCount, preview? }
//   preview (demo mode, saved submissions only): { owner: { from, to, subject, lines[] }, customer: { ... } },
//   built by the same compose functions as the real emails (lib/messages.js). Live mode and the honeypot: no preview.
//   Other statuses unchanged.
import cfg from "../../config/quote.config.json";
import { json, fail } from "../lib/respond.js";
import { logEvent } from "../lib/log.js";
import { validateQuote } from "../lib/validate.js";
import { ipHash, checkRateLimit } from "../lib/rate-limit.js";
import { checkTurnstile } from "../lib/turnstile.js";
import { saveLead, clearOldHashes, makeReference } from "../lib/store.js";
import { deliverLead } from "../lib/notify.js";
import { composePreview } from "../lib/messages.js";
import { modeOf } from "../lib/mode.js";

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function originAllowed(request, mode) {
  const origin = request.headers.get("Origin");
  if (!origin) return true;                                     // non-browser clients send no Origin
  if (origin === new URL(request.url).origin) return true;
  return mode === "demo" && LOCAL_ORIGIN.test(origin);
}

/** @param {Request} request @param {object} env @param {ExecutionContext} ctx */
export async function handleQuote(request, env, ctx) {
  const started = Date.now();
  const done = (res, code, extra = {}) => { logEvent("quote", { status: res.status, code, ms: Date.now() - started, ...extra }); return res; };

  const mode = modeOf(env);
  try {
    if (!originAllowed(request, mode)) return done(fail(403), "origin");
    const type = (request.headers.get("Content-Type") ?? "").toLowerCase();
    if (!type.startsWith("multipart/form-data")) return done(fail(400), "content_type");
    const lengthHeader = request.headers.get("Content-Length");
    const length = lengthHeader === null ? NaN : Number(lengthHeader);
    if (!Number.isFinite(length)) return done(fail(400), "no_length");
    if (length > cfg.maxBodyBytes) return done(fail(413), "too_large");

    const hash = await ipHash(request, env);
    if (!hash) return done(fail(500), "no_salt");               // fail closed: never count or store raw IPs
    const limit = await checkRateLimit(env, hash);
    if (!limit.allowed) return done(fail(429, { "Retry-After": String(limit.retryAfterSeconds) }), "rate_limited");

    let form;
    try { form = await request.formData(); } catch { return done(fail(400), "unreadable"); }

    // Honeypot: look like a normal success, store nothing.
    const website = form.get("website");
    if (typeof website === "string" ? website.trim() !== "" : website !== null) {
      return done(json({ ok: true, reference: makeReference(), summary: { services: [], budget: "", timing: "" }, photoCount: 0 }), "honeypot");
    }

    // Turnstile (Prompt 09): after the honeypot, before validation and storage. A failed check stores nothing and
    // does not count toward the rate limit (the limit counts saved leads only). The log says "turnstile", no reason.
    const turnstile = await checkTurnstile(form, env);
    if (!turnstile.ok && turnstile.status === 403) return done(json({ ok: false, code: "turnstile" }, 403), "turnstile");
    if (!turnstile.ok) return done(fail(503), "turnstile_unavailable");

    const result = await validateQuote(form);
    if (!result.ok) return done(json({ ok: false, errors: result.errors }, 422), "invalid");

    const now = Date.now();
    // Demo: notify_status 'preview' is written in the same D1 batch as the lead. Live: 'pending' until delivery.
    const { reference, leadId } = await saveLead(env, result.data, result.photos, hash, now,
      { mode, notifyStatus: mode === "demo" ? "preview" : "pending" });
    ctx.waitUntil(clearOldHashes(env, now).catch(() => {}));

    const { services, budget, timing } = result.data;
    const body = { ok: true, reference, summary: { services, budget, timing }, photoCount: result.photos.length };
    if (mode === "demo") {
      // Composed, shown on the page, never sent. A compose error only drops the preview, never the 200.
      try { body.preview = composePreview({ reference, ...result.data, photoCount: result.photos.length }); }
      catch { logEvent("quote", { ref: reference, code: "preview_failed" }, { warn: true }); }
    } else {
      // Live: send after the response. Failures are recorded on the lead and retried hourly; the visitor never sees them.
      const origin = new URL(request.url).origin;
      ctx.waitUntil(deliverLead(env, leadId, { now, origin }).catch(() => logEvent("notify", { ref: reference, code: "deliver_crashed" }, { warn: true })));
    }
    return done(json(body), "saved", { ref: reference, photos: result.photos.length });
  } catch {
    return done(fail(500), "unexpected");
  }
}
