// Private, expiring photo links for the owner email (Prompt 08).
// Token = base64url(JSON { l: lead id, p: photo id, e: expiry ms }) + "." + base64url(HMAC-SHA256(payload part)).
// Key: the secret PHOTO_LINK_SECRET (set with `npx wrangler secret put PHOTO_LINK_SECRET`; never in a file).
// Checked with crypto.subtle.verify (constant time), never by comparing strings.
const enc = new TextEncoder();
const TOKEN_RE = /^[A-Za-z0-9_-]{8,200}\.[A-Za-z0-9_-]{43}$/;   // a SHA-256 MAC is 32 bytes = 43 base64url characters

function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(str) {
  const s = str.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
const hmacKey = (secret) => crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

/** @param {string} secret @param {{ lead: number, photo: number, expires: number }} claim */
export async function makePhotoToken(secret, { lead, photo, expires }) {
  if (!secret) throw new Error("no_secret");
  const payload = b64url(enc.encode(JSON.stringify({ l: lead, p: photo, e: expires })));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(payload));
  return `${payload}.${b64url(new Uint8Array(sig))}`;
}

/**
 * Check a token. Returns { lead, photo } or null for every kind of failure (bad format, bad signature, expired).
 * @param {string} secret @param {string} token @param {number} now ms
 */
export async function readPhotoToken(secret, token, now = Date.now()) {
  if (!secret || typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const [payload, sig] = token.split(".");
  let ok = false;
  try { ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), fromB64url(sig), enc.encode(payload)); } catch { return null; }
  if (!ok) return null;
  let claim;
  try { claim = JSON.parse(new TextDecoder().decode(fromB64url(payload))); } catch { return null; }
  const { l, p, e } = claim ?? {};
  if (![l, p, e].every(Number.isSafeInteger) || e <= now) return null;
  return { lead: l, photo: p };
}

/** Link expiry in ms for the mode (site.config notify.photoLinkHours). */
export const linkExpiry = (now, hours) => now + hours * 3600 * 1000;
