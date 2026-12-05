// Storage for quote requests: D1 rows (quote_leads, quote_photos) and R2 objects (photos).
// Order: put every photo in R2, then write all D1 rows in one batch (D1 batches are all-or-nothing).
// If any R2 put or the D1 batch fails, the objects already uploaded are deleted, so nothing is left behind.
// Cleanup (cron): R2 objects are deleted first, then the rows, so a failed R2 delete is retried next run.
import { siteConfig } from "../../../site.config.js";

const DAY = 24 * 3600 * 1000;
const iso = (ms) => new Date(ms).toISOString();

/** "AA-" + random 4 digits (1000 to 9999); 5 digits after `wide`. Not sequential. */
export function makeReference(wide = false) {
  const [min, span] = wide ? [10000, 90000] : [1000, 9000];
  const r = crypto.getRandomValues(new Uint32Array(1))[0];
  return `AA-${min + (r % span)}`;
}

export function expiryFor(now, mode = siteConfig.mode) {
  const days = mode === "live" ? siteConfig.limits.liveRetentionDays : siteConfig.limits.demoRetentionDays;
  return iso(now + days * DAY);
}

/**
 * Save a validated lead and its photos. Returns { reference, leadId } or throws (nothing left behind).
 * @param {object} env @param {object} data cleaned fields @param {Array} photos [{ file, type, ext, bytes }]
 * @param {string} ipHash @param {number} now
 * @param {{ mode?: "demo" | "live", notifyStatus?: string }} [opts] demo writes notify_status 'preview' in the same
 *   batch as the lead (Prompt 08); live starts at 'pending' and the delivery step updates it.
 */
export async function saveLead(env, data, photos, ipHash, now = Date.now(), { mode = siteConfig.mode === "live" ? "live" : "demo", notifyStatus = "pending" } = {}) {
  const folder = `quotes/${crypto.randomUUID()}`;
  const keys = [];
  try {
    for (const [i, p] of photos.entries()) {
      const key = `${folder}/${i + 1}.${p.ext}`;
      await env.UPLOADS.put(key, await p.file.arrayBuffer(), { httpMetadata: { contentType: p.type } });
      keys.push(key);
    }
    const created = iso(now);
    // Reference must be unique: retry on a clash (UNIQUE constraint), then widen to 5 digits.
    for (let attempt = 0; attempt < 8; attempt++) {
      const reference = makeReference(attempt >= 5);
      const stmts = [
        env.DB.prepare(
          `INSERT INTO quote_leads (reference, created_at, expires_at, mode, services, details, budget, timing, name, email, phone,
             contact_method, consent_at, photo_count, notify_status, ip_hash)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?16, ?15)`,
        ).bind(reference, created, expiryFor(now, mode), mode, JSON.stringify(data.services), data.details, data.budget, data.timing,
          data.name, data.email, data.phone, data.contactMethod, created, photos.length, ipHash, notifyStatus),
        ...photos.map((p, i) => env.DB.prepare(
          "INSERT INTO quote_photos (lead_id, r2_key, content_type, bytes) VALUES ((SELECT id FROM quote_leads WHERE reference = ?1), ?2, ?3, ?4)",
        ).bind(reference, keys[i], p.type, p.bytes)),
      ];
      try {
        await env.DB.batch(stmts);
        const row = await env.DB.prepare("SELECT id FROM quote_leads WHERE reference = ?1").bind(reference).first();
        return { reference, leadId: row?.id };
      } catch (err) {
        if (/UNIQUE constraint failed: quote_leads\.reference/.test(String(err?.message ?? err))) continue;
        throw err;
      }
    }
    throw new Error("reference_exhausted");
  } catch (err) {
    if (keys.length) await env.UPLOADS.delete(keys).catch(() => {});
    throw err;
  }
}

/** Store a delivery result (Prompt 08). Never throws (the lead is already saved). Error is a short code only. */
export async function setNotifyResult(env, leadId, { status, attempts, error = "" }) {
  try {
    await env.DB.prepare("UPDATE quote_leads SET notify_status = ?1, notify_attempts = ?2, notify_error = ?3 WHERE id = ?4")
      .bind(status, attempts, error, leadId).run();
    return true;
  } catch { return false; }
}

/** A stored lead in the shape the email templates use, plus delivery state and photo ids (oldest first). */
export async function loadLead(env, leadId) {
  const row = await env.DB.prepare(
    `SELECT id, reference, mode, services, details, budget, timing, name, email, phone, contact_method, photo_count,
            notify_status, notify_attempts, notify_error FROM quote_leads WHERE id = ?1`,
  ).bind(leadId).first();
  if (!row) return null;
  const { results: photos } = await env.DB.prepare("SELECT id FROM quote_photos WHERE lead_id = ?1 ORDER BY id").bind(leadId).all();
  let services = [];
  try { services = JSON.parse(row.services); } catch {}
  return {
    id: row.id, reference: row.reference, mode: row.mode, services, details: row.details, budget: row.budget, timing: row.timing,
    name: row.name, email: row.email, phone: row.phone, contactMethod: row.contact_method, photoCount: row.photo_count,
    photoIds: photos.map((p) => p.id),
    notify: { status: row.notify_status, attempts: row.notify_attempts, error: row.notify_error },
  };
}

/** Clear the IP hash from rows older than ipHashHours (24). */
export async function clearOldHashes(env, now = Date.now()) {
  const cutoff = iso(now - siteConfig.limits.ipHashHours * 3600 * 1000);
  const res = await env.DB.prepare("UPDATE quote_leads SET ip_hash = NULL WHERE ip_hash IS NOT NULL AND created_at <= ?1").bind(cutoff).run();
  return res?.meta?.changes ?? 0;
}

/**
 * Delete expired leads and their R2 objects; clear old IP hashes. Safe to run often.
 * @param {object} env @param {number} now ms (tests pass a future time)
 * @returns {Promise<{ deleted: number, photosDeleted: number, hashesCleared: number }>}
 */
export async function cleanupExpired(env, now = Date.now()) {
  const cutoff = iso(now);
  let deleted = 0;
  let photosDeleted = 0;
  for (let round = 0; round < 50; round++) {
    const { results: leads } = await env.DB.prepare("SELECT id FROM quote_leads WHERE expires_at <= ?1 ORDER BY id LIMIT 100").bind(cutoff).all();
    if (!leads.length) break;
    const ids = leads.map((l) => l.id);
    const marks = ids.map((_, i) => `?${i + 1}`).join(",");
    const { results: photos } = await env.DB.prepare(`SELECT r2_key FROM quote_photos WHERE lead_id IN (${marks})`).bind(...ids).all();
    const keys = photos.map((p) => p.r2_key);
    for (let i = 0; i < keys.length; i += 1000) await env.UPLOADS.delete(keys.slice(i, i + 1000));   // R2: up to 1000 keys per call
    await env.DB.prepare(`DELETE FROM quote_leads WHERE id IN (${marks})`).bind(...ids).run();       // photos rows cascade
    deleted += ids.length;
    photosDeleted += keys.length;
  }
  const hashesCleared = await clearOldHashes(env, now);
  return { deleted, photosDeleted, hashesCleared };
}
