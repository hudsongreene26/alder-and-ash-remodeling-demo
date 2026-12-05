// @ts-check
import { defineConfig } from "astro/config";

// Static output only. The Worker in src/worker/ is bundled by Wrangler, not by Astro.
export default defineConfig({
  output: "static",
  trailingSlash: "ignore",
  build: { format: "directory" },
  devToolbar: { enabled: false },
});
