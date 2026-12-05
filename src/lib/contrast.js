// WCAG 2.x relative luminance and contrast ratio. Used by /scaffold-check and scripts/contrast-report.mjs.

const hexToRgb = (hex) => {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
};

const channel = (c) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

export const luminance = (hex) => {
  const [r, g, b] = hexToRgb(hex).map(channel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export const contrast = (a, b) => {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
};

/** Mix like CSS color-mix(in srgb, a p%, b). */
export const mix = (a, b, p) => {
  const [ra, ga, ba] = hexToRgb(a);
  const [rb, gb, bb] = hexToRgb(b);
  const m = (x, y) => Math.round(x * p + y * (1 - p)).toString(16).padStart(2, "0");
  return `#${m(ra, rb)}${m(ga, gb)}${m(ba, bb)}`.toUpperCase();
};

export const C = {
  page: "#F6F0E6", sand: "#E4D8C3", walnut: "#5A3A22", white: "#FFFFFF", brass: "#B8893A", ink: "#2B2118",
  errorTint: "#FBEAE7", successTint: "#E6F1EA", muted: "#6B5B4B", onWalnut: "#F6F0E6", brassSmall: "#7A5217",
  error: "#B3352B", success: "#2F6B4F", borderDefault: "#D8CBB3", borderField: "#8F7E66", borderStrong: "#5A3A22",
  warning: "#B7791F",
};

export const hoverBrass = mix(C.brass, C.ink, 0.94); // keep in sync with --hover-brass in global.css

/** Colour pairs the Figma components actually use, plus derived hover/focus pairs. kind: text | large | ui | decorative */
export const pairs = [
  { fg: "ink", bg: "page", where: "Body text, headings, nav links on cream", kind: "text" },
  { fg: "ink", bg: "white", where: "Chip label, field value, upload text, form card", kind: "text" },
  { fg: "ink", bg: "sand", where: "Info alert / demo banner text, chip hover", kind: "text" },
  { fg: "ink", bg: "errorTint", where: "Error alert text", kind: "text" },
  { fg: "ink", bg: "successTint", where: "Success alert text", kind: "text" },
  { fg: "ink", bg: "brass", where: "Brass button label, call bar 'Free quote'", kind: "text" },
  { fg: "ink", bg: "hoverBrass", where: "Brass button hover (derived)", kind: "text" },
  { fg: "muted", bg: "page", where: "Intro copy, gallery location, hints on cream", kind: "text" },
  { fg: "muted", bg: "white", where: "Field example text and hint, upload hint", kind: "text" },
  { fg: "muted", bg: "sand", where: "(guard) muted on sand", kind: "text" },
  { fg: "onWalnut", bg: "walnut", where: "Primary button, selected chip, process band", kind: "text" },
  { fg: "onWalnut", bg: "ink", where: "Footer text, primary button hover", kind: "text" },
  { fg: "brassSmall", bg: "page", where: "Eyebrows, wordmark tag, gallery service tag, 'View project'", kind: "text" },
  { fg: "brassSmall", bg: "white", where: "Upload 'Remove', eyebrows in form card", kind: "text" },
  { fg: "error", bg: "white", where: "Field/textarea/checkbox error message", kind: "text" },
  { fg: "error", bg: "page", where: "Error text on cream", kind: "text" },
  { fg: "white", bg: "error", where: "Error alert icon '!'", kind: "text" },
  { fg: "white", bg: "ink", where: "Info alert icon 'i'", kind: "text" },
  { fg: "white", bg: "success", where: "Success alert icon", kind: "text" },
  { fg: "brass", bg: "page", where: "Brass tape line on cream (never text)", kind: "decorative" },
  { fg: "brass", bg: "walnut", where: "Brass tape line on walnut process band", kind: "decorative" },
  { fg: "brass", bg: "white", where: "Progress fill inside form card", kind: "ui" },
  { fg: "borderField", bg: "white", where: "Field / textarea default border", kind: "ui" },
  { fg: "borderField", bg: "page", where: "Field / textarea border on cream", kind: "ui" },
  { fg: "borderDefault", bg: "white", where: "Hairlines, card and divider borders (not a control outline)", kind: "decorative" },
  { fg: "borderStrong", bg: "white", where: "Chip, checkbox, upload, secondary button border", kind: "ui" },
  { fg: "walnut", bg: "page", where: "Focus ring on cream", kind: "ui" },
  { fg: "walnut", bg: "white", where: "Focus ring on white, field focus border", kind: "ui" },
  { fg: "error", bg: "white", where: "Error border", kind: "ui" },
];

export const evaluate = (p) => {
  const fg = p.fg === "hoverBrass" ? hoverBrass : C[p.fg];
  const bg = p.bg === "hoverBrass" ? hoverBrass : C[p.bg];
  const ratio = contrast(fg, bg);
  const need = p.kind === "text" ? 4.5 : p.kind === "large" || p.kind === "ui" ? 3 : 0;
  return { ...p, fgHex: fg, bgHex: bg, ratio, need, pass: ratio >= need };
};
