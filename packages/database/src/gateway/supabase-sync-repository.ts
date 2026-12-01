// The remote side of the gateway sync: the Supabase exchange tables, reached with the dedicated travelos_sync
// login (never service_role). The connection string comes from the systemd credential, is never logged, and
// the driver's error text is never surfaced: the sync records error kinds only.

import type { GatewayRemotePort } from "@travelos/backend-core";
import { Pool } from "pg";

export interface SupabaseSyncRepository extends GatewayRemotePort {
  readonly close: () => Promise<void>;
}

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
    listSubmissions: async (limit) => {
      const result = await pool.query<{
        id: string;
        slug: string;
        version: number;
        answers: Record<string, unknown>;
        created_at: Date;
      }>(
        `SELECT id::text AS id, slug, version, answers, created_at
           FROM form_submissions
          ORDER BY created_at, id
          LIMIT $1`,
        [limit],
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
    close: () => pool.end(),
  };
};
