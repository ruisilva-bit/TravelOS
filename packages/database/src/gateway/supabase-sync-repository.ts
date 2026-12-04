// The remote side of the gateway sync: the Supabase exchange tables, reached with the dedicated travelos_sync
// login (never service_role). The connection string comes from the systemd credential, is never logged, and
// the driver's error text is never surfaced: the sync records error kinds only.

import {
  GatewayRemoteRejectedError,
  type GatewayRemotePort,
  type RemoteUploadPort,
} from "@travelos/backend-core";
import { Pool, type PoolClient, type PoolConfig, type QueryResultRow } from "pg";

/** SQLSTATE classes in which the server read the statement and refused it: data, constraint, syntax. */
const REJECTED_CLASSES: readonly string[] = ["21", "22", "23", "42", "44"];

/** A short, fixed class of a connection failure, for the first setup. Never the driver's text. */
export type RemoteErrorDetail =
  | "TLS_ERROR"
  | "AUTH_FAILED"
  | "HOST_UNREACHABLE"
  | "TIMEOUT"
  | "CONNECTION_RESET"
  | "TOO_MANY_CONNECTIONS";

const TLS_CODE =
  /^(ERR_TLS_|ERR_SSL_|ERR_OSSL|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT|UNABLE_TO_(VERIFY|GET)_|HOSTNAME_MISMATCH)/u;
const HOST_CODES: readonly string[] = [
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
];

/**
 * Sorts a driver error into one of the fixed classes above, from its code (and, for two cases that carry no code,
 * its text, which is read here and dropped). Null: nothing recognisable, the kind alone is recorded.
 */
export const classifyRemoteErrorDetail = (error: unknown): RemoteErrorDetail | null => {
  const record =
    typeof error === "object" && error !== null
      ? (error as { code?: unknown; message?: unknown })
      : {};
  const code = typeof record.code === "string" ? record.code : "";
  const message = typeof record.message === "string" ? record.message : "";
  if (TLS_CODE.test(code)) return "TLS_ERROR";
  if (code.startsWith("28") || /tenant or user not found/iu.test(message)) return "AUTH_FAILED";
  if (HOST_CODES.includes(code)) return "HOST_UNREACHABLE";
  if (code === "53300") return "TOO_MANY_CONNECTIONS";
  if (code === "ETIMEDOUT" || /timeout/iu.test(message)) return "TIMEOUT";
  if (code === "ECONNRESET" || code === "EPIPE") return "CONNECTION_RESET";
  return null;
};

/** An unreachable-website error that carries the sanitized class, if there is one. */
export class RemoteUnavailableError extends Error {
  constructor(readonly detail: RemoteErrorDetail | null) {
    super("REMOTE_UNAVAILABLE");
    this.name = "RemoteUnavailableError";
  }
}

/**
 * Turns a driver error into a kind: a statement the website's database refused (retrying the same payload will
 * not help; statement timeout included) versus anything else (connection, DNS, TLS, pool), which is retried.
 * The driver's text is dropped: it can name hosts or values. The second kind keeps a sanitized class.
 */
export const classifyRemoteError = (error: unknown): Error => {
  const code =
    typeof error === "object" && error !== null ? (error as { code?: unknown }).code : null;
  if (
    typeof code === "string" &&
    /^[0-9A-Z]{5}$/u.test(code) &&
    (REJECTED_CLASSES.includes(code.slice(0, 2)) || code === "57014")
  ) {
    return new GatewayRemoteRejectedError();
  }
  return new RemoteUnavailableError(classifyRemoteErrorDetail(error));
};

/**
 * The connection settings of the website database. sslmode and sslrootcert in the URL are honoured by the
 * driver (verify-full with the Supabase CA file gives ssl.ca and rejectUnauthorized true).
 */
export const remotePoolConfig = (connectionString: string): PoolConfig => ({
  connectionString,
  // One connection: the sync runs one submission at a time, and travelos_sync allows five in total.
  max: 1,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
  statement_timeout: 10_000,
});

