// GET /page-data?token=...: what the public proposal page needs. Unknown, revoked and purged links get the
// same constant 404. Expired and superseded links still answer 200 with state flags, so the page can say why.
import type { ExchangeDeps } from "./deps.ts";
import { jsonResponse, notFoundResponse, corsContext } from "./http.ts";
import { hashToken, isWellFormedToken } from "./token.ts";

export const handlePageData = async (req: Request, deps: ExchangeDeps): Promise<Response> => {
  const ctx = corsContext(req, deps, "public");
  if (req.method !== "GET") return jsonResponse(ctx, 405, { error: "method_not_allowed" });

  const token = new URL(req.url).searchParams.get("token") ?? "";
  if (!isWellFormedToken(token)) return notFoundResponse(ctx);

  const doc = await deps.db.getDocument(await hashToken(deps.crypto, token));
  if (doc === null || doc.revokedAt !== null) return notFoundResponse(ctx);

  const now = deps.now();
  const expired = now.getTime() >= doc.expiresAt.getTime();
  const latest = doc.latest;
  return jsonResponse(ctx, 200, {
    kind: doc.kind,
    payload: latest && !expired ? doc.payload : null,
    state: {
      latest,
      expired,
      accepted: doc.acceptedAt !== null,
      expiresAt: doc.expiresAt.toISOString(),
    },
  });
};
