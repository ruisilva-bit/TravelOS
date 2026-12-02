// GET /download?token=...&file=<uuid>: one published file, always as an attachment. Only a live link gets it.
import type { ExchangeDeps } from "./deps.ts";
import { isLive } from "./document-state.ts";
import { baseHeaders, jsonResponse, notFoundResponse, corsContext } from "./http.ts";
import { hashToken, isWellFormedToken } from "./token.ts";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** ASCII-only fallback name plus the RFC 5987 UTF-8 name, so no header can be broken by the file name. */
export const attachmentDisposition = (filename: string): string => {
  const fallback = filename.replace(/[^A-Za-z0-9._-]/gu, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
};

export const handleDownload = async (req: Request, deps: ExchangeDeps): Promise<Response> => {
  const ctx = corsContext(req, deps, "public");
  if (req.method !== "GET") return jsonResponse(ctx, 405, { error: "method_not_allowed" });

  const url = new URL(req.url);
  const token = url.searchParams.get("token") ?? "";
  const fileId = url.searchParams.get("file") ?? "";
  if (!isWellFormedToken(token) || !UUID_PATTERN.test(fileId)) return notFoundResponse(ctx);

  const tokenHash = await hashToken(deps.crypto, token);
  const doc = await deps.db.getDocument(tokenHash);
  if (doc === null || !isLive(doc, deps.now())) return notFoundResponse(ctx);

  const file = await deps.db.getPublishedFile(tokenHash, fileId);
  if (file === null) return notFoundResponse(ctx);

  return new Response(file.bytes as Uint8Array<ArrayBuffer>, {
    status: 200,
    headers: {
      ...baseHeaders(ctx),
      "content-type": file.mime,
      "content-disposition": attachmentDisposition(file.filename),
    },
  });
};
