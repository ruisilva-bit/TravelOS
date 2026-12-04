import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ExchangeDeps } from "../../supabase/functions/_shared/deps.ts";
import { webCrypto } from "../../supabase/functions/_shared/crypto.ts";
import { createExchangeDb } from "../../supabase/functions/_shared/exchange-db.ts";
import { handleDownload } from "../../supabase/functions/_shared/download.ts";
import { handleFormDefinition } from "../../supabase/functions/_shared/form-definition.ts";
import { handlePageData } from "../../supabase/functions/_shared/page-data.ts";
import { handlePublicAction } from "../../supabase/functions/_shared/public-action.ts";
import { handleSubmitForm } from "../../supabase/functions/_shared/submit-form.ts";
import { hashToken } from "../../supabase/functions/_shared/token.ts";
import { route } from "../../supabase/functions/_shared/runtime.ts";
import {
  handleUpload,
  MAX_TOKEN_BYTES,
  MAX_UPLOADS_PER_TOKEN,
} from "../../supabase/functions/_shared/upload.ts";
import { MAX_UPLOAD_BYTES as MAX_FILE_BYTES } from "../../supabase/functions/_shared/http.ts";

// Runs the real SQL migration on a disposable PostgreSQL (tests/supabase is picked up by
// tooling/database/run-postgres-integration.mjs). The Edge Function handlers run here against the real
// tables, through the same SQL adapter the Deno entrypoints use, with the connection switched to the
// emulated service_role. Fixture rows are written as the travelos_sync login role, as the CT200 would,
// except where a fixture must reach a table travelos_sync may not write (then the superuser is used).

const repositoryRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const DATABASE = "travelos_supabase_exchange";
const SITE_ORIGIN = "https://propostas.example.com";
const AGENCY_ORIGIN = "https://www.agencia.example.com";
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
  "rate_events",
  "public_documents",
  "public_events",
  "upload_blobs",
  "published_files",
  "public_document_files",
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

const depsFor = (client: Client): ExchangeDeps => ({
  db: createExchangeDb(queryOf(client)),
  crypto: webCrypto,
  turnstile: async (token) => token === CAPTCHA_OK,
  now: () => new Date(),
  siteOrigin: SITE_ORIGIN,
  allowedOrigins: [AGENCY_ORIGIN, SITE_ORIGIN],
  ipHashKey: "synthetic-ip-salt",
});

const jsonPost = (url: string, body: unknown, ip: string) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify(body),
  });

/** A POST whose body is streamed in chunks, so it carries no Content-Length. */
const chunkedPost = (url: string, chunks: Uint8Array[], headers: Record<string, string>) =>
  new Request(url, {
    method: "POST",
    headers,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
    duplex: "half",
  } as RequestInit);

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

/** Stores a file once and links it to a document, the way the CT200 sync publishes trip documents. */
const insertFile = async (
  tokenHash: Buffer,
  filename: string,
  fileId: string = randomUUID(),
): Promise<string> => {
  await admin.query(
    `INSERT INTO published_files (id, filename, mime, bytes)
     VALUES ($1::uuid, $2::text, 'application/pdf', $3::bytea) ON CONFLICT (id) DO NOTHING`,
    [fileId, filename, Buffer.from(PDF_BYTES)],
  );
  await admin.query(
    `INSERT INTO public_document_files (token_hash, file_id) VALUES ($1::bytea, $2::uuid)`,
    [tokenHash, fileId],
  );
  return fileId;
};

const insertImageFile = async (
  tokenHash: Buffer,
  mime: string,
  fileId: string,
  bytes: Uint8Array,
): Promise<void> => {
  await admin.query(
    `INSERT INTO published_files (id, filename, mime, bytes) VALUES ($1::uuid, $2::text, $3::text, $4::bytea)`,
    [fileId, `${fileId}.img`, mime, Buffer.from(bytes)],
  );
  await admin.query(
    `INSERT INTO public_document_files (token_hash, file_id) VALUES ($1::bytea, $2::uuid)`,
    [tokenHash, fileId],
  );
};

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
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(bytes.byteLength),
        "x-turnstile-token": CAPTCHA_OK,
      },
      body: bytes as BodyInit,
    },
  );

