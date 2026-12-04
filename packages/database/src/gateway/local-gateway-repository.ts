// The local side of the gateway sync. Everything goes through the job_runtime functions of migrations 0009
// and 0011; the worker and the admin runtime have no table privilege on the job tables.

import {
  GATEWAY_PULL_MAX_FAILURES,
  GatewayDocumentKeyError,
  TRAVELLER_DOCUMENT_MIMES,
  checkDocumentBytes,
  sanitizeDocumentFilename,
  GATEWAY_PUSH_LEASE_SECONDS,
  GATEWAY_PUSH_MAX_ATTEMPTS,
  asOpaqueId,
  createPipelinePort,
  type DocumentFileStore,
  type GatewayDocumentPort,
  type GatewayEventOutcome,
  type GatewayLocalPort,
  type TripDocsPushContent,
  type UploadStoreOutcome,
  type UploadTarget,
  type GatewayRetryResult,
  type GatewayPushJob,
  type GatewayStateRow,
  type FormPushRow,
  type QuotePushRow,
  type RemoteFile,
} from "@travelos/backend-core";
import { sql, type Kysely } from "kysely";

import { createUuidV7 } from "../uuidv7.js";
import { createPostgresIntakeImport } from "../intake/intake-import.js";
import { createWorkerPipelineStore } from "../pipeline/pipeline-store.js";
import type { PostgresPersistence } from "../postgres/postgres-persistence.js";

type DatabaseShape = Record<string, never>;

const iso = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString();

/** Worker side: slug lookup, the submission import, event application, the push queue and the run record. */
export interface GatewayLocalOptions {
  /**
   * The encrypted document store. Omitted: uploads and trip documents are not handled by this instance.
   * Null: the document key is missing, so uploads pause with a status error and no file is read or written.
   */
  readonly documentStore?: DocumentFileStore | null;
  /**
   * The encrypted store of the quote pictures (their own sub-folder). Omitted or null: a quote that needs
   * pictures is not pushed until the key is there (the status says DOCUMENT_KEY_MISSING).
   */
  readonly quoteImageStore?: DocumentFileStore | null;
}

const hex = (value: Buffer | Uint8Array): string => Buffer.from(value).toString("hex");

