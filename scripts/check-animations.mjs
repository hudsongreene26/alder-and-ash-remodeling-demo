// Guard against silent loss of the scroll-driven animations in the BUILT CSS (Prompt 03 found the CSS
// minifier once dropped the `animation` shorthand + `animation-timeline` pair, so nothing animated and
// nothing failed). Run after `npm run build`:  npm run check:animations   (exit code 1 on failure)
// Also imported by the QA scripts, which stop if this fails.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");

// Each scroll-driven rule must keep its animation name, its timeline and a range, inside an
// @supports (animation-timeline: ...) block, and its @keyframes must exist.
export const REQUIRED = [
  { what: "hero reveal: after photo", name: "hero-after-rise", timeline: "--hero-reveal" },
  { what: "hero reveal: brass tape", name: "hero-tape-rise", timeline: "--hero-reveal" },
  { what: "Process: brass line draw", name: "brassline-draw", timeline: "view()" },
  { what: "Process: step reveal", name: "process-step-in", timeline: "view()" },
];

export function checkAnimations() {
  if (!existsSync(DIST)) return { ok: false, results: [], error: "dist/ not found: run npm run build first" };
  const files = readdirSync(join(DIST, "_astro")).filter((f) => f.endsWith(".css")).map((f) => join(DIST, "_astro", f));
  let css = files.map((f) => readFileSync(f, "utf8")).join("\n");
  // Small component styles are inlined into the page by Astro.
  const html = readFileSync(join(DIST, "index.html"), "utf8");
  css += "\n" + [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");
  const compact = css.replace(/\s+/g, "");

  // Innermost rules "selector{declarations}", with comma selectors split, so a selector can collect
  // declarations from several rules (the hero sets the name and the shared timeline in separate rules).
  const decls = new Map();
  for (const m of compact.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const sel of m[1].split(",")) {
      const key = sel.trim();
      decls.set(key, (decls.get(key) ?? "") + ";" + m[2]);
    }
  }
  const results = REQUIRED.map((r) => {
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const nameRe = new RegExp(`animation-name:${esc(r.name)}(;|$)`);
    // A selector that gets this animation name must also get the timeline and a range.
    const rule = [...decls.entries()].some(([, d]) =>
      nameRe.test(d) && d.includes(`animation-timeline:${r.timeline}`) && /animation-range:/.test(d));
    const keyframes = compact.includes(`@keyframes${r.name}{`);
    const insideSupports = /@supports\(animation-timeline:(scroll|view)\(\)\)/.test(compact);
    const ok = Boolean(rule) && keyframes && insideSupports;
    return { ...r, ok, rule: Boolean(rule), keyframes, insideSupports };
  });
  return { ok: results.every((x) => x.ok), results, files: files.length + 1 };
}

// CLI
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const res = checkAnimations();
  if (res.error) { console.error("check:animations FAILED:", res.error); process.exit(1); }
  for (const r of res.results) {
    console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.what.padEnd(28)} name=${r.name} timeline=${r.timeline} rule=${r.rule} keyframes=${r.keyframes}`);
  }
  if (!res.ok) { console.error("check:animations FAILED: a scroll-driven animation rule is missing from the built CSS."); process.exit(1); }
  console.log(`check:animations passed (${res.results.length} rules, ${res.files} CSS sources).`);
}