const submitBody = (ip: string, name = "Cliente Teste") => ({
  ip,
  body: {
    slug: "contacto",
    answers: { name, email: "cliente@example.com" },
    turnstileToken: CAPTCHA_OK,
  },
});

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
  // Supabase default function privileges also give anon, authenticated and service_role EXECUTE.
  await admin.query(
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role`,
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
      ...[
        "form_definitions",
        "public_documents",
        "published_files",
        "public_document_files",
      ].flatMap((table) => [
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

  it("service_role has only the privileges the functions use", async () => {
    const expected = [
      "form_definitions:SELECT",
      "form_submissions:INSERT",
      "public_document_files:SELECT",
      "published_files:SELECT",
      "public_documents:SELECT",
      "public_documents:UPDATE",
      "public_events:INSERT",
      "public_events:SELECT",
      "rate_events:INSERT",
      "rate_events:SELECT",
      "upload_blobs:INSERT",
      "upload_blobs:SELECT",
    ];
    const result = await admin.query(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants
       WHERE grantee = 'service_role' AND table_schema = 'public'`,
    );
    const actual = result.rows
      .map((row) => `${String(row["table_name"])}:${String(row["privilege_type"])}`)
      .sort();
    expect(actual).toEqual(expected.sort());
  });

  it("the CT200 login is connection-limited and cannot create objects in public", async () => {
    const role = await admin.query(
      `SELECT rolconnlimit FROM pg_roles WHERE rolname = 'travelos_sync'`,
    );
    expect(role.rows[0]?.["rolconnlimit"]).toBe(5);
    const create = await admin.query(
      `SELECT has_schema_privilege('travelos_sync', 'public', 'CREATE') AS allowed`,
    );
    expect(create.rows[0]?.["allowed"]).toBe(false);
  });

  it("purge_stale_exchange is executable by travelos_sync only, not by service_role", async () => {
    const privileges = await admin.query(
      `SELECT has_function_privilege('service_role', 'purge_stale_exchange(timestamptz)', 'EXECUTE') AS service,
              has_function_privilege('anon', 'purge_stale_exchange(timestamptz)', 'EXECUTE') AS anon_role,
              has_function_privilege('travelos_sync', 'purge_stale_exchange(timestamptz)', 'EXECUTE') AS sync`,
    );
    expect(privileges.rows[0]).toEqual({ service: false, anon_role: false, sync: true });
    await expect(service.query(`SELECT purge_stale_exchange(now())`)).rejects.toMatchObject({
      code: "42501",
    });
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

  it("backstop purge removes documents expired or revoked over 30 days ago, with their children", async () => {
    const token = newToken();
    const longAgo = new Date(Date.now() - 40 * 24 * 3600 * 1000);
    const hash = await insertDocument(token, { expiresAt: longAgo });
    await insertFile(hash, "old.pdf");
    await admin.query(
      `INSERT INTO public_events (id, token_hash, kind, payload, clicked_at)
       VALUES (gen_random_uuid(), $1::bytea, 'REQUEST_CHANGES', '{"text":"antigo"}', $2::timestamptz)`,
      [hash, longAgo],
    );
    const purged = await sync.query(`SELECT purge_stale_exchange(now()) AS counts`);
    expect(purged.rows[0]?.["counts"]).toMatchObject({ public_documents: 1, published_files: 1 });
    const left = await admin.query(
      `SELECT (SELECT count(*) FROM public_documents WHERE token_hash = $1::bytea)::int AS docs,
              (SELECT count(*) FROM public_document_files WHERE token_hash = $1::bytea)::int AS files,
              (SELECT count(*) FROM public_events WHERE token_hash = $1::bytea)::int AS events`,
      [hash],
    );
    expect(left.rows[0]).toEqual({ docs: 0, files: 0, events: 0 });
  });

  it("purge turns an expired page into a stub: no payload, no file links, page-data still says when it expired", async () => {
    const token = newToken();
    const expiresAt = new Date(Date.now() - 3600_000);
    const hash = await insertDocument(token, { kind: "TRIP_DOCS", expiresAt });
    await insertFile(hash, "voucher.pdf");
    const live = newToken();
    const liveHash = await insertDocument(live, { kind: "TRIP_DOCS" });
    await insertFile(liveHash, "ainda-vale.pdf");

    const purged = await sync.query(`SELECT purge_stale_exchange(now()) AS counts`);
    expect(purged.rows[0]?.["counts"]).toMatchObject({ expired_documents: 1, published_files: 1 });
    const stub = await admin.query(
      `SELECT kind, payload, latest, expires_at,
              (SELECT count(*) FROM public_document_files WHERE token_hash = $1::bytea)::int AS files
         FROM public_documents WHERE token_hash = $1::bytea`,
      [hash],
    );
    expect(stub.rows[0]).toMatchObject({ kind: "TRIP_DOCS", payload: {}, latest: false, files: 0 });
    expect((stub.rows[0]?.["expires_at"] as Date).getTime()).toBe(expiresAt.getTime());

    const reply = await handlePageData(
      new Request(`${EXCHANGE}/page-data?token=${token}`),
      serviceDeps,
    );
    expect(reply.status).toBe(200);
    const body = (await reply.json()) as {
      kind: string;
      payload: unknown;
      state: { expired: boolean; expiresAt: string };
    };
    expect(body.kind).toBe("TRIP_DOCS");
    expect(body.payload).toBeNull();
    expect(body.state).toMatchObject({ expired: true, expiresAt: expiresAt.toISOString() });
    // The live page keeps its file; running the purge again changes nothing for the stub.
    expect(
      (
        await admin.query(
          `SELECT count(*)::int AS n FROM public_document_files WHERE token_hash = $1::bytea`,
          [liveHash],
        )
      ).rows[0]?.["n"],
    ).toBe(1);
    const again = await sync.query(`SELECT purge_stale_exchange(now()) AS counts`);
    expect(again.rows[0]?.["counts"]).toMatchObject({ expired_documents: 0 });
  });

  it("submit-form stores a valid submission with an HMAC ip_hash and no raw IP", async () => {
    const before = await countRows("form_submissions");
    const { ip, body } = submitBody("203.0.113.20");
    const response = await handleSubmitForm(
      jsonPost(`${EXCHANGE}/submit-form`, body, ip),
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

  it("NUL characters in answers are stripped and stored, never a 500", async () => {
    const { ip, body } = submitBody("203.0.113.23", "Cliente\u0000Teste");
    const response = await handleSubmitForm(
      jsonPost(`${EXCHANGE}/submit-form`, body, ip),
      serviceDeps,
    );
    expect(response.status).toBe(201);
    const stored = await admin.query(
      `SELECT answers->>'name' AS name FROM form_submissions ORDER BY created_at DESC LIMIT 1`,
    );
    expect(stored.rows[0]?.["name"]).toBe("ClienteTeste");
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

  it("submit body over the cap without Content-Length → 413 and nothing stored", async () => {
    const before = await countRows("form_submissions");
    const filler = new Uint8Array(64 * 1024 + 1).fill(0x61);
    const response = await handleSubmitForm(
      chunkedPost(`${EXCHANGE}/submit-form`, [filler], {
        "content-type": "application/json",
        "cf-connecting-ip": "203.0.113.24",
      }),
      serviceDeps,
    );
    expect(response.status).toBe(413);
    expect(await countRows("form_submissions")).toBe(before);
  });

  it("rate limit 6th request → 429, and it survives collection of the submissions", async () => {
    const ip = "203.0.113.22";
    const { body } = submitBody(ip);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const ok = await handleSubmitForm(jsonPost(`${EXCHANGE}/submit-form`, body, ip), serviceDeps);
      expect(ok.status).toBe(201);
    }
    // The CT200 collects and deletes the stored submissions; the ledger must still count them.
    await sync.query(`DELETE FROM form_submissions`);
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
      state: { expired: boolean; expiresAt: string };
    };
    expect(expiredBody.state.expired).toBe(true);
    expect(Number.isNaN(Date.parse(expiredBody.state.expiresAt))).toBe(false);

    const unknown = await snapshot(await pageFor(newToken()));
    expect(unknown.status).toBe(404);
    expect(await snapshot(await pageFor(revoked))).toEqual(unknown);
    expect(await snapshot(await pageFor(purged))).toEqual(unknown);
  });

  it("download of a revoked or expired link is the same constant 404 as an unknown one", async () => {
    const revoked = newToken();
    const expired = newToken();
    const hashRevoked = await insertDocument(revoked, { kind: "TRIP_DOCS", revokedAt: new Date() });
    const hashExpired = await insertDocument(expired, {
      kind: "TRIP_DOCS",
      expiresAt: new Date(Date.now() - 3600_000),
    });
    const fileRevoked = randomUUID();
    const fileExpired = randomUUID();
    await insertFile(hashRevoked, "voucher.pdf", fileRevoked);
    await insertFile(hashExpired, "voucher.pdf", fileExpired);
    const download = (token: string, file: string) =>
      handleDownload(new Request(`${EXCHANGE}/download?token=${token}&file=${file}`), serviceDeps);
    const unknown = await snapshot(await download(newToken(), randomUUID()));
    expect(unknown.status).toBe(404);
    expect(await snapshot(await download(revoked, fileRevoked))).toEqual(unknown);
    expect(await snapshot(await download(expired, fileExpired))).toEqual(unknown);
  });

  it("accept event records clicked_at", async () => {
    const token = newToken();
    await insertDocument(token);
    const before = Date.now();
    const accept = (deps: ExchangeDeps, ip: string, value: string) =>
      handlePublicAction(
        jsonPost(
          `${EXCHANGE}/public-action`,
          { token: value, action: "ACCEPT", turnstileToken: CAPTCHA_OK },
          ip,
        ),
        deps,
      );
    const first = await accept(serviceDeps, "203.0.113.30", token);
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

    const second = await snapshot(await accept(serviceDeps, "203.0.113.31", token));
    expect(second.status).toBe(409);
    const unknown = await snapshot(await accept(serviceDeps, "203.0.113.31", newToken()));
    expect(second.body).toBe(unknown.body);
    expect(second.headers).toEqual(unknown.headers);
  });

  it("concurrent double ACCEPT → exactly one 200", async () => {
    const token = newToken();
    await insertDocument(token);
    const otherService = await connectAs("service_role");
    const accept = (deps: ExchangeDeps, ip: string) =>
      handlePublicAction(
        jsonPost(
          `${EXCHANGE}/public-action`,
          { token, action: "ACCEPT", turnstileToken: CAPTCHA_OK },
          ip,
        ),
        deps,
      );
    const results = await Promise.all([
      accept(serviceDeps, "203.0.113.40"),
      accept(depsFor(otherService), "203.0.113.41"),
    ]);
    expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
    const events = await admin.query(
      `SELECT count(*)::int AS n FROM public_events WHERE token_hash = $1::bytea AND kind = 'ACCEPT'`,
      [Buffer.from(await hashToken(webCrypto, token))],
    );
    expect(Number(events.rows[0]?.["n"])).toBe(1);
  });

  it("per-token event cap: the 21st event → 429 constant body", async () => {
    const token = newToken();
    await insertDocument(token);
    const event = () =>
      handlePublicAction(
        jsonPost(
          `${EXCHANGE}/public-action`,
          {
            token,
            action: "REQUEST_CHANGES",
            payload: { text: "Mudar o hotel" },
            turnstileToken: CAPTCHA_OK,
          },
          "203.0.113.50",
        ),
        serviceDeps,
      );
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      expect((await event()).status).toBe(200);
    }
    const capped = await snapshot(await event());
    expect(capped.status).toBe(429);
    expect(capped.body).toBe(JSON.stringify({ error: "too_many_requests" }));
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

  it("upload: oversize, chunked without length, and fake type are refused and nothing is stored", async () => {
    const token = newToken();
    await insertDocument(token, { acceptedAt: new Date() });
    const before = await countRows("upload_blobs");

    const oversize = new Uint8Array(MAX_FILE_BYTES + 1);
    oversize.set(new TextEncoder().encode("%PDF-"), 0);
    const tooBig = await handleUpload(uploadRequest(token, oversize), serviceDeps);
    expect(tooBig.status).toBe(413);

    const chunked = await handleUpload(
      chunkedPost(
        `${EXCHANGE}/upload?token=${token}&traveller=0&filename=a.pdf`,
        [new Uint8Array(1024).fill(0x25)],
        { "x-turnstile-token": CAPTCHA_OK },
      ),
      serviceDeps,
    );
    expect(chunked.status).toBe(411);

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

  it("per-token 30 MB cap: the fourth 10 MB file → 413", async () => {
    const token = newToken();
    await insertDocument(token, { acceptedAt: new Date() });
    const big = new Uint8Array(MAX_FILE_BYTES);
    big.set(new TextEncoder().encode("%PDF-"), 0);
    for (let index = 0; index < MAX_TOKEN_BYTES / MAX_FILE_BYTES; index += 1) {
      expect((await handleUpload(uploadRequest(token, big), serviceDeps)).status).toBe(201);
    }
    const over = await handleUpload(uploadRequest(token, big), serviceDeps);
    expect(over.status).toBe(413);
  });

  it("per-token upload cap: the 21st upload → 429", async () => {
    const token = newToken();
    await insertDocument(token, { acceptedAt: new Date() });
    for (let index = 0; index < MAX_UPLOADS_PER_TOKEN; index += 1) {
      expect((await handleUpload(uploadRequest(token, PDF_BYTES), serviceDeps)).status).toBe(201);
    }
    const capped = await handleUpload(uploadRequest(token, PDF_BYTES), serviceDeps);
    expect(capped.status).toBe(429);
    expect(await capped.text()).toBe(JSON.stringify({ error: "too_many_requests" }));
  });

  it("download returns a published file as an attachment, RFC 5987 encoded", async () => {
    const token = newToken();
    const hash = await insertDocument(token, { kind: "TRIP_DOCS" });
    const fileId = "0195a6a0-0000-7000-8000-000000000001";
    await insertFile(hash, "voucher (João)'*.pdf", fileId);
    const response = await handleDownload(
      new Request(`${EXCHANGE}/download?token=${token}&file=${fileId}`),
      serviceDeps,
    );
    expect(response.status).toBe(200);
    const disposition = response.headers.get("content-disposition") ?? "";
    expect(disposition.startsWith("attachment;")).toBe(true);
    expect(disposition).toContain("%28Jo%C3%A3o%29%27%2A.pdf");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PDF_BYTES);
  });

  it("download shows a proposal picture inline with its own type and nosniff, only when asked with inline=1", async () => {
    const token = newToken();
    const hash = await insertDocument(token, { kind: "QUOTE" });
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const webp = "0195a6a0-0000-7000-8000-0000000000a1";
    const png1 = "0195a6a0-0000-7000-8000-0000000000a2";
    await insertImageFile(hash, "image/webp", webp, png);
    await insertImageFile(hash, "image/png", png1, png);
    const get = (file: string, query = "") =>
      handleDownload(
        new Request(`${EXCHANGE}/download?token=${token}&file=${file}${query}`),
        serviceDeps,
      );
    const inline = await get(webp, "&inline=1");
    expect(inline.status).toBe(200);
    expect(inline.headers.get("content-type")).toBe("image/webp");
    expect(inline.headers.get("content-disposition")).toBe("inline");
    expect(inline.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await inline.arrayBuffer())).toEqual(png);
    // Without inline=1 an image stays an attachment, like every other published file.
    expect((await get(png1)).headers.get("content-disposition")?.startsWith("attachment;")).toBe(
      true,
    );
    // inline=1 never turns a PDF into an inline page.
    const pdfId = await insertFile(hash, "voucher.pdf");
    const pdf = await get(pdfId, "&inline=1");
    expect(pdf.headers.get("content-disposition")?.startsWith("attachment;")).toBe(true);
  });

  it("form-definition returns the published form publicly cacheable, unknown slug → constant 404", async () => {
    const ok = await handleFormDefinition(
      new Request(`${EXCHANGE}/form-definition?slug=contacto`),
      serviceDeps,
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("public, max-age=60");
    expect(((await ok.json()) as { definition: unknown }).definition).toEqual(CONTACT_FORM);
    const unknown = await snapshot(
      await handleFormDefinition(
        new Request(`${EXCHANGE}/form-definition?slug=nao-existe`),
        serviceDeps,
      ),
    );
    expect(unknown.status).toBe(404);
    const malformed = await snapshot(
      await handleFormDefinition(
        new Request(`${EXCHANGE}/form-definition?slug=..%2Fx`),
        serviceDeps,
      ),
    );
    expect(malformed).toEqual(unknown);
  });

  it("CORS preflight echoes only listed origins: forms accept the agency site, the rest only the public site", async () => {
    const preflight = async (
      handler: Parameters<typeof route>[1],
      scope: "forms" | "public",
      origin?: string,
    ) =>
      route(
        serviceDeps,
        handler,
        scope,
      )(
        new Request(`${EXCHANGE}/x`, {
          method: "OPTIONS",
          headers: origin === undefined ? {} : { origin },
        }),
      );
    const forms = await preflight(handleFormDefinition, "forms", AGENCY_ORIGIN);
    expect(forms.status).toBe(204);
    expect(forms.headers.get("access-control-allow-origin")).toBe(AGENCY_ORIGIN);
    expect(forms.headers.get("access-control-max-age")).toBe("600");
    expect(forms.headers.get("vary")).toBe("origin");
    expect(
      (await preflight(handleFormDefinition, "forms", SITE_ORIGIN)).headers.get(
        "access-control-allow-origin",
      ),
    ).toBe(SITE_ORIGIN);
    for (const origin of ["https://evil.example.com", undefined]) {
      const refused = await preflight(handleFormDefinition, "forms", origin);
      expect(refused.headers.get("access-control-allow-origin")).toBeNull();
      expect(refused.headers.get("vary")).toBe("origin");
    }
    const page = await preflight(handlePageData, "public", AGENCY_ORIGIN);
    expect(page.headers.get("access-control-allow-origin")).toBeNull();
    expect(
      (await preflight(handlePageData, "public", SITE_ORIGIN)).headers.get(
        "access-control-allow-origin",
      ),
    ).toBe(SITE_ORIGIN);
  });

  it("answers carry the echoed origin per endpoint scope", async () => {
    const withOrigin = (url: string, origin: string) => new Request(url, { headers: { origin } });
    const form = await handleFormDefinition(
      withOrigin(`${EXCHANGE}/form-definition?slug=nao-existe`, AGENCY_ORIGIN),
      serviceDeps,
    );
    expect(form.headers.get("access-control-allow-origin")).toBe(AGENCY_ORIGIN);
    const page = await handlePageData(
      withOrigin(`${EXCHANGE}/page-data?token=${"a".repeat(43)}`, AGENCY_ORIGIN),
      serviceDeps,
    );
    expect(page.headers.get("access-control-allow-origin")).toBeNull();
  });
});
