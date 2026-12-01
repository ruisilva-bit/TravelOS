// Gateway sync (Task 9): the CT200 side of the Supabase exchange. A run pulls the website submissions that
// Supabase holds, imports each one into the local database, and only after that local commit deletes the
// remote row. Import is idempotent by the remote id, so a run that crashes between the commit and the delete
// imports the same submission again without duplicating it.
//
// Not in this part yet (Task 9, next part): public_events, upload_blobs, the push queue and the
// remote purge. Their result fields are zero until they land.

import {
  IntakeFormVersionNotFoundError,
  IntakeSubmissionError,
  type ImportRequestResult,
  type IntakeSubmission,
} from "../../intake/import-request.js";

/** Pulled per run. Small on purpose: one run must stay well under the 60 s tick. */
export const GATEWAY_PULL_BATCH_SIZE = 50;

/** Error kinds only: no driver messages, no payloads, no personal data. */
export type GatewayErrorKind = "REMOTE_UNAVAILABLE" | "LOCAL_UNAVAILABLE";

export interface RemoteSubmission {
  readonly id: string;
  readonly slug: string;
  readonly version: number;
  readonly answers: Readonly<Record<string, unknown>>;
  /** ISO timestamp from the website side. */
  readonly createdAt: string;
}

export interface GatewayRemotePort {
  readonly listSubmissions: (limit: number) => Promise<readonly RemoteSubmission[]>;
  /** Deletes one collected submission. Called only after its local import committed. */
  readonly deleteSubmission: (id: string) => Promise<void>;
}

export interface GatewayRunRecord {
  readonly at: number;
  readonly outcome: "SUCCEEDED" | "FAILED";
  readonly errorKind: GatewayErrorKind | null;
  readonly deadLetterCount: number;
}

export interface GatewayLocalPort {
  /** The request form id for a website slug, or null when no single form has it. */
  readonly findFormIdBySlug: (slug: string) => Promise<string | null>;
  /** Imports one submission in its own transaction. Idempotent by remoteId. */
  readonly importSubmission: (submission: IntakeSubmission) => Promise<ImportRequestResult>;
  readonly recordRun: (run: GatewayRunRecord) => Promise<void>;
}

export interface GatewaySyncDependencies {
  readonly remote: GatewayRemotePort;
  readonly local: GatewayLocalPort;
}

export interface GatewaySyncResult {
  readonly pulledSubmissions: number;
  readonly pulledEvents: number;
  readonly pulledBlobs: number;
  readonly pushed: number;
  /** Transient failures in this run. The rows stay remote and are tried again on the next run. */
  readonly errors: number;
  /** Rows that can never be imported (unknown form, unknown version, malformed id). They stay remote. */
  readonly deadLetters: number;
}

type RowOutcome = "IMPORTED" | "DEAD_LETTER" | "REMOTE_FAILED" | "LOCAL_FAILED";

const importOne = async (
  local: GatewayLocalPort,
  remote: GatewayRemotePort,
  row: RemoteSubmission,
): Promise<RowOutcome> => {
  let formId: string | null;
  try {
    formId = await local.findFormIdBySlug(row.slug);
  } catch {
    return "LOCAL_FAILED";
  }
  // No form with this slug: the website sent something TravelOS never published. Keep the row.
  if (formId === null) return "DEAD_LETTER";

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
    if (error instanceof IntakeSubmissionError || error instanceof IntakeFormVersionNotFoundError) {
      return "DEAD_LETTER";
    }
    return "LOCAL_FAILED";
  }

  // The local commit is done. Only now may the remote row go.
  try {
    await remote.deleteSubmission(row.id);
  } catch {
    return "REMOTE_FAILED";
  }
  return "IMPORTED";
};

/** One sync run. Never throws: failures become counts and the recorded run state. */
export const runGatewaySync = async (
  dependencies: GatewaySyncDependencies,
  now: number,
): Promise<GatewaySyncResult> => {
  const { remote, local } = dependencies;
  let rows: readonly RemoteSubmission[];
  try {
    rows = await remote.listSubmissions(GATEWAY_PULL_BATCH_SIZE);
  } catch {
    await local.recordRun({
      at: now,
      outcome: "FAILED",
      errorKind: "REMOTE_UNAVAILABLE",
      deadLetterCount: 0,
    });
    return {
      pulledSubmissions: 0,
      pulledEvents: 0,
      pulledBlobs: 0,
      pushed: 0,
      errors: 1,
      deadLetters: 0,
    };
  }

  let imported = 0;
  let errors = 0;
  let deadLetters = 0;
  let errorKind: GatewayErrorKind | null = null;
  for (const row of rows) {
    const outcome = await importOne(local, remote, row);
    if (outcome === "IMPORTED") imported += 1;
    else if (outcome === "DEAD_LETTER") deadLetters += 1;
    else {
      errors += 1;
      errorKind = outcome === "REMOTE_FAILED" ? "REMOTE_UNAVAILABLE" : "LOCAL_UNAVAILABLE";
    }
  }

  await local.recordRun({
    at: now,
    outcome: errors === 0 ? "SUCCEEDED" : "FAILED",
    errorKind: errors === 0 ? null : errorKind,
    deadLetterCount: deadLetters,
  });
  return {
    pulledSubmissions: imported,
    pulledEvents: 0,
    pulledBlobs: 0,
    pushed: 0,
    errors,
    deadLetters,
  };
};

export interface GatewayStatus {
  readonly enabled: boolean;
  readonly lastSuccessAt: string | null;
  readonly lastError?: GatewayErrorKind;
  /** Push queue depth. The push side is not built yet, so this stays 0 in this part. */
  readonly pendingPush: number;
  readonly deadLetters: number;
}

export interface GatewayStateRow {
  readonly lastSuccessAt: Date | null;
  readonly lastErrorKind: GatewayErrorKind | null;
  readonly deadLetterCount: number;
}

export const toGatewayStatus = (enabled: boolean, state: GatewayStateRow | null): GatewayStatus => {
  const status: GatewayStatus = {
    enabled,
    lastSuccessAt: state?.lastSuccessAt ? state.lastSuccessAt.toISOString() : null,
    pendingPush: 0,
    deadLetters: state?.deadLetterCount ?? 0,
  };
  return state?.lastErrorKind ? { ...status, lastError: state.lastErrorKind } : status;
};