export interface SupabaseSyncRepository extends GatewayRemotePort {
  readonly close: () => Promise<void>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
/** Only well-formed ids reach the uuid[] cast: a malformed dead-letter ref must not break every listing. */
const validIds = (ids: readonly string[]): string[] => ids.filter((id) => UUID_PATTERN.test(id));

const ORPHAN_FILES_SQL = `DELETE FROM published_files AS file
   WHERE NOT EXISTS (SELECT 1 FROM public_document_files AS link WHERE link.file_id = file.id)`;

export const createSupabaseSyncRepository = (connectionString: string): SupabaseSyncRepository => {
  const pool = new Pool(remotePoolConfig(connectionString));
  // The class of the latest unreachable-website failure, handed to the sync once per run.
  let lastDetail: string | null = null;
  const classify = (error: unknown): Error => {
    const classified = classifyRemoteError(error);
    if (classified instanceof RemoteUnavailableError) lastDetail = classified.detail;
    return classified;
  };
  // An idle client error must not crash the worker; the next query reports the failure as a kind.
  pool.on("error", () => undefined);

  const query = <Row extends QueryResultRow>(text: string, values?: unknown[]) =>
    pool.query<Row>(text, values).catch((error: unknown) => {
      throw classify(error);
    });

  /** Several statements as one unit (the connection is the pool's only one, so nothing interleaves). */
  const transaction = async (work: (client: PoolClient) => Promise<void>): Promise<void> => {
    let client: PoolClient;
    try {
      client = await pool.connect();
    } catch (error) {
      throw classify(error);
    }
    try {
      await client.query("BEGIN");
      await work(client);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw classify(error);
    } finally {
      client.release();
    }
  };

  const uploads: RemoteUploadPort = {
    list: async (limit, skipIds, after) => {
      const result = await query<{
        id: string;
        token_hash: string;
        traveller_index: number;
        filename: string;
        mime: string;
        size_bytes: number;
        created_at: string;
      }>(
        // The timestamp keeps its microseconds as text: the keyset cursor must compare exactly.
        `SELECT id::text AS id, encode(token_hash, 'hex') AS token_hash, traveller_index, filename, mime,
                octet_length(bytes) AS size_bytes,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
           FROM upload_blobs
          WHERE id <> ALL($2::uuid[])
            AND ($3::text IS NULL OR (created_at, id) > ($3::timestamptz, $4::uuid))
          ORDER BY created_at, id
          LIMIT $1`,
        [limit, validIds(skipIds), after?.createdAt ?? null, after?.id ?? null],
      );
      return result.rows.map((row) => ({
        id: row.id,
        tokenHash: row.token_hash,
        travellerIndex: row.traveller_index,
        filename: row.filename,
        mime: row.mime,
        sizeBytes: Number(row.size_bytes),
        createdAt: row.created_at,
      }));
    },
    readBytes: async (id) => {
      const result = await query<{ bytes: Buffer }>(
        `SELECT bytes FROM upload_blobs WHERE id = $1::uuid`,
        [id],
      );
      const row = result.rows[0];
      return row === undefined ? null : new Uint8Array(row.bytes);
    },
    delete: async (id) => {
      await query(`DELETE FROM upload_blobs WHERE id = $1::uuid`, [id]);
    },
    backlog: async () => {
      const result = await query<{ count: string; oldest: Date | null }>(
        `SELECT count(*)::text AS count, min(created_at) AS oldest FROM upload_blobs`,
      );
      const row = result.rows[0];
      return {
        count: Number(row?.count ?? 0),
        oldestCreatedAt: row?.oldest == null ? null : new Date(row.oldest).toISOString(),
      };
    },
  };

  return {
    listSubmissions: async (limit, skipIds) => {
      const result = await query<{
        id: string;
        slug: string;
        version: number;
        answers: Record<string, unknown>;
        created_at: Date;
      }>(
        `SELECT id::text AS id, slug, version, answers, created_at
           FROM form_submissions
          WHERE id <> ALL($2::uuid[])
          ORDER BY created_at, id
          LIMIT $1`,
        [limit, validIds(skipIds)],
      );
      return result.rows.map((row) => ({
        id: row.id,
        slug: row.slug,
        version: row.version,
        answers: row.answers,
        createdAt: new Date(row.created_at).toISOString(),
      }));
    },
    deleteSubmission: async (id) => {
      await query(`DELETE FROM form_submissions WHERE id = $1::uuid`, [id]);
    },

    listEvents: async (limit, skipIds) => {
      const result = await query<{
        id: string;
        token_hash: string;
        kind: "ACCEPT" | "REQUEST_CHANGES" | "TRAVELLER_DATA";
        payload: Record<string, unknown>;
        clicked_at: Date;
      }>(
        `SELECT id::text AS id, encode(token_hash, 'hex') AS token_hash, kind, payload, clicked_at
           FROM public_events
          WHERE kind IN ('ACCEPT', 'REQUEST_CHANGES', 'TRAVELLER_DATA') AND id <> ALL($2::uuid[])
          ORDER BY created_at, id
          LIMIT $1`,
        [limit, validIds(skipIds)],
      );
      return result.rows.map((row) => ({
        id: row.id,
        tokenHash: row.token_hash,
        kind: row.kind,
        payload: row.payload,
        clickedAt: new Date(row.clicked_at).toISOString(),
      }));
    },
    deleteEvent: async (id) => {
      await query(`DELETE FROM public_events WHERE id = $1::uuid`, [id]);
    },

    // accepted_at follows the local truth: a click the CT200 refused must not leave the page showing
    // "accepted". Events are collected before pushing in each run, so an accepted click is applied locally
    // first and the push then carries it.
    putDocument: async (document) => {
      const kind = document.kind ?? "QUOTE";
      const write = async (run: (text: string, values: unknown[]) => Promise<unknown>) => {
        await run(
          `INSERT INTO public_documents (token_hash, kind, payload, latest, expires_at, revoked_at, accepted_at)
           VALUES (decode($1, 'hex'), $6, $2::jsonb, $3::boolean, $4::timestamptz, NULL, $5::timestamptz)
           ON CONFLICT (token_hash) DO UPDATE
             SET payload = EXCLUDED.payload, latest = EXCLUDED.latest, expires_at = EXCLUDED.expires_at,
                 revoked_at = NULL,
                 accepted_at = EXCLUDED.accepted_at`,
          [
            document.tokenHash,
            JSON.stringify(document.payload),
            document.latest,
            document.expiresAt,
            document.acceptedAt,
            kind,
          ],
        );
      };
      if (kind === "QUOTE" && document.files === undefined) {
        await write((text, values) => query(text, values));
        return;
      }
      // A trip-documents page (or a proposal with pictures) and its files change together. Each file is stored once: a link only adds a row
      // in public_document_files, and a file no link shows any more is removed.
      await transaction(async (client) => {
        await write((text, values) => client.query(text, values));
        const files = document.files ?? [];
        const keep = files.map((file) => file.id);
        const existing = new Set(
          (
            await client.query<{ id: string }>(
              `SELECT id::text AS id FROM published_files WHERE id = ANY($1::uuid[])`,
              [keep],
            )
          ).rows.map((row) => row.id),
        );
        for (const file of files) {
          if (existing.has(file.id)) continue;
          await client.query(
            `INSERT INTO published_files (id, filename, mime, bytes) VALUES ($1::uuid, $2, $3, $4)
             ON CONFLICT (id) DO NOTHING`,
            [file.id, file.filename, file.mime, Buffer.from(file.bytes)],
          );
        }
        await client.query(
          `DELETE FROM public_document_files WHERE token_hash = decode($1, 'hex') AND file_id <> ALL($2::uuid[])`,
          [document.tokenHash, keep],
        );
        for (const id of keep) {
          await client.query(
            `INSERT INTO public_document_files (token_hash, file_id) VALUES (decode($1, 'hex'), $2::uuid)
             ON CONFLICT DO NOTHING`,
            [document.tokenHash, id],
          );
        }
        await client.query(ORPHAN_FILES_SQL);
      });
    },
    deleteDocument: async (tokenHash) => {
      // Links first: nothing may stay reachable behind a removed link.
      await transaction(async (client) => {
        await client.query(
          `DELETE FROM public_document_files WHERE token_hash = decode($1, 'hex')`,
          [tokenHash],
        );
        await client.query(`DELETE FROM public_documents WHERE token_hash = decode($1, 'hex')`, [
          tokenHash,
        ]);
        await client.query(ORPHAN_FILES_SQL);
      });
    },
    expireDocument: async (document) => {
      // A stub keeps the kind, the expiry and the accepted time; the payload and the file links go. A revoked
      // row is left revoked (it answers 404 and is deleted by the sync, never turned into a stub).
      await transaction(async (client) => {
        await client.query(
          `INSERT INTO public_documents (token_hash, kind, payload, latest, expires_at, revoked_at, accepted_at)
           VALUES (decode($1, 'hex'), $2, '{}'::jsonb, false, $3::timestamptz, NULL, $4::timestamptz)
           ON CONFLICT (token_hash) DO UPDATE
             SET payload = '{}'::jsonb, latest = false, expires_at = EXCLUDED.expires_at,
                 accepted_at = EXCLUDED.accepted_at`,
          [document.tokenHash, document.kind, document.expiresAt, document.acceptedAt],
        );
        await client.query(
          `DELETE FROM public_document_files WHERE token_hash = decode($1, 'hex')`,
          [document.tokenHash],
        );
        await client.query(ORPHAN_FILES_SQL);
      });
    },
    putFormDefinition: async (form) => {
      await query(
        `INSERT INTO form_definitions (slug, version, definition, published_at)
         VALUES ($1, $2::integer, $3::jsonb, now())
         ON CONFLICT (slug) DO UPDATE
           SET version = EXCLUDED.version, definition = EXCLUDED.definition, published_at = now()`,
        [form.slug, form.version, JSON.stringify(form.definition)],
      );
    },
    deleteFormDefinition: async (slug) => {
      await query(`DELETE FROM form_definitions WHERE slug = $1`, [slug]);
    },
    purgeStale: async (now) => {
      await query(`SELECT purge_stale_exchange($1::timestamptz)`, [new Date(now).toISOString()]);
    },
    uploads,
    takeErrorDetail: () => {
      const detail = lastDetail;
      lastDetail = null;
      return detail;
    },
    close: () => pool.end(),
  };
};
