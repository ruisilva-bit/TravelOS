// GET /form-definition?slug=...: the latest published definition of a website form. The content is public
// (the website shows it), so it may be cached for a minute. Unknown slugs get the constant 404.
import type { ExchangeDeps } from "./deps.ts";
import { jsonResponse, notFoundResponse, corsContext } from "./http.ts";

const SLUG_PATTERN = /^[a-z0-9-]{1,80}$/u;

export const handleFormDefinition = async (req: Request, deps: ExchangeDeps): Promise<Response> => {
  const ctx = corsContext(req, deps, "forms");
  if (req.method !== "GET") return jsonResponse(ctx, 405, { error: "method_not_allowed" });

  const slug = new URL(req.url).searchParams.get("slug") ?? "";
  if (!SLUG_PATTERN.test(slug)) return notFoundResponse(ctx);

  const stored = await deps.db.getFormDefinition(slug);
  if (stored === null) return notFoundResponse(ctx);
  return jsonResponse(
    ctx,
    200,
    { slug: stored.slug, version: stored.version, definition: stored.definition },
    { "cache-control": "public, max-age=60" },
  );
};
