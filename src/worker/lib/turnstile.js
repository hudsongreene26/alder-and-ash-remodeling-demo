// Turnstile (Prompt 09): the server-side check of the bot-check token sent with the quote form.
// Docs checked 2026-11-28:
//   https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
//   https://developers.cloudflare.com/turnstile/troubleshooting/testing/
// - The secret is env.TURNSTILE_SECRET, set by the user with `npx wrangler secret put TURNSTILE_SECRET`
//   (locally in .dev.vars, git-ignored; tests use the documented test secrets in a throwaway env file). Never in a file.
// - The visitor's IP is NOT sent (`remoteip` is optional and left out on purpose).
// - Tokens are at most 2048 characters, valid for 300 seconds and single use: siteverify answers
//   "timeout-or-duplicate" for a token it has already seen. The form resets the widget after every submit.
// - Prompt 09b: the only local checks are empty, over 2048 characters, or containing whitespace or control
//   characters. Cloudflare does not document a token alphabet, so everything else goes to siteverify, which decides
//   (a narrower character rule could block every real visitor in production).
import { siteConfig } from "../../../site.config.js";

export const TOKEN_FIELD = "cf-turnstile-response";
const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TOKEN_MAX = 2048;
// Whitespace (\s, Unicode-aware) or control characters (C0, DEL, C1).
const TOKEN_BAD_CHAR = /[\s\u0000-\u001f\u007f-\u009f]/;
const TIMEOUT_MS = 5000;
// Error codes that mean our side is misconfigured or Cloudflare had a problem: not the visitor's fault (503).
const OUR_FAULT = new Set(["missing-input-secret", "invalid-input-secret", "internal-error"]);
// Local tests only: QA_TURNSTILE_VERIFY_URL may point siteverify at a local address that is down
// (scripts/qa-e2e.mjs, "siteverify down"). Anything that is not http://127.0.0.1:<port>/... is ignored, so it can
// never send a token or the secret anywhere else. Never set it on a deployed Worker (PLACEHOLDERS.md).
const LOCAL_TEST_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}\//;

/**
 * The one place the quote endpoint checks the Turnstile token.
 * @param {FormData} form the parsed request (token field: cf-turnstile-response)
 * @param {object} env
 * @returns {Promise<{ ok: true, reason: string } | { ok: false, status: 403 | 503, reason: string }>}
 *   403: missing or failed token (the visitor's check). 503: siteverify unreachable, erroring or not configured.
 */
export async function checkTurnstile(form, env) {
  if (!siteConfig.turnstileEnabled) return { ok: true, reason: "disabled" };

  const token = form.get(TOKEN_FIELD);
  if (typeof token !== "string" || token === "") return { ok: false, status: 403, reason: "missing" };
  if (token.length > TOKEN_MAX || TOKEN_BAD_CHAR.test(token)) return { ok: false, status: 403, reason: "malformed" };
  if (!env.TURNSTILE_SECRET) return { ok: false, status: 503, reason: "not_configured" };

  const url = typeof env.QA_TURNSTILE_VERIFY_URL === "string" && LOCAL_TEST_URL.test(env.QA_TURNSTILE_VERIFY_URL)
    ? env.QA_TURNSTILE_VERIFY_URL : VERIFY_URL;
  let res, data;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    data = await res.json();
  } catch {
    return { ok: false, status: 503, reason: "unreachable" };
  }
  if (data?.success === true) return { ok: true, reason: "passed" };
  const codes = Array.isArray(data?.["error-codes"]) ? data["error-codes"] : [];
  if (!res.ok || codes.some((c) => OUR_FAULT.has(c)) || typeof data?.success !== "boolean") {
    return { ok: false, status: 503, reason: "verify_error" };
  }
  return { ok: false, status: 403, reason: "failed" };
}
