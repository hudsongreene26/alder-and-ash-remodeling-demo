// Demo email preview copy (Prompt 08; Figma 15:161 desktop, 61:515 phone; success line in 14:556 / 15:812).
// Its own file so the form module can import it without the rest of the site copy. Re-exported by data/quote.js.
// The emails themselves are composed by src/worker/lib/messages.js; only the panel's own words live here.

/** Success card line, shown only when the response carries a demo preview. */
export const demoNote = "Demo: no email was sent. The emails it would send are shown below.";

export const preview = {
  eyebrow: "DEMO PREVIEW",
  heading: "What the owner and the customer would receive",
  intro: "In demo mode these emails are shown here and never sent. In live mode the owner email goes to the business and the customer email goes to the person who filled in the form.",
  owner: "OWNER NOTIFICATION",
  customer: "CUSTOMER ACKNOWLEDGMENT",
  from: "From: ",
  to: "To: ",
  subject: "Subject: ",
};

/** Fixed sample lead for the ?demo=success preview (the Figma 15:161 sample: Jordan Lee, with a phone number). */
export const previewSample = {
  reference: "AA-1042", services: ["kitchen"], details: "New cabinets and counters, and move the sink under the window.",
  budget: "25-50k", timing: "1-3-months", name: "Jordan Lee", email: "jordan@example.com", phone: "(507) 555-0199",
  contactMethod: "email", photoCount: 1,
};
