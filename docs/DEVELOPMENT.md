> **Note for readers:** this is the original developer README from the private working repository, kept for
> reference. `CLAUDE.md` (the working project brief) and paths under `../brief/` (project prompts, Figma exports
> and QA screenshots) are private and not part of this public copy; the design decisions are summarized in
> [`DESIGN.md`](DESIGN.md). Cloudflare resource ids are replaced with placeholders, `npm run check:sync` needs the
> private brief, and the QA scripts write to `../brief/qa` unless `QA_DIR` is set.

# Alder & Ash Remodeling (P1 portfolio demo)

A NorthStar Digital Solutions portfolio demo. **Alder & Ash Remodeling is a fictional business.**
Astro static site + one small Cloudflare Worker for `/api/*`, deployed as Workers with static assets.

- Project brief (source of truth): `CLAUDE.md`, a copy of
  `..\brief\CLAUDE.md`. Keep them identical: `npm run check:sync`.
- Design: Figma file `TA1rc5Yx2pIgULDbn8ZgL0`. QA screenshots go in the brief folder's `qa/`, not in this repo.
- Placeholders and open items: `PLACEHOLDERS.md`.

## Requirements
Node 22.12+ (tested with Node 26.8.1, npm 11.7). No global installs needed.

## Run locally

Site only (Astro dev server, hot reload, no Worker):
```
npm install
npm run dev            # http://localhost:4321
```

Site + Worker exactly as on Cloudflare (Wrangler local dev, local D1/R2 simulations, nothing remote):
```
npm run build
npx wrangler dev --local     # http://localhost:8787
```
`npm run worker:dev` does both. **Restart `wrangler dev` after every rebuild**: it indexes `dist/` at start-up,
and a rebuild while it runs leaves it serving 404s for the new hashed files.

The quote endpoint (`POST /api/quote`) needs a local D1 table and the `IP_HASH_SALT` secret:
```
npx wrangler d1 migrations apply alder-and-ash-leads --local
copy .dev.vars.example .dev.vars      # then put long random values after IP_HASH_SALT= and PHOTO_LINK_SECRET=
```
Without the salt the endpoint answers 500 and the form shows its server-error state. `.dev.vars` is git-ignored.
`GET /api/projects` is still a 501 stub. Local Cron Triggers do not run by themselves; trigger the hourly job
(cleanup and notification retries) with `curl "http://localhost:8787/cdn-cgi/local/scheduled"`.

Notifications (Prompt 08): in demo mode a saved request's 200 carries `preview` (the owner email and the customer
acknowledgment, composed by `src/worker/lib/messages.js`) and the page shows them under the success card; nothing is
sent. Live mode (`SITE_MODE=live`) has no email adapter yet and records `notify_status` `failed` / `not_configured`;
the hourly job retries failed leads up to 3 attempts. Owner photo links: `GET /api/photo/<token>` (signed with
`PHOTO_LINK_SECRET`, 7 days live / 24 hours demo). Tests: starts a demo Worker (port 8791) and a live one (8792) with
throwaway state and secrets, plus headless Chrome:
```
npm run build
npm run qa:notify
```
Writes `notify-report.json`, `notify-test-output.txt`, `notify-snapshots.txt`, `notify-wrangler-log.txt` and
`notify-*.png` to `qa/`.

Quote endpoint tests (Prompt 07): starts its own Wrangler on port 8789 with throwaway local D1/R2 state and a
throwaway salt (temporary files outside the repo, deleted afterwards), runs 40 checks with Node's test runner, drives
the real form in headless Chrome, and searches the Wrangler log for personal data:
```
npm run build
npm run qa:worker
```
Writes `worker-report.json`, `worker-test-output.txt`, `worker-wrangler-log.txt` and `worker-*.png` to `qa/`.

Turnstile (Prompt 09): the quote form's step 3 shows Cloudflare Turnstile (managed mode). Its script loads only when
step 3 opens. The Worker checks the token with `siteverify` (`TURNSTILE_SECRET`); missing or failed: 403
`{ ok: false, code: "turnstile" }`; siteverify down: 503. `site.config.js` ships Cloudflare's always-pass TEST sitekey;
the QA scripts use the documented test secrets (`scripts/lib/turnstile-test.mjs`), so they need internet access.

