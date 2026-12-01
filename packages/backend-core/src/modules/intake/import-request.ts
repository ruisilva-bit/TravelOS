// Imports one website request as a Lead (Pedido). The decisions live here: validation, customer matching,
// role mapping and tags. Persistence is behind IntakeStore; the database adapter runs each import in one
// transaction, so the lead, a new customer and the REQUEST_IMPORTED move commit together.

import { asOpaqueId } from "../../shared-kernel/opaque-id.js";
import type { PipelinePort } from "../pipeline/application/pipeline-port.js";
import {
  inspectAnswers,
  type AnswerIssue,
  type FormAnswerFieldType,
  type NormalizedAnswer,
} from "../forms/domain/form-answers.js";
import { matchCustomer, normalizePhone, type MatchPerson } from "./matching.js";

const NAME_PLACEHOLDER = "Sem nome";
const PERSON_NAME_MAXIMUM = 200;
const DISPLAY_NAME_MAXIMUM = 300;
const REMOTE_ID_MAXIMUM = 200;
/** Whole euros are stored as minor units (cents) in bigint, as everywhere in TravelOS. */
const MINOR_UNITS_PER_EURO = 100n;
const BUDGET_CURRENCY = "EUR";

/** One website submission as the worker reads it from the website's intake table. */
export interface IntakeSubmission {
  /** Idempotency key of the submission on the website side. */
  readonly remoteId: string;
  readonly formId: string;
  readonly version: number;
  readonly answers: Readonly<Record<string, unknown>>;
  /** ISO timestamp of the submission. */
  readonly submittedAt: string;
}

export interface IntakeFormVersion {
  readonly agencyId: string;
  readonly definition: unknown;
}

/** Everything the database needs to write one request, already decided by importSubmission. */
export interface ImportRequestRecord {
  readonly agencyId: string;
  readonly formId: string;
  readonly remoteId: string;
  readonly linkCustomerId: string | null;
  readonly duplicateCustomerIds: readonly string[];
  readonly displayName: string;
  readonly givenName: string;
  readonly familyName: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly tags: readonly ("REVIEW" | "POSSIBLE_DUPLICATE")[];
  readonly formAnswers: Readonly<Record<string, unknown>>;
  readonly destination: string | null;
  readonly originText: string | null;
  /** ISO yyyy-mm-dd. */
  readonly travelStartDate: string | null;
  readonly travelEndDate: string | null;
  readonly adultCount: number | null;
  readonly childCount: number | null;
  readonly budgetMinor: bigint | null;
  readonly budgetCurrency: string | null;
}

export interface ImportRequestResult {
  readonly leadId: string;
  readonly created: boolean;
}

/**
 * Persistence behind the import. Each method runs in the caller's transaction. importRequest is idempotent
 * by remoteId: when a lead already carries that id it returns that lead with created false and writes nothing.
 */
export interface IntakeStore {
  readFormVersion(formId: string, version: number): Promise<IntakeFormVersion | null>;
  /** People whose email or phone is close to the request, with their customers (see matching.ts). */
  findCandidates(
    agencyId: string,
    email: string | null,
    phone: string | null,
  ): Promise<readonly MatchPerson[]>;
  importRequest(record: ImportRequestRecord): Promise<ImportRequestResult>;
}

export interface IntakeDependencies {
  readonly store: IntakeStore;
  /** The pipeline engine bound to one Agency, in the same transaction as the store. */
  readonly pipelineFor: (agencyId: string) => PipelinePort;
}

export class IntakeFormVersionNotFoundError extends Error {
  readonly code = "FORM_VERSION_NOT_FOUND" as const;

  constructor() {
    super("Request form version not found");
    this.name = "IntakeFormVersionNotFoundError";
  }
}

export class IntakeDefinitionError extends Error {
  readonly code = "FORM_DEFINITION_INVALID" as const;

  constructor() {
    super("Published request form definition is malformed");
    this.name = "IntakeDefinitionError";
  }
}

export class IntakeSubmissionError extends Error {
  readonly code = "INVALID_SUBMISSION" as const;

  constructor() {
    super("Website submission is malformed");
    this.name = "IntakeSubmissionError";
  }
}

type FormRole = "DESTINATION" | "TRAVEL_DATES" | "ADULTS" | "CHILDREN" | "BUDGET" | "ORIGIN";

interface DefinitionField {
  readonly key: string;
  readonly label: string;
  readonly type: FormAnswerFieldType;
  readonly required: boolean;
  readonly options?: readonly string[];
  readonly role?: FormRole;
}

