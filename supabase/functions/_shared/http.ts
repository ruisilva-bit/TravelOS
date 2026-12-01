// HTTP helpers shared by the handlers: one JSON response shape, the single constant 404, body limits and
// the client IP. Everything a browser on the agency domain may call is answered with the same CORS headers.

export interface HttpContext {
  readonly siteOrigin: string;
}

export const MAX_JSON_BYTES = 64 * 1024;

export const baseHeaders = (ctx: HttpContext): Record<string, string> => ({
  "access-control-allow-origin": ctx.siteOrigin,
  "access-control-allow-headers": "content-type, x-turnstile-token",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "cache-control": "no-store",
  vary: "origin",
  "x-content-type-options": "nosniff",
});

export const jsonResponse = (
  ctx: HttpContext,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...baseHeaders(ctx),
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });

/** The one answer for an unknown, revoked or purged link: same status, headers and body every time. */
export const notFoundResponse = (ctx: HttpContext): Response =>
  jsonResponse(ctx, 404, { error: "not_found" });

/** The one answer for a refused client action (expired, superseded, already accepted, unknown link). */
export const refusedResponse = (ctx: HttpContext): Response =>
  jsonResponse(ctx, 409, { error: "not_acceptable" });

export const preflightResponse = (ctx: HttpContext): Response =>
  new Response(null, { status: 204, headers: baseHeaders(ctx) });

export type BodyResult =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: "too_large" };

export const readBody = async (req: Request, maxBytes: number): Promise<BodyResult> => {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > maxBytes) return { ok: false, reason: "too_large" };
  const bytes = new Uint8Array(await req.arrayBuffer());
  return bytes.byteLength > maxBytes ? { ok: false, reason: "too_large" } : { ok: true, bytes };
};

export type JsonResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: "too_large" | "invalid_json" };

export const readJson = async (req: Request, maxBytes: number): Promise<JsonResult> => {
  const body = await readBody(req, maxBytes);
  if (!body.ok) return body;
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(body.bytes)) as unknown };
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The client IP for rate limits and the HMAC. cf-connecting-ip is set by Cloudflare. Otherwise the last
 * X-Forwarded-For hop is used, because the first hop is written by the client.
 */
export const clientIp = (req: Request): string => {
  const cloudflare = req.headers.get("cf-connecting-ip")?.trim();
  if (cloudflare) return cloudflare;
  const hops = (req.headers.get("x-forwarded-for") ?? "").split(",").map((hop) => hop.trim());
  const last = hops[hops.length - 1];
  return last ? last : "unknown";
};
