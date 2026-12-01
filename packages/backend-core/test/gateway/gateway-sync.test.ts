import { describe, expect, it } from "vitest";

import {
  runGatewaySync,
  toGatewayStatus,
  type GatewayLocalPort,
  type GatewayRemotePort,
  type GatewayRunRecord,
  type RemoteSubmission,
} from "../../src/index.js";
import { IntakeFormVersionNotFoundError, IntakeSubmissionError } from "../../src/index.js";
import type { IntakeSubmission } from "../../src/index.js";

const FORM_ID = "11111111-1111-4111-8111-111111111111";
const REMOTE_ROW: RemoteSubmission = {
  id: "22222222-2222-4222-8222-222222222222",
  slug: "contacto",
  version: 1,
  answers: { name: "Cliente Sintético", email: "cliente@example.test" },
  createdAt: "2026-11-30T10:00:00.000Z",
};

/** A fake remote table: rows leave only when deleted. failDeletesOnce simulates a crash after the commit. */
const fakeRemote = (rows: RemoteSubmission[], options: { failDeletesOnce?: boolean } = {}) => {
  let failNextDelete = options.failDeletesOnce ?? false;
  const remote: GatewayRemotePort = {
    listSubmissions: async () => rows.map((row) => ({ ...row })),
    deleteSubmission: async (id) => {
      if (failNextDelete) {
        failNextDelete = false;
        throw new Error("connection reset");
      }
      const index = rows.findIndex((row) => row.id === id);
      if (index !== -1) rows.splice(index, 1);
    },
  };
  return { remote, rows };
};

/** A fake local store that is idempotent by remoteId, like the import function. */
const fakeLocal = (options: { formIds?: Record<string, string> } = {}) => {
  const leads = new Map<string, { leadId: string }>();
  const runs: GatewayRunRecord[] = [];
  const imports: IntakeSubmission[] = [];
  const formIds = options.formIds ?? { contacto: FORM_ID };
  const local: GatewayLocalPort = {
    findFormIdBySlug: async (slug) => formIds[slug] ?? null,
    importSubmission: async (submission) => {
      imports.push(submission);
      if (submission.remoteId.length !== 36) throw new IntakeSubmissionError();
      if (submission.version !== 1) throw new IntakeFormVersionNotFoundError();
      const existing = leads.get(submission.remoteId);
      if (existing) return { leadId: existing.leadId, created: false };
      const leadId = `lead-${leads.size + 1}`;
      leads.set(submission.remoteId, { leadId });
      return { leadId, created: true };
    },
    recordRun: async (run) => {
      runs.push(run);
    },
  };
  return { local, leads, runs, imports };
};

describe("gateway sync pull", () => {
  it("reimport is idempotent across a crash between commit and delete", async () => {
    const { remote, rows } = fakeRemote([REMOTE_ROW], { failDeletesOnce: true });
    const { local, leads, runs } = fakeLocal();

    const first = await runGatewaySync({ remote, local }, 1_000);
    expect(first).toMatchObject({ pulledSubmissions: 0, errors: 1 });
    expect(leads.size).toBe(1);
    expect(rows).toHaveLength(1);
    expect(runs.at(-1)).toMatchObject({ outcome: "FAILED", errorKind: "REMOTE_UNAVAILABLE" });

    const second = await runGatewaySync({ remote, local }, 2_000);
    expect(second).toMatchObject({ pulledSubmissions: 1, errors: 0 });
    expect(leads.size).toBe(1);
    expect(rows).toHaveLength(0);
    expect(runs.at(-1)).toMatchObject({ outcome: "SUCCEEDED", errorKind: null, at: 2_000 });
  });

  it("keeps a submission whose slug has no local form as a dead letter, and never deletes it", async () => {
    const { remote, rows } = fakeRemote([{ ...REMOTE_ROW, slug: "desconhecido" }]);
    const { local, leads, runs } = fakeLocal();

    const result = await runGatewaySync({ remote, local }, 1_000);
    expect(result).toMatchObject({ deadLetters: 1, errors: 0, pulledSubmissions: 0 });
    expect(leads.size).toBe(0);
    expect(rows).toHaveLength(1);
    expect(runs.at(-1)).toMatchObject({ outcome: "SUCCEEDED", deadLetterCount: 1 });
  });

  it("dead-letters a malformed remote id and an unknown form version, and keeps both rows", async () => {
    const { remote, rows } = fakeRemote([
      { ...REMOTE_ROW, id: "nao-e-um-uuid" },
      { ...REMOTE_ROW, id: "33333333-3333-4333-8333-333333333333", version: 9 },
    ]);
    const { local } = fakeLocal();

    const result = await runGatewaySync({ remote, local }, 1_000);
    expect(result).toMatchObject({ deadLetters: 2, errors: 0 });
    expect(rows).toHaveLength(2);
  });

  it("records a failed run without throwing when the remote is unreachable", async () => {
    const remote: GatewayRemotePort = {
      listSubmissions: async () => {
        throw new Error("getaddrinfo ENOTFOUND secret-host");
      },
      deleteSubmission: async () => undefined,
    };
    const { local, runs } = fakeLocal();

    const result = await runGatewaySync({ remote, local }, 1_000);
    expect(result).toMatchObject({ errors: 1, pulledSubmissions: 0 });
    expect(runs).toEqual([
      { at: 1_000, outcome: "FAILED", errorKind: "REMOTE_UNAVAILABLE", deadLetterCount: 0 },
    ]);
    // The error text (which names a host) is never part of the recorded run.
    expect(JSON.stringify(runs)).not.toContain("secret-host");
  });
});

describe("gateway status", () => {
  it("reports the recorded state and no error when the last run succeeded", () => {
    const status = toGatewayStatus(true, {
      lastSuccessAt: new Date("2026-11-30T10:01:00.000Z"),
      lastErrorKind: null,
      deadLetterCount: 0,
    });
    expect(status).toEqual({
      enabled: true,
      lastSuccessAt: "2026-11-30T10:01:00.000Z",
      pendingPush: 0,
      deadLetters: 0,
    });
  });

  it("reports the error kind and an empty success time before the first success", () => {
    expect(
      toGatewayStatus(true, {
        lastSuccessAt: null,
        lastErrorKind: "REMOTE_UNAVAILABLE",
        deadLetterCount: 2,
      }),
    ).toEqual({
      enabled: true,
      lastSuccessAt: null,
      lastError: "REMOTE_UNAVAILABLE",
      pendingPush: 0,
      deadLetters: 2,
    });
    expect(toGatewayStatus(false, null)).toEqual({
      enabled: false,
      lastSuccessAt: null,
      pendingPush: 0,
      deadLetters: 0,
    });
  });
});