interface ParsedDefinition {
  readonly title: string;
  readonly fields: readonly DefinitionField[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads the published definition from the database. The worker has no zod, so this checks the shape it
 * needs. Published versions are written only from validated drafts (publish re-validates them).
 */
const parseDefinition = (value: unknown): ParsedDefinition => {
  if (!isRecord(value) || typeof value["title"] !== "string" || !Array.isArray(value["fields"])) {
    throw new IntakeDefinitionError();
  }
  const fields = value["fields"].map((item): DefinitionField => {
    if (
      !isRecord(item) ||
      typeof item["key"] !== "string" ||
      typeof item["label"] !== "string" ||
      typeof item["type"] !== "string" ||
      typeof item["required"] !== "boolean"
    ) {
      throw new IntakeDefinitionError();
    }
    const options = Array.isArray(item["options"])
      ? item["options"].filter((option): option is string => typeof option === "string")
      : undefined;
    return {
      key: item["key"],
      label: item["label"],
      type: item["type"] as FormAnswerFieldType,
      required: item["required"],
      ...(options === undefined ? {} : { options }),
      ...(typeof item["role"] === "string" ? { role: item["role"] as FormRole } : {}),
    };
  });
  return { title: value["title"], fields };
};

const clip = (text: string, maximum: number): string => text.slice(0, maximum);

/** Raw answers are stored as the website sent them, but never longer than this many characters. */
const RAW_ANSWER_MAXIMUM = 3_000;

/** Lead destination and origin columns hold at most this many characters. */
const LEAD_TEXT_MAXIMUM = 300;

/** Text the lead columns can keep: trimmed, non-empty, and within the column limit. */
const leadText = (value: NormalizedAnswer | undefined): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : clip(trimmed, LEAD_TEXT_MAXIMUM);
};

/**
 * PostgreSQL text and jsonb cannot hold NUL bytes, and an over-long raw answer would overflow the stored form.
 * Every string is stripped of NUL and capped by code points, so surrogate pairs are never split. Any key whose
 * value changed is returned, so the request is tagged REVIEW: it is imported, never lost.
 */
const sanitizeAnswers = (
  answers: Readonly<Record<string, unknown>>,
): { readonly answers: Record<string, unknown>; readonly changedKeys: readonly string[] } => {
  const sanitize = (value: unknown): { readonly value: unknown; readonly changed: boolean } => {
    if (typeof value === "string") {
      const stripped = value.replaceAll("\u0000", "");
      const capped = Array.from(stripped).slice(0, RAW_ANSWER_MAXIMUM).join("");
      return { value: capped, changed: capped !== value };
    }
    if (Array.isArray(value)) {
      const items = value.map(sanitize);
      return {
        value: items.map((item) => item.value),
        changed: items.some((item) => item.changed),
      };
    }
    return { value, changed: false };
  };
  const cleaned: Record<string, unknown> = {};
  const changedKeys: string[] = [];
  for (const [key, value] of Object.entries(answers)) {
    const result = sanitize(value);
    cleaned[key] = result.value;
    if (result.changed) changedKeys.push(key);
  }
  return { answers: cleaned, changedKeys };
};

const isDateRange = (
  value: NormalizedAnswer | undefined,
): value is { start: string; end: string } =>
  isRecord(value) && typeof value["start"] === "string" && typeof value["end"] === "string";

/** Validates the answers, matches the customer, maps the roles and writes the request. */
export const importSubmission = async (
  dependencies: IntakeDependencies,
  submission: IntakeSubmission,
): Promise<ImportRequestResult> => {
  const { store } = dependencies;
  if (
    typeof submission.remoteId !== "string" ||
    submission.remoteId.length < 1 ||
    submission.remoteId.length > REMOTE_ID_MAXIMUM
  ) {
    throw new IntakeSubmissionError();
  }

  const version = await store.readFormVersion(submission.formId, submission.version);
  if (version === null) throw new IntakeFormVersionNotFoundError();
  const definition = parseDefinition(version.definition);
  const sanitized = sanitizeAnswers(submission.answers);
  const answers = sanitized.answers;

  // Nothing is dropped: invalid answers keep their typed value in formAnswers and set REVIEW.
  const inspected = inspectAnswers(definition, answers);
  const issues: AnswerIssue[] = [
    ...inspected.issues,
    ...sanitized.changedKeys.map((key): AnswerIssue => ({ key, code: "invalid_text" })),
  ];
  const normalized = inspected.normalized;
  const answerOf = (key: string): NormalizedAnswer | undefined =>
    Object.hasOwn(normalized, key) ? normalized[key] : undefined;

  // Name: the full name is split into given name and surname (the last word). An absent or invalid name is
  // kept under a placeholder and flagged, because the lead needs a name to be listed.
  const rawName = answerOf("name") ?? answers["name"];
  const fullName = typeof rawName === "string" ? rawName.trim().replace(/\s+/gu, " ") : "";
  const nameMissing = fullName === "";
  const nameParts = nameMissing ? [] : fullName.split(" ");
  const familyFull = nameMissing ? NAME_PLACEHOLDER : (nameParts.at(-1) ?? NAME_PLACEHOLDER);
  const givenFull = nameParts.length > 1 ? nameParts.slice(0, -1).join(" ") : familyFull;
  if (nameMissing) issues.push({ key: "name", code: "required" });
  if (givenFull.length > PERSON_NAME_MAXIMUM || familyFull.length > PERSON_NAME_MAXIMUM) {
    issues.push({ key: "name", code: "too_long" });
  }
  const givenName = clip(givenFull, PERSON_NAME_MAXIMUM);
  const familyName = clip(familyFull, PERSON_NAME_MAXIMUM);
  const displayName = clip(nameMissing ? NAME_PLACEHOLDER : fullName, DISPLAY_NAME_MAXIMUM);

  // Contact: the email is already normalized; the phone must also reach E.164 to be kept as a contact.
  const emailAnswer = answerOf("email");
  const email = typeof emailAnswer === "string" ? emailAnswer : null;
  const phoneAnswer = answerOf("phone");
  let phone: string | null = null;
  if (typeof phoneAnswer === "string") {
    phone = normalizePhone(phoneAnswer);
    if (phone === null) issues.push({ key: "phone", code: "invalid_phone_number" });
  }

  const matching =
    email === null && phone === null
      ? { kind: "NEW" as const, duplicateOf: [] as readonly string[] }
      : matchCustomer(
          { email, phone, surname: nameMissing ? "" : familyName },
          await store.findCandidates(version.agencyId, email, phone),
        );

  // Role mapping: only valid answers reach the lead columns; the rest stays in formAnswers.
  const roleFields = definition.fields.filter((field) => field.role !== undefined);
  const roleValue = (role: FormRole): NormalizedAnswer | undefined => {
    const field = roleFields.find((candidate) => candidate.role === role);
    return field === undefined ? undefined : answerOf(field.key);
  };
  const destination = roleValue("DESTINATION");
  const originText = roleValue("ORIGIN");
  const dates = roleValue("TRAVEL_DATES");
  const adults = roleValue("ADULTS");
  const children = roleValue("CHILDREN");
  const budget = roleValue("BUDGET");

  const questions = definition.fields.flatMap((field) => {
    const value = answerOf(field.key) ?? answers[field.key];
    if (value === undefined || value === null || value === "") return [];
    return [{ key: field.key, label: field.label, type: field.type, value }];
  });

  const tags: ("REVIEW" | "POSSIBLE_DUPLICATE")[] = [];
  if (issues.length > 0) tags.push("REVIEW");
  if (matching.kind === "NEW" && matching.duplicateOf.length > 0) tags.push("POSSIBLE_DUPLICATE");

  const result = await store.importRequest({
    agencyId: version.agencyId,
    formId: submission.formId,
    remoteId: submission.remoteId,
    linkCustomerId: matching.kind === "LINK" ? matching.customerId : null,
    duplicateCustomerIds: matching.kind === "NEW" ? matching.duplicateOf : [],
    displayName,
    givenName,
    familyName,
    email,
    phone,
    tags,
    formAnswers: {
      formId: submission.formId,
      formTitle: definition.title,
      version: submission.version,
      submittedAt: submission.submittedAt,
      questions,
    },
    destination: leadText(destination),
    originText: leadText(originText),
    travelStartDate: isDateRange(dates) ? dates.start : null,
    travelEndDate: isDateRange(dates) ? dates.end : null,
    adultCount: typeof adults === "number" ? adults : null,
    childCount: typeof children === "number" ? children : null,
    budgetMinor: typeof budget === "number" ? BigInt(budget) * MINOR_UNITS_PER_EURO : null,
    budgetCurrency: typeof budget === "number" ? BUDGET_CURRENCY : null,
  });

  if (result.created) {
    // A new lead starts in the NOVO stage. REQUEST_IMPORTED moves it only if the Agency's automation names
    // a later stage; when it names the NOVO stage itself, the engine reports BACKWARD_BLOCKED and nothing moves.
    await dependencies
      .pipelineFor(version.agencyId)
      .applyEvent(asOpaqueId(result.leadId), "REQUEST_IMPORTED", "AUTOMATIC");
  }
  return result;
};
