// Pure answer validation for configurable request forms. This file imports nothing, so the same code
// can run in the admin API, in the public widget bundle and in a Deno Edge Function (Task 8 copies it).
// Keep it free of Zod and of any Node or Deno-specific API.

export type FormAnswerFieldType =
  | "text"
  | "longtext"
  | "number"
  | "date"
  | "daterange"
  | "select"
  | "multiselect"
  | "boolean"
  | "country";

/** The subset of a form field that answer validation needs. Structurally compatible with FormFieldV1. */
export interface FormAnswerField {
  readonly key: string;
  readonly type: FormAnswerFieldType;
  readonly required: boolean;
  readonly options?: readonly string[] | undefined;
  readonly role?: string | undefined;
}

export interface FormAnswerDefinition {
  readonly fields: readonly FormAnswerField[];
}

export interface DateRangeAnswer {
  readonly start: string;
  readonly end: string;
}

export type NormalizedAnswer = string | number | boolean | readonly string[] | DateRangeAnswer;

export interface AnswerIssue {
  readonly key: string;
  readonly code: string;
}

export type ValidateAnswersResult =
  | { readonly ok: true; readonly normalized: Record<string, NormalizedAnswer> }
  | { readonly ok: false; readonly issues: AnswerIssue[] };

const TEXT_MAX_LENGTH = 300;
const LONGTEXT_MAX_LENGTH = 3000;
const EMAIL_MAX_LENGTH = 254;
/** Head count ceiling for ADULTS and CHILDREN. A BUDGET answer has no such ceiling. */
const COUNT_MAXIMUM = 1_000_000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const PHONE_PATTERN = /^\+?[0-9][0-9 ()\-./]{5,24}$/u;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const COUNTRY_PATTERN = /^[A-Z]{2}$/u;
const DIGITS_PATTERN = /^\d{1,16}$/u;

const isValidIsoDate = (value: string): boolean => {
  if (!DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
};

const isMissing = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && value.trim().length === 0) ||
  (Array.isArray(value) && value.length === 0);

/**
 * A non-negative whole number, given as a number or as digits. ADULTS and CHILDREN stop at COUNT_MAXIMUM;
 * a BUDGET (whole euros) accepts any non-negative safe integer.
 */
const parseCount = (value: unknown, maximum: number): number | null => {
  let count: number | null = null;
  if (typeof value === "number") {
    count = Number.isSafeInteger(value) ? value : null;
  } else if (typeof value === "string" && DIGITS_PATTERN.test(value.trim())) {
    count = Number(value.trim());
  }
  return count !== null && Number.isSafeInteger(count) && count >= 0 && count <= maximum
    ? count
    : null;
};

const parseText = (value: unknown, maxLength: number): string | "TOO_LONG" | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > maxLength ? "TOO_LONG" : trimmed;
};

const parseDateRange = (value: unknown): DateRangeAnswer | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { start, end } = value as { start?: unknown; end?: unknown };
  if (typeof start !== "string" || typeof end !== "string") return null;
  if (!isValidIsoDate(start) || !isValidIsoDate(end) || start > end) return null;
  return { start, end };
};

interface Outcome {
  readonly normalized?: NormalizedAnswer;
  readonly code?: string;
}

