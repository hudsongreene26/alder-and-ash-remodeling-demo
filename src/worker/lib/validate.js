// Server-side validation for POST /api/quote (Prompt 07). Never trusts the client.
// Limits, option keys and messages come from src/config/quote.config.json (shared with the form).
// Strings: trimmed, Unicode NFC, control characters stripped (details keeps line breaks).
import cfg from "../../config/quote.config.json";

const M = cfg.messages;
const keysOf = (list) => new Set(list.map((x) => x.key));
const SERVICE_KEYS = keysOf(cfg.services);
const BUDGET_KEYS = keysOf(cfg.budgets);
const TIMING_KEYS = keysOf(cfg.timings);
const CONTACT_KEYS = keysOf(cfg.contactMethods);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;   // one @, a dot in the domain, no spaces

/** Clean one text value. Files or missing fields become "". */
export function clean(value, { multiline = false } = {}) {
  if (typeof value !== "string") return "";
  let s = value.normalize("NFC");
  s = multiline
    ? s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, "")
    : s.replace(/[\u0000-\u001F\u007F-\u009F]/g, "");
  return s.trim();
}
const length = (s) => [...s].length;   // code points, so emoji count once

/** Detect the image type from the file's first bytes (magic numbers). Returns { type, ext } or null. */
export async function sniffImage(file) {
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: "image/jpeg", ext: "jpg" };
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return { type: "image/png", ext: "png" };
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return { type: "image/webp", ext: "webp" };
  return null;
}

/**
 * Validate a parsed multipart body. Returns every error found (field -> message), or the cleaned data.
 * @param {FormData} form
 */
export async function validateQuote(form) {
  const errors = {};

  // services: 1 to 5, known keys, no duplicates
  const services = form.getAll("services").map((v) => clean(v));
  if (services.length < 1 || services.length > cfg.maxServices || new Set(services).size !== services.length || !services.every((k) => SERVICE_KEYS.has(k))) {
    errors.services = M.services;
  }

  const details = clean(form.get("details"), { multiline: true });
  if (length(details) < cfg.detailsMin) errors.details = M.details;
  else if (length(details) > cfg.detailsMax) errors.details = M.detailsLong;

  const budget = clean(form.get("budget"));
  if (budget && !BUDGET_KEYS.has(budget)) errors.budget = M.option;
  const timing = clean(form.get("timing"));
  if (timing && !TIMING_KEYS.has(timing)) errors.timing = M.option;

  const name = clean(form.get("name"));
  if (length(name) < 1) errors.name = M.name;
  else if (length(name) > cfg.nameMax) errors.name = M.nameLong;

  const email = clean(form.get("email")).toLowerCase();
  if (!email || email.length > cfg.emailMax || !EMAIL_RE.test(email) || email.split("@").length !== 2) errors.email = M.email;

  const phone = clean(form.get("phone"));
  const contactMethod = clean(form.get("contactMethod"));
  if (!CONTACT_KEYS.has(contactMethod)) errors.contactMethod = M.option;
  if (phone) {
    const digits = phone.replace(/[\s\-.()]/g, "").replace(/^\+/, "");
    if (!/^\d+$/.test(digits) || digits.length < cfg.phoneMinDigits) errors.phone = M.phoneShort;
    else if (digits.length > cfg.phoneMaxDigits) errors.phone = M.phoneLong;
  } else if (contactMethod === "phone" || contactMethod === "text") {
    errors.phone = M.phoneNeeded;
  }

  if (clean(form.get("consent")) !== "yes") errors.consent = M.consent;

  // photos: at most 5; each non-empty, at most 8 MB, JPEG / PNG / WebP by magic number. Any failure rejects all.
  const entries = form.getAll("photos");
  const files = entries.filter((f) => typeof f === "object" && f !== null && typeof f.arrayBuffer === "function");
  const photos = [];
  if (files.length !== entries.filter((e) => e !== "").length) errors.photos = M.photoType;   // a text value posing as a photo
  else if (files.length > cfg.maxPhotos) errors.photos = M.photoCount;
  else {
    for (const f of files) {
      if (f.size === 0) { errors.photos = M.photoType; break; }
      if (f.size > cfg.maxPhotoBytes) { errors.photos = M.photoSize; break; }
      const kind = await sniffImage(f);
      if (!kind) { errors.photos = M.photoType; break; }
      photos.push({ file: f, type: kind.type, ext: kind.ext, bytes: f.size });
    }
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, data: { services, details, budget, timing, name, email, phone, contactMethod }, photos };
}
