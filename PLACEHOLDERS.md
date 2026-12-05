# Placeholders and open items

Everything here must be replaced or confirmed before deploying (or a public launch).

| Item | Where | Placeholder | Who provides |
|---|---|---|---|
| Owner notification email (NorthStar test inbox) | `site.config.js` `ownerEmail` | `OWNER_EMAIL_PLACEHOLDER` (the preview shows `owner@alderandash.example (demo inbox)` instead) | User |
| Live owner address | `site.config.js` `notify.liveOwnerEmail` | `LIVE_OWNER_EMAIL_PLACEHOLDER` (only used in live mode) | User, if the site ever goes live |
| Photo link secret | Wrangler secret `PHOTO_LINK_SECRET` (never in files; name only in `.dev.vars.example`) | not set: no photo links are made (the owner email says to reply and ask) and `/api/photo/...` answers 404 | User (`npx wrangler secret put PHOTO_LINK_SECRET`) |
| Photo link origin for hourly retries | `site.config.js` `notify.linkOrigin` | `""` (the first send uses the request's origin; a retry from the hourly job has no request, so its owner email says photo links are not available) | User: the site's `https://` origin, before live |
| Email sending | `wrangler.jsonc` (commented `send_email`), `src/worker/lib/notify.js` adapter | none: live mode records `failed` / `not_configured` | Open decision (see "Email sending" below) |
| Local test switch | `QA_FAKE_DELIVERY` (local env file only) | used by `npm run qa:notify`; **never set it on a deployed Worker** (it fakes delivery results) | nobody |
| Turnstile sitekey (public) | `site.config.js` `turnstileSiteKey` | Cloudflare's test sitekey `1x00000000000000000000AA` (always passes, shows "For testing only"); `turnstileEnabled: true` | User: create the widget in the Cloudflare dashboard and paste its sitekey before deploying |
| Turnstile secret | Wrangler secret `TURNSTILE_SECRET` (never in files; name only in `.dev.vars.example`) | not set: without it `POST /api/quote` answers 503 and the form shows its server-error state | User (`npx wrangler secret put TURNSTILE_SECRET`) |
| Local test switch | `QA_TURNSTILE_VERIFY_URL` (local env file only) | used by `npm run qa:e2e` to make siteverify unreachable; only `http://127.0.0.1:<port>/` values are honoured. **Never set it on a deployed Worker** | nobody |
| IP hash salt | Wrangler secret `IP_HASH_SALT` (never in files; name only in `.dev.vars.example`) | not set: without it `POST /api/quote` answers 500 | User (`npx wrangler secret put IP_HASH_SALT`) |
| D1 database id | `wrangler.jsonc` `d1_databases[0].database_id` | `00000000-0000-0000-0000-000000000000` (works for local dev) | User (`npx wrangler d1 create alder-and-ash-leads`) |
| R2 bucket | `wrangler.jsonc` `r2_buckets` | name only; bucket not created | User (`npx wrangler r2 bucket create alder-and-ash-uploads`) |
| R2 lifecycle rule (backstop) | Cloudflare account, bucket `alder-and-ash-uploads` | not set | User (see below) |
| Privacy notice wording | `src/data/privacy.js` (page `/privacy`) | DRAFT text; updated in Prompt 07 to match the endpoint; not legal advice | User reviews |

Resolved: sample project titles and locations (Prompt 04); footer "Privacy" link and the consent checkbox's link
(Prompt 06); D1 schema (`migrations/0001_quote.sql`, Prompt 07); quote endpoint (`POST /api/quote`, Prompt 07);
email content, demo preview panel, private photo links and failure handling (Prompt 08); Turnstile wiring, the 429
message and the address check (Prompt 09).

## Before a client goes live (C5)
A portfolio demo never goes live. For a real client site, all of these, in this order:
1. `site.config.js`: set `notify.liveOwnerEmail` (the client's inbox) and `notify.linkOrigin` (the site's `https://` origin).
2. Set the secrets (each a long random value, never written in the repo; Turnstile: the real widget's secret):
   `npx wrangler secret put PHOTO_LINK_SECRET`, `npx wrangler secret put IP_HASH_SALT`, `npx wrangler secret put TURNSTILE_SECRET`.
3. Switch `SITE_MODE` to `"live"` in `wrangler.jsonc` `vars`.
4. Confirm real email sending exists: a working adapter in `src/worker/lib/notify.js` and its binding (today there is
   none, so live mode records `failed` / `not_configured`; see "Email sending" below).
5. Never enable request-URL logging that keeps photo links (Workers Logs / Logpush with request URLs, or any log of
   `/api/photo/<token>` paths): the token in the path is the access key to the photo.
6. Never set `QA_FAKE_DELIVERY` (or `QA_TURNSTILE_VERIFY_URL`) on the deployed Worker.

## Before deploying Prompt 09 (the user runs these)
1. Create a Turnstile widget in the Cloudflare dashboard (Turnstile, Add widget, mode Managed, hostname: the site's
   domain only, no localhost). Free plan: up to 20 widgets, 10 hostnames each. Paste its sitekey into
   `site.config.js` `turnstileSiteKey`, then `npm run build`.
2. `npx wrangler secret put TURNSTILE_SECRET` (paste the widget's secret key at the prompt).
A test sitekey only works with a test secret and a real sitekey only with its real secret: change both together.

## Before deploying Prompt 08 (the user runs these)
1. Set the photo link secret (generate a value as in step 5 below, never write it down in the repo):
   `npx wrangler secret put PHOTO_LINK_SECRET`
2. Apply the new migration remotely: `npx wrangler d1 migrations apply alder-and-ash-leads --remote`
   (adds `notify_attempts` and `notify_error`; applies `0002_notify.sql` after `0001_quote.sql`).
Nothing else changes for the demo: no email binding, no new paid service.

## Email sending (open decision; nothing enabled)
Docs checked 2026-11-28. Cloudflare now documents one product, Email Service; its "Email Sending" side is in beta.
- Free plan: a Worker can send only to verified destination addresses. That covers the owner email (a verified
  NorthStar inbox) but not the customer acknowledgment to any visitor.
- Workers Paid with an onboarded sending domain: any recipient; 3,000 emails a month included, then $0.35 per 1,000.
- Needs a domain on Cloudflare onboarded for sending (adds bounce MX, SPF, DKIM and a DMARC record).
- Locally, `wrangler dev` simulates the binding: nothing is sent, and the message text is written to the console and to
  local files. That would put names and emails in the local log, so this prompt did not wire a real adapter.
- A future adapter: `deliver(message)` calling `env.EMAIL.send({ to, from, replyTo, subject, text, html })` and
  mapping thrown error codes (e.g. `E_RECIPIENT_NOT_ALLOWED`) to `{ ok: false, code }`.

## Before deploying the quote endpoint (the user runs these; Claude Code never does)
1. Create the database and paste its id into `wrangler.jsonc` (`database_id`):
   `npx wrangler d1 create alder-and-ash-leads`
2. Create the tables: `npx wrangler d1 migrations apply alder-and-ash-leads --remote`
3. Create the bucket: `npx wrangler r2 bucket create alder-and-ash-uploads`
4. Add the lifecycle backstop (deletes any photo the hourly cleanup missed, a day after the 7-day demo expiry):
   `npx wrangler r2 bucket lifecycle add alder-and-ash-uploads quote-photos-expiry quotes/ --expire-days 8`
   (Command built from the documented synopsis `wrangler r2 bucket lifecycle add <bucket> [name] [prefix] --expire-days <n>`;
   Cloudflare notes expiry can take up to about 24 hours to run. In live mode use `--expire-days 366` instead.)
5. Set the salt (any long random value, never written down in the repo), for example generate one with
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` and paste it at the prompt of
   `npx wrangler secret put IP_HASH_SALT`
6. Deploy: `npm run build && npx wrangler deploy`. The hourly Cron Trigger (`17 * * * *`) is deployed with the Worker;
   cron changes can take up to 15 minutes to show. The Free plan allows 5 Cron Triggers per account (this uses 1).

## Free-tier cost of one quote request (estimate)
- D1 rows written: about 4 for the lead (row + 3 index entries), about 3 per photo (row + 2 index entries) and 1 for
  the notification status: roughly 11 for a request with 2 photos, 20 with 5. Rows read: up to 20 for the rate-limit
  check plus a few lookups. Storage: about 1 to 3 KB per lead (details up to 2000 characters) plus about 0.1 KB per photo row.
- R2: one Class A write per photo; deletes are free. Storage is the photo size (up to 8 MB each, 40 MB per request).
- Free limits (Cloudflare docs, 2026-11-28): D1 100,000 rows written and 5 million rows read per day, 500 MB per
  database; R2 10 GB-month storage, 1 million Class A and 10 million Class B operations per month.
- What fits: D1 writes allow roughly 5,000 to 9,000 requests a day, far above any small business. R2 storage is the real
  limit: demo photos live 7 days, so the bucket holds about one week of photos. At a typical 2 photos of 3 MB (6 MB per
  request) that is about 1,600 requests a week (about 7,000 a month) before passing 10 GB; at the worst case of 5 photos
  of 8 MB (40 MB) it is about 250 a week (about 1,000 a month). In live mode (kept 12 months) 10 GB is about 1,700
  typical requests in total.
- Not measured locally: the Workers Free plan's 10 ms CPU limit per request. Parsing a large multipart upload may
  exceed it; check the Worker's CPU time in the dashboard after the first real uploads.

## Images
All nine JPEGs from `design/exports/images/` are present in `src/assets/images/` (no placeholder image files needed).
They are AI stand-ins (Figma AI) and stay labeled "sample" on the page.
