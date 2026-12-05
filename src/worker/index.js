// Worker entry. Wrangler runs this first for /api/* only (assets.run_worker_first in wrangler.jsonc);
// every other request is served straight from the static assets (dist/) with public/_headers applied.
// scheduled(): hourly Cron Trigger (wrangler.jsonc triggers.crons) deletes expired quote leads and their photos,
// clears IP hashes older than 24 hours, and retries failed live notifications (Prompt 08).
import { handleQuote } from "./routes/quote.js";
import { handleProjects } from "./routes/projects.js";
import { handlePhoto } from "./routes/photo.js";
import { methodNotAllowed, notFound, withNoIndex } from "./lib/respond.js";
import { cleanupExpired } from "./lib/store.js";
import { retryFailedNotifications } from "./lib/notify.js";
import { logEvent } from "./lib/log.js";
// cleanupExpired(env, now) is exported from lib/store.js and retryFailedNotifications(env, now) from lib/notify.js. It is not re-exported here: named exports of the
// main module are treated as Worker entrypoints. Tests call it through the scheduled handler with a future time.

const routes = {
  "/api/quote": { POST: handleQuote },
  "/api/projects": { GET: handleProjects },
};

export default {
  /** @param {Request} request @param {object} env @param {ExecutionContext} ctx */
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/api" || path.startsWith("/api/")) {
      // Private photo links: /api/photo/<token> (GET and HEAD only).
      if (path === "/api/photo" || path.startsWith("/api/photo/")) {
        if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed(["GET", "HEAD"]);
        return handlePhoto(request, env, path.slice("/api/photo/".length));   // "" (no token) -> the same 404
      }
      const route = routes[path];
      if (!route) return notFound();
      const handler = route[request.method];
      if (!handler) return methodNotAllowed(Object.keys(route));
      return handler(request, env, ctx);
    }

    // Safety net: if the Worker is ever invoked for a non-API path, hand it to static assets.
    return withNoIndex(await env.ASSETS.fetch(request));
  },

  /** @param {ScheduledController} controller @param {object} env @param {ExecutionContext} ctx */
  async scheduled(controller, env, ctx) {
    const now = controller.scheduledTime ?? Date.now();
    ctx.waitUntil(cleanupExpired(env, now).then(
      (r) => logEvent("cleanup", { status: 200, ...r }),
      () => logEvent("cleanup", { status: 500, code: "cleanup_failed" }),
    ));
    ctx.waitUntil(retryFailedNotifications(env, now).then(
      (r) => logEvent("notify_retry", { status: 200, ...r }),
      () => logEvent("notify_retry", { status: 500, code: "retry_failed" }, { warn: true }),
    ));
  },
};
