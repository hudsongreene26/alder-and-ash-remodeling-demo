// Privacy notice (demo). DRAFT wording for the user to review (Prompt 06, decision 6). Not legal advice.
// Points come from the prompt: what the form collects, why, how long, how to see or delete, no ads or trackers.
import { site } from "./site.js";

export const privacy = {
  title: "Privacy notice (demo)",
  sections: [
    {
      heading: "What the quote form collects",
      body: [
        "Your name and email, a phone number if you give one, what you tell us about your project, any photos you add, and how you would like us to contact you.",
      ],
    },
    {
      heading: "Why",
      body: ["Only to reply to your request."],
    },
    {
      heading: "How long we keep it",
      body: [
        "On this demo site, requests and photos are deleted automatically within 7 days.",
        "A live site keeps requests for 12 months, then deletes or exports them.",
        // Prompt 07: true to the code. The hash is cleared on every new request and by an hourly job once it is
        // 24 hours old, so the longest it can last is 25 hours.
        "Photos are stored privately and deleted with your request.",
        "To keep out spam and limit repeat requests, we keep a one-way scrambled version of your network address (not the address itself) with your request for up to 25 hours, then delete it.",
      ],
    },
    // Prompt 09b. Sources (checked 2026-11-28): Cloudflare Turnstile Privacy Addendum (cloudflare.com/turnstile-privacy-policy,
    // last updated 2025-06-18), the Turnstile docs, the Clearance page and the Cloudflare cookies reference. None says
    // which cookies or browser storage the standard widget uses (only that pre-clearance mode adds cf_clearance), so
    // the notice points to the addendum and says nothing about cookies. Re-check if the widget mode changes.
    {
      heading: "Bot check on the quote form",
      body: [
        "To keep out automated spam, the last step of the quote form loads Cloudflare Turnstile, a check that tells people from bots. It loads from challenges.cloudflare.com only when you open that step, not when you visit the page.",
        "To do its check, Cloudflare processes technical details from your browser, such as your network address, browser type and this site's address. It does not see what you type into the form. Cloudflare's Turnstile Privacy Addendum explains how it uses this information.",
        "See Cloudflare's Turnstile Privacy Addendum for how it uses browser storage. We do not send your network address to Cloudflare ourselves.",
      ],
    },
    {
      heading: "Seeing or deleting your details",
      body: ["Reply to any email from the business and ask. We will show you what we have or delete it."],
    },
    {
      heading: "No ads or trackers",
      body: ["This site has no ads, no analytics and no tracking cookies. Apart from the bot check above, it loads nothing from other companies."],
    },
  ],
  demoLine: `This is a demo site. ${site.name} is a fictional business. Draft text, not legal advice.`,
};

export default privacy;
