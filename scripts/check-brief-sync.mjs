// Checks that CLAUDE.md in this repo is identical to the brief in the portfolio folder.
// Usage: npm run check:sync   (override the brief path with BRIEF_PATH)
import { readFileSync } from "node:fs";

const repoBrief = new URL("../CLAUDE.md", import.meta.url);
const briefPath =
  process.env.BRIEF_PATH ??
  "../brief/CLAUDE.md";

const norm = (s) => s.replace(/\r\n/g, "\n");
const a = norm(readFileSync(repoBrief, "utf8"));
const b = norm(readFileSync(briefPath, "utf8"));

if (a === b) {
  console.log("CLAUDE.md is in sync with the brief folder.");
} else {
  console.error(`CLAUDE.md differs from ${briefPath}. Copy the brief folder version over (it is the source of truth).`);
  process.exit(1);
}