End-to-end acceptance (Prompt 09): four local Workers (demo, always-fail secret, siteverify down, live with a fake
working adapter) and headless Chrome; writes `e2e-report.json`, `e2e-report.md`, `e2e-wrangler-log.txt` and `e2e-*.png`:
```
npm run build
npm run qa:e2e
```

Everything at once: builds, starts its own Worker for the capture scripts, runs every QA script and prints one
PASS/FAIL line per script (logs in `qa/qa-all-logs/`, details in each report):
```
npm run qa:all
```

## QA screenshots
With the site running under Wrangler (above), capture true-viewport screenshots at 390 (phone emulation), 768 and 1440:
```
npm run qa:capture
```
It sets the device viewport through the Chrome DevTools Protocol (headless Chrome's `--window-size` cannot go
below about 500px and crops), saves PNGs plus `viewport-metrics-<date>.json` to the brief folder's `qa/`,
and exits with code 1 if any page overflows horizontally. Overrides: `BASE_URL`, `QA_DIR`, `CHROME_PATH`, `QA_TAG`.

Hero checks (scroll reveal states at 0/33/66/100% next to the Figma storyboards, the three fallbacks,
measured text contrast on the photo, CLS during a full scroll, first-screen weight, console errors):
```
npm run qa:hero
```
Writes `hero-*.png`, `hero-compare-*.png` and `hero-report.json` to the brief folder's `qa/`. The comparisons
need the storyboard exports `figma-storyboard-desktop-25-52.png` and `figma-storyboard-phone-29-290.png` there
(Figma nodes 25:52 and 29:290). `QA_ONLY=states,contrast,cls,fallbacks,console` runs a subset.

Services and Process checks (built sections next to the Figma frames, Process reveal states, fallbacks,
contrast, CLS, the phone call bar, tap-target sizes, tab order, anchor landings, weight):
```
npm run qa:sections
```
Comparisons need the Figma renders `figma-services-desktop-21-121.png`, `figma-process-desktop-21-151.png`,
`figma-services-phone-29-97.png` and `figma-process-phone-29-124.png` in `qa/`. Writes `section-*.png`,
`process-*.png`, `callbar-*.png`, `focus-services-row-1440.png` and `sections-report.json`.

Projects gallery checks (built states next to the Figma gallery frames, every filter combination, deep links,
keyboard and accessibility tree, JS-off and reduced-motion fallbacks, contrast, CLS, weight):
```
npm run qa:gallery
```
Needs the `figma-gallery-*.png` renders in `qa/`. Writes `gallery-*.png` and `gallery-report.json`.
The demo-only loading state is at `/?demo=loading`; filters are shareable, e.g. `/?service=bathroom&area=saint-peter`.

About, Reviews, FAQ and Hours checks (each section next to its Figma frame at 1440 and 390, plus 768; sideways
overflow, CLS, contrast, FAQ open state, heading outline, keyboard toggling, JS-off and reduced-motion captures):
```
npm run qa:sellability
```
Needs the `figma-sell-*.png` renders in `qa/` (nodes 48:66, 48:76, 48:97, 48:138, 49:104, 49:114, 49:135, 49:176).
Writes `sellability-*.png` and `sellability-report.json`.

Quote form checks (Prompt 06: every state next to its Figma frame at 1440 and 390, plus 768; 29 pass/fail
behaviour tests; keyboard order and the accessibility tree; JS-off and reduced-motion captures; contrast; CLS
over a scroll and across step changes; sideways overflow; built HTML; first-screen weight; `/privacy`):
```
npm run qa:quote
```
Needs the `figma-quote-*.png` renders in `qa/`. Writes `quote-*.png` and `quote-report.json`. While
`/api/quote` is the 501 stub, a real Send shows the server-error state; the 200 / 422 handling is tested with a
page-level fetch stub. QA previews (demo mode only, never linked): `/?demo=submitting`, `/?demo=server-error`,
`/?demo=success`.

