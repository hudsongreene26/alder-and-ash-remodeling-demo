// Email templates (Prompt 08): the owner notification and the customer acknowledgment, composed from one stored
// lead. Pure functions (no env, no I/O), so the Worker, the on-page demo preview and the tests all use the same code:
// the preview can never show something different from what would be sent.
//
// Safety rules:
// - Visitor text is plain text in the text body and HTML-escaped in the HTML body. HTML is only ever built with the
//   `html` tag below, which escapes every interpolated value; nothing is string-concatenated raw.
// - Subject, From, To and Reply-To are single lines (CR, LF and other control characters removed). From and To are
//   config, never visitor input; only Reply-To (owner email) is the visitor's validated email.
// - Addresses are checked, not repaired (Prompt 09): see addressOk(). A bad one means nothing is sent.
// - The only links are the private photo links this Worker creates. No images, fonts, tracking or third-party URLs.
import { siteConfig } from "../../../site.config.js";
import { serviceLabels, budgetLabel, timingLabel, contactLabel } from "../../lib/quote-labels.js";

const N = siteConfig.notify;
const SUBJECT_MAX = 150;
const FIRST_NAME_MAX = 40;
const DAYS_PER_MONTH = 365 / 12;

// ---------- text helpers ----------
const graphemes = (s) => {
  if (typeof Intl !== "undefined" && Intl.Segmenter) return [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(s)].map((x) => x.segment);
  return [...s];   // code points: never splits a surrogate pair
};
/** Cut to at most n whole characters (an emoji or an accented letter is never cut in half). */
export const cut = (s, n) => graphemes(String(s)).slice(0, n).join("");

/** One header-safe line: CR, LF, Unicode line/paragraph separators and other control characters become spaces. */
export const oneLine = (s) => String(s ?? "").replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g, " ").replace(/ {2,}/g, " ").trim();

/** First word of the name, at most 40 whole characters. No usable first word (no letter or digit): the whole name. */
export function firstName(name) {
  const full = oneLine(name);
  const word = full.split(" ")[0] ?? "";
  return cut(/[\p{L}\p{N}]/u.test(word) ? word : full, FIRST_NAME_MAX);
}

/** "kitchen" | "kitchen and bathroom" | "kitchen, bathroom and addition" */
function joinAnd(words) {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}
const lowerFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);

// ---------- HTML: escaped by construction ----------
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
class SafeHtml { constructor(v) { this.v = v; } toString() { return this.v; } }
const part = (v) => (v instanceof SafeHtml ? v.v : Array.isArray(v) ? v.map(part).join("") : escapeHtml(v));
/** Tagged template: every ${value} is escaped unless it is itself the result of `html`. */
export function html(strings, ...values) {
  let out = strings[0];
  values.forEach((v, i) => { out += part(v) + strings[i + 1]; });
  return new SafeHtml(out);
}

// A paragraph is a list of segments: { text } or { text, href } (href only for photo links this Worker made).
const para = (...segments) => segments.map((s) => (typeof s === "string" ? { text: s } : s));
const paraText = (segs) => segs.map((s) => s.text).join("");
function paraHtml(segs) {
  return html`<p>${segs.map((s) => {
    const lines = s.text.split("\n").map((l, i) => (i ? html`<br>${l}` : html`${l}`));
    return s.href ? html`<a href="${s.href}">${lines}</a>` : lines;
  })}</p>`;
}

// Address check (Prompt 09). An address is never repaired: one that holds whitespace, CR, LF, "<", ">" or a comma
// makes the message undeliverable ({ ok: false, code: "invalid_address" }, nothing sent; see notify.js). Config
// mailboxes (From, and the customer email's Reply-To) may carry a display name ("Alder & Ash Remodeling <hello@...>"):
// then only the part inside <> is the address, and the name may not hold CR, LF, "<", ">", "," or "@".
// To, and any Reply-To that is not one of the config mailboxes (the visitor's email), must be a bare address.
const ADDRESS_BAD = /[\s<>,]/;
const CONFIG_MAILBOXES = new Set([N.ownerFrom, N.customerFrom]);
export function addressOk(value, { mailbox = false } = {}) {
  const s = String(value ?? "");
  const m = mailbox ? s.match(/^([^<>,@\r\n]*)<([^<>]*)>$/) : null;
  const address = m ? m[2] : s;
  return address !== "" && !ADDRESS_BAD.test(address);
}
const addressesOk = ({ from, to, replyTo }) =>
  addressOk(from, { mailbox: true }) && addressOk(to) && addressOk(replyTo, { mailbox: CONFIG_MAILBOXES.has(replyTo) });

