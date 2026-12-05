-- D1 database: alder-and-ash-leads. Notification delivery state (Prompt 08). No visitor data is added.
-- Apply locally:  npx wrangler d1 migrations apply alder-and-ash-leads --local
-- Apply remotely (the user, before deploying):  npx wrangler d1 migrations apply alder-and-ash-leads --remote
-- notify_status values: 'pending' (live, not delivered yet), 'preview' (demo: composed and shown, not sent),
-- 'sent', 'failed'. Rows saved before this migration may hold 'skipped' (Prompt 07 stubs).

ALTER TABLE quote_leads ADD COLUMN notify_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE quote_leads ADD COLUMN notify_error    TEXT    NOT NULL DEFAULT '';   -- short code only, e.g. 'owner:not_configured'

CREATE INDEX idx_quote_leads_notify ON quote_leads (mode, notify_status, notify_attempts);
