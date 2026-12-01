import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ExchangeDeps } from "../../supabase/functions/_shared/deps.ts";
import { webCrypto } from "../../supabase/functions/_shared/crypto.ts";
import { createExchangeDb } from "../../supabase/functions/_shared/exchange-db.ts";
import { handleDownload } from "../../supabase/functions/_shared/download.ts";
import { handlePageData } from "../../supabase/functions/_shared/page-data.ts";
import { handlePublicAction } from "../../supabase/functions/_shared/public-action.ts";
import { handleSubmitForm } from "../../supabase/functions/_shared/submit-form.ts";
import { hashToken } from "../../supabase/functions/_shared/token.ts";
import { handleUpload, MAX_FILE_BYTES } from "../../supabase/functions/_shared/upload.ts";

// Runs the real SQL migration on a disposable PostgreSQL (tests/supabase is picked up by
// tooling/database/run-postgres-integration.mjs). The Edge Function handlers run here against the real
// tables, through the same SQL adapter the Deno entrypoints use, with the connection switched to the
// emulated service_role. Fixture rows are written as the travelos_sync login role, as the CT200 would.

const repositoryRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const DATABASE = "travelos_supabase_exchange";
const SITE_ORIGIN = "https://propostas.example.com";
const EXCHANGE = "https://exchange.example.test/functions/v1";
const CAPTCHA_OK = "captcha-ok";
const PDF_BYTES = new TextEncoder().encode("%PDF-1.7\n% synthetic test document\n");
const CONTACT_FORM = {
  fields: [
    { key: "name", type: "text", required: true },
    { key: "email", type: "text", required: true },
  ],
};
const TABLES = [
  "form_definitions",
  "form_submissions",
  "public_documents",
  "public_events",
  "upload_blobs",
  "published_files",
] as const;

const requiredEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required (run through the PostgreSQL runner)`);
  return value;
};

const connectionOptions = () => ({
  host: requiredEnv("PGHOST"),
  port: Number(requiredEnv("PGPORT")),
  user: "postgres",
  database: DATABASE,
});

const opened: Client[] = [];
const connectAs = async (role?: "anon" | "service_role" | "travelos_sync"): Promise<Client> => {
  const client = new Client(connectionOptions());
  await client.connect();
  opened.push(client);
  if (role) await client.query(`SET ROLE ${role}`);
  return client;
};

const queryOf =
  (client: Client) =>
  async (text: string, params: readonly unknown[]): Promise<readonly Record<string, unknown>[]> =>
    (await client.query(text, [...params])).rows;

const depsFor = (client: Client, now: () => Date = () => new Date()): ExchangeDeps => ({
  db: createExchangeDb(queryOf(client)),
  crypto: webCrypto,
  turnstile: async (token) => token === CAPTCHA_OK,
  now,
  siteOrigin: SITE_ORIGIN,
  ipHashKey: "synthetic-ip-salt",
});

const jsonPost = (url: string, body: unknown, ip: string) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify(body),
  });

const snapshot = async (response: Response) => ({
  status: response.status,
  headers: [...response.headers.entries()],
  body: await response.text(),
});

const newToken = (): string => randomBytes(32).toString("base64url");

let admin: Client;
let anon: Client;
let service: Client;
let sync: Client;
let serviceDeps: ExchangeDeps;

interface DocumentOptions {
  kind?: "QUOTE" | "TRIP_DOCS";
  latest?: boolean;
  expiresAt?: Date;
  revokedAt?: Date | null;
  acceptedAt?: Date | null;
}

const insertDocument = async (token: string, options: DocumentOptions = {}): Promise<Buffer> => {
  const hash = Buffer.from(await hashToken(webCrypto, token));
  const expires = options.expiresAt ?? new Date(Date.now() + 30 * 24 * 3600 * 1000);
  await sync.query(
    `INSERT INTO public_documents (token_hash, kind, payload, latest, expires_at, revoked_at, accepted_at)
     VALUES ($1::bytea, $2::text, $3::jsonb, $4::boolean, $5::timestamptz, $6::timestamptz, $7::timestamptz)`,
    [
      hash,
      options.kind ?? "QUOTE",
      JSON.stringify({ title: "Proposta synthetic", total: "1000.00" }),
      options.latest ?? true,
      expires,
      options.revokedAt ?? null,
      options.acceptedAt ?? null,
    ],
  );
  return hash;
};

const countRows = async (table: string, client: Client = admin): Promise<number> => {
  const result = await client.query(`SELECT count(*)::int AS n FROM ${table}`);
  return Number(result.rows[0]?.n);
};

const uploadRequest = (token: string, bytes: Uint8Array, filename = "passaporte.pdf") =>
  new Request(
    `${EXCHANGE}/upload?token=${token}&traveller=0&filename=${encodeURIComponent(filename)}`,
    {
      method: "POST",
      headers: { "content-type": "application/octet-stream", "x-turnstile-token": CAPTCHA_OK },
      body: bytes as BodyInit,
    },
  );

beforeAll(async () => {
  const bootstrap = new Client({ ...connectionOptions(), database: "postgres" });
  await bootstrap.connect();
  await bootstrap.query(`DROP DATABASE IF EXISTS ${DATABASE}`);
  await bootstrap.query(`CREATE DATABASE ${DATABASE}`);
  // Emulated Supabase roles. anon/authenticated/service_role exist on a real Supabase project.
  await bootstrap.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'travelos_sync') THEN CREATE ROLE travelos_sync NOLOGIN; END IF;
    END $$;
  `);
  await bootstrap.end();

  admin = await connectAs();
  // Supabase default privileges hand anon full table rights; the migration must take them back.
  await admin.query(`GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role`);
  await admin.query(
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role`,
  );
  const migration = await readFile(
    path.join(repositoryRoot, "supabase/migrations/0001_exchange.sql"),
    "utf8",
  );
  await admin.query(migration);

  anon = await connectAs("anon");
  service = await connectAs("service_role");
  sync = await connectAs("travelos_sync");
  serviceDeps = depsFor(service);

  await sync.query(
    `INSERT INTO form_definitions (slug, version, definition) VALUES ('contacto', 1, $1::jsonb)`,
    [JSON.stringify(CONTACT_FORM)],
  );
});

afterAll(async () => {
  await Promise.all(opened.map((client) => client.end()));
});

describe("Supabase exchange schema", () => {
  it("anon cannot select or insert any table directly", async () => {
    for (const table of TABLES) {
      await expect(anon.query(`SELECT count(*) FROM ${table}`)).rejects.toMatchObject({
        code: "42501",
      });
      await expect(anon.query(`INSERT INTO ${table} DEFAULT VALUES`)).rejects.toMatchObject({
        code: "42501",
      });
    }
  });

  it("travelos_sync privileges exactly as listed", async () => {
    // Read-and-purge tables: SELECT and DELETE. Push tables: INSERT/UPDATE/DELETE plus SELECT, which
    // PostgreSQL requires for UPDATE and DELETE statements that filter on a column.
    const expected = [
      ...["form_submissions", "public_events", "upload_blobs"].flatMap((table) => [
        `${table}:DELETE`,
        `${table}:SELECT`,
      ]),
      ...["form_definitions", "public_documents", "published_files"].flatMap((table) => [
        `${table}:DELETE`,
        `${table}:INSERT`,
        `${table}:SELECT`,
        `${table}:UPDATE`,
      ]),
    ].sort();
    const result = await admin.query(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants
       WHERE grantee = 'travelos_sync' AND table_schema = 'public'`,
    );
    const actual = result.rows
      .map((row) => `${String(row["table_name"])}:${String(row["privilege_type"])}`)
      .sort();
    expect(actual).toEqual(expected);
    const emulatedPublicRoles = await admin.query(
      `SELECT count(*)::int AS n FROM information_schema.role_table_grants
       WHERE grantee IN ('anon', 'authenticated') AND table_schema = 'public'`,
    );
    expect(Number(emulatedPublicRoles.rows[0]?.["n"])).toBe(0);
  });

  it("purge_stale_exchange removes rows older than 30 days and only for travelos_sync", async () => {
    const hash = Buffer.from(await hashToken(webCrypto, newToken()));
    await admin.query(
      `INSERT INTO upload_blobs (id, token_hash, traveller_index, filename, mime, bytes, created_at)
       VALUES (gen_random_uuid(), $1::bytea, 0, 'antigo.pdf', 'application/pdf', $2::bytea, now() - interval '31 days'),
              (gen_random_uuid(), $1::bytea, 1, 'recente.pdf', 'application/pdf', $2::bytea, now() - interval '1 day')`,
      [hash, Buffer.from(PDF_BYTES)],
    );
    await expect(anon.query(`SELECT purge_stale_exchange(now())`)).rejects.toMatchObject({
      code: "42501",
    });
    const purged = await sync.query(`SELECT purge_stale_exchange(now()) AS counts`);
    expect(purged.rows[0]?.["counts"]).toMatchObject({ upload_blobs: 1 });
    const remaining = await admin.query(
      `SELECT filename FROM upload_blobs WHERE token_hash = $1::bytea`,
      [hash],
    );
    expect(remaining.rows.map((row) => row["filename"])).toEqual(["recente.pdf"]);
  });

  it("submit-form stores a valid submission with an HMAC ip_hash and no raw IP", async () => {
    const before = await countRows("form_submissions");
    const response = await handleSubmitForm(
      jsonPost(
        `${EXCHANGE}/submit-form`,
        {
          slug: "contacto",
          answers: { name: "Cliente Teste", email: "cliente@example.com" },
          turnstileToken: CAPTCHA_OK,
        },
        "203.0.113.20",
      ),
      serviceDeps,
    );
    expect(response.status).toBe(201);
    expect(await countRows("form_submissions")).toBe(before + 1);
    const stored = await admin.query(
      `SELECT ip_hash, answers FROM form_submissions ORDER BY created_at DESC LIMIT 1`,
    );
    expect(String(stored.rows[0]?.["ip_hash"])).toMatch(/^[0-9a-f]{64}$/u);
    expect(JSON.stringify(stored.rows[0])).not.toContain("203.0.113.20");
  });

  it("Turnstile failure → 400 nothing stored", async () => {
    const before = await countRows("form_submissions");
    const response = await handleSubmitForm(
      jsonPost(
        `${EXCHANGE}/submit-form`,
        {
          slug: "contacto",
          answers: { name: "Cliente Teste", email: "cliente@example.com" },
          turnstileToken: "bot",
        },
        "203.0.113.21",
      ),
      serviceDeps,
    );
    expect(response.status).toBe(400);
    expect(await countRows("form_submissions")).toBe(before);
  });

  it("rate limit 6th request → 429", async () => {
    const ip = "203.0.113.22";
    const body = {
      slug: "contacto",
      answers: { name: "Cliente Teste", email: "cliente@example.com" },
      turnstileToken: CAPTCHA_OK,
    };
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const ok = await handleSubmitForm(jsonPost(`${EXCHANGE}/submit-form`, body, ip), serviceDeps);
      expect(ok.status).toBe(201);
    }
    const limited = await handleSubmitForm(
      jsonPost(`${EXCHANGE}/submit-form`, body, ip),
      serviceDeps,
    );
    expect(limited.status).toBe(429);
  });

  it("superseded/expired/revoked token → page-data latest:false/expired/404 constant", async () => {
    const superseded = newToken();
    const expired = newToken();
    const revoked = newToken();
    const purged = newToken();
    await insertDocument(superseded, { latest: false });
    await insertDocument(expired, { expiresAt: new Date(Date.now() - 3600_000) });
    await insertDocument(revoked, { revokedAt: new Date() });
    await insertDocument(purged);
    await sync.query(`DELETE FROM public_documents WHERE token_hash = $1::bytea`, [
      Buffer.from(await hashToken(webCrypto, purged)),
    ]);

    const pageFor = (token: string) =>
      handlePageData(new Request(`${EXCHANGE}/page-data?token=${token}`), serviceDeps);

    const supersededBody = (await (await pageFor(superseded)).json()) as {
      state: { latest: boolean };
    };
    expect(supersededBody.state.latest).toBe(false);

    const expiredBody = (await (await pageFor(expired)).json()) as {
      state: { expired: boolean };
    };
    expect(expiredBody.state.expired).toBe(true);

    const unknown = await snapshot(await pageFor(newToken()));
    expect(unknown.status).toBe(404);
    expect(await snapshot(await pageFor(revoked))).toEqual(unknown);
    expect(await snapshot(await pageFor(purged))).toEqual(unknown);
  });

  it("accept event records clicked_at", async () => {
    const token = newToken();
    await insertDocument(token);
    const before = Date.now();
    const accept = () =>
      handlePublicAction(
        jsonPost(
          `${EXCHANGE}/public-action`,
          { token, action: "ACCEPT", turnstileToken: CAPTCHA_OK },
          "203.0.113.30",
        ),
        serviceDeps,
      );
    const first = await accept();
    expect(first.status).toBe(200);
    const after = Date.now();

    const hash = Buffer.from(await hashToken(webCrypto, token));
    const events = await admin.query(
      `SELECT clicked_at FROM public_events WHERE token_hash = $1::bytea AND kind = 'ACCEPT'`,
      [hash],
    );
    expect(events.rows).toHaveLength(1);
    const clickedAt = (events.rows[0]?.["clicked_at"] as Date).getTime();
    expect(clickedAt).toBeGreaterThanOrEqual(before - 1000);
    expect(clickedAt).toBeLessThanOrEqual(after + 1000);

    const second = await snapshot(await accept());
    expect(second.status).toBe(409);
    const unknown = await snapshot(
      await handlePublicAction(
        jsonPost(
          `${EXCHANGE}/public-action`,
          { token: newToken(), action: "ACCEPT", turnstileToken: CAPTCHA_OK },
          "203.0.113.31",
        ),
        serviceDeps,
      ),
    );
    expect(second.body).toBe(unknown.body);
    expect(second.headers).toEqual(unknown.headers);
  });

  it("accepted proposal takes traveller data, and a superseded one refuses changes", async () => {
    const token = newToken();
    await insertDocument(token, { acceptedAt: new Date() });
    const travellers = [
      {
        name: "Cliente Teste",
        birthDate: "1980-02-29",
        nationality: "pt",
        documentType: "CC",
        documentNumber: "00000000",
        documentExpiry: "2031-01-01",
      },
    ];
    const data = await handlePublicAction(
      jsonPost(
        `${EXCHANGE}/public-action`,
        { token, action: "TRAVELLER_DATA", payload: { travellers }, turnstileToken: CAPTCHA_OK },
        "203.0.113.32",
      ),
      serviceDeps,
    );
    expect(data.status).toBe(200);

    const superseded = newToken();
    await insertDocument(superseded, { latest: false });
    const refused = await handlePublicAction(
      jsonPost(
        `${EXCHANGE}/public-action`,
        {
          token: superseded,
          action: "REQUEST_CHANGES",
          payload: { text: "Mudar o hotel" },
          turnstileToken: CAPTCHA_OK,
        },
        "203.0.113.33",
      ),
      serviceDeps,
    );
    expect(refused.status).toBe(409);
  });

  it("rejects oversize and fake type", async () => {
    const token = newToken();
    await insertDocument(token, { acceptedAt: new Date() });
    const before = await countRows("upload_blobs");

    const oversize = new Uint8Array(MAX_FILE_BYTES + 1);
    oversize.set(new TextEncoder().encode("%PDF-"), 0);
    const tooBig = await handleUpload(uploadRequest(token, oversize), serviceDeps);
    expect(tooBig.status).toBe(413);

    const fake = await handleUpload(
      uploadRequest(token, new TextEncoder().encode("not really a PDF"), "fake.pdf"),
      serviceDeps,
    );
    expect(fake.status).toBe(415);
    expect(await countRows("upload_blobs")).toBe(before);

    const real = await handleUpload(uploadRequest(token, PDF_BYTES), serviceDeps);
    expect(real.status).toBe(201);
    const stored = await admin.query(
      `SELECT mime FROM upload_blobs ORDER BY created_at DESC LIMIT 1`,
    );
    expect(stored.rows[0]?.["mime"]).toBe("application/pdf");
  });

  it("download returns a published file as an attachment only for a live token", async () => {
    const token = newToken();
    const hash = await insertDocument(token, { kind: "TRIP_DOCS" });
    const fileId = "0195a6a0-0000-7000-8000-000000000001";
    await sync.query(
      `INSERT INTO published_files (id, token_hash, filename, mime, bytes) VALUES ($1::uuid, $2::bytea, 'voucher.pdf', 'application/pdf', $3::bytea)`,
      [fileId, hash, Buffer.from(PDF_BYTES)],
    );
    const response = await handleDownload(
      new Request(`${EXCHANGE}/download?token=${token}&file=${fileId}`),
      serviceDeps,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")?.startsWith("attachment;")).toBe(true);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PDF_BYTES);

    const wrongFile = await handleDownload(
      new Request(`${EXCHANGE}/download?token=${token}&file=0195a6a0-0000-7000-8000-000000000999`),
      serviceDeps,
    );
    expect(wrongFile.status).toBe(404);
  });
});
