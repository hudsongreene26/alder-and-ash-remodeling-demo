# Design notes: Alder & Ash Remodeling

How the site was designed, and the rules the build follows. Alder & Ash is a fictional business. Everything here was
designed and approved in Figma before any code was written.

## Concept

**The tidy, skilled local crew that treats your home like their own.**

- **Audience:** homeowners in southern Minnesota planning a kitchen, bathroom, addition or basement.
- **Feel:** warm, sturdy, local. *Not* corporate, flashy or cold.
- **Primary action:** get a free quote. **Secondary:** call.
- **Tone:** plain and warm, with no hype.

## Direction "Warm Craft"

### Color

| Role | Hex | Use |
|---|---|---|
| Page (cream) | `#F6F0E6` | background |
| Ink | `#2B2118` | body text |
| Walnut (primary) | `#5A3A22` | buttons, process band |
| Brass (accent) | `#B8893A` | lines, fills, large accents |
| Dark brass | `#7A5217` | small accent text on cream |
| Sand | `#E4D8C3` | neutral surfaces |
| Muted | `#6B5B4B` | secondary text |

Every text pair was computed against WCAG before use: ink on cream 13.9:1, walnut/cream 9.0:1, muted on cream
5.8:1, dark brass on cream 6.1:1, ink on brass 5.0:1.

**Rule:** brass `#B8893A` is never small text on cream (2.8:1). Small accent text uses dark brass, and text on photos
is cream, never brass. The hero's small label was changed from brass to cream after a contrast check.

### Type

- **Fraunces SemiBold** for display, **DM Sans** for body and labels. Both are self-hosted.
- **Scale:** 14, 16, 18, 22, 28, 40, 56, 72. Body text is never below 16 px, and display sizes from 40 px get −2%
  tracking.

### Shape and layout

- **Radius:** 14 px on cards and images, 10 px on buttons, inputs and chips, and fully rounded pills for the nav and
  hero labels.
- **Shadows:** none, except a soft lift when a project card is hovered.
- **Layout:** a full-bleed photo hero with a floating pill nav and a service strip, numbered service rows, a
  full-bleed walnut process band, overlapping project cards, and a sticky call bar on phones.

### The memorable thing: the brass tape-measure line

One brass line ties the page together. It's the moving edge of the hero reveal, the divider between sections, and
the progress bar of the quote form.

## Motion signature: the before-and-after hero

The hero is a full-screen photo that pins in place while you scroll through a track about 2.2 screens tall (1.8 on
phones). As you scroll:

- The "after" kitchen is uncovered from the bottom (`clip-path`), with the brass tape line as its leading edge.
- A small label flips from BEFORE to AFTER halfway through.
- A "Scroll to finish the kitchen" cue fades after the first scroll.

**Rules**

- **Built with CSS scroll-driven animations** (`animation-timeline`) inside `@supports`. No animation library and no
  scroll-hijacking script.
- **Only opacity, transform and clip-path animate**, and the track height is fixed in CSS, so layout shift is 0.
- **The headline, buttons and service strip never move or hide** during the reveal.
- **Fallback:** without support, with JavaScript off, or with `prefers-reduced-motion`, there's no pinning. The hero
  is a normal screen-height block showing the finished kitchen, and the page is complete in that state.

Supporting motion: the brass line draws in, process steps reveal on scroll, and project cards lift on hover.

## Modules

- **Quote request in 3 steps,** with the brass line as the progress bar:
  1. Service (at least one).
  2. Details: budget and timing chips, and optional photos.
  3. Contact details and consent.

  Every state was designed before it was built: validation errors, submitting (fields locked and announced to screen
  readers), server error (answers kept), rate-limited, and success with a reference number and summary.
- **Project gallery:** filter chips by service and area, and a live result count ("Showing 2 of 6 sample projects").
  There's a loading skeleton and a designed empty state: there's deliberately no basement project, so the Basement
  filter shows "No basement projects yet" with useful next steps.
- **Demo email preview:** after a submit, the page shows what the owner and the customer *would* receive, instead of
  sending anything.

## Honesty rules (it's a demo)

- **The business is fictional.** Every page's footer says so, and forms carry a "Demo mode: nothing is sent to a real
  business" banner.
- **Contact details:** a 555 phone number and a `.example` email.
- **Reviews** are labeled samples, and a build check fails if any review isn't marked as a sample.
- **Images** are AI-generated stand-ins (Figma AI), always labeled "sample" and never captioned as real work. None
  show people, and none contain text.
- **Every page is `noindex`,** and demo data is deleted automatically.

## Accessibility and performance

- **Accessibility:** mobile-first semantic HTML, visible focus, labeled fields, real alt text (decorative hero photos
  use empty alt), keyboard operation throughout, and contrast computed for every pair.
- **Performance:** self-hosted fonts, responsive AVIF/WebP images, no trackers, and no third-party requests except
  Turnstile on the last step of the quote form.

## Process and quality gates

Each design was scored on a 10-item checklist (0–2 per item, and any zero fails) before moving on:

- **Gate 1, direction card:** 9/10.
- **Gate 2, Figma frames:** 18/20. Imagery and motion each scored 1 because the before and after photos are different
  camera angles and the motion was still unproven until built.
- **Gate 3:** checks the built page against the frames, plus JS-off and reduced-motion captures and measured contrast
  and layout shift.

## Known limits

- The before and after photos are different camera angles, so the reveal reads as a soft transition rather than a
  pixel-matched wipe.
- The hero images are slightly upscaled on 1440 px screens.
- Matched, higher-resolution photography would fix both.
