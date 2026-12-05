// Module switches, mode, notification target, service categories and limits.
// Shared by the Astro pages (import) and the Worker (import). No secrets here.
// Quote form options and limits live in src/config/quote.config.json (one source for browser and Worker);
// the values below are read from it so older imports keep working.
import quoteConfig from "./src/config/quote.config.json";
import { business } from "./src/data/business.js";

export const siteConfig = {
  /** "demo" for the portfolio. "live" only when a prompt says so (not applicable to P1). */
  mode: "demo",

  modules: {
    quote: true,
    gallery: true,
  },

  /** Owner notification address. Placeholder until the user provides the NorthStar test inbox. */
  ownerEmail: "OWNER_EMAIL_PLACEHOLDER",

  /**
   * Notifications (Prompt 08). Addresses are config, never visitor input. Real delivery is switched off: the Worker
   * has no working email adapter yet, so live mode records notify_status 'failed' / 'not_configured' (see notify.js).
   */
  notify: {
    ownerFrom: "Alder & Ash website <leads@alderandash.example>",
    customerFrom: "Alder & Ash Remodeling <hello@alderandash.example>",
    /** Live owner address. Placeholder: a portfolio demo never runs live. */
    liveOwnerEmail: "LIVE_OWNER_EMAIL_PLACEHOLDER",
    /** How the demo inbox is shown in the on-page preview (the real test inbox address is never shown). */
    demoInboxDisplay: "owner@alderandash.example (demo inbox)",
    /** Phone shown in the customer acknowledgment. */
    phone: business.phone.display,
    /** Send the customer acknowledgment even when the owner email failed. */
    sendCustomerIfOwnerFails: false,
    /** Retry: the hourly job retries live 'failed' notifications until this many attempts, then gives up. */
    maxAttempts: 3,
    /** Private photo links in the owner email expire after this many hours. */
    photoLinkHours: { live: 7 * 24, demo: 24 },
    /** Origin used for photo links when there is no request (hourly retry). "" = use the request's origin. */
    linkOrigin: "",
  },

  /** Quote form step 1 service chips (order matches Figma 14:30). */
  serviceCategories: quoteConfig.services.map((s) => s.label),

  /**
   * Turnstile bot check on quote step 3 (Prompt 09). The sitekey is public (not a secret). This is the real
   * widget for alder-and-ash.hudsongreene28.workers.dev (set 2026-11-30). Before that it was Cloudflare's always-pass
   * test sitekey 1x00000000000000000000AA (developers.cloudflare.com/turnstile/troubleshooting/testing/). The secret is the
   * Wrangler secret TURNSTILE_SECRET (never in a file). A test sitekey only works with a test secret, and a real
   * sitekey only with its real secret.
   */
  turnstileSiteKey: "0x4AAAAAAGaiUdqu2h-XrNz3",
  /** false: no widget, no script, and the Worker skips the check. */
  turnstileEnabled: true,

  limits: {
    // Prompt 06: up to 5 photos, JPG, PNG or WebP, 8 MB each.
    upload: {
      maxFiles: quoteConfig.maxPhotos,
      maxBytesPerFile: quoteConfig.maxPhotoBytes,
      acceptedTypes: quoteConfig.photoTypes,
      acceptedExtensions: quoteConfig.photoExtensions,
    },
    text: {
      nameMax: quoteConfig.nameMax,
      emailMax: quoteConfig.emailMax,
      phoneMax: quoteConfig.phoneMax,
      detailsMin: quoteConfig.detailsMin,
      detailsMax: quoteConfig.detailsMax,
    },
    // Demo rows and uploads auto-expire (brief: "uploads and rows auto-expire"). Live: kept 12 months.
    demoRetentionDays: 7,
    liveRetentionDays: 365,
    // Quote requests per visitor (salted IP hash; the hash is cleared from rows after ipHashHours).
    rateLimitPerHour: 5,
    rateLimitPerDay: 20,
    ipHashHours: 24,
  },
};

export default siteConfig;