function finish({ from, to, toDisplay, replyTo, subject, paras }) {
  const lines = paras.map(paraText);
  return {
    // Checked on the raw values, before oneLine() below turns CR / LF into spaces.
    addressesOk: addressesOk({ from, to, replyTo }),
    from: oneLine(from),
    to: oneLine(to),
    toDisplay: oneLine(toDisplay ?? to),
    replyTo: oneLine(replyTo),
    subject: cut(oneLine(subject), SUBJECT_MAX),
    lines,
    text: lines.join("\n\n") + "\n",
    html: html`<!doctype html><html><head><meta charset="utf-8"></head><body>${paras.map(paraHtml)}</body></html>`.toString(),
  };
}

/**
 * Owner notification.
 * @param {object} lead { reference, services[], details, budget, timing, name, email, phone, contactMethod, photoCount }
 * @param {{ mode: "demo" | "live", photoLinks?: string[] | null }} opts
 *   live: photoLinks = one private URL per photo, or null when links could not be made (missing secret / origin).
 */
export function composeOwnerEmail(lead, { mode, photoLinks = null } = {}) {
  const services = serviceLabels(lead.services);
  const budget = budgetLabel(lead.budget);
  const timing = timingLabel(lead.timing);
  const name = oneLine(lead.name);
  const n = Number(lead.photoCount) || 0;

  const budgetStart = [budget && `Budget: ${budget}`, timing && `Start: ${lowerFirst(timing)}`].filter(Boolean).join("   ·   ");
  const paras = [
    para(`Name: ${name}`),
    para(`Email: ${oneLine(lead.email)}`),
    para(lead.phone ? `Phone: ${oneLine(lead.phone)}` : "Phone: not given"),
    para(`Best way to reach: ${contactLabel(lead.contactMethod)}`),
    para(`Project: ${services.join(", ")}`),
    para(`Details: ${String(lead.details ?? "")}`),          // keeps the visitor's line breaks
    para(budgetStart || "Budget and start: not given"),
    para(n > 0 ? `Photos: ${n} attached` : "Photos: none"),
  ];
  if (n > 0) {
    if (mode === "demo") {
      const hours = N.photoLinkHours.demo;
      for (let i = 1; i <= n; i++) paras.push(para(`Photo ${i}: private link (expires in ${hours} hours)`));
    } else if (Array.isArray(photoLinks) && photoLinks.length === n) {
      photoLinks.forEach((url, i) => paras.push(para(`Photo ${i + 1}: `, { text: url, href: url })));
    } else {
      paras.push(para("Photo links are not available. Reply to this email and ask."));
    }
  }
  paras.push(para(`Reference: ${oneLine(lead.reference)}`));
  paras.push(para(`Reply to this email to answer ${firstName(lead.name)} directly.`));

  const subject = `New quote request: ${services.join(", ")}${budget ? `, ${budget}` : ""} (${name})`;
  return finish({
    from: N.ownerFrom,
    to: mode === "live" ? N.liveOwnerEmail : siteConfig.ownerEmail,
    toDisplay: mode === "live" ? N.liveOwnerEmail : N.demoInboxDisplay,
    replyTo: lead.email,
    subject,
    paras,
  });
}

/** Customer acknowledgment. @param {object} lead @param {{ mode: "demo" | "live" }} opts */
export function composeCustomerEmail(lead, { mode } = {}) {
  const services = serviceLabels(lead.services).map((s) => s.toLowerCase());
  const { demoRetentionDays, liveRetentionDays } = siteConfig.limits;
  const retention = mode === "live"
    ? `We only use your details to reply to this request and keep them for ${Math.round(liveRetentionDays / DAYS_PER_MONTH)} months. To see or delete them, reply to this email.`
    : `On this demo site we delete your details within ${demoRetentionDays} days. To see or delete them sooner, reply to this email.`;
  const paras = [
    para(`Hi ${firstName(lead.name)},`),
    para(`Thanks for contacting Alder & Ash Remodeling. We received your ${joinAnd(services)} request and will reply within one business day with a time for a free visit.`),
    para(`If it is urgent, call ${N.phone}.`),
    para(retention),
    para("Alder & Ash Remodeling (fictional demo business)"),
  ];
  return finish({
    from: N.customerFrom,
    to: lead.email,
    replyTo: N.customerFrom,
    subject: `We got your request (${oneLine(lead.reference)})`,
    paras,
  });
}

/** What the on-page preview shows: header lines and plain-text paragraphs. Never links or tokens. */
export function toPreview(message) {
  return { from: message.from, to: message.toDisplay, subject: message.subject, lines: [...message.lines] };
}

/** Both previews for a demo submission. */
export function composePreview(lead) {
  return {
    owner: toPreview(composeOwnerEmail(lead, { mode: "demo" })),
    customer: toPreview(composeCustomerEmail(lead, { mode: "demo" })),
  };
}
