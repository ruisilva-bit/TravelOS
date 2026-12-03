import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";

import {
  classifyRemoteError,
  classifyRemoteErrorDetail,
  remotePoolConfig,
  RemoteUnavailableError,
} from "../../src/gateway/supabase-sync-repository.js";

const directory = mkdtempSync(path.join(tmpdir(), "travelos-ca-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("website connection settings", () => {
  it("honours sslmode=verify-full and sslrootcert from the URL (CA set, never unverified)", () => {
    const caFile = path.join(directory, "supabase-ca.crt");
    const pem =
      "-----BEGIN CERTIFICATE-----\nc3ludGhldGljLXRlc3QtY2VydGlmaWNhdGU=\n-----END CERTIFICATE-----\n";
    writeFileSync(caFile, pem);
    const url =
      `postgresql://travelos_sync.ref:secret@aws-0-eu-west-1.pooler.supabase.com:5432/postgres` +
      `?sslmode=verify-full&sslrootcert=${caFile}`;
    const parameters = (
      new Client(remotePoolConfig(url)) as unknown as {
        connectionParameters: { ssl: unknown; host: string; user: string };
      }
    ).connectionParameters;
    // Node verifies the chain and the host name unless rejectUnauthorized is set to false: it must not be.
    expect((parameters.ssl as { rejectUnauthorized?: boolean }).rejectUnauthorized).not.toBe(false);
    expect(String((parameters.ssl as { ca?: unknown }).ca)).toContain("BEGIN CERTIFICATE");
    expect(parameters.host).toBe("aws-0-eu-west-1.pooler.supabase.com");
    expect(parameters.user).toBe("travelos_sync.ref");
  });

  it("keeps one connection and bounded timeouts", () => {
    expect(remotePoolConfig("postgresql://u:p@h:5432/postgres")).toMatchObject({
      max: 1,
      statement_timeout: 10_000,
    });
  });
});

describe("sanitized error classes", () => {
  const coded = (code: string, message = "driver text with secret-host") =>
    Object.assign(new Error(message), { code });

  it("maps codes to a fixed class and never carries driver text", () => {
    const cases: [unknown, string | null][] = [
      [coded("SELF_SIGNED_CERT_IN_CHAIN"), "TLS_ERROR"],
      [coded("ERR_TLS_CERT_ALTNAME_INVALID"), "TLS_ERROR"],
      [coded("28P01"), "AUTH_FAILED"],
      [coded("XX000", "Tenant or user not found"), "AUTH_FAILED"],
      [coded("ENOTFOUND"), "HOST_UNREACHABLE"],
      [coded("ECONNREFUSED"), "HOST_UNREACHABLE"],
      [coded("ETIMEDOUT"), "TIMEOUT"],
      [new Error("timeout exceeded when trying to connect"), "TIMEOUT"],
      [coded("ECONNRESET"), "CONNECTION_RESET"],
      [coded("53300"), "TOO_MANY_CONNECTIONS"],
      [coded("08006"), null],
      ["not an error", null],
    ];
    for (const [error, detail] of cases) {
      expect(classifyRemoteErrorDetail(error)).toBe(detail);
    }
    const classified = classifyRemoteError(coded("28P01", "password for secret-host"));
    expect(classified).toBeInstanceOf(RemoteUnavailableError);
    expect(classified.message).toBe("REMOTE_UNAVAILABLE");
    expect((classified as RemoteUnavailableError).detail).toBe("AUTH_FAILED");
    expect(JSON.stringify(classified)).not.toContain("secret-host");
  });
});
