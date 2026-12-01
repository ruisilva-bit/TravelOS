// The remote side of the gateway sync: the Supabase exchange tables, reached with the dedicated travelos_sync
// login (never service_role). The connection string comes from the systemd credential, is never logged, and
// the driver's error text is never surfaced: the sync records error kinds only.

import type { GatewayRemotePort } from "@travelos/backend-core";
import { Pool } from "pg";

export interface SupabaseSyncRepository extends GatewayRemotePort {
  readonly close: () => Promise<void>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
/** Only well-formed ids reach the uuid[] cast: a malformed dead-letter ref must not break every listing. */
const validIds = (ids: readonly string[]): string[] => ids.filter((id) => UUID_PATTERN.test(id));

export const createSupabaseSyncRepository = (connectionString: string): SupabaseSyncRepository => {
  // One connection: the sync runs one submission at a time, and travelos_sync allows five in total.
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 10_000,
  });
  // An idle client error must not crash the worker; the next query reports the failure as a kind.
  pool.on("error", () => undefined);

  return {
    listSubmissions: async (limit, skipIds) => {
      const result = await pool.query<{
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
      await pool.query(`DELETE FROM form_submissions WHERE id = $1::uuid`, [id]);
    },

    // TRAVELLER_DATA events stay remote (Task 10), so they are never listed here.
    listEvents: async (limit, skipIds) => {
      const result = await pool.query<{
        id: string;
        token_hash: string;
        kind: "ACCEPT" | "REQUEST_CHANGES";
        payload: Record<string, unknown>;
        clicked_at: Date;
      }>(
        `SELECT id::text AS id, encode(token_hash, 'hex') AS token_hash, kind, payload, clicked_at
           FROM public_events
          WHERE kind IN ('ACCEPT', 'REQUEST_CHANGES') AND id <> ALL($2::uuid[])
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
      await pool.query(`DELETE FROM public_events WHERE id = $1::uuid`, [id]);
    },

    // accepted_at follows the local truth: a click the CT200 refused must not leave the page showing
    // "accepted". Events are collected before pushing in each run, so an accepted click is applied locally
    // first and the push then carries it.
    putDocument: async (document) => {
      await pool.query(
        `INSERT INTO public_documents (token_hash, kind, payload, latest, expires_at, revoked_at, accepted_at)
         VALUES (decode($1, 'hex'), 'QUOTE', $2::jsonb, $3::boolean, $4::timestamptz, NULL, $5::timestamptz)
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
        ],
      );
    },
    deleteDocument: async (tokenHash) => {
      await pool.query(`DELETE FROM public_documents WHERE token_hash = decode($1, 'hex')`, [
        tokenHash,
      ]);
    },
    putFormDefinition: async (form) => {
      await pool.query(
        `INSERT INTO form_definitions (slug, version, definition, published_at)
         VALUES ($1, $2::integer, $3::jsonb, now())
         ON CONFLICT (slug) DO UPDATE
           SET version = EXCLUDED.version, definition = EXCLUDED.definition, published_at = now()`,
        [form.slug, form.version, JSON.stringify(form.definition)],
      );
    },
    deleteFormDefinition: async (slug) => {
      await pool.query(`DELETE FROM form_definitions WHERE slug = $1`, [slug]);
    },
    purgeStale: async (now) => {
      await pool.query(`SELECT purge_stale_exchange($1::timestamptz)`, [
        new Date(now).toISOString(),
      ]);
    },
    close: () => pool.end(),
  };
};
