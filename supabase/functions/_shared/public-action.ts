// POST /public-action: the client's ACCEPT, REQUEST_CHANGES or TRAVELLER_DATA from the public proposal page.
// Rules are evaluated at click time with the server clock. Every refusal gets the same 409 body.
import type { ExchangeDeps } from "./deps.ts";
import type { EventKind } from "./db.ts";
import { isOpenQuote } from "./document-state.ts";
import {
  clientIp,
  isRecord,
  jsonResponse,
  MAX_ACTION_BYTES,
  readJson,
  refusedResponse,
  tooManyResponse,
  corsContext,
} from "./http.ts";
import { hashToken, isWellFormedToken } from "./token.ts";
import { isIsoDate } from "./dates.ts";

export const MAX_TRAVELLERS = 20;
export const MAX_CHANGE_REQUEST_LENGTH = 2000;
/** At most this many client events (of any kind) per link. */
export const MAX_EVENTS_PER_TOKEN = 20;

export interface Traveller {
  readonly name: string;
  readonly birthDate: string;
  readonly nationality: string;
  readonly documentType: string;
  readonly documentNumber: string;
  readonly documentExpiry: string;
}

const ACTION_KINDS: readonly string[] = ["ACCEPT", "REQUEST_CHANGES", "TRAVELLER_DATA"];

const text = (value: unknown, min: number, max: number): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length >= min && trimmed.length <= max ? trimmed : null;
};

const parseTraveller = (value: unknown): Traveller | null => {
  if (!isRecord(value)) return null;
  const name = text(value["name"], 1, 200);
  const documentType = text(value["documentType"], 1, 40);
  const documentNumber = text(value["documentNumber"], 1, 40);
  const nationality = text(value["nationality"], 2, 2)?.toUpperCase() ?? null;
  const birthDate = typeof value["birthDate"] === "string" ? value["birthDate"] : "";
  const documentExpiry = typeof value["documentExpiry"] === "string" ? value["documentExpiry"] : "";
  if (
    name === null ||
    documentType === null ||
    documentNumber === null ||
    nationality === null ||
    !/^[A-Z]{2}$/u.test(nationality) ||
    !isIsoDate(birthDate) ||
    !isIsoDate(documentExpiry)
  ) {
    return null;
  }
  return { name, birthDate, nationality, documentType, documentNumber, documentExpiry };
};

/** Returns the stored payload for an action, or null when the payload is not valid for that action. */
export const normalizePayload = (
  action: EventKind,
  payload: unknown,
): Record<string, unknown> | null => {
  switch (action) {
    case "ACCEPT":
      return {};
    case "REQUEST_CHANGES": {
      const changes = isRecord(payload)
        ? text(payload["text"], 1, MAX_CHANGE_REQUEST_LENGTH)
        : null;
      return changes === null ? null : { text: changes };
    }
    case "TRAVELLER_DATA": {
      const list = isRecord(payload) ? payload["travellers"] : undefined;
      if (!Array.isArray(list) || list.length === 0 || list.length > MAX_TRAVELLERS) return null;
      const travellers: Traveller[] = [];
      for (const item of list) {
        const traveller = parseTraveller(item);
        if (traveller === null) return null;
        travellers.push(traveller);
      }
      return { travellers };
    }
  }
};

export const isEventKind = (value: string): value is EventKind => ACTION_KINDS.includes(value);

export const handlePublicAction = async (req: Request, deps: ExchangeDeps): Promise<Response> => {
  const ctx = corsContext(req, deps, "public");
  if (req.method !== "POST") return jsonResponse(ctx, 405, { error: "method_not_allowed" });

  const parsed = await readJson(req, MAX_ACTION_BYTES);
  if (!parsed.ok) {
    return jsonResponse(ctx, parsed.reason === "too_large" ? 413 : 400, { error: parsed.reason });
  }
  const body = isRecord(parsed.value) ? parsed.value : null;
  if (body === null || typeof body["turnstileToken"] !== "string") {
    return jsonResponse(ctx, 400, { error: "bad_request" });
  }
  if (!(await deps.turnstile(body["turnstileToken"], clientIp(req)))) {
    return jsonResponse(ctx, 400, { error: "captcha_failed" });
  }
  const action = typeof body["action"] === "string" ? body["action"] : "";
  if (!isEventKind(action)) return jsonResponse(ctx, 400, { error: "unknown_action" });

  const token = typeof body["token"] === "string" ? body["token"] : "";
  if (!isWellFormedToken(token)) return refusedResponse(ctx);

  const payload = normalizePayload(action, body["payload"]);
  if (payload === null) return jsonResponse(ctx, 422, { error: "invalid_payload" });

  const now = deps.now();
  const tokenHash = await hashToken(deps.crypto, token);
  const doc = await deps.db.getDocument(tokenHash);
  if (doc === null || !isOpenQuote(doc, now)) return refusedResponse(ctx);
  const accepted = doc.acceptedAt !== null;
  if (action === "TRAVELLER_DATA" ? !accepted : accepted) return refusedResponse(ctx);
  if ((await deps.db.countEvents(tokenHash)) >= MAX_EVENTS_PER_TOKEN) return tooManyResponse(ctx);

  const stored = await deps.db.insertEvent({
    id: deps.crypto.randomUuid(),
    tokenHash,
    kind: action,
    payload,
    clickedAt: now,
  });
  if (!stored) return refusedResponse(ctx);
  return jsonResponse(ctx, 200, { ok: true, clickedAt: now.toISOString() });
};
