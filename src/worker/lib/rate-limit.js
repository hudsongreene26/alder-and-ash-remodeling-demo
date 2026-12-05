// Rate limit for POST /api/quote: 5 per hour and 20 per day per visitor (site.config limits).
// Cloudflare's Workers Rate Limiting binding only supports 10 or 60 second periods (docs checked 2026-11-28),
// so the count is kept in D1: recent quote_leads rows with the same ip_hash.
// The IP itself is never stored: only a salted SHA-256 hash (salt = secret IP_HASH_SALT), and the hash is
// cleared from rows older than 24 hours (see store.js clearOldHashes, run on every save and every hour).
import { siteConfig } from "../../../site.config.js";

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/** Salted hash of the visitor's IP. Returns null when the salt secret is missing (the caller fails closed). */
export async function ipHash(request, env) {
  const salt = env.IP_HASH_SALT;
  if (!salt) return null;
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const bytes = new TextEncoder().encode(`${salt}:${ip}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * @param {object} env
 * @param {string} hash
 * @param {number} now ms
 * @returns {Promise<{ allowed: boolean, retryAfterSeconds?: number }>}
 */
export async function checkRateLimit(env, hash, now = Date.now()) {
  const { rateLimitPerHour, rateLimitPerDay } = siteConfig.limits;
  const dayAgo = new Date(now - DAY).toISOString();
  const { results } = await env.DB.prepare(
    "SELECT created_at FROM quote_leads WHERE ip_hash = ?1 AND created_at > ?2 ORDER BY created_at ASC",
  ).bind(hash, dayAgo).all();
  const times = results.map((r) => Date.parse(r.created_at));
  const lastHour = times.filter((t) => t > now - HOUR);
  if (times.length >= rateLimitPerDay) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((times[times.length - rateLimitPerDay] + DAY - now) / 1000)) };
  }
  if (lastHour.length >= rateLimitPerHour) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((lastHour[lastHour.length - rateLimitPerHour] + HOUR - now) / 1000)) };
  }
  return { allowed: true };
}
