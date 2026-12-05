// Site mode for the Worker: "live" only when the SITE_MODE var says so (wrangler.jsonc vars: "demo").
// Anything else, including a missing var, is demo: nothing is ever sent by accident.
export const modeOf = (env) => (env?.SITE_MODE === "live" ? "live" : "demo");
