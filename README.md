# Alder & Ash Remodeling — portfolio demo site

> **Alder & Ash Remodeling is a fictional business.** This is a portfolio demo by NorthStar Digital Solutions. The
> phone number is a 555 number, the email uses a `.example` domain, the reviews are labeled samples, and every photo is
> an AI-generated stand-in labeled "sample". The live site runs in demo mode: quote requests are stored for a short
> time and then deleted automatically, and no email is ever sent.

**Live demo:** https://alder-and-ash.hudsongreene28.workers.dev

A one-page marketing site for a home remodeling contractor in southern Minnesota, with a working quote-request
backend.

## What it shows

- **Before-and-after hero:** a scroll-driven reveal from a dated kitchen to the finished one, built with CSS
  scroll-driven animations. It falls back to a static photo when JavaScript is off, the browser lacks support, or the
  visitor prefers reduced motion.
- **Projects gallery:** filter by service and area, with filters kept in the URL so links can be shared
  (e.g. `/?service=bathroom&area=saint-peter`). Includes empty and loading states and a lightbox.
- **Services, process, about, sample reviews, FAQ, and hours and service area sections.**
- **3-step quote form:** validation on both the browser and the server, optional photo uploads, and success, error
  and rate-limit states.
- **Quote backend:** a Cloudflare Worker (`POST /api/quote`) that stores the request in D1 and the photos in R2.
  - Cloudflare Turnstile bot check, a honeypot field and a per-visitor rate limit.
  - The rate limit uses salted IP hashes, so raw IP addresses are never stored.
  - Photos are shared through signed, expiring links.
  - An hourly Cron Trigger deletes expired leads and photos and retries failed notifications.
- **Demo email preview:** the owner notification and the customer confirmation email are rendered on the page after
  you submit, instead of being sent.
- **Accessibility:** a skip link, keyboard-operable controls, visible focus, contrast checked against WCAG, and
  `prefers-reduced-motion` respected.

## Tech stack

- [Astro](https://astro.build) (static output, no UI framework) and plain CSS with design tokens exported from Figma
- Cloudflare Workers with static assets, D1 (SQLite), R2 (object storage), Cron Triggers and Turnstile
- Self-hosted fonts (Fraunces, DM Sans; SIL OFL). No analytics, trackers or third-party fonts.
- Automated QA in Node scripts that drive headless Chrome through the DevTools Protocol: screenshots at 390, 768 and
  1440 px, layout shift (CLS), contrast, keyboard order, end-to-end form submissions and log checks for personal data.
  `npm run qa:all` runs everything.

## How it was built

The site was designed in Figma first. Each frame was approved before any code was written. The code was built with
AI-assisted development using Claude Code, working from a written project brief (kept private) and a
series of scoped prompts, with the QA scripts checking each step against the Figma frames. I directed the design,
reviewed and approved each stage, and deployed the site.

The design decisions, including color roles and contrast rules, type, motion, and the quality-gate scores each design
passed, are written up in [`docs/DESIGN.md`](docs/DESIGN.md).

## About this repository

This is a **public copy** of a private working repository, published so the code can be reviewed. To keep it safe to
share:

- It contains only committed source code. Its history starts fresh, so earlier commits are not included.
- Secrets were never committed. They are set as Cloudflare Worker secrets. [`.dev.vars.example`](.dev.vars.example)
  lists their names with empty values.
- Cloudflare resource ids are replaced with placeholders, and local machine paths are replaced with `../brief/`.
- The working project brief, project prompts, Figma exports and QA screenshots live in a private folder and are
  not included. The design decisions from the brief are in [`docs/DESIGN.md`](docs/DESIGN.md).

## Run it locally

Requires Node 22.12+.

```
npm install
npm run dev                 # pages only: http://localhost:4321
```

To run the site and the Worker together (local D1 and R2 simulations, nothing remote):

```
copy .dev.vars.example .dev.vars        # then fill in long random values
npx wrangler d1 migrations apply alder-and-ash-leads --local
npm run worker:dev          # http://localhost:8787
```

The full developer notes (API behavior, every QA script, deployment steps) are in
[`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md).

## License

No license is granted. The code is shared for viewing as part of a portfolio. Images are AI-generated stand-ins, and
the fonts are under the SIL Open Font License (see `public/fonts/`).
