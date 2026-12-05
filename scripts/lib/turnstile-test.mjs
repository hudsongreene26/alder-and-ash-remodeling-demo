// Cloudflare Turnstile test values for local QA only (Prompt 09). Taken from the docs on 2026-11-28, not from memory:
//   https://developers.cloudflare.com/turnstile/troubleshooting/testing/
// They work on any host, including 127.0.0.1. A test secret only accepts the dummy token below; it is never a real
// secret. They go into throwaway env files outside the repo; the deployed Worker uses the real widget's secret.
export const TEST_SITEKEY = {
  pass: "1x00000000000000000000AA",          // visible, always passes
  block: "2x00000000000000000000AB",         // visible, always fails
  interactive: "3x00000000000000000000FF",   // visible, forces an interactive challenge
};
export const TEST_SECRET = {
  pass: "1x0000000000000000000000000000000AA",   // always passes
  fail: "2x0000000000000000000000000000000AA",   // always fails
  spent: "3x0000000000000000000000000000000AA",  // "token already spent" (timeout-or-duplicate)
};
export const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
export const TOKEN_FIELD = "cf-turnstile-response";

/**
 * Browser-side snippet (inside a page evaluate where `$` queries the quote section and `wait(ms)` exists):
 * waits until the widget has given a token, i.e. the Send button is no longer aria-disabled. Up to 20 s.
 */
export const WAIT_TOKEN = `for (let i = 0; i < 200 && $("[data-q-submit]").getAttribute("aria-disabled") === "true"; i++) await wait(100);`;
