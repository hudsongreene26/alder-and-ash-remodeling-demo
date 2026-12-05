// GET|HEAD /api/photo/<token> (Prompt 08): serves one quote photo to the owner through a private, expiring link.
// Every failure (bad format, bad signature, expired, photo or lead gone, missing secret) is the same plain 404,
// so the route cannot be used to probe. The visitor's filename is never used.
import { BASE_HEADERS } from "../lib/respond.js";
import { readPhotoToken } from "../lib/photo-links.js";
import { logEvent } from "../lib/log.js";

const TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

export const photoNotFound = () =>
  new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", ...BASE_HEADERS } });

/** @param {Request} request @param {object} env @param {string} token */
export async function handlePhoto(request, env, token) {
  try {
    if (!env.PHOTO_LINK_SECRET) { logEvent("photo", { status: 404, code: "no_photo_secret" }, { warn: true }); return photoNotFound(); }
    const claim = await readPhotoToken(env.PHOTO_LINK_SECRET, token, Date.now());
    if (!claim) return photoNotFound();
    const row = await env.DB.prepare(
      "SELECT r2_key, content_type FROM quote_photos WHERE id = ?1 AND lead_id = ?2",
    ).bind(claim.photo, claim.lead).first();
    const ext = row && TYPES[row.content_type];
    const n = row?.r2_key.match(/\/(\d+)\.(jpg|png|webp)$/)?.[1];
    if (!ext || !n) return photoNotFound();
    const obj = request.method === "HEAD" ? await env.UPLOADS.head(row.r2_key) : await env.UPLOADS.get(row.r2_key);
    if (!obj) return photoNotFound();
    return new Response(request.method === "HEAD" ? null : obj.body, {
      status: 200,
      headers: {
        ...BASE_HEADERS,
        "Content-Type": row.content_type,
        "Content-Length": String(obj.size),
        "Content-Disposition": `inline; filename="photo-${n}.${ext}"`,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  } catch {
    return photoNotFound();
  }
}
