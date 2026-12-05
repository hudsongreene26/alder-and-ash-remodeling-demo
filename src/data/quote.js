// Quote section copy. Frame copy is verbatim from Figma (Home 21:251 / 29:188; states 14:30 to 14:556,
// phone 15:678 / 15:750 / 15:812). Lines marked "new" are the user's copy from Prompt 06 or answers given
// on 2026-11-27 (name error, upload hint, timing summary phrases). Options and limits: src/config/quote.config.json.
// Validation messages live in quote.config.json `messages` (Prompt 07) so the form and the Worker cannot drift.
import { site } from "./site.js";
import cfg from "../config/quote.config.json";
import { demoNote, preview, previewSample } from "./quote-preview.js";

export const quote = {
  eyebrow: "FREE QUOTE",
  heading: "Tell us what you are planning",
  ledeLong: "Three short steps. We reply within one business day with a time for a free visit.", // desktop 21:255
  ledeShort: "Three short steps. We reply within one business day.",                                // phone 29:191
  checks: [
    "No obligation and no pressure",
    "Photos help, but are optional",
    "Your details are only used to reply to you",
  ],
  // new (Prompt 06 decision 1): shown in place of the card when JavaScript is off
  noJs: { before: "The quote form needs JavaScript. Please call ", middle: " or email ", after: "." },

  stepLabel: "STEP {n} OF 3",
  steps: {
    1: { heading: "What are we building?" },
    2: { heading: "Tell us about it" },
    3: { heading: "How can we reach you?" },
  },
  continue: "Continue",
  back: "Back",
  send: "Send request",
  sending: "Sending…",
  sendingStatus: "Sending your request. Please keep this page open.",
  tryAgain: "Try again",

  details: {
    label: "Tell us about the project",
    placeholder: "New cabinets and counters, and move the sink under the window.",
    hint: "A few sentences is plenty.",
  },
  budgetLabel: "Rough budget",
  timingLabel: "When would you like to start?",
  photos: {
    label: "Photos (optional)",
    cta: "Drag photos here or choose files",
    hint: "JPG, PNG or WebP, up to 8 MB each, up to 5 photos.", // new (answer 2026-11-27)
    added: "Added",                                              // new: replaces the frame's "Uploaded"
    remove: "Remove",
  },
  name: { label: "Your name", placeholder: "Jordan Lee", hint: "We use this to greet you." },
  email: { label: "Email", placeholder: "jordan@example.com", hint: "We reply here within one business day." },
  phone: { label: "Phone (optional)", placeholder: "(507) 555-0199", hint: "Only if you prefer a call." },
  contactLabel: "Best way to reach you",
  consent: { before: "I agree to be contacted about this request. See the ", link: "privacy notice", href: "/privacy", after: "." },

  errors: {
    ...cfg.messages,
    server: `Something went wrong. Your answers are still here. Try again or call ${site.phone.display}.`,
    // new (Prompt 09, the user's copy; Figma state to follow): 429 reply, and the bot check erroring or expiring.
    rateLimited: `You have sent several requests. Please try again later or call ${site.phone.display}.`,
    turnstile: "We could not check that you are a person. Please try again.",
  },

  success: {
    heading: "Thanks, {first}. We got your request.",
    body: "We will reply to {email} within one business day with a time for a free visit.",
    photos: { one: "1 photo attached", other: "{n} photos attached" },
    reference: "Reference: {ref} (demo)",
    home: "Back to home",
    homeHref: "#top",
    call: `Call ${site.phone.display}`,
  },

  // Demo email preview panel and the success card's demo line (Prompt 08): data/quote-preview.js.
  // Kept out of `success` so they are not inlined into the page; the form module imports them directly.
  preview,
  demoNote,

  // QA preview data for ?demo=submitting|server-error|success (frame sample data). Never submitted.
  demoSample: {
    services: ["kitchen"], details: "New cabinets and counters, and move the sink under the window.",
    budget: "25-50k", timing: "1-3-months", name: "Jordan Lee", email: "jordan@example.com", phone: "",
    contactMethod: "email", photo: { name: "kitchen.jpg", bytes: 1887437 }, reference: "AA-1042",
  },
  previewSample,
};

export default quote;