const validateField = (field: FormAnswerField, value: unknown): Outcome => {
  switch (field.key) {
    case "email": {
      const text = parseText(value, EMAIL_MAX_LENGTH);
      if (text === null || text === "TOO_LONG") return { code: "invalid_email" };
      const email = text.toLowerCase();
      return EMAIL_PATTERN.test(email) ? { normalized: email } : { code: "invalid_email" };
    }
    case "phone": {
      const text = parseText(value, 40);
      if (text === null || text === "TOO_LONG") return { code: "invalid_phone" };
      return PHONE_PATTERN.test(text) ? { normalized: text } : { code: "invalid_phone" };
    }
    default:
      break;
  }

  switch (field.type) {
    case "text":
    case "longtext": {
      const max = field.type === "text" ? TEXT_MAX_LENGTH : LONGTEXT_MAX_LENGTH;
      const text = parseText(value, max);
      if (text === null) return { code: "invalid_type" };
      return text === "TOO_LONG" ? { code: "too_long" } : { normalized: text };
    }
    case "number": {
      const maximum = field.role === "BUDGET" ? Number.MAX_SAFE_INTEGER : COUNT_MAXIMUM;
      const count = parseCount(value, maximum);
      return count === null ? { code: "invalid_number" } : { normalized: count };
    }
    case "date": {
      const text = parseText(value, 10);
      if (text === null || text === "TOO_LONG" || !isValidIsoDate(text)) {
        return { code: "invalid_date" };
      }
      return { normalized: text };
    }
    case "daterange": {
      const range = parseDateRange(value);
      return range === null ? { code: "invalid_daterange" } : { normalized: range };
    }
    case "select": {
      const text = parseText(value, TEXT_MAX_LENGTH);
      if (text === null || text === "TOO_LONG" || !(field.options ?? []).includes(text)) {
        return { code: "invalid_option" };
      }
      return { normalized: text };
    }
    case "multiselect": {
      if (!Array.isArray(value)) return { code: "invalid_option" };
      const chosen: string[] = [];
      for (const item of value) {
        const text = parseText(item, TEXT_MAX_LENGTH);
        if (text === null || text === "TOO_LONG" || !(field.options ?? []).includes(text)) {
          return { code: "invalid_option" };
        }
        if (!chosen.includes(text)) chosen.push(text);
      }
      return { normalized: chosen };
    }
    case "boolean": {
      if (typeof value !== "boolean") return { code: "invalid_boolean" };
      return value || !field.required
        ? { normalized: value }
        : { code: field.key === "consent" ? "consent_required" : "required" };
    }
    case "country": {
      const text = parseText(value, 2);
      if (text === null || text === "TOO_LONG") return { code: "invalid_country" };
      const code = text.toUpperCase();
      return COUNTRY_PATTERN.test(code) ? { normalized: code } : { code: "invalid_country" };
    }
    default:
      return { code: "invalid_type" };
  }
};

/**
 * Normalizes every answer that is valid and lists every issue, so a caller can keep the valid part of a
 * submission that is not fully valid. Unknown answer keys are dropped. Fixed keys email and phone follow
 * the email-or-phone rule: at least one of them must be present.
 */
export const inspectAnswers = (
  definition: FormAnswerDefinition,
  answers: Record<string, unknown>,
): { readonly normalized: Record<string, NormalizedAnswer>; readonly issues: AnswerIssue[] } => {
  const issues: AnswerIssue[] = [];
  const normalized: Record<string, NormalizedAnswer> = {};

  for (const field of definition.fields) {
    const value = answers[field.key];
    if (isMissing(value)) {
      if (field.required) issues.push({ key: field.key, code: "required" });
      continue;
    }
    const outcome = validateField(field, value);
    if (outcome.code !== undefined) {
      issues.push({ key: field.key, code: outcome.code });
    } else if (outcome.normalized !== undefined) {
      normalized[field.key] = outcome.normalized;
    }
  }

  const hasContactFields =
    definition.fields.some((field) => field.key === "email") &&
    definition.fields.some((field) => field.key === "phone");
  // Only an absent pair is a contact error; a malformed email or phone is reported on its own key.
  if (hasContactFields && isMissing(answers["email"]) && isMissing(answers["phone"])) {
    issues.push({ key: "email", code: "contact_required" });
  }

  return { normalized, issues };
};

/** All-or-nothing form of inspectAnswers: a result is ok only when there are no issues. */
export const validateAnswers = (
  definition: FormAnswerDefinition,
  answers: Record<string, unknown>,
): ValidateAnswersResult => {
  const { normalized, issues } = inspectAnswers(definition, answers);
  return issues.length === 0 ? { ok: true, normalized } : { ok: false, issues };
};
