// Option labels for quote answers (service, budget, timing, contact method). The one place keys become words:
// used by the browser success summary (src/scripts/quote-form.js) and the Worker's email templates
// (src/worker/lib/messages.js). Options themselves live in src/config/quote.config.json.
import cfg from "../config/quote.config.json";

const find = (list, key) => list.find((x) => x.key === key);

/** ["kitchen", "bathroom"] -> ["Kitchen", "Bathroom"] (unknown keys dropped). */
export const serviceLabels = (keys) => (Array.isArray(keys) ? keys : []).map((k) => find(cfg.services, k)?.label).filter(Boolean);
/** "25-50k" -> "$25k to $50k"; "" when none was chosen. */
export const budgetLabel = (key) => find(cfg.budgets, key)?.label ?? "";
/** "1-3-months" -> "In 1 to 3 months". */
export const timingLabel = (key) => find(cfg.timings, key)?.label ?? "";
/** "1-3-months" -> "start in 1 to 3 months" (success summary wording). */
export const timingSummary = (key) => find(cfg.timings, key)?.summary ?? "";
/** "phone" -> "Phone call". */
export const contactLabel = (key) => find(cfg.contactMethods, key)?.label ?? "";