export const createPostgresGatewayLocal = (
  persistence: PostgresPersistence<DatabaseShape>,
  options: GatewayLocalOptions = {},
): GatewayLocalPort => {
  const intake = createPostgresIntakeImport(persistence);
  const inTransaction = <Result>(
    work: (database: Kysely<DatabaseShape>) => Promise<Result>,
  ): Promise<Result> =>
    persistence.transaction.runInTransaction(async (context) =>
      persistence.withTransactionContext(context, work),
    );

  const store = options.documentStore ?? null;
  const quoteImageStore = options.quoteImageStore ?? null;

  const documentPort: GatewayDocumentPort | null =
    store === null
      ? null
      : {
          target: (upload) =>
            inTransaction(async (database) => {
              const row = (
                await sql<{ target: UploadTarget }>`
                  SELECT job_runtime.check_person_document_target(
                    ${upload.id}::uuid, decode(${upload.tokenHash}::text, 'hex'), ${upload.travellerIndex}::integer,
                    ${upload.createdAt}::timestamptz
                  ) AS target
                `.execute(database)
              ).rows[0];
              if (row === undefined) throw new Error("Upload target check returned no row");
              return row.target;
            }),

          // Order: validate, write the encrypted file, then the row. A crash in between leaves a file with no
          // row; the retry writes it again under the same name. The remote row is deleted by the caller.
          async store(upload, bytes): Promise<UploadStoreOutcome> {
            const checked = checkDocumentBytes(bytes, upload.mime, TRAVELLER_DOCUMENT_MIMES);
            if (!checked.ok) return "REJECTED";
            // A fresh file name per attempt: a file left by a crash is never reused or overwritten.
            const file = await store.put(createUuidV7(), bytes);
            const outcome = await inTransaction(async (database) => {
              const row = (
                await sql<{
                  outcome: UploadStoreOutcome;
                  agencyId: string | null;
                  leadId: string | null;
                }>`
                  SELECT outcome, "agencyId"::text AS "agencyId", "leadId"::text AS "leadId"
                    FROM job_runtime.record_person_document(
                      ${upload.id}::uuid, decode(${upload.tokenHash}::text, 'hex'), ${upload.travellerIndex}::integer,
                      ${sanitizeDocumentFilename(upload.filename) ?? "documento"}::text, ${checked.mime}::text, ${file.sizeBytes}::integer,
                      ${file.storagePath}::text, decode(${hex(file.encryptionIv)}::text, 'hex'),
                      decode(${hex(file.authTag)}::text, 'hex'), ${file.sha256}::text,
                      ${upload.createdAt}::timestamptz)
                `.execute(database)
              ).rows[0];
              if (row === undefined) throw new Error("Upload record returned no row");
              // Data first, deposit later: this document may be the last prerequisite.
              if (row.outcome === "STORED" && row.agencyId !== null && row.leadId !== null) {
                await createPipelinePort(
                  createWorkerPipelineStore(database),
                  asOpaqueId(row.agencyId),
                ).applyEvent(asOpaqueId(row.leadId), "READY_FOR_BOOKING", "AUTOMATIC");
              }
              return row.outcome;
            });
            // A file nobody references is removed; a duplicate belongs to the row that already exists.
            if (outcome !== "STORED" && outcome !== "DUPLICATE")
              await store.remove(file.storagePath);
            return outcome;
          },
        };

  const readTripDocsPush = async (tripId: string): Promise<TripDocsPushContent> => {
    if (store === null) throw new GatewayDocumentKeyError();
    const metadata = await inTransaction(async (database) => {
      const links = (
        await sql<{ tokenHash: Buffer; expiresAt: Date; revokedAt: Date | null }>`
          SELECT "tokenHash", "expiresAt", "revokedAt" FROM job_runtime.read_gateway_trip_docs_links(${tripId}::uuid)
        `.execute(database)
      ).rows;
      const summary = (
        await sql<{
          title: string;
          startDate: string;
          endDate: string;
          items: { title: string; description: string }[];
        }>`
          SELECT title, "startDate"::text AS "startDate", "endDate"::text AS "endDate", items
            FROM job_runtime.read_gateway_trip_docs_summary(${tripId}::uuid)
        `.execute(database)
      ).rows[0];
      const files = (
        await sql<{
          documentId: string;
          filename: string;
          mime: string;
          sizeBytes: number;
          storagePath: string;
          encryptionIv: Buffer;
          authTag: Buffer;
          sha256: string;
        }>`
          SELECT "documentId"::text AS "documentId", filename, mime, "sizeBytes", "storagePath", "encryptionIv",
                 "authTag", sha256
            FROM job_runtime.read_gateway_trip_docs_files(${tripId}::uuid)
        `.execute(database)
      ).rows;
      return { links, summary, files };
    });
    const files: TripDocsPushContent["files"][number][] = [];
    for (const file of metadata.files) {
      // An integrity failure here is a local failure: the push is retried, never sent with damaged bytes.
      const bytes = await store.read({
        storagePath: file.storagePath,
        encryptionIv: file.encryptionIv,
        authTag: file.authTag,
        sha256: file.sha256,
        sizeBytes: Number(file.sizeBytes),
      });
      files.push({
        id: file.documentId,
        filename: file.filename,
        mime: file.mime,
        sizeBytes: Number(file.sizeBytes),
        bytes,
      });
    }
    return {
      links: metadata.links.map((link) => ({
        tokenHash: hex(link.tokenHash),
        expiresAt: new Date(link.expiresAt).toISOString(),
        revokedAt: iso(link.revokedAt),
      })),
      summary:
        metadata.summary === undefined
          ? null
          : {
              title: metadata.summary.title,
              startDate: metadata.summary.startDate,
              endDate: metadata.summary.endDate,
              items: metadata.summary.items,
            },
      files,
    };
  };

  return {
    findFormIdBySlug: (slug) =>
      inTransaction(async (database) => {
        const rows = (
          await sql<{ formId: string | null }>`
            SELECT job_runtime.find_request_form_id_by_slug(${slug}::text)::text AS "formId"
          `.execute(database)
        ).rows;
        return rows[0]?.formId ?? null;
      }),

    importSubmission: (submission) => intake.importSubmission(submission),

    recordRun: (run) =>
      inTransaction(async (database) => {
        await sql`
          SELECT job_runtime.record_gateway_sync_run(
            ${new Date(run.at).toISOString()}::timestamptz, ${run.outcome}::text, ${run.errorKind}::text
          )
        `.execute(database);
        if (run.outcome === "FAILED" && run.errorDetail) {
          await sql`
            SELECT job_runtime.record_gateway_sync_error_detail(${run.errorDetail}::text)
          `.execute(database);
        }
      }),

    deadLetterRefs: (kind) =>
      inTransaction(async (database) =>
        (
          await sql<{ ref: string }>`
            SELECT ref FROM job_runtime.list_gateway_dead_letter_refs(${kind}::text) AS ref
          `.execute(database)
        ).rows.map((row) => row.ref),
      ),

    recordPullFailure: (kind, ref) =>
      inTransaction(async (database) => {
        const row = (
          await sql<{ dead: boolean }>`
            SELECT job_runtime.record_gateway_pull_failure(${kind}::text, ${ref}::text,
                                                           ${GATEWAY_PULL_MAX_FAILURES}::integer) AS dead
          `.execute(database)
        ).rows[0];
        return row?.dead === true;
      }),

    recordDeadLetter: (kind, ref, errorKind) =>
      inTransaction(async (database) => {
        await sql`
          SELECT job_runtime.record_gateway_dead_letter(${kind}::text, ${ref}::text, ${errorKind}::text)
        `.execute(database);
      }),

    // The rules, the comment and the pipeline move share one transaction: a failure anywhere rolls all
    // of it back (including the event log), so the event is handled again on the next run.
    applyEvent: (event) =>
      inTransaction(async (database) => {
        if (event.kind === "TRAVELLER_DATA") {
          const traveller = (
            await sql<{
              outcome: GatewayEventOutcome;
              agencyId: string | null;
              leadId: string | null;
            }>`
              SELECT outcome, "agencyId"::text AS "agencyId", "leadId"::text AS "leadId"
                FROM job_runtime.apply_traveller_data_event(
                  ${event.id}::uuid, decode(${event.tokenHash}::text, 'hex'),
                  ${JSON.stringify(event.payload)}::jsonb, ${event.clickedAt}::timestamptz)
            `.execute(database)
          ).rows[0];
          if (traveller === undefined) throw new Error("Gateway event returned no outcome");
          // Deposit first, data later: the data arriving may be the last prerequisite.
          if (
            traveller.outcome === "TRAVELLER_DATA_APPLIED" &&
            traveller.agencyId !== null &&
            traveller.leadId !== null
          ) {
            await createPipelinePort(
              createWorkerPipelineStore(database),
              asOpaqueId(traveller.agencyId),
            ).applyEvent(asOpaqueId(traveller.leadId), "READY_FOR_BOOKING", "AUTOMATIC");
          }
          return traveller.outcome;
        }
        const row = (
          await sql<{
            outcome: GatewayEventOutcome;
            agencyId: string | null;
            leadId: string | null;
            comment: string | null;
          }>`
            SELECT outcome, "agencyId"::text AS "agencyId", "leadId"::text AS "leadId", "comment"
              FROM job_runtime.apply_gateway_event(
                ${event.id}::uuid, ${event.kind}::text, decode(${event.tokenHash}::text, 'hex'),
                ${JSON.stringify(event.payload)}::jsonb, ${event.clickedAt}::timestamptz)
          `.execute(database)
        ).rows[0];
        if (row === undefined) throw new Error("Gateway event returned no outcome");
        if (row.agencyId !== null && row.leadId !== null) {
          const pipeline = createPipelinePort(
            createWorkerPipelineStore(database),
            asOpaqueId(row.agencyId),
          );
          if (row.outcome === "ACCEPTED") {
            await pipeline.applyEvent(asOpaqueId(row.leadId), "CUSTOMER_ACCEPTED", "CUSTOMER_LINK");
          } else if (row.outcome === "CHANGES_RECORDED") {
            await pipeline.onCustomerRequestedChanges(asOpaqueId(row.leadId), row.comment);
          }
        }
        return row.outcome;
      }),

    claimPush: (now, limit) =>
      inTransaction(async (database) =>
        (
          await sql<{
            pushId: string;
            pushKind: "QUOTE" | "FORM" | "TRIP_DOCS";
            subjectId: string;
            attempts: number;
            version: string;
          }>`
            SELECT "pushId"::text AS "pushId", "pushKind", "subjectId"::text AS "subjectId", attempts,
                   version::text AS version
              FROM job_runtime.claim_gateway_push(${new Date(now).toISOString()}::timestamptz,
                                                  ${limit}::integer, ${GATEWAY_PUSH_LEASE_SECONDS}::integer)
          `.execute(database)
        ).rows.map((row): GatewayPushJob => ({
          id: row.pushId,
          kind: row.pushKind,
          subjectId: row.subjectId,
          attempts: Number(row.attempts),
          version: row.version,
        })),
      ),

    readQuotePushRows: async (quoteId) => {
      const { rows, images, payment } = await inTransaction(async (database) => {
        const rows = (
          await sql<{
            tokenHash: Buffer;
            payload: unknown;
            quoteState: string;
            linkExpiresAt: Date;
            revokedAt: Date | null;
            isLatest: boolean;
            acceptedAt: Date | null;
          }>`
            SELECT "tokenHash", payload, "quoteState", "linkExpiresAt", "revokedAt", "isLatest", "acceptedAt"
              FROM job_runtime.read_gateway_quote_push(${quoteId}::uuid)
          `.execute(database)
        ).rows;
        // The agency's payment details are public only once a link has been accepted.
        const payment = rows.some((row) => row.acceptedAt !== null)
          ? ((
              await sql<{ iban: string | null; paymentInstructions: string | null }>`
                SELECT iban, "paymentInstructions"
                  FROM job_runtime.read_gateway_payment_info(${quoteId}::uuid)
              `.execute(database)
            ).rows[0] ?? null)
          : null;
        // Only the pictures each link's own snapshot names (PROPOSAL only; REFERENCE ones are never returned).
        const images = (
          await sql<{
            tokenHash: Buffer;
            imageId: string;
            mime: string;
            sizeBytes: number;
            storagePath: string;
            encryptionIv: Buffer;
            authTag: Buffer;
            sha256: string;
          }>`
            SELECT "tokenHash", "imageId"::text AS "imageId", mime, "sizeBytes", "storagePath", "encryptionIv",
                   "authTag", sha256
              FROM job_runtime.read_gateway_quote_push_images(${quoteId}::uuid)
          `.execute(database)
        ).rows;
        return { rows, images, payment };
      });
      if (images.length > 0 && quoteImageStore === null) throw new GatewayDocumentKeyError();
      // Each picture is decrypted once per run, however many links name it. A file that is missing or damaged is
      // skipped with an error code in the log (never a token, path or content): the rest of the push, and the
      // delete of a revoked link, must not wait for it. The page then simply has no such picture.
      const decrypted = new Map<string, RemoteFile | null>();
      const files = new Map<string, RemoteFile[]>();
      for (const image of images) {
        let file = decrypted.get(image.imageId);
        if (file === undefined) {
          try {
            const bytes = await (quoteImageStore as DocumentFileStore).read({
              storagePath: image.storagePath,
              encryptionIv: image.encryptionIv,
              authTag: image.authTag,
              sha256: image.sha256,
              sizeBytes: Number(image.sizeBytes),
            });
            const extension =
              image.mime === "image/png" ? "png" : image.mime === "image/webp" ? "webp" : "jpg";
            file = {
              id: image.imageId,
              filename: `${image.imageId}.${extension}`,
              mime: image.mime,
              bytes,
            };
          } catch {
            console.error(
              JSON.stringify({ event: "gateway_quote_image_skipped", code: "IMAGE_UNREADABLE" }),
            );
            file = null;
          }
          decrypted.set(image.imageId, file);
        }
        if (file === null) continue;
        const key = hex(image.tokenHash);
        files.set(key, [...(files.get(key) ?? []), file]);
      }
      return rows.map((row): QuotePushRow => {
        const tokenHash = Buffer.from(row.tokenHash).toString("hex");
        return {
          tokenHash,
          payload: row.payload,
          quoteState: row.quoteState,
          linkExpiresAt: new Date(row.linkExpiresAt).toISOString(),
          revokedAt: iso(row.revokedAt),
          isLatest: row.isLatest,
          acceptedAt: iso(row.acceptedAt),
          images: files.get(tokenHash) ?? [],
          payment: row.acceptedAt === null ? null : payment,
        };
      });
    },

    readFormPushRow: (formId) =>
      inTransaction(async (database) => {
        const row = (
          await sql<{
            slug: string;
            latestVersion: number;
            isAccepting: boolean;
            definition: unknown;
          }>`
            SELECT slug, "latestVersion", "isAccepting", definition
              FROM job_runtime.read_gateway_form_push(${formId}::uuid)
          `.execute(database)
        ).rows[0];
        return row === undefined
          ? null
          : ({
              slug: row.slug,
              latestVersion: Number(row.latestVersion),
              isAccepting: row.isAccepting,
              definition: row.definition,
            } satisfies FormPushRow);
      }),

    completePush: (job) =>
      inTransaction(async (database) => {
        await sql`
          SELECT job_runtime.complete_gateway_push(${job.id}::uuid, ${job.version}::bigint)
        `.execute(database);
      }),

    failPush: (job, failure) =>
      inTransaction(async (database) => {
        await sql`
          SELECT job_runtime.fail_gateway_push(
            ${job.id}::uuid, ${job.version}::bigint, ${new Date(failure.now).toISOString()}::timestamptz,
            ${failure.errorKind}::text, ${failure.delaySeconds}::integer, ${GATEWAY_PUSH_MAX_ATTEMPTS}::integer,
            ${failure.permanent}::boolean)
        `.execute(database);
      }),

    recordPendingUploads: (count, oldestCreatedAt) =>
      inTransaction(async (database) => {
        await sql`
          SELECT job_runtime.record_gateway_pending_uploads(${count}::integer, ${oldestCreatedAt}::timestamptz)
        `.execute(database);
      }),

    ...(options.documentStore === undefined
      ? {}
      : {
          documents: documentPort,
          readTripDocsPush: (tripId: string) => readTripDocsPush(tripId),
        }),
  };
};