Animation guard (also run first by every QA script): fails if the built CSS lost any scroll-driven animation rule.
```
npm run check:animations
```

## Structure
```
site.config.js            module switches, mode (demo), owner email placeholder, service categories, limits
wrangler.jsonc            Workers + static assets, run_worker_first ["/api/*"], D1 / R2 placeholders
public/_headers           noindex + security headers for static responses
public/fonts/             self-hosted Fraunces 600, DM Sans 400/500/700 (WOFF2, SIL OFL)
src/data/                 site.js (business facts, section copy, hours), images.js (imagery table),
                          projects.json (6 sample projects), reviews.json (3 SAMPLE reviews), faq.json (5 questions),
                          quote.js (quote form copy), quote-preview.js (demo email panel copy), business.js (name,
                          phone, email; shared with the Worker), privacy.js (draft privacy notice)
src/config/               quote.config.json: quote options and limits, shared by the browser and the Worker
src/scripts/              quote-form.js (loaded on demand by the Quote section)
src/assets/images/        the AI stand-in JPEGs (optimised to WebP at build)
src/styles/               tokens.css (from Figma variables), global.css
src/layouts/BaseLayout    noindex meta, fonts, skip link, header, footer, phone call bar
src/components/           Button, Chip, Field, Textarea, Checkbox, Alert, UploadField, GalleryCard, ServiceRow,
                          SectionHeading, DemoBanner, Photo, BrassLine, Wordmark, Header, Footer, StickyCallBar
src/components/sections/  Hero, ServiceStrip, Services, Process, Projects, About, Reviews, Faq, QuoteSection
                          (3-step form, browser side), Visit (hours and service area)
src/pages/                index (scaffold), scaffold-check (developer showcase, noindex), 404
src/worker/               index.js (router + hourly cleanup and notification retry), routes/quote.js (POST /api/quote),
                          routes/photo.js (GET /api/photo/<token>), routes/projects.js (stub), lib/ (validate, store,
                          rate-limit, messages (email templates), notify (delivery + retry), photo-links, mode,
                          turnstile hook, respond, log)
src/lib/quote-labels.js   option keys -> labels, shared by the success summary and the email templates
migrations/               0001_quote.sql (quote_leads, quote_photos), 0002_notify.sql (notify_attempts, notify_error)
src/lib/contrast.js       WCAG contrast helper used by /scaffold-check
```

## Noindex
Every page has `<meta name="robots" content="noindex, nofollow">`. Static responses get `X-Robots-Tag` from
`public/_headers`. Cloudflare does not apply `_headers` to responses generated by the Worker, so `/api/*`
responses set the same headers in `src/worker/lib/respond.js`. Verify on the deployed site with
`curl -I https://<deployed-host>/`.

## Deploy (the user runs these; Claude Code does not)
The full list, with the R2 lifecycle backstop and the free-tier estimate, is in `PLACEHOLDERS.md`.
1. `npx wrangler d1 create alder-and-ash-leads` and paste the id into `wrangler.jsonc`.
2. `npx wrangler d1 migrations apply alder-and-ash-leads --remote`.
3. `npx wrangler r2 bucket create alder-and-ash-uploads`, then the lifecycle rule from `PLACEHOLDERS.md`.
4. `npx wrangler secret put IP_HASH_SALT` (a long random value).
5. Create the Turnstile widget, put its sitekey in `site.config.js`, then `npx wrangler secret put TURNSTILE_SECRET`.
   Also `npx wrangler secret put PHOTO_LINK_SECRET` (Prompt 08).
6. `npm run build && npx wrangler deploy` (the hourly cleanup Cron Trigger deploys with it).

## Rules
No analytics, trackers, third-party fonts or paid services. The only third-party request is Cloudflare Turnstile
(`challenges.cloudflare.com`), loaded when quote step 3 opens. No secrets in files (`.dev.vars` is git-ignored).
Copy comes verbatim from the approved Figma frames.
