// Business facts for the FICTIONAL demo business. Source: CLAUDE.md "Site facts" table.
// Everything here is invented and labeled as a demo. Name, phone and email: data/business.js (shared with the Worker).
import { business } from "./business.js";

export const site = {
  name: business.name,
  wordmark: { name: "Alder & Ash", tag: "REMODELING" },
  isFictional: true,
  serviceArea: "southern Minnesota",
  serviceAreaLine: "Serving southern Minnesota (fictional)", // footer wording from Figma 21:305 / 29:224
  phone: business.phone,
  email: business.email,
  // descriptionLong: desktop Services row (21:121). descriptionShort: phone (29:97). Only one is displayed.
  services: [
    {
      key: "kitchen", number: "01", name: "Kitchen remodels", short: "Kitchens", category: "Kitchen",
      descriptionLong: "Layouts, cabinets, counters and lighting, planned with you.",
      descriptionShort: "Layouts, cabinets, counters and lighting, planned with you.",
    },
    {
      key: "bathroom", number: "02", name: "Bathroom remodels", short: "Bathrooms", category: "Bathroom",
      descriptionLong: "Tile, vanities, showers and accessibility updates done cleanly.",
      descriptionShort: "Tile, vanities, showers and accessibility updates.",
    },
    {
      key: "addition", number: "03", name: "Home additions", short: "Additions", category: "Addition",
      descriptionLong: "More room for the way you live, built to match your home.",
      descriptionShort: "More room for the way you live.",
    },
    {
      key: "basement", number: "04", name: "Basement finishing", short: "Basements", category: "Basement",
      descriptionLong: "Turn unused space into a family room, office or guest suite.",
      descriptionShort: "Family room, office or guest suite.",
    },
  ],

  // Services section (21:121 desktop, 29:97 phone). The intro paragraph is desktop only.
  servicesSection: {
    eyebrow: "WHAT WE DO",
    heading: "Four ways we improve your home",
    intro: "Every project starts with a free visit and a written quote. No pressure, no surprises.",
    rowHref: "#quote", // later: pre-select the matching service chip in quote step 1
  },

  // Projects gallery (header copy from 21:223 / 29:164; module states 15:195, 15:241, 15:299, 15:860, 15:889).
  // {shown} and {total} are filled in by the gallery script.
  projectsSection: {
    eyebrow: "RECENT PROJECTS",
    heading: "Work we are proud of",
    disclosure: "Sample images for this demo. Not real projects.",
    countNoJs: "{total} sample projects",
    count: "Showing {shown} of {total} sample projects",
    loading: "Loading projects…",
    clearFilters: "Clear filters",
    serviceGroupLabel: "Service",
    areaGroupLabel: "Location",
    allServices: "All",
    allAreas: "All areas",
    empty: {
      basement: {
        heading: "No basement projects yet",
        text: "We have not added one to the gallery yet. We do finish basements, so tell us about yours or look at our other work.",
        showAll: "Show all projects",
        ask: "Ask about a basement",
      },
      other: {
        heading: "No matching projects yet",
        text: "Nothing in the gallery matches those filters. Try another combination, or tell us about your project.",
        showAll: "Show all projects",
        ask: "Ask about your project",
      },
    },
    askHref: "#quote",
    lightbox: { close: "Close", note: "Sample image, not a real project." },
  },

  // Process band (21:151 desktop, 29:124 phone).
  processSection: {
    eyebrow: "HOW A PROJECT RUNS",
    heading: "Measure twice. Build once.",
    steps: [
      {
        number: "1", title: "Free visit",
        descriptionLong: "We walk the space, listen to what you need and take measurements.",
        descriptionShort: "We walk the space, listen and take measurements.",
      },
      {
        number: "2", title: "Written quote",
        descriptionLong: "A clear scope, price and schedule in writing before any work starts.",
        descriptionShort: "Scope, price and schedule in writing first.",
      },
      {
        number: "3", title: "Build",
        descriptionLong: "One crew, one point of contact, and a tidy site every day.",
        descriptionShort: "One crew, one contact, a tidy site every day.",
      },
      {
        number: "4", title: "Walkthrough",
        descriptionLong: "We go through the finished work with you and fix anything we missed.",
        descriptionShort: "We check the finished work with you.",
      },
    ],
  },
  primaryCta: { label: "Get a free quote", href: "#quote" },
  // Single long Home page (brief): nav only lists sections that exist on it.
  nav: [
    { label: "Services", href: "#services" },
    { label: "Process", href: "#process" },
    { label: "Projects", href: "#projects" },
    { label: "Get a quote", href: "#quote" },
  ],
  privacyLink: { label: "Privacy", href: "/privacy" }, // footer link row (Figma 21:294)
  demoFooterLine:
    "Demo site created by NorthStar Digital Solutions. Alder & Ash Remodeling is a fictional business.",
  demoBanner: "Demo mode: nothing is sent to a real business.",
  imageDisclosure: "Sample image, not a real project.",

  // Home hero copy (Figma 21:307 desktop, 29:229 phone). Demo copy that may change: edit it here, not in markup.
  hero: {
    eyebrow: "LOCALLY OWNED  ·  SOUTHERN MINNESOTA", // two spaces around the dot, as in Figma
    headline: "Kitchens, baths and additions built to last.",
    // Phone shows only `subcopy`; tablet and desktop append `subcopyMore`.
    subcopy: "Clear written quotes, tidy job sites and a crew that shows up when they say they will.",
    subcopyMore: "Tell us what you are planning and we will take it from there.",
    primaryCta: { label: "Get a free quote", href: "#quote" },
    callCta: { label: "Call (507) 555-0142", href: "tel:+15075550142" },
    stateLabels: { before: "BEFORE", after: "AFTER" },
    scrollCue: { desktop: "SCROLL TO FINISH THE KITCHEN", phone: "SCROLL TO FINISH" },
    stripHref: "#quote", // later: pre-select the matching service chip in quote step 1
  },

  // About (Figma 48:66 desktop, 49:104 phone). Demo copy; the "(sample)" credential is not a real license.
  aboutSection: {
    eyebrow: "ABOUT US",
    heading: "A small crew that does the work itself",
    body: "Alder & Ash is a small remodeling crew in southern Minnesota. We plan each job with you, do the work ourselves and clean up every day, so you know who is in your home.",
    checks: [
      "Licensed and insured (sample)",
      "Written quote after a free visit",
      "One point of contact from start to finish",
    ],
  },

  // Reviews header (48:76 / 49:114). The cards themselves are in reviews.json.
  reviewsSection: {
    eyebrow: "REVIEWS",
    heading: "What customers say",
    note: "These are sample reviews for this demo. A live site shows approved reviews from real customers.",
    tag: "SAMPLE",
  },

  // FAQ intro (48:97 / 49:135). Questions and answers are in faq.json.
  faqSection: {
    eyebrow: "QUESTIONS",
    heading: "Good to know",
    intro: { before: "Still wondering? Ask in the ", link: "quote form", href: "#quote", after: " and we reply within one business day." },
  },

  // Hours and service area band (48:138 / 49:176). Contact uses site.phone and site.email above.
  visitSection: {
    label: "Hours and service area",
    hours: {
      heading: "Hours",
      lines: ["Monday to Friday: 7:30 am to 5:00 pm", "Saturday: by appointment", "Sunday: closed (sample hours)"],
    },
    area: {
      heading: "Service area",
      text: "Mankato area, Saint Peter area and New Ulm area, plus nearby towns in southern Minnesota (sample areas for this demo).",
    },
    contact: { heading: "Contact", note: "We reply within one business day." },
  },
};

/** Section anchors (#quote, #services, ...) live on Home. On any other page, point them at "/#...". */
export const sectionHref = (href, pathname = "/") =>
  href.startsWith("#") && pathname.replace(/\/+$/, "") !== "" ? `/${href}` : href;

export default site;
