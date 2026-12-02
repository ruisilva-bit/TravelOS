// SQL adapter for ExchangeDb. It takes any parameterised query function, so the same statements run on
// node-pg in the Vitest suite and on postgres.js in the Deno Edge Functions. Every statement is a single
// statement, which keeps each rule atomic without an explicit transaction.
import type {
  DocumentRecord,
  EventRecord,
  ExchangeDb,
  FormDefinitionRecord,
  PublishedFileRecord,
  SubmissionRecord,
  UploadRecord,
} from "./db.ts";

export type SqlRow = Record<string, unknown>;
export type SqlQuery = (text: string, params: readonly unknown[]) => Promise<readonly SqlRow[]>;

const asDate = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const asBytes = (value: unknown): Uint8Array =>
  value instanceof Uint8Array ? value : new Uint8Array(value as ArrayBuffer);

const mapDocument = (row: SqlRow): DocumentRecord => ({
  tokenHash: asBytes(row["token_hash"]),
  kind: row["kind"] === "TRIP_DOCS" ? "TRIP_DOCS" : "QUOTE",
  payload: row["payload"],
  latest: row["latest"] === true,
  expiresAt: asDate(row["expires_at"]),
  revokedAt: row["revoked_at"] === null ? null : asDate(row["revoked_at"]),
  acceptedAt: row["accepted_at"] === null ? null : asDate(row["accepted_at"]),
});

export const createExchangeDb = (query: SqlQuery): ExchangeDb => ({
  async getFormDefinition(slug): Promise<FormDefinitionRecord | null> {
    const rows = await query(
      `SELECT slug, version, definition FROM form_definitions WHERE slug = $1::text`,
      [slug],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : {
          slug: String(row["slug"]),
          version: Number(row["version"]),
          definition: row["definition"],
        };
  },

  async countRateEvents(ipHash, bucket, since): Promise<number> {
    const rows = await query(
      `SELECT count(*)::int AS n FROM rate_events
       WHERE ip_hash = $1::text AND bucket = $2::text AND created_at >= $3::timestamptz`,
      [ipHash, bucket, since],
    );
    return Number(rows[0]?.["n"] ?? 0);
  },

  async recordRateEvent(ipHash, bucket, createdAt): Promise<void> {
    await query(
      `INSERT INTO rate_events (ip_hash, bucket, created_at) VALUES ($1::text, $2::text, $3::timestamptz)`,
      [ipHash, bucket, createdAt],
    );
  },

  async countEvents(tokenHash): Promise<number> {
    const rows = await query(
      `SELECT count(*)::int AS n FROM public_events WHERE token_hash = $1::bytea`,
      [tokenHash],
    );
    return Number(rows[0]?.["n"] ?? 0);
  },

  async countUploads(tokenHash): Promise<number> {
    const rows = await query(
      `SELECT count(*)::int AS n FROM upload_blobs WHERE token_hash = $1::bytea`,
      [tokenHash],
    );
    return Number(rows[0]?.["n"] ?? 0);
  },

  async insertSubmission(row: SubmissionRecord): Promise<void> {
    await query(
      `INSERT INTO form_submissions (id, slug, version, answers, ip_hash, created_at)
       VALUES ($1::uuid, $2::text, $3::integer, $4::jsonb, $5::text, $6::timestamptz)`,
      [row.id, row.slug, row.version, JSON.stringify(row.answers), row.ipHash, row.createdAt],
    );
  },

  async getDocument(tokenHash): Promise<DocumentRecord | null> {
    const rows = await query(
      `SELECT token_hash, kind, payload, latest, expires_at, revoked_at, accepted_at
       FROM public_documents WHERE token_hash = $1::bytea`,
      [tokenHash],
    );
    const row = rows[0];
    return row === undefined ? null : mapDocument(row);
  },

  async insertEvent(row: EventRecord): Promise<boolean> {
    const payload = JSON.stringify(row.payload);
    if (row.kind === "ACCEPT") {
      // The accept itself and its event are one statement, so a second click finds accepted_at set.
      const rows = await query(
        `WITH accepted AS (
           UPDATE public_documents SET accepted_at = $3::timestamptz
           WHERE token_hash = $2::bytea AND kind = 'QUOTE' AND latest AND revoked_at IS NULL
             AND expires_at > $3::timestamptz AND accepted_at IS NULL
           RETURNING token_hash)
         INSERT INTO public_events (id, token_hash, kind, payload, clicked_at)
         SELECT $1::uuid, token_hash, 'ACCEPT', $4::jsonb, $3::timestamptz FROM accepted
         RETURNING id`,
        [row.id, row.tokenHash, row.clickedAt, payload],
      );
      return rows.length === 1;
    }
    // REQUEST_CHANGES needs an unaccepted proposal; TRAVELLER_DATA needs an accepted one.
    const rows = await query(
      `INSERT INTO public_events (id, token_hash, kind, payload, clicked_at)
       SELECT $1::uuid, d.token_hash, $5::text, $4::jsonb, $3::timestamptz
       FROM public_documents d
       WHERE d.token_hash = $2::bytea AND d.kind = 'QUOTE' AND d.latest AND d.revoked_at IS NULL
         AND d.expires_at > $3::timestamptz AND (d.accepted_at IS NOT NULL) = $6::boolean
       RETURNING id`,
      [row.id, row.tokenHash, row.clickedAt, payload, row.kind, row.kind === "TRAVELLER_DATA"],
    );
    return rows.length === 1;
  },

  async getUploadedBytes(tokenHash): Promise<number> {
    const rows = await query(
      `SELECT COALESCE(SUM(octet_length(bytes)), 0)::bigint AS total FROM upload_blobs WHERE token_hash = $1::bytea`,
      [tokenHash],
    );
    return Number(rows[0]?.["total"] ?? 0);
  },

  async insertUpload(row: UploadRecord, totalCapBytes: number): Promise<boolean> {
    const rows = await query(
      `WITH doc AS (
         SELECT token_hash FROM public_documents
         WHERE token_hash = $2::bytea AND kind = 'QUOTE' AND latest AND revoked_at IS NULL
           AND expires_at > $9::timestamptz AND accepted_at IS NOT NULL),
       used AS (
         SELECT COALESCE(SUM(octet_length(bytes)), 0)::bigint AS total FROM upload_blobs
         WHERE token_hash = $2::bytea)
       INSERT INTO upload_blobs (id, token_hash, traveller_index, filename, mime, bytes, created_at)
       SELECT $1::uuid, doc.token_hash, $3::integer, $4::text, $5::text, $6::bytea, $9::timestamptz
       FROM doc CROSS JOIN used
       WHERE used.total + $7::bigint <= $8::bigint
       RETURNING id`,
      [
        row.id,
        row.tokenHash,
        row.travellerIndex,
        row.filename,
        row.mime,
        row.bytes,
        row.bytes.byteLength,
        totalCapBytes,
        row.createdAt,
      ],
    );
    return rows.length === 1;
  },

  async getPublishedFile(tokenHash, fileId): Promise<PublishedFileRecord | null> {
    const rows = await query(
      `SELECT file.filename, file.mime, file.bytes
         FROM published_files AS file
         JOIN public_document_files AS link ON link.file_id = file.id
        WHERE link.token_hash = $1::bytea AND file.id = $2::uuid`,
      [tokenHash, fileId],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : {
          filename: String(row["filename"]),
          mime: String(row["mime"]),
          bytes: asBytes(row["bytes"]),
        };
  },
});
