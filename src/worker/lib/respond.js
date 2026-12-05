// JSON responses for /api/*. Worker responses do not get public/_headers applied
// (Cloudflare docs: static-assets/headers), so the same headers are set here. No CORS headers: same-origin only.

export const BASE_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Cache-Control": "no-store",
};

export function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...BASE_HEADERS, ...extraHeaders },
  });
}

/** Error responses carry no details: `{ ok: false }` only (quote contract, Prompt 07). */
export const fail = (status, extraHeaders = {}) => json({ ok: false }, status, extraHeaders);

export const notImplemented = () => fail(501);

export const methodNotAllowed = (allowed) => fail(405, { Allow: allowed.join(", ") });

export const notFound = () => fail(404);

/** Add the noindex header to a response that came from the static assets binding. */
export function withNoIndex(res) {
  const out = new Response(res.body, res);
  out.headers.set("X-Robots-Tag", BASE_HEADERS["X-Robots-Tag"]);
  return out;
}
