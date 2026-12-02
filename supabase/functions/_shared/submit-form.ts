// POST /submit-form: a website form answer. Order: Turnstile, rate limit, definition, validation, insert.
import type { ExchangeDeps } from "./deps.ts";
import { type FormAnswerDefinition, validateAnswers } from "./form-answers.ts";
import {
  clientIp,
  isRecord,
  jsonResponse,
  MAX_SUBMIT_BYTES,
  rateKey,
  readJson,
  corsContext,
} from "./http.ts";
import {
  isOverSubmissionLimit,
  RATE_BUCKET,
  SUBMISSIONS_PER_WINDOW,
  windowStart,
} from "./rate-limit.ts";

const SLUG_PATTERN = /^[a-z0-9-]{1,80}$/u;

interface SubmissionBody {
  readonly slug: string;
  readonly answers: Record<string, unknown>;
  readonly turnstileToken: string;
}

const parseBody = (value: unknown): SubmissionBody | null => {
  if (!isRecord(value)) return null;
  const { slug, answers, turnstileToken } = value;
  if (typeof slug !== "string" || !SLUG_PATTERN.test(slug)) return null;
  if (!isRecord(answers) || typeof turnstileToken !== "string") return null;
  return { slug, answers, turnstileToken };
};

const asFormDefinition = (value: unknown): FormAnswerDefinition | null =>
  isRecord(value) && Array.isArray(value["fields"])
    ? (value as unknown as FormAnswerDefinition)
    : null;

export const handleSubmitForm = async (req: Request, deps: ExchangeDeps): Promise<Response> => {
  const ctx = corsContext(req, deps, "forms");
  if (req.method !== "POST") return jsonResponse(ctx, 405, { error: "method_not_allowed" });

  const parsed = await readJson(req, MAX_SUBMIT_BYTES);
  if (!parsed.ok) {
    return jsonResponse(ctx, parsed.reason === "too_large" ? 413 : 400, { error: parsed.reason });
  }
  const body = parseBody(parsed.value);
  if (body === null) return jsonResponse(ctx, 400, { error: "bad_request" });

  const ip = clientIp(req);
  if (!(await deps.turnstile(body.turnstileToken, ip))) {
    return jsonResponse(ctx, 400, { error: "captcha_failed" });
  }

  const now = deps.now();
  const ipHash = await deps.crypto.hmacSha256Hex(deps.ipHashKey, rateKey(ip));
  const recent = await deps.db.countRateEvents(ipHash, RATE_BUCKET, windowStart(now));
  if (isOverSubmissionLimit(recent)) {
    return jsonResponse(
      ctx,
      429,
      { error: "rate_limited", limit: SUBMISSIONS_PER_WINDOW },
      {
        "retry-after": "3600",
      },
    );
  }

  const stored = await deps.db.getFormDefinition(body.slug);
  if (stored === null) return jsonResponse(ctx, 404, { error: "form_not_found" });
  const definition = asFormDefinition(stored.definition);
  if (definition === null) throw new Error("form_definition_invalid");

  const result = validateAnswers(definition, body.answers);
  if (!result.ok)
    return jsonResponse(ctx, 422, { error: "invalid_answers", issues: result.issues });

  await deps.db.insertSubmission({
    id: deps.crypto.randomUuid(),
    slug: stored.slug,
    version: stored.version,
    answers: result.normalized,
    ipHash,
    createdAt: now,
  });
  await deps.db.recordRateEvent(ipHash, RATE_BUCKET, now);
  return jsonResponse(ctx, 201, { ok: true });
};
