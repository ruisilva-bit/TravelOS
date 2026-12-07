// Gateway sync (Task 9): the CT200 side of the Supabase exchange. One run, in this order:
//   1. pull website submissions: import locally, and only after that local commit delete the remote row;
//   2. pull public events (ACCEPT, REQUEST_CHANGES): apply with the click time, then delete the remote row;
//   3. push what changed locally (quote pages, form definitions) from the push queue, with retries;
//   4. once an hour, purge what nobody collected.
// Import and event handling are idempotent by the remote id, so a run that crashes between the local commit
// and the remote delete handles the same row again without duplicating it.
//
// TRAVELLER_DATA events update the Lead's travellers; uploads are encrypted onto the local disk and then deleted
// remotely. Without the document key (gateway enabled, key missing) the upload pull pauses with a status error and
// nothing is dropped. Trip documentation is pushed with its decrypted files.
// Logs and the recorded state carry counts and error kinds only, never submissions, comments or names.

import type { StaffPermissionId } from "../../../staff-access/permission-registry.js";
import {
  authorizeOperation,
  type StaffAuthorizationDependencies,
} from "../../trip-operations/application/staff-trip-operations.js";
import {
  DocumentStoreUnavailableError,
  DOCUMENT_MAX_BYTES,
} from "../../documents/domain/document-file.js";
import {
  IntakeFormVersionNotFoundError,
  IntakeSubmissionError,
  type ImportRequestResult,
  type IntakeSubmission,
} from "../../intake/import-request.js";

/** Pulled per run. Small on purpose: one run must stay well under the 60 s tick. */
export const GATEWAY_PULL_BATCH_SIZE = 50;
/** Push jobs handled per run. */
export const GATEWAY_PUSH_BATCH_SIZE = 20;
/** A push that failed this many times is dead-lettered (about two days with the backoff cap of one hour). */
export const GATEWAY_PUSH_MAX_ATTEMPTS = 48;
/** A pulled row that failed locally this many times is dead-lettered and skipped. */
export const GATEWAY_PULL_MAX_FAILURES = 10;
/** An upload still waiting for its traveller's data after this long becomes a dead letter (kept remote). */
export const GATEWAY_UPLOAD_PENDING_MAX_MS = 7 * 24 * 3600 * 1000;
/** Uploads handled per run. Their bytes travel, so the batch is smaller than for text rows. */
export const GATEWAY_UPLOAD_BATCH_SIZE = 20;
/** A run stops pulling and pushing after this long and records PARTIAL. */
export const GATEWAY_RUN_MAX_MS = 45_000;
/** A claimed push job is not handed out again for this long. */
export const GATEWAY_PUSH_LEASE_SECONDS = 120;
/** The purge runs about once an hour. */
export const GATEWAY_PURGE_INTERVAL_MS = 60 * 60 * 1000;

/** Error kinds of a run: no driver messages, no payloads, no personal data. */
export type GatewayErrorKind =
  | "REMOTE_UNAVAILABLE"
  | "REMOTE_REJECTED"
  | "LOCAL_UNAVAILABLE"
  /** Gateway enabled but the document key cannot be read: uploads stay on the website until it can. */
  | "DOCUMENT_KEY_MISSING";

/** Thrown by the local document adapter when the document key is not available. */
export class GatewayDocumentKeyError extends Error {
  constructor() {
    super("DOCUMENT_KEY_MISSING");
    this.name = "GatewayDocumentKeyError";
  }
}

/**
 * Thrown by the remote adapter when the website's database answered and refused the statement (constraint or
 * data error, statement timeout). Retrying the same payload will not help, unlike a dropped connection.
 */
export class GatewayRemoteRejectedError extends Error {
  constructor() {
    super("REMOTE_REJECTED");
    this.name = "GatewayRemoteRejectedError";
  }
}

/** Why a row can never succeed. Stored with the dead letter. */
export type GatewayDeadLetterKind =
  | "UNKNOWN_FORM"
  | "UNKNOWN_FORM_VERSION"
  | "INVALID_SUBMISSION"
  | "MALFORMED_ID"
  | "MALFORMED_EVENT"
  | "UNSAFE_PAYLOAD"
  | "INVALID_DEFINITION"
  | "UNKNOWN_LINK"
  | "UPLOAD_REJECTED"
  /** Traveller data from the customer's link that the rules refused: kept on the website, retryable. */
  | "TRAVELLER_DATA_INVALID"
  /** The data of the upload's link was refused or invalid, so its traveller will never appear. */
  | "TRAVELLER_REFUSED"
  /** Waiting for its traveller's data for more than a week. */
  | "TRAVELLER_MISSING"
  | "LOCAL_FAILURES";

/** The kinds of remote rows that can be dead-lettered. */
export type GatewayRowKind = "SUBMISSION" | "EVENT" | "BLOB";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const HASH_PATTERN = /^[0-9a-f]{64}$/u;

export interface RemoteSubmission {
  readonly id: string;
  readonly slug: string;
  readonly version: number;
  readonly answers: Readonly<Record<string, unknown>>;
  /** ISO timestamp from the website side. */
  readonly createdAt: string;
}

export type RemoteEventKind = "ACCEPT" | "REQUEST_CHANGES" | "TRAVELLER_DATA";

/** A client action from the public page. tokenHash is the 64-character hex of the link's SHA-256. */
export interface RemoteEvent {
  readonly id: string;
  readonly tokenHash: string;
  readonly kind: RemoteEventKind;
  readonly payload: Readonly<Record<string, unknown>>;
  /** ISO timestamp of the click, taken by the website with its own clock. */
  readonly clickedAt: string;
}

