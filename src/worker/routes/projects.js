// GET /api/projects: gallery data (stub, returns 501).
// The gallery may stay fully static (src/data/projects.json); this route exists for filtering server-side if needed.
import { notImplemented } from "../lib/respond.js";

/** @param {Request} request @param {object} env @param {ExecutionContext} ctx */
export async function handleProjects(request, env, ctx) {
  void request; void env; void ctx;
  return notImplemented("GET /api/projects");
}
