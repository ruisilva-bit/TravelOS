// HTTP helpers shared by the handlers: one JSON response shape, the constant answers, streamed and capped
// body reads, the client IP and its rate-limit key. Every answer carries the CORS headers of the agency domain.

/** What CORS needs for one request: the origin to echo back, or null when the caller is not allowed. */
export interface HttpContext {
  readonly allowOrigin: string | null;
}

export type CorsScope = "public" | "forms";

/**
 * The website form endpoints (scope "forms") answer the agency's own site and the public pages; every other
 * endpoint answers only the public pages. The request Origin is echoed back only when it is on the list;
 * otherwise no Access-Control-Allow-Origin header is sent and the browser refuses the answer.
 */
export const corsContext = (
  req: Request,
  deps: { readonly siteOrigin: string; readonly allowedOrigins: readonly string[] },
  scope: CorsScope,
): HttpContext => {
  const origin = req.headers.get("origin");
  const allowed = scope === "forms" ? [...deps.allowedOrigins, deps.siteOrigin] : [deps.siteOrigin];
  return { allowOrigin: origin !== null && allowed.includes(origin) ? origin : null };
};

/** Parses the ALLOWED_ORIGINS secret: comma-separated exact origins, no wildcard, no path. */
export const parseAllowedOrigins = (value: string): string[] =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "" && item !== "*")
    .map((item) => {
      const url = new URL(item);
      if (url.origin !== item.replace(/\/+$/u, ""))
        throw new Error("ALLOWED_ORIGINS must hold bare origins");
      return url.origin;
    });

export const MAX_SUBMIT_BYTES = 64 * 1024;
export const MAX_ACTION_BYTES = 256 * 1024;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export const baseHeaders = (ctx: HttpContext): Record<string, string> => ({
  ...(ctx.allowOrigin === null ? {} : { "access-control-allow-origin": ctx.allowOrigin }),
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

/** The one answer for an unknown, revoked, expired-for-download or purged link: same status, headers, body. */
export const notFoundResponse = (ctx: HttpContext): Response =>
  jsonResponse(ctx, 404, { error: "not_found" });

/** The one answer for a refused client action (superseded, already accepted, unknown link, closed). */
export const refusedResponse = (ctx: HttpContext): Response =>
  jsonResponse(ctx, 409, { error: "not_acceptable" });

/** The one answer when a per-token cap (events or uploads) is reached. */
export const tooManyResponse = (ctx: HttpContext): Response =>
  jsonResponse(ctx, 429, { error: "too_many_requests" });

/** The one answer for any unexpected failure. Nothing about the request or the cause is sent back. */
export const internalErrorResponse = (ctx: HttpContext): Response =>
  jsonResponse(ctx, 500, { error: "internal" });

export const preflightResponse = (ctx: HttpContext): Response =>
  new Response(null, {
    status: 204,
    headers: { ...baseHeaders(ctx), "access-control-max-age": "600" },
  });

export type BodyResult =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: "too_large" | "length_required" };

/**
 * Reads the body without buffering more than maxBytes. A declared Content-Length above the cap is refused
 * before any byte is read. Chunked bodies are counted while streaming and the read stops at the first byte
 * past the cap. With requireLength, a missing or malformed Content-Length is refused (411).
 */
export const readCappedBody = async (
  req: Request,
  maxBytes: number,
  options: { readonly requireLength?: boolean } = {},
): Promise<BodyResult> => {
  const header = req.headers.get("content-length");
  if (header === null || !/^\d+$/u.test(header.trim())) {
    if (options.requireLength === true) return { ok: false, reason: "length_required" };
  } else if (Number(header) > maxBytes) {
    return { ok: false, reason: "too_large" };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  if (req.body !== null) {
    const reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
};

/** Removes NUL characters: PostgreSQL jsonb and text cannot store them. Applied to every incoming string. */
export const stripNul = (value: unknown): unknown => {
  if (typeof value === "string") return value.split(String.fromCharCode(0)).join("");
  if (Array.isArray(value)) return value.map(stripNul);
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value))
      out[key.split(String.fromCharCode(0)).join("")] = stripNul(item);
    return out;
  }
  return value;
};

export type JsonResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: "too_large" | "invalid_json" };

export const readJson = async (req: Request, maxBytes: number): Promise<JsonResult> => {
  const body = await readCappedBody(req, maxBytes);
  if (!body.ok) return { ok: false, reason: "too_large" };
  try {
    return {
      ok: true,
      value: stripNul(JSON.parse(new TextDecoder().decode(body.bytes)) as unknown),
    };
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The client IP. cf-connecting-ip is set by Cloudflare. Otherwise the last X-Forwarded-For hop is used,
 * because the first hop is written by the client. Verify this at deploy time (supabase/README.md).
 */
export const clientIp = (req: Request): string => {
  const cloudflare = req.headers.get("cf-connecting-ip")?.trim();
  if (cloudflare) return cloudflare;
  const hops = (req.headers.get("x-forwarded-for") ?? "").split(",").map((hop) => hop.trim());
  const last = hops[hops.length - 1];
  return last ? last : "unknown";
};

const expandIpv6 = (ip: string): string[] | null => {
  const address = (ip.split("%")[0] ?? ip).toLowerCase();
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (halves.length === 1 && head.length !== 8) return null;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 && missing < 1) return null;
  const groups = [
    ...head,
    ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => "0"),
    ...tail,
  ];
  if (groups.length !== 8 || !groups.every((group) => /^[0-9a-f]{1,4}$/u.test(group))) return null;
  return groups.map((group) => group.padStart(4, "0"));
};

/**
 * The key that rate limits and ip_hash are computed from. IPv4 is used as is. IPv6 uses the /64 prefix,
 * because one customer usually owns the whole /64 and could otherwise rotate addresses to bypass the cap.
 */
export const rateKey = (ip: string): string => {
  if (!ip.includes(":")) return ip;
  const groups = expandIpv6(ip);
  return groups === null ? ip : `ipv6:${groups.slice(0, 4).join(":")}::/64`;
};