/** A file published with a trip-documents page: served by the website as an attachment. */
export interface RemoteFile {
  readonly id: string;
  readonly filename: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface RemoteDocument {
  readonly tokenHash: string;
  /** QUOTE (default): QuoteProposalV1. TRIP_DOCS: the allowlisted trip summary and file list. */
  readonly kind?: "QUOTE" | "TRIP_DOCS";
  /** Only an allowlisted snapshot ever gets here. */
  readonly payload: Readonly<Record<string, unknown>>;
  readonly latest: boolean;
  readonly expiresAt: string;
  readonly acceptedAt: string | null;
  /** TRIP_DOCS only: the complete set of files for this page; files not listed are removed. */
  readonly files?: readonly RemoteFile[];
}

/** What stays on the website of an expired page: no payload, no files. */
export interface RemoteExpiredDocument {
  readonly tokenHash: string;
  readonly kind: "QUOTE" | "TRIP_DOCS";
  readonly expiresAt: string;
  readonly acceptedAt: string | null;
}

/** An upload waiting on the website: metadata only, the bytes are fetched on demand. */
export interface RemoteUpload {
  readonly id: string;
  readonly tokenHash: string;
  readonly travellerIndex: number;
  readonly filename: string;
  readonly mime: string;
  readonly sizeBytes: number;
  readonly createdAt: string;
}

export interface RemoteUploadPort {
  /** One page, oldest first, strictly after the cursor (created_at, id); null starts at the beginning. */
  readonly list: (
    limit: number,
    skipIds: readonly string[],
    after: { readonly createdAt: string; readonly id: string } | null,
  ) => Promise<readonly RemoteUpload[]>;
  /** Null when the row is already gone. */
  readonly readBytes: (id: string) => Promise<Uint8Array | null>;
  /** Called only after the local commit. */
  readonly delete: (id: string) => Promise<void>;
  /** Everything still waiting, for the purge alert. */
  readonly backlog: () => Promise<{
    readonly count: number;
    readonly oldestCreatedAt: string | null;
  }>;
}

export interface RemoteFormDefinition {
  readonly slug: string;
  readonly version: number;
  /** Public fields only: what the website form shows. */
  readonly definition: Readonly<Record<string, unknown>>;
}

export interface GatewayRemotePort {
  readonly listSubmissions: (
    limit: number,
    skipIds: readonly string[],
  ) => Promise<readonly RemoteSubmission[]>;
  /** Deletes one collected submission. Called only after its local import committed. */
  readonly deleteSubmission: (id: string) => Promise<void>;
  /** ACCEPT, REQUEST_CHANGES and TRAVELLER_DATA. */
  readonly listEvents: (
    limit: number,
    skipIds: readonly string[],
  ) => Promise<readonly RemoteEvent[]>;
  readonly deleteEvent: (id: string) => Promise<void>;
  readonly putDocument: (document: RemoteDocument) => Promise<void>;
  readonly deleteDocument: (tokenHash: string) => Promise<void>;
  /** Replaces a page by its expired stub (never un-revokes). */
  readonly expireDocument: (document: RemoteExpiredDocument) => Promise<void>;
  readonly putFormDefinition: (definition: RemoteFormDefinition) => Promise<void>;
  readonly deleteFormDefinition: (slug: string) => Promise<void>;
  /** purge_stale_exchange(now) on the website database. */
  readonly purgeStale: (now: number) => Promise<void>;
  /** Customer uploads. Absent in remotes that do not support them. */
  readonly uploads?: RemoteUploadPort;
  /**
   * The sanitized class (TLS_ERROR, AUTH_FAILED, HOST_UNREACHABLE, ...) of the latest unreachable failure since
   * the last call, then forgotten. Never driver text.
   */
  readonly takeErrorDetail?: () => string | null;
}

export interface GatewayRunRecord {
  readonly at: number;
  readonly outcome: "SUCCEEDED" | "FAILED" | "PARTIAL";
  readonly errorKind: GatewayErrorKind | null;
  /** Short sanitized class of an unreachable-website failure, for the first setup. */
  readonly errorDetail?: string | null;
}

/** What the local database did with a public event. Refusals are normal outcomes, not errors. */
export type GatewayEventOutcome =
  | "DUPLICATE"
  | "ACCEPTED"
  | "CHANGES_RECORDED"
  | "ALREADY_ACCEPTED"
  | "TRAVELLER_DATA_APPLIED"
  | "SUPERSEDED"
  | "UNAVAILABLE"
  | "INVALID";

export interface GatewayPushJob {
  readonly id: string;
  readonly kind: "QUOTE" | "FORM" | "TRIP_DOCS";
  readonly subjectId: string;
  /** Failed attempts so far. */
  readonly attempts: number;
  /** Moves on each time the subject changes; a stale version is never deleted. */
  readonly version: string;
}

export interface QuotePushRow {
  readonly tokenHash: string;
  readonly payload: unknown;
  readonly quoteState: string;
  readonly linkExpiresAt: string;
  readonly revokedAt: string | null;
  readonly isLatest: boolean;
  readonly acceptedAt: string | null;
  /**
   * The PROPOSAL pictures this link's snapshot names, decrypted (never REFERENCE ones). Published with the
   * page as files; the snapshot only holds their ids.
   */
  readonly images?: readonly RemoteFile[];
  /** The agency's payment details, read only for an accepted quote. Null/absent: no IBAN to show. */
  readonly payment?: {
    readonly iban: string | null;
    readonly paymentInstructions: string | null;
  } | null;
}

export interface FormPushRow {
  readonly slug: string;
  readonly latestVersion: number;
  readonly isAccepting: boolean;
  readonly definition: unknown;
}

/** What the local side says about an upload before its bytes are fetched. */
export type UploadTarget =
  "RECORDED" | "READY" | "PERSON_PENDING" | "UNKNOWN_LINK" | "TRAVELLER_REFUSED";
export type UploadStoreOutcome =
  "STORED" | "DUPLICATE" | "PERSON_PENDING" | "UNKNOWN_LINK" | "REJECTED";

/** Collects customer uploads: encrypt on disk, record the metadata, in this order. */
export interface GatewayDocumentPort {
  /** Cheap check: is the blob stored already, is its traveller known, is its link known. */
  readonly target: (upload: RemoteUpload) => Promise<UploadTarget>;
  /**
   * Validates the bytes (magic bytes, size), writes the encrypted file and records the metadata (and fires
   * READY_FOR_BOOKING when this completes the Lead's data). Throws GatewayDocumentKeyError without a key.
   */
  readonly store: (upload: RemoteUpload, bytes: Uint8Array) => Promise<UploadStoreOutcome>;
}

/** One trip-documents push: links, the customer summary and the decrypted files. */
export interface TripDocsPushContent {
  readonly links: readonly {
    readonly tokenHash: string;
    readonly expiresAt: string;
    readonly revokedAt: string | null;
  }[];
  /** Null when the trip no longer exists. */
  readonly summary: {
    readonly title: string;
    readonly startDate: string;
    readonly endDate: string;
    readonly items: readonly { readonly title: string; readonly description: string }[];
  } | null;
  readonly files: readonly {
    readonly id: string;
    readonly filename: string;
    readonly mime: string;
    readonly sizeBytes: number;
    readonly bytes: Uint8Array;
  }[];
}

export interface GatewayLocalPort {
  /** The request form id for a website slug, or null when no single form has it. */
  readonly findFormIdBySlug: (slug: string) => Promise<string | null>;
  /** Imports one submission in its own transaction. Idempotent by remoteId. */
  readonly importSubmission: (submission: IntakeSubmission) => Promise<ImportRequestResult>;
  readonly recordRun: (run: GatewayRunRecord) => Promise<void>;
  /** Remote ids already dead-lettered: they stay remote and are not fetched again. */
  readonly deadLetterRefs: (kind: GatewayRowKind) => Promise<readonly string[]>;
  /**
   * Counts one local failure of a pulled row. Returns true when it reached the limit and is now a dead letter
   * (it stays remote and is skipped from then on).
   */
  readonly recordPullFailure: (kind: GatewayRowKind, ref: string) => Promise<boolean>;
  readonly recordDeadLetter: (
    kind: GatewayRowKind,
    ref: string,
    errorKind: GatewayDeadLetterKind,
  ) => Promise<void>;
  /** Applies one event in one transaction (rules, comment, pipeline move). Idempotent by event id. */
  readonly applyEvent: (event: RemoteEvent) => Promise<GatewayEventOutcome>;
  readonly claimPush: (now: number, limit: number) => Promise<readonly GatewayPushJob[]>;
  readonly readQuotePushRows: (quoteId: string) => Promise<readonly QuotePushRow[]>;
  readonly readFormPushRow: (formId: string) => Promise<FormPushRow | null>;
  /** Customer uploads. Undefined: not supported; null: supported but the document key is missing. */
  readonly documents?: GatewayDocumentPort | null;
  /** Remembers how many uploads still wait on the website and the oldest one (purge alert). */
  readonly recordPendingUploads?: (count: number, oldestCreatedAt: string | null) => Promise<void>;
  /** Content of a trip-documents push. Throws GatewayDocumentKeyError without the document key. */
  readonly readTripDocsPush?: (tripId: string) => Promise<TripDocsPushContent>;
  readonly completePush: (job: GatewayPushJob) => Promise<void>;
  readonly failPush: (
    job: GatewayPushJob,
    failure: {
      readonly now: number;
      readonly errorKind: string;
      readonly delaySeconds: number;
      readonly permanent: boolean;
    },
  ) => Promise<void>;
}

export interface GatewaySyncDependencies {
  readonly remote: GatewayRemotePort;
  readonly local: GatewayLocalPort;
}

export interface GatewaySyncOptions {
  /** Run purge_stale_exchange in this run. The task asks for it about once an hour. */
  readonly purge?: boolean;
  /** Time cap of the run in ms (default 45 s): past it, no more items are started and PARTIAL is recorded. */
  readonly maxRunMs?: number;
  /** Wall clock for the cap. Tests inject a fake one. */
  readonly clock?: () => number;
}

export interface GatewaySyncResult {
  readonly pulledSubmissions: number;
  /** Events handled and removed from the website, refusals included. */
  readonly pulledEvents: number;
  /** Events the local rules refused (superseded, expired, revoked, already accepted). */
  readonly refusedEvents: number;
  readonly pulledBlobs: number;
  readonly pushed: number;
  /** Transient failures in this run. The rows stay remote or queued and are tried again. */
  readonly errors: number;
  /** Rows that can never succeed, newly dead-lettered in this run. They stay where they are. */
  readonly deadLetters: number;
  readonly purged: boolean;
  /** True when the time cap stopped the run before everything was handled. */
  readonly partial: boolean;
}

/** A failure that retrying cannot fix. Carries the kind that is stored with the dead letter. */
export class GatewayPermanentError extends Error {
  constructor(readonly kind: GatewayDeadLetterKind) {
    super(kind);
    this.name = "GatewayPermanentError";
  }
}

/** Seconds to wait after a failed push: 30 s, then doubling, at most one hour. */
export const gatewayPushDelaySeconds = (failedAttempts: number): number =>
  Math.min(3600, 30 * 2 ** Math.min(Math.max(failedAttempts, 0), 7));

// ---------------------------------------------------------------------------------------------------
// Push plans: pure functions from what the local database holds to what the website gets.
// ---------------------------------------------------------------------------------------------------

export type GatewayPushAction =
  | { readonly type: "PUT_DOCUMENT"; readonly document: RemoteDocument }
  | { readonly type: "DELETE_DOCUMENT"; readonly tokenHash: string }
  /** The link expired: payload and files go, a stub (kind, expiry, accepted) stays so the page can say when. */
  | { readonly type: "EXPIRE_DOCUMENT"; readonly document: RemoteExpiredDocument }
  | { readonly type: "PUT_FORM"; readonly form: RemoteFormDefinition }
  | { readonly type: "DELETE_FORM"; readonly slug: string };

/**
 * The customer contract, key by key: QuoteProposalV1 (packages/contracts, share/quote-proposal-v1.ts) as an
 * explicit nested allowlist. An object is `{ key: shape }`, an array `[shape]`, a leaf `true` (a plain value).
 * A key that is not listed anywhere is refused, not trimmed. apps/admin-api/test checks this against the
 * strict schema, so the two cannot drift apart unnoticed.
 */
const NULLABLE = Symbol("nullable");
type ProposalShape =
  | true
  | readonly [ProposalShape]
  | { readonly [NULLABLE]: ProposalShape }
  | { readonly [key: string]: ProposalShape };
/** An object that may also be null (the cover picture of a quote without one). */
const nullable = (shape: ProposalShape): ProposalShape => ({ [NULLABLE]: shape });
const CREDIT_SHAPE: ProposalShape = {
  author: true,
  licence: true,
  licenceUrl: true,
  sourceUrl: true,
};
const IMAGE_REF_SHAPE: ProposalShape = { imageId: true, caption: true, attribution: CREDIT_SHAPE };
const MONEY_SHAPE: ProposalShape = { minorUnits: true, currency: true, scale: true };
export const QUOTE_PROPOSAL_SHAPE: ProposalShape = {
  schemaVersion: true,
  agency: { displayName: true, email: true, phone: true, website: true },
  quote: {
    number: true,
    title: true,
    destination: true,
    intro: true,
    heroImageUrl: true,
    coverImage: nullable(IMAGE_REF_SHAPE),
    startDate: true,
    endDate: true,
    nights: true,
    adults: true,
    children: true,
    currency: true,
    validUntil: true,
  },
  totals: {
    pvpFinal: MONEY_SHAPE,
    perPerson: MONEY_SHAPE,
    deposit: MONEY_SHAPE,
    balance: MONEY_SHAPE,
    balanceDueDate: true,
  },
  flights: [
    {
      direction: true,
      date: true,
      departTime: true,
      arriveTime: true,
      fromIata: true,
      toIata: true,
      carrier: true,
      flightNumber: true,
      baggage: true,
    },
  ],
  accommodations: [
    {
      service: true,
      location: true,
      roomType: true,
      boardBasis: true,
      startDate: true,
      endDate: true,
      nights: true,
      imageUrl: true,
      description: true,
      images: [IMAGE_REF_SHAPE],
    },
  ],
  otherServices: [
    {
      category: true,
      service: true,
      description: true,
      startDate: true,
      imageUrl: true,
      images: [IMAGE_REF_SHAPE],
    },
  ],
  days: [{ dayIndex: true, date: true, title: true, description: true }],
  options: [{ service: true, description: true, pvp: MONEY_SHAPE }],
  included: [{ label: true, items: [true] }],
  excluded: [true],
  imageCredits: [CREDIT_SHAPE],
};

const matchesShape = (value: unknown, shape: ProposalShape): boolean => {
  if (shape === true) return typeof value !== "object" || value === null;
  if (Array.isArray(shape)) {
    return (
      Array.isArray(value) && value.every((item) => matchesShape(item, shape[0] as ProposalShape))
    );
  }
  if (NULLABLE in shape) return value === null || matchesShape(value, shape[NULLABLE]);
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const allowed = shape as { readonly [key: string]: ProposalShape };
  return Object.entries(value).every(
    ([key, child]) =>
      Object.prototype.hasOwnProperty.call(allowed, key) &&
      matchesShape(child, allowed[key] as ProposalShape),
  );
};

/** The public payment block added to an accepted quote's page. */
const PAYMENT_SHAPE: ProposalShape = {
  currency: true,
  depositMinor: true,
  balanceMinor: true,
  balanceDueDate: true,
  iban: true,
  paymentInstructions: true,
  beneficiary: true,
};
const PUSHED_PROPOSAL_SHAPE: ProposalShape = {
  ...(QUOTE_PROPOSAL_SHAPE as { readonly [key: string]: ProposalShape }),
  payment: PAYMENT_SHAPE,
};

/** True when the payload has no key outside the customer contract, at any depth. */
export const isCustomerProposalShape = (payload: unknown): boolean =>
  matchesShape(payload, QUOTE_PROPOSAL_SHAPE);

/** Quote states in which no page may stay on the website (a customer who follows the link sees "not found"). */
const CLOSED_QUOTE_STATES: ReadonlySet<string> = new Set(["DECLINED", "ARCHIVED"]);

/**
 * The expiry date a stub carries. A link that ran out keeps its own; a quote the sweep marked EXPIRED, whose link
 * may still be open, gets its validity date (end of that UTC day) when it is already past, else the current time.
 */
const quoteStubExpiry = (row: QuotePushRow, now: number): string => {
  const linkExpiry = Date.parse(row.linkExpiresAt);
  if (linkExpiry <= now) return row.linkExpiresAt;
  const quote = isRecord(row.payload) && isRecord(row.payload["quote"]) ? row.payload["quote"] : {};
  const validUntil = typeof quote["validUntil"] === "string" ? quote["validUntil"] : "";
  const endOfValidity = /^\d{4}-\d{2}-\d{2}$/u.test(validUntil)
    ? Date.parse(`${validUntil}T23:59:59.000Z`)
    : Number.NaN;
  const stamp = Number.isNaN(endOfValidity) ? now : Math.min(endOfValidity, now);
  return new Date(Math.min(stamp, linkExpiry)).toISOString();
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const withPaymentBlock = (
  payload: Readonly<Record<string, unknown>>,
  info: { readonly iban: string | null; readonly paymentInstructions: string | null } | null,
): Readonly<Record<string, unknown>> => {
  const totals = isRecord(payload["totals"]) ? payload["totals"] : {};
  const quote = isRecord(payload["quote"]) ? payload["quote"] : {};
  const agency = isRecord(payload["agency"]) ? payload["agency"] : {};
  const minor = (value: unknown): string | undefined =>
    isRecord(value) && typeof value["minorUnits"] === "string" ? value["minorUnits"] : undefined;
  const deposit = minor(totals["deposit"]);
  const balance = minor(totals["balance"]);
  const instructions = info?.paymentInstructions?.trim() ?? "";
  return {
    ...payload,
    payment: {
      currency: quote["currency"],
      ...(deposit === undefined ? {} : { depositMinor: deposit }),
      ...(balance === undefined ? {} : { balanceMinor: balance }),
      ...(typeof totals["balanceDueDate"] === "string"
        ? { balanceDueDate: totals["balanceDueDate"] }
        : {}),
      ...(info?.iban ? { iban: info.iban } : {}),
      ...(instructions === "" ? {} : { paymentInstructions: instructions }),
      beneficiary: agency["displayName"],
    },
  };
};

/**
 * One action per share link of a quote. Revoked links and declined or archived quotes are removed; an expired
 * link or quote becomes a stub that still says when it expired; a live link is published with the frozen allowlisted proposal and its state (latest, expiry, accepted).
 */
export const planQuotePush = (rows: readonly QuotePushRow[], now: number): GatewayPushAction[] =>
  rows.map((row): GatewayPushAction => {
    if (row.revokedAt !== null || CLOSED_QUOTE_STATES.has(row.quoteState)) {
      return { type: "DELETE_DOCUMENT", tokenHash: row.tokenHash };
    }
    if (row.quoteState === "EXPIRED" || Date.parse(row.linkExpiresAt) <= now) {
      return {
        type: "EXPIRE_DOCUMENT",
        document: {
          tokenHash: row.tokenHash,
          kind: "QUOTE",
          expiresAt: quoteStubExpiry(row, now),
          acceptedAt: row.acceptedAt,
        },
      };
    }
    if (!HASH_PATTERN.test(row.tokenHash) || !isCustomerProposalShape(row.payload)) {
      throw new GatewayPermanentError("UNSAFE_PAYLOAD");
    }
    const payload =
      row.acceptedAt === null
        ? (row.payload as Readonly<Record<string, unknown>>)
        : withPaymentBlock(row.payload as Readonly<Record<string, unknown>>, row.payment ?? null);
    if (!matchesShape(payload, PUSHED_PROPOSAL_SHAPE)) {
      throw new GatewayPermanentError("UNSAFE_PAYLOAD");
    }
    return {
      type: "PUT_DOCUMENT",
      document: {
        tokenHash: row.tokenHash,
        payload,
        latest: row.isLatest && (row.quoteState === "SENT" || row.quoteState === "ACCEPTED"),
        expiresAt: row.linkExpiresAt,
        acceptedAt: row.acceptedAt,
        files: row.images ?? [],
      },
    };
  });

const FORM_FIELD_KEYS = ["key", "label", "help", "type", "required", "options", "role"] as const;

/**
 * The public part of a published form definition, by allowlist: what the website shows and validates.
 * The form id and anything the agency adds later stay local.
 */
export const publicFormDefinition = (
  slug: string,
  version: number,
  definition: unknown,
): Readonly<Record<string, unknown>> => {
  if (!isRecord(definition) || !Array.isArray(definition["fields"])) {
    throw new GatewayPermanentError("INVALID_DEFINITION");
  }
  const style = isRecord(definition["style"]) ? definition["style"] : {};
  const fields = definition["fields"].map((field: unknown) => {
    if (!isRecord(field)) throw new GatewayPermanentError("INVALID_DEFINITION");
    const copy: Record<string, unknown> = {};
    for (const key of FORM_FIELD_KEYS) {
      if (field[key] !== undefined) copy[key] = field[key];
    }
    return copy;
  });
  const result: Record<string, unknown> = { slug, version };
  for (const key of ["title", "intro", "thankYou", "consentText"] as const) {
    if (definition[key] !== undefined) result[key] = definition[key];
  }
  result["style"] = {
    primary: style["primary"],
    font: style["font"],
    radius: style["radius"],
  };
  result["fields"] = fields;
  return result;
};

const TRIP_DOCS_MAX_ITEMS = 100;
const clip = (value: string, max: number): string =>
  value.length > max ? value.slice(0, max) : value;

/**
 * The trip-documents page: one action per link. A revoked link is removed (with its files); an expired one
 * becomes a stub without files; a live one gets the allowlisted summary (title, dates, customer-facing itinerary lines) and the file list. The
 * payload is built key by key: nothing else of the trip (suppliers, costs, internal notes) is ever read.
 */
export const planTripDocsPush = (content: TripDocsPushContent, now: number): GatewayPushAction[] =>
  content.links.map((link): GatewayPushAction => {
    if (content.summary === null || link.revokedAt !== null) {
      return { type: "DELETE_DOCUMENT", tokenHash: link.tokenHash };
    }
    if (Date.parse(link.expiresAt) <= now) {
      return {
        type: "EXPIRE_DOCUMENT",
        document: {
          tokenHash: link.tokenHash,
          kind: "TRIP_DOCS",
          expiresAt: link.expiresAt,
          acceptedAt: null,
        },
      };
    }
    if (!HASH_PATTERN.test(link.tokenHash)) throw new GatewayPermanentError("UNSAFE_PAYLOAD");
    const { summary } = content;
    return {
      type: "PUT_DOCUMENT",
      document: {
        tokenHash: link.tokenHash,
        kind: "TRIP_DOCS",
        payload: {
          schemaVersion: 1,
          trip: {
            title: clip(summary.title, 300),
            startDate: summary.startDate,
            endDate: summary.endDate,
            items: summary.items.slice(0, TRIP_DOCS_MAX_ITEMS).map((item) => ({
              title: clip(item.title, 300),
              description: clip(item.description, 2000),
            })),
          },
          files: content.files.map((file) => ({
            id: file.id,
            filename: file.filename,
            mime: file.mime,
            sizeBytes: file.sizeBytes,
          })),
        },
        latest: true,
        expiresAt: link.expiresAt,
        acceptedAt: null,
        files: content.files.map((file) => ({
          id: file.id,
          filename: file.filename,
          mime: file.mime,
          bytes: file.bytes,
        })),
      },
    };
  });

export const planFormPush = (row: FormPushRow | null): GatewayPushAction[] => {
  if (row === null) return [];
  if (!row.isAccepting || row.latestVersion < 1 || row.definition === null) {
    return [{ type: "DELETE_FORM", slug: row.slug }];
  }
  return [
    {
      type: "PUT_FORM",
      form: {
        slug: row.slug,
        version: row.latestVersion,
        definition: publicFormDefinition(row.slug, row.latestVersion, row.definition),
      },
    },
  ];
};

// ---------------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------------

type RowOutcome = "IMPORTED" | "DEAD_LETTER" | "REMOTE_FAILED" | "LOCAL_FAILED";

const deadLetter = async (
  local: GatewayLocalPort,
  kind: GatewayRowKind,
  ref: string,
  errorKind: GatewayDeadLetterKind,
): Promise<RowOutcome> => {
  try {
    await local.recordDeadLetter(kind, ref, errorKind);
  } catch {
    return "LOCAL_FAILED";
  }
  return "DEAD_LETTER";
};

/** A local failure on a pulled row: counted, and past the limit the row becomes a dead letter. */
const localFailure = async (
  local: GatewayLocalPort,
  kind: GatewayRowKind,
  ref: string,
): Promise<RowOutcome> => {
  try {
    return (await local.recordPullFailure(kind, ref.slice(0, 64))) ? "DEAD_LETTER" : "LOCAL_FAILED";
  } catch {
    return "LOCAL_FAILED";
  }
};

const importOne = async (
  local: GatewayLocalPort,
  remote: GatewayRemotePort,
  row: RemoteSubmission,
): Promise<RowOutcome> => {
  if (!UUID_PATTERN.test(row.id))
    return deadLetter(local, "SUBMISSION", row.id.slice(0, 64), "MALFORMED_ID");
  let formId: string | null;
  try {
    formId = await local.findFormIdBySlug(row.slug);
  } catch {
    return localFailure(local, "SUBMISSION", row.id);
  }
  // No form with this slug: the website sent something TravelOS never published. Keep the row.
  if (formId === null) return deadLetter(local, "SUBMISSION", row.id, "UNKNOWN_FORM");

  try {
    await local.importSubmission({
      remoteId: row.id,
      formId,
      version: row.version,
      answers: row.answers,
      submittedAt: row.createdAt,
    });
  } catch (error) {
    // Permanent: the same input can never import. Anything else is a local failure to retry.
    if (error instanceof IntakeFormVersionNotFoundError) {
      return deadLetter(local, "SUBMISSION", row.id, "UNKNOWN_FORM_VERSION");
    }
    if (error instanceof IntakeSubmissionError) {
      return deadLetter(local, "SUBMISSION", row.id, "INVALID_SUBMISSION");
    }
    return localFailure(local, "SUBMISSION", row.id);
  }

  // The local commit is done. Only now may the remote row go.
  try {
    await remote.deleteSubmission(row.id);
  } catch {
    return "REMOTE_FAILED";
  }
  return "IMPORTED";
};

type EventRowOutcome = RowOutcome | "REFUSED";

const handleEvent = async (
  local: GatewayLocalPort,
  remote: GatewayRemotePort,
  event: RemoteEvent,
): Promise<EventRowOutcome> => {
  if (
    !UUID_PATTERN.test(event.id) ||
    !HASH_PATTERN.test(event.tokenHash) ||
    !isRecord(event.payload) ||
    Number.isNaN(Date.parse(event.clickedAt))
  ) {
    return deadLetter(local, "EVENT", event.id.slice(0, 64), "MALFORMED_EVENT");
  }
  let outcome: GatewayEventOutcome;
  try {
    outcome = await local.applyEvent(event);
  } catch {
    return localFailure(local, "EVENT", event.id);
  }
  // Traveller data the rules refused is not thrown away: the row stays on the website as a dead letter (the
  // status counts it, the Lead's next steps warn, and "try again" applies it once more).
  if (event.kind === "TRAVELLER_DATA" && outcome === "INVALID") {
    return deadLetter(local, "EVENT", event.id, "TRAVELLER_DATA_INVALID");
  }
  // The local transaction is committed (applied, or refused and logged). Only now may the remote row go.
  try {
    await remote.deleteEvent(event.id);
  } catch {
    return "REMOTE_FAILED";
  }
  return outcome === "ACCEPTED" ||
    outcome === "CHANGES_RECORDED" ||
    outcome === "TRAVELLER_DATA_APPLIED" ||
    outcome === "DUPLICATE"
    ? "IMPORTED"
    : "REFUSED";
};

interface UploadSummary {
  stored: number;
  errors: number;
  deadLetters: number;
  errorKind: GatewayErrorKind | null;
}

/**
 * Collects customer uploads. Order per upload: ask whether it can be stored, fetch the bytes, store them
 * (encrypted file, then the database row), and only then delete the remote row. An upload whose traveller data
 * has not arrived yet stays on the website for a later run.
 */
const collectUploads = async (
  { local }: GatewaySyncDependencies,
  uploads: RemoteUploadPort,
  documents: GatewayDocumentPort,
  skip: readonly string[],
  overTime: () => boolean,
  now: number,
): Promise<UploadSummary> => {
  const summary: UploadSummary = { stored: 0, errors: 0, deadLetters: 0, errorKind: null };
  const note = (outcome: RowOutcome): void => {
    if (outcome === "DEAD_LETTER") summary.deadLetters += 1;
    else if (outcome === "REMOTE_FAILED" || outcome === "LOCAL_FAILED") {
      summary.errors += 1;
      if (summary.errorKind !== "REMOTE_UNAVAILABLE") {
        summary.errorKind =
          outcome === "REMOTE_FAILED" ? "REMOTE_UNAVAILABLE" : "LOCAL_UNAVAILABLE";
      }
    } else if (outcome === "IMPORTED") summary.stored += 1;
  };
  // Page through the whole pending set with a keyset cursor: uploads that must wait (their traveller has not
  // arrived) never hide the ones behind them. The run's time cap bounds the walk.
  let cursor: { createdAt: string; id: string } | null = null;
  for (;;) {
    if (overTime()) break;
    let rows: readonly RemoteUpload[];
    try {
      rows = await uploads.list(GATEWAY_UPLOAD_BATCH_SIZE, skip, cursor);
    } catch {
      summary.errors += 1;
      summary.errorKind = "REMOTE_UNAVAILABLE";
      break;
    }
    const last = rows.at(-1);
    if (last === undefined) break;
    cursor = { createdAt: last.createdAt, id: last.id };
    await collectPage(local, uploads, documents, rows, summary, note, overTime, now);
    if (rows.length < GATEWAY_UPLOAD_BATCH_SIZE || summary.errorKind === "DOCUMENT_KEY_MISSING")
      break;
  }
  return summary;
};

const collectPage = async (
  local: GatewayLocalPort,
  uploads: RemoteUploadPort,
  documents: GatewayDocumentPort,
  rows: readonly RemoteUpload[],
  summary: UploadSummary,
  note: (outcome: RowOutcome) => void,
  overTime: () => boolean,
  now: number,
): Promise<void> => {
  for (const upload of rows) {
    if (overTime()) break;
    if (
      !UUID_PATTERN.test(upload.id) ||
      !HASH_PATTERN.test(upload.tokenHash) ||
      !Number.isInteger(upload.travellerIndex)
    ) {
      note(await deadLetter(local, "BLOB", upload.id.slice(0, 64), "MALFORMED_ID"));
      continue;
    }
    if (upload.sizeBytes < 1 || upload.sizeBytes > DOCUMENT_MAX_BYTES) {
      note(await deadLetter(local, "BLOB", upload.id, "UPLOAD_REJECTED"));
      continue;
    }
    let target: UploadTarget;
    try {
      target = await documents.target(upload);
    } catch {
      note(await localFailure(local, "BLOB", upload.id));
      continue;
    }
    if (target === "PERSON_PENDING") {
      if (now - Date.parse(upload.createdAt) > GATEWAY_UPLOAD_PENDING_MAX_MS) {
        note(await deadLetter(local, "BLOB", upload.id, "TRAVELLER_MISSING"));
      }
      continue;
    }
    if (target === "TRAVELLER_REFUSED") {
      note(await deadLetter(local, "BLOB", upload.id, "TRAVELLER_REFUSED"));
      continue;
    }
    if (target === "UNKNOWN_LINK") {
      note(await deadLetter(local, "BLOB", upload.id, "UNKNOWN_LINK"));
      continue;
    }
    if (target === "READY") {
      let bytes: Uint8Array | null;
      try {
        bytes = await uploads.readBytes(upload.id);
      } catch {
        note("REMOTE_FAILED");
        continue;
      }
      if (bytes === null) continue;
      let stored: UploadStoreOutcome;
      try {
        stored = await documents.store(upload, bytes);
      } catch (error) {
        if (
          error instanceof GatewayDocumentKeyError ||
          error instanceof DocumentStoreUnavailableError
        ) {
          summary.errors += 1;
          summary.errorKind = "DOCUMENT_KEY_MISSING";
          break;
        }
        note(await localFailure(local, "BLOB", upload.id));
        continue;
      }
      if (stored === "PERSON_PENDING") continue;
      if (stored === "UNKNOWN_LINK") {
        note(await deadLetter(local, "BLOB", upload.id, "UNKNOWN_LINK"));
        continue;
      }
      if (stored === "REJECTED") {
        note(await deadLetter(local, "BLOB", upload.id, "UPLOAD_REJECTED"));
        continue;
      }
    }
    // Stored (now or before a crash): the local commit is done, so the remote row may go.
    try {
      await uploads.delete(upload.id);
    } catch {
      note("REMOTE_FAILED");
      continue;
    }
    note("IMPORTED");
  }
};

const applyAction = async (remote: GatewayRemotePort, action: GatewayPushAction): Promise<void> => {
  switch (action.type) {
    case "PUT_DOCUMENT":
      return remote.putDocument(action.document);
    case "DELETE_DOCUMENT":
      return remote.deleteDocument(action.tokenHash);
    case "EXPIRE_DOCUMENT":
      return remote.expireDocument(action.document);
    case "PUT_FORM":
      return remote.putFormDefinition(action.form);
    case "DELETE_FORM":
      return remote.deleteFormDefinition(action.slug);
  }
};

interface PushSummary {
  pushed: number;
  errors: number;
  deadLetters: number;
  errorKind: GatewayErrorKind | null;
}

const pushQueue = async (
  { remote, local }: GatewaySyncDependencies,
  now: number,
  overTime: () => boolean,
): Promise<PushSummary> => {
  const summary: PushSummary = { pushed: 0, errors: 0, deadLetters: 0, errorKind: null };
  let jobs: readonly GatewayPushJob[];
  try {
    jobs = await local.claimPush(now, GATEWAY_PUSH_BATCH_SIZE);
  } catch {
    return { ...summary, errors: 1, errorKind: "LOCAL_UNAVAILABLE" };
  }
  for (const job of jobs) {
    // Jobs not started stay leased and come back when the lease runs out.
    if (overTime()) break;
    let actions: GatewayPushAction[];
    try {
      if (job.kind === "QUOTE") {
        actions = planQuotePush(await local.readQuotePushRows(job.subjectId), now);
      } else if (job.kind === "FORM") {
        actions = planFormPush(await local.readFormPushRow(job.subjectId));
      } else {
        if (local.readTripDocsPush === undefined)
          throw new Error("Trip documents are not supported");
        actions = planTripDocsPush(await local.readTripDocsPush(job.subjectId), now);
      }
    } catch (error) {
      if (
        error instanceof GatewayDocumentKeyError ||
        error instanceof DocumentStoreUnavailableError
      ) {
        // No key, no files: the job stays leased and comes back; the status says why.
        summary.errors += 1;
        summary.errorKind = "DOCUMENT_KEY_MISSING";
        continue;
      }
      if (error instanceof GatewayPermanentError) {
        try {
          await local.failPush(job, {
            now,
            errorKind: error.kind,
            delaySeconds: 0,
            permanent: true,
          });
          summary.deadLetters += 1;
        } catch {
          summary.errors += 1;
          summary.errorKind = "LOCAL_UNAVAILABLE";
        }
      } else {
        // A local read failed: the lease runs out and the job comes back. It is not the website's fault.
        summary.errors += 1;
        summary.errorKind = "LOCAL_UNAVAILABLE";
      }
      continue;
    }

    try {
      for (const action of actions) await applyAction(remote, action);
    } catch (error) {
      const kind: GatewayErrorKind =
        error instanceof GatewayRemoteRejectedError ? "REMOTE_REJECTED" : "REMOTE_UNAVAILABLE";
      summary.errors += 1;
      // An unreachable website is the more telling kind: it decides whether dead pushes are put back later.
      if (summary.errorKind !== "REMOTE_UNAVAILABLE") summary.errorKind = kind;
      try {
        await local.failPush(job, {
          now,
          errorKind: kind,
          delaySeconds: gatewayPushDelaySeconds(job.attempts),
          permanent: false,
        });
        if (job.attempts + 1 >= GATEWAY_PUSH_MAX_ATTEMPTS) summary.deadLetters += 1;
      } catch {
        summary.errorKind = "LOCAL_UNAVAILABLE";
      }
      continue;
    }
    try {
      await local.completePush(job);
      summary.pushed += 1;
    } catch {
      summary.errors += 1;
      summary.errorKind = "LOCAL_UNAVAILABLE";
    }
  }
  return summary;
};

const emptyResult: GatewaySyncResult = {
  pulledSubmissions: 0,
  pulledEvents: 0,
  refusedEvents: 0,
  pulledBlobs: 0,
  pushed: 0,
  errors: 0,
  deadLetters: 0,
  purged: false,
  partial: false,
};

/** One sync run. Never throws: failures become counts and the recorded run state. */
export const runGatewaySync = async (
  dependencies: GatewaySyncDependencies,
  now: number,
  options: GatewaySyncOptions = {},
): Promise<GatewaySyncResult> => {
  const { remote, local } = dependencies;
  const clock = options.clock ?? Date.now;
  const startedAt = clock();
  const maxRunMs = options.maxRunMs ?? GATEWAY_RUN_MAX_MS;
  const overTime = (): boolean => clock() - startedAt >= maxRunMs;
  let partial = false;
  // Whatever an earlier run left behind is not this run's failure.
  remote.takeErrorDetail?.();
  const detailFor = (errorKind: GatewayErrorKind | null): { errorDetail?: string } => {
    const detail = remote.takeErrorDetail?.() ?? null;
    return errorKind === "REMOTE_UNAVAILABLE" && detail !== null ? { errorDetail: detail } : {};
  };
  const fail = async (errorKind: GatewayErrorKind, partial: GatewaySyncResult) => {
    await local
      .recordRun({ at: now, outcome: "FAILED", errorKind, ...detailFor(errorKind) })
      .catch(() => undefined);
    return { ...partial, errors: partial.errors + 1 };
  };

  let skipSubmissions: readonly string[];
  let skipEvents: readonly string[];
  let skipUploads: readonly string[] = [];
  try {
    skipSubmissions = await local.deadLetterRefs("SUBMISSION");
    skipEvents = await local.deadLetterRefs("EVENT");
    if (remote.uploads !== undefined && local.documents !== undefined) {
      skipUploads = await local.deadLetterRefs("BLOB");
    }
  } catch {
    return fail("LOCAL_UNAVAILABLE", emptyResult);
  }

  let rows: readonly RemoteSubmission[];
  try {
    rows = await remote.listSubmissions(GATEWAY_PULL_BATCH_SIZE, skipSubmissions);
  } catch {
    return fail("REMOTE_UNAVAILABLE", emptyResult);
  }

  let submissions = 0;
  const tally: { errors: number; deadLetters: number; errorKind: GatewayErrorKind | null } = {
    errors: 0,
    deadLetters: 0,
    errorKind: null,
  };
  const note = (outcome: RowOutcome | EventRowOutcome): boolean => {
    if (outcome === "DEAD_LETTER") tally.deadLetters += 1;
    else if (outcome === "REMOTE_FAILED" || outcome === "LOCAL_FAILED") {
      tally.errors += 1;
      tally.errorKind = outcome === "REMOTE_FAILED" ? "REMOTE_UNAVAILABLE" : "LOCAL_UNAVAILABLE";
    } else return true;
    return false;
  };
  for (const row of rows) {
    if (overTime()) {
      partial = true;
      break;
    }
    if (note(await importOne(local, remote, row))) submissions += 1;
  }

  let events: readonly RemoteEvent[];
  try {
    events = await remote.listEvents(GATEWAY_PULL_BATCH_SIZE, skipEvents);
  } catch {
    return fail("REMOTE_UNAVAILABLE", {
      ...emptyResult,
      pulledSubmissions: submissions,
      errors: tally.errors,
      deadLetters: tally.deadLetters,
    });
  }
  let handledEvents = 0;
  let refusedEvents = 0;
  for (const event of partial ? [] : events) {
    if (overTime()) {
      partial = true;
      break;
    }
    const outcome = await handleEvent(local, remote, event);
    if (note(outcome)) handledEvents += 1;
    if (outcome === "REFUSED") refusedEvents += 1;
  }

  // Uploads. Without the document key nothing is fetched (and so nothing is lost); the status says why.
  let blobs = 0;
  if (remote.uploads !== undefined && local.documents !== undefined && !partial) {
    if (local.documents === null) {
      tally.errors += 1;
      if (tally.errorKind !== "REMOTE_UNAVAILABLE") tally.errorKind = "DOCUMENT_KEY_MISSING";
    } else {
      const collected = await collectUploads(
        dependencies,
        remote.uploads,
        local.documents,
        skipUploads,
        overTime,
        now,
      );
      blobs = collected.stored;
      tally.errors += collected.errors;
      tally.deadLetters += collected.deadLetters;
      if (collected.errorKind !== null && tally.errorKind !== "REMOTE_UNAVAILABLE") {
        tally.errorKind = collected.errorKind;
      }
    }
    if (overTime()) partial = true;
  }
  // What is still waiting on the website, so the status can warn before the 30-day purge.
  if (remote.uploads !== undefined && local.recordPendingUploads !== undefined) {
    try {
      const backlog = await remote.uploads.backlog();
      await local.recordPendingUploads(backlog.count, backlog.oldestCreatedAt);
    } catch {
      // The numbers are informational: a failure here is not a failed run.
    }
  }

  const push = overTime()
    ? ({ pushed: 0, errors: 0, deadLetters: 0, errorKind: null } satisfies PushSummary)
    : await pushQueue(dependencies, now, overTime);
  if (overTime()) partial = true;
  tally.errors += push.errors;
  tally.deadLetters += push.deadLetters;
  if (push.errorKind !== null && tally.errorKind !== "REMOTE_UNAVAILABLE") {
    tally.errorKind = push.errorKind;
  }

  let purged = false;
  // A full batch means more rows may still wait: the purge (30-day backstop) must not run before they are
  // collected, so a backlog is never deleted unseen.
  const morePending =
    rows.length >= GATEWAY_PULL_BATCH_SIZE || events.length >= GATEWAY_PULL_BATCH_SIZE;
  if (options.purge === true && !partial && !morePending) {
    try {
      await remote.purgeStale(now);
      purged = true;
    } catch {
      tally.errors += 1;
      tally.errorKind = "REMOTE_UNAVAILABLE";
    }
  }

  const finalKind = tally.errors === 0 ? null : tally.errorKind;
  await local
    .recordRun({
      at: now,
      outcome: tally.errors > 0 ? "FAILED" : partial ? "PARTIAL" : "SUCCEEDED",
      errorKind: finalKind,
      ...detailFor(finalKind),
    })
    .catch(() => undefined);
  return {
    pulledSubmissions: submissions,
    pulledEvents: handledEvents,
    refusedEvents,
    pulledBlobs: blobs,
    pushed: push.pushed,
    errors: tally.errors,
    deadLetters: tally.deadLetters,
    purged,
    partial,
  };
};

// ---------------------------------------------------------------------------------------------------
// Status for the admin API
// ---------------------------------------------------------------------------------------------------

export interface GatewayStatus {
  readonly enabled: boolean;
  /** The website's public origin when the sync is on; the form builder shows it in the embed snippet. */
  readonly publicBaseUrl?: string;
  readonly lastSuccessAt: string | null;
  readonly lastError?: GatewayErrorKind;
  /** Short class of the last unreachable failure (TLS_ERROR, AUTH_FAILED, HOST_UNREACHABLE, ...), if known. */
  readonly lastErrorDetail?: string;
  /** Push queue rows waiting to be sent. */
  readonly pendingPush: number;
  /** Pull dead letters, push jobs that gave up and quotes whose trip could not be created. */
  readonly deadLetters: number;
  /** Age in seconds of the oldest dead letter, or null: warn before the website purges at 30 days. */
  readonly oldestDeadLetterAgeSeconds: number | null;
  /** Customer uploads still waiting on the website (not collected yet). */
  readonly pendingUploads: number;
  /** Age in seconds of the oldest of them, or null. The website purges uploads after 30 days. */
  readonly oldestUploadAgeSeconds: number | null;
}

export interface GatewayStateRow {
  readonly lastSuccessAt: Date | null;
  readonly lastErrorKind: GatewayErrorKind | null;
  readonly lastErrorDetail?: string | null;
  readonly pendingPush: number;
  readonly deadLetterCount: number;
  readonly oldestDeadLetterAgeSeconds: number | null;
  readonly pendingUploads: number;
  readonly oldestUploadAgeSeconds: number | null;
}

export const toGatewayStatus = (enabled: boolean, state: GatewayStateRow | null): GatewayStatus => {
  const status: GatewayStatus = {
    enabled,
    lastSuccessAt: state?.lastSuccessAt ? state.lastSuccessAt.toISOString() : null,
    pendingPush: state?.pendingPush ?? 0,
    deadLetters: state?.deadLetterCount ?? 0,
    oldestDeadLetterAgeSeconds: state?.oldestDeadLetterAgeSeconds ?? null,
    pendingUploads: state?.pendingUploads ?? 0,
    oldestUploadAgeSeconds: state?.oldestUploadAgeSeconds ?? null,
  };
  if (!state?.lastErrorKind) return status;
  return state.lastErrorDetail
    ? { ...status, lastError: state.lastErrorKind, lastErrorDetail: state.lastErrorDetail }
    : { ...status, lastError: state.lastErrorKind };
};

export interface StaffGatewayStatusOperationsDependencies extends StaffAuthorizationDependencies {
  readonly enabled: boolean;
  /** The website's public origin, shown to staff so they can embed a form. Only used when enabled. */
  readonly publicBaseUrl?: string | undefined;
  readonly readState: () => Promise<GatewayStateRow | null>;
  /** Puts every dead letter back to work. */
  readonly retryDeadLetters: () => Promise<GatewayRetryResult>;
}

export interface GatewayRetryResult {
  readonly pushes: number;
  readonly pulls: number;
  readonly conversions: number;
}

export interface StaffGatewayStatusOperations {
  getStatus(cookieHeader: unknown): Promise<GatewayStatus>;
  retryDeadLetters(cookieHeader: unknown): Promise<GatewayRetryResult>;
}

export const GATEWAY_STATUS_PERMISSION_REQUIREMENTS = Object.freeze({
  VIEW: Object.freeze(["agency.view"] as const satisfies readonly StaffPermissionId[]),
  RETRY: Object.freeze(["agency.manage_settings"] as const satisfies readonly StaffPermissionId[]),
});

export const createStaffGatewayStatusOperations = (
  dependencies: StaffGatewayStatusOperationsDependencies,
): StaffGatewayStatusOperations => ({
  async getStatus(cookieHeader) {
    await authorizeOperation(
      dependencies,
      cookieHeader,
      null,
      GATEWAY_STATUS_PERMISSION_REQUIREMENTS.VIEW,
    );
    const status = toGatewayStatus(dependencies.enabled, await dependencies.readState());
    return dependencies.enabled && dependencies.publicBaseUrl !== undefined
      ? { ...status, publicBaseUrl: dependencies.publicBaseUrl }
      : status;
  },
  async retryDeadLetters(cookieHeader) {
    await authorizeOperation(
      dependencies,
      cookieHeader,
      null,
      GATEWAY_STATUS_PERMISSION_REQUIREMENTS.RETRY,
    );
    return dependencies.retryDeadLetters();
  },
});