/** Admin side: the last recorded run, the queue depth and the dead letters. */
export const readGatewayStateRow = (
  persistence: PostgresPersistence<DatabaseShape>,
): Promise<GatewayStateRow | null> =>
  persistence.transaction.runInTransaction(async (context) =>
    persistence.withTransactionContext(context, async (database) => {
      const row = (
        await sql<{
          lastSuccessAt: Date | null;
          lastErrorKind: GatewayStateRow["lastErrorKind"];
          lastErrorDetail: string | null;
          pendingPush: number;
          deadLetterCount: number;
          oldestDeadLetterAgeSeconds: string | number | null;
          pendingUploads: number;
          oldestUploadAgeSeconds: string | number | null;
        }>`
          SELECT "lastSuccessAt", "lastErrorKind", "lastErrorDetail", "pendingPush", "deadLetterCount",
                 "oldestDeadLetterAgeSeconds", "pendingUploads", "oldestUploadAgeSeconds"
            FROM integration.read_gateway_sync_state()
        `.execute(database)
      ).rows[0];
      if (row === undefined) return null;
      return {
        lastSuccessAt: row.lastSuccessAt === null ? null : new Date(row.lastSuccessAt),
        lastErrorKind: row.lastErrorKind,
        lastErrorDetail: row.lastErrorDetail,
        pendingPush: Number(row.pendingPush),
        deadLetterCount: Number(row.deadLetterCount),
        oldestDeadLetterAgeSeconds:
          row.oldestDeadLetterAgeSeconds === null ? null : Number(row.oldestDeadLetterAgeSeconds),
        pendingUploads: Number(row.pendingUploads),
        oldestUploadAgeSeconds:
          row.oldestUploadAgeSeconds === null ? null : Number(row.oldestUploadAgeSeconds),
      };
    }),
  );

/** Admin side: the owner's "retry the dead letters". Returns how many of each kind were put back. */
export const retryGatewayDeadLetters = (
  persistence: PostgresPersistence<DatabaseShape>,
): Promise<GatewayRetryResult> =>
  persistence.transaction.runInTransaction(async (context) =>
    persistence.withTransactionContext(context, async (database) => {
      const row = (
        await sql<{ pushes: number; pulls: number; conversions: number }>`
          SELECT pushes, pulls, conversions FROM integration.retry_gateway_dead_letters()
        `.execute(database)
      ).rows[0];
      return {
        pushes: Number(row?.pushes ?? 0),
        pulls: Number(row?.pulls ?? 0),
        conversions: Number(row?.conversions ?? 0),
      };
    }),
  );
