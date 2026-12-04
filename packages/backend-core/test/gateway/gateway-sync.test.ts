import { describe, expect, it } from "vitest";

import {
  GATEWAY_PULL_BATCH_SIZE,
  GATEWAY_PULL_MAX_FAILURES,
  GatewayRemoteRejectedError,
  GATEWAY_PUSH_MAX_ATTEMPTS,
  GatewayPermanentError,
  gatewayPushDelaySeconds,
  planFormPush,
  planQuotePush,
  publicFormDefinition,
  runGatewaySync,
  createStaffGatewayStatusOperations,
  toGatewayStatus,
  type GatewayEventOutcome,
  type GatewayLocalPort,
  type GatewayPushJob,
  type GatewayRemotePort,
  type GatewayRunRecord,
  type FormPushRow,
  type QuotePushRow,
  type RemoteDocument,
  type RemoteEvent,
  type RemoteFormDefinition,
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
const HASH = "ab".repeat(32);
const EVENT: RemoteEvent = {
  id: "44444444-4444-4444-8444-444444444444",
  tokenHash: HASH,
  kind: "ACCEPT",
  payload: {},
  clickedAt: "2026-11-30T10:00:00.000Z",
};

interface FakeRemote {
  readonly remote: GatewayRemotePort;
  readonly rows: RemoteSubmission[];
  readonly events: RemoteEvent[];
  readonly documents: Map<string, RemoteDocument>;
  readonly forms: Map<string, RemoteFormDefinition>;
  readonly calls: string[];
}

/** A fake remote: rows leave only when deleted. failDeletesOnce simulates a crash after the commit. */
const fakeRemote = (
  initial: {
    rows?: RemoteSubmission[];
    events?: RemoteEvent[];
    failDeletesOnce?: boolean;
    failWrites?: boolean;
    failPurge?: boolean;
  } = {},
): FakeRemote => {
  const rows = initial.rows ?? [];
  const events = initial.events ?? [];
  const documents = new Map<string, RemoteDocument>();
  const forms = new Map<string, RemoteFormDefinition>();
  const calls: string[] = [];
  let failNextDelete = initial.failDeletesOnce ?? false;
  const guardWrite = () => {
    if (initial.failWrites === true) throw new Error("connection reset");
  };
  const remote: GatewayRemotePort = {
    listSubmissions: async (_limit, skip) =>
      rows.filter((row) => !skip.includes(row.id)).map((row) => ({ ...row })),
    deleteSubmission: async (id) => {
      if (failNextDelete) {
        failNextDelete = false;
        throw new Error("connection reset");
      }
      const index = rows.findIndex((row) => row.id === id);
      if (index !== -1) rows.splice(index, 1);
    },
    listEvents: async (_limit, skip) => events.filter((event) => !skip.includes(event.id)),
    deleteEvent: async (id) => {
      if (failNextDelete) {
        failNextDelete = false;
        throw new Error("connection reset");
      }
      const index = events.findIndex((event) => event.id === id);
      if (index !== -1) events.splice(index, 1);
    },
    putDocument: async (document) => {
      guardWrite();
      calls.push("putDocument");
      documents.set(document.tokenHash, document);
    },
    expireDocument: async (document) => {
      guardWrite();
      calls.push("expireDocument");
      const existing = documents.get(document.tokenHash);
      if (existing !== undefined) {
        documents.set(document.tokenHash, {
          ...existing,
          payload: {},
          latest: false,
          expiresAt: document.expiresAt,
        });
      }
    },
    deleteDocument: async (tokenHash) => {
      guardWrite();
      calls.push("deleteDocument");
      documents.delete(tokenHash);
    },
    putFormDefinition: async (form) => {
      guardWrite();
      calls.push("putForm");
      forms.set(form.slug, form);
    },
    deleteFormDefinition: async (slug) => {
      guardWrite();
      calls.push("deleteForm");
      forms.delete(slug);
    },
    purgeStale: async () => {
      if (initial.failPurge === true) throw new Error("timeout");
      calls.push("purge");
    },
  };
  return { remote, rows, events, documents, forms, calls };
};

interface FakeLocalOptions {
  readonly formIds?: Record<string, string>;
  readonly eventOutcome?: GatewayEventOutcome;
  readonly queue?: GatewayPushJob[];
  readonly quoteRows?: Record<string, readonly QuotePushRow[]>;
  readonly formRows?: Record<string, FormPushRow | null>;
  /** Makes importSubmission and applyEvent fail with a local (retryable) error. */
  readonly failLocally?: boolean;
}

/** A fake local store that is idempotent by remoteId, like the import and event functions. */
const fakeLocal = (options: FakeLocalOptions = {}) => {
  const leads = new Map<string, { leadId: string }>();
  const runs: GatewayRunRecord[] = [];
  const imports: IntakeSubmission[] = [];
  const handledEvents = new Map<string, GatewayEventOutcome>();
  const deadLetters: { kind: string; ref: string; errorKind: string }[] = [];
  const failures: {
    job: GatewayPushJob;
    errorKind: string;
    delaySeconds: number;
    permanent: boolean;
  }[] = [];
  const completed: string[] = [];
  const formIds = options.formIds ?? { contacto: FORM_ID };
  const queue = options.queue ?? [];
  const pullFailures = new Map<string, number>();
  const local: GatewayLocalPort = {
    findFormIdBySlug: async (slug) => formIds[slug] ?? null,
    recordPullFailure: async (kind, ref) => {
      const key = `${kind}:${ref}`;
      const attempts = (pullFailures.get(key) ?? 0) + 1;
      pullFailures.set(key, attempts);
      if (attempts >= GATEWAY_PULL_MAX_FAILURES) {
        deadLetters.push({ kind, ref, errorKind: "LOCAL_FAILURES" });
        return true;
      }
      return false;
    },
    importSubmission: async (submission) => {
      if (options.failLocally === true) throw new Error("deadlock detected");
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
    deadLetterRefs: async (kind) =>
      deadLetters.filter((letter) => letter.kind === kind).map((letter) => letter.ref),
    recordDeadLetter: async (kind, ref, errorKind) => {
      if (!deadLetters.some((letter) => letter.kind === kind && letter.ref === ref)) {
        deadLetters.push({ kind, ref, errorKind });
      }
    },
    applyEvent: async (event) => {
      if (options.failLocally === true) throw new Error("deadlock detected");
      if (handledEvents.has(event.id)) return "DUPLICATE";
      const outcome = options.eventOutcome ?? "ACCEPTED";
      handledEvents.set(event.id, outcome);
      return outcome;
    },
    claimPush: async () => queue.splice(0, queue.length),
    readQuotePushRows: async (quoteId) => options.quoteRows?.[quoteId] ?? [],
    readFormPushRow: async (formId) => options.formRows?.[formId] ?? null,
    completePush: async (job) => {
      completed.push(job.id);
    },
    failPush: async (job, failure) => {
      failures.push({ job, ...failure });
    },
  };
  return { local, leads, runs, imports, handledEvents, deadLetters, failures, completed };
};

const quoteRow = (overrides: Partial<QuotePushRow> = {}): QuotePushRow => ({
  tokenHash: HASH,
  payload: { schemaVersion: 1, quote: { number: "ORC-2026-0001" }, totals: {} },
  quoteState: "SENT",
  linkExpiresAt: "2026-12-30T00:00:00.000Z",
  revokedAt: null,
  isLatest: true,
  acceptedAt: null,
  ...overrides,
});

const job = (overrides: Partial<GatewayPushJob> = {}): GatewayPushJob => ({
  id: "55555555-5555-4555-8555-555555555555",
  kind: "QUOTE",
  subjectId: "66666666-6666-4666-8666-666666666666",
  attempts: 0,
  version: "1",
  ...overrides,
});

describe("gateway sync pull of submissions", () => {
  it("reimport is idempotent across a crash between commit and delete", async () => {
    const { remote, rows } = fakeRemote({ rows: [REMOTE_ROW], failDeletesOnce: true });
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

  it("keeps a submission whose slug has no local form as a stored dead letter, and never deletes it", async () => {
    const { remote, rows } = fakeRemote({ rows: [{ ...REMOTE_ROW, slug: "desconhecido" }] });
    const { local, leads, deadLetters } = fakeLocal();

    const result = await runGatewaySync({ remote, local }, 1_000);
    expect(result).toMatchObject({ deadLetters: 1, errors: 0, pulledSubmissions: 0 });
    expect(leads.size).toBe(0);
    expect(rows).toHaveLength(1);
    expect(deadLetters).toEqual([
      { kind: "SUBMISSION", ref: REMOTE_ROW.id, errorKind: "UNKNOWN_FORM" },
    ]);

    // The dead letter is not fetched again: the next run does not count it a second time.
    const again = await runGatewaySync({ remote, local }, 2_000);
    expect(again).toMatchObject({ deadLetters: 0, errors: 0 });
  });

  it("dead-letters a malformed remote id and an unknown form version, and keeps both rows", async () => {
    const { remote, rows } = fakeRemote({
      rows: [
        { ...REMOTE_ROW, id: "nao-e-um-uuid" },
        { ...REMOTE_ROW, id: "33333333-3333-4333-8333-333333333333", version: 9 },
      ],
    });
    const { local, deadLetters } = fakeLocal();

    const result = await runGatewaySync({ remote, local }, 1_000);
    expect(result).toMatchObject({ deadLetters: 2, errors: 0 });
    expect(rows).toHaveLength(2);
    expect(deadLetters.map((letter) => letter.errorKind).sort()).toEqual([
      "MALFORMED_ID",
      "UNKNOWN_FORM_VERSION",
    ]);
  });

  it("records a failed run without throwing when the remote is unreachable", async () => {
    const { remote } = fakeRemote();
    const broken: GatewayRemotePort = {
      ...remote,
      listSubmissions: async () => {
        throw new Error("getaddrinfo ENOTFOUND secret-host");
      },
    };
    const { local, runs } = fakeLocal();

    const result = await runGatewaySync({ remote: broken, local }, 1_000);
    expect(result).toMatchObject({ errors: 1, pulledSubmissions: 0 });
    expect(runs).toEqual([{ at: 1_000, outcome: "FAILED", errorKind: "REMOTE_UNAVAILABLE" }]);
    // The error text (which names a host) is never part of the recorded run.
    expect(JSON.stringify(runs)).not.toContain("secret-host");
  });
});

describe("gateway sync pull of events", () => {
  it("applies an event locally and then deletes the remote event", async () => {
    const { remote, events } = fakeRemote({ events: [EVENT] });
    const { local, handledEvents } = fakeLocal();

    const result = await runGatewaySync({ remote, local }, 1_000);
    expect(result).toMatchObject({ pulledEvents: 1, refusedEvents: 0, errors: 0 });
    expect(handledEvents.get(EVENT.id)).toBe("ACCEPTED");
    expect(events).toHaveLength(0);
  });

  it("records a local refusal and still deletes the remote event", async () => {
    const { remote, events } = fakeRemote({ events: [EVENT] });
    const { local } = fakeLocal({ eventOutcome: "SUPERSEDED" });

    const result = await runGatewaySync({ remote, local }, 1_000);
    expect(result).toMatchObject({ pulledEvents: 1, refusedEvents: 1, errors: 0 });
    expect(events).toHaveLength(0);
  });

  it("an event applied before a crash is a no-op the second time", async () => {
    const { remote, events } = fakeRemote({ events: [EVENT], failDeletesOnce: true });
    const { local, handledEvents } = fakeLocal();

    const first = await runGatewaySync({ remote, local }, 1_000);
    expect(first.errors).toBe(1);
    expect(events).toHaveLength(1);
    const second = await runGatewaySync({ remote, local }, 2_000);
    expect(second).toMatchObject({ pulledEvents: 1, errors: 0 });
    expect(handledEvents.size).toBe(1);
    expect(events).toHaveLength(0);
  });

  it("keeps a malformed event remote and stores a dead letter", async () => {
    const { remote, events } = fakeRemote({ events: [{ ...EVENT, tokenHash: "zz" }] });
    const { local, deadLetters } = fakeLocal();

    const result = await runGatewaySync({ remote, local }, 1_000);
    expect(result).toMatchObject({ deadLetters: 1, pulledEvents: 0 });
    expect(events).toHaveLength(1);
    expect(deadLetters[0]).toMatchObject({ kind: "EVENT", errorKind: "MALFORMED_EVENT" });
  });
});

describe("gateway sync push", () => {
  it("publishes a live quote with its state and removes a revoked or closed one", async () => {
    const quoteId = "66666666-6666-4666-8666-666666666666";
    const { remote, documents } = fakeRemote();
    const { local, completed } = fakeLocal({
      queue: [job()],
      quoteRows: { [quoteId]: [quoteRow({ acceptedAt: "2026-11-30T09:00:00.000Z" })] },
    });

    const result = await runGatewaySync({ remote, local }, Date.parse("2026-11-30T10:00:00.000Z"));
    expect(result).toMatchObject({ pushed: 1, errors: 0 });
    expect(completed).toEqual([job().id]);
    expect(documents.get(HASH)).toMatchObject({
      latest: true,
      expiresAt: "2026-12-30T00:00:00.000Z",
      acceptedAt: "2026-11-30T09:00:00.000Z",
    });

    const revoked = fakeLocal({
      queue: [job()],
      quoteRows: { [quoteId]: [quoteRow({ revokedAt: "2026-11-30T11:00:00.000Z" })] },
    });
    await runGatewaySync({ remote, local: revoked.local }, Date.parse("2026-11-30T12:00:00.000Z"));
    expect(documents.has(HASH)).toBe(false);
  });

  it("plans the pictures of the snapshot as files, and accepts the picture references in the payload", () => {
    const imageId = "0198c9a0-0000-7000-8000-000000000001";
    const file = {
      id: imageId,
      filename: `${imageId}.png`,
      mime: "image/png",
      bytes: new Uint8Array([1]),
    };
    const payload = {
      schemaVersion: 1,
      quote: { number: "ORC-1", coverImage: { imageId, caption: null } },
      accommodations: [{ service: "Hotel", images: [{ imageId, caption: "Quarto" }] }],
    };
    const [action] = planQuotePush(
      [quoteRow({ payload, images: [file] })],
      Date.parse("2026-12-01T00:00:00.000Z"),
    );
    expect(action).toMatchObject({ type: "PUT_DOCUMENT", document: { files: [file] } });
    // A null cover is a normal snapshot.
    expect(() =>
      planQuotePush(
        [quoteRow({ payload: { schemaVersion: 1, quote: { coverImage: null } } })],
        Date.parse("2026-12-01T00:00:00.000Z"),
      ),
    ).not.toThrow();
    // Any other key next to a picture reference is refused, not trimmed.
    expect(() =>
      planQuotePush(
        [
          quoteRow({
            payload: {
              schemaVersion: 1,
              quote: { coverImage: { imageId, caption: null, path: "/x" } },
            },
          }),
        ],
        Date.parse("2026-12-01T00:00:00.000Z"),
      ),
    ).toThrow();
  });

  it("plans: expired link, closed quote and superseded version", () => {
    const now = Date.parse("2026-12-31T00:00:00.000Z");
    // An expired link keeps a stub with its own expiry, so the customer is told when it expired.
    expect(planQuotePush([quoteRow()], now)).toEqual([
      {
        type: "EXPIRE_DOCUMENT",
        document: {
          tokenHash: HASH,
          kind: "QUOTE",
          expiresAt: quoteRow().linkExpiresAt,
          acceptedAt: null,
        },
      },
    ]);
    // An EXPIRED quote whose link is still open: the stub carries the end of the validity day, never the future.
    const [expiredQuote] = planQuotePush(
      [quoteRow({ quoteState: "EXPIRED" })],
      Date.parse("2026-12-05T00:00:00.000Z"),
    );
    expect(expiredQuote).toMatchObject({
      type: "EXPIRE_DOCUMENT",
      document: { kind: "QUOTE" },
    });
    expect(
      Date.parse((expiredQuote as { document: { expiresAt: string } }).document.expiresAt),
    ).toBeLessThanOrEqual(Date.parse("2026-12-05T00:00:00.000Z"));
    for (const quoteState of ["DECLINED", "ARCHIVED"]) {
      expect(planQuotePush([quoteRow({ quoteState })], 0)).toEqual([
        { type: "DELETE_DOCUMENT", tokenHash: HASH },
      ]);
    }
    const [older] = planQuotePush([quoteRow({ isLatest: false })], 0);
    expect(older).toMatchObject({ type: "PUT_DOCUMENT", document: { latest: false } });
    const [reopened] = planQuotePush([quoteRow({ quoteState: "DRAFT" })], 0);
    expect(reopened).toMatchObject({ document: { latest: false } });
  });

  it("refuses a snapshot with a key outside the customer contract", () => {
    const poisoned = quoteRow({ payload: { schemaVersion: 1, internalNotes: "margem 20%" } });
    expect(() => planQuotePush([poisoned], 0)).toThrow(GatewayPermanentError);
  });

  it("dead-letters at once a job that can never be published, without touching the remote", async () => {
    const quoteId = "66666666-6666-4666-8666-666666666666";
    const { remote, calls } = fakeRemote();
    const { local, failures } = fakeLocal({
      queue: [job()],
      quoteRows: { [quoteId]: [quoteRow({ payload: { supplier: "x" } })] },
    });

    const result = await runGatewaySync({ remote, local }, 1_000);
    expect(result).toMatchObject({ pushed: 0, deadLetters: 1, errors: 0 });
    expect(failures).toEqual([
      expect.objectContaining({ errorKind: "UNSAFE_PAYLOAD", permanent: true }),
    ]);
    expect(calls).toEqual([]);
  });

  it("retries a failed push with exponential backoff and dead-letters after 48 attempts", async () => {
    const quoteId = "66666666-6666-4666-8666-666666666666";
    const { remote } = fakeRemote({ failWrites: true });
    expect(GATEWAY_PUSH_MAX_ATTEMPTS).toBe(48);
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(gatewayPushDelaySeconds)).toEqual([
      30, 60, 120, 240, 480, 960, 1920, 3600,
    ]);

    const first = fakeLocal({
      queue: [job({ attempts: 2 })],
      quoteRows: { [quoteId]: [quoteRow()] },
    });
    const retry = await runGatewaySync({ remote, local: first.local }, 1_000);
    expect(retry).toMatchObject({ pushed: 0, errors: 1, deadLetters: 0 });
    expect(first.failures).toEqual([
      expect.objectContaining({
        errorKind: "REMOTE_UNAVAILABLE",
        delaySeconds: 120,
        permanent: false,
      }),
    ]);

    const last = fakeLocal({
      queue: [job({ attempts: 47 })],
      quoteRows: { [quoteId]: [quoteRow()] },
    });
    const dead = await runGatewaySync({ remote, local: last.local }, 1_000);
    expect(dead).toMatchObject({ errors: 1, deadLetters: 1 });
  });

  it("publishes only the public fields of a form definition and removes an unpublished form", () => {
    const definition = {
      formId: "11111111-1111-4111-8111-111111111111",
      slug: "pedido",
      version: 3,
      title: "Pedido",
      thankYou: "Obrigado",
      consentText: "Autorizo",
      style: { primary: "#0f766e", font: "system", radius: 8, secretNote: "x" },
      internalComment: "só para a equipa",
      fields: [{ key: "name", label: "Nome", type: "text", required: true, adminOnly: "x" }],
    };
    const published = publicFormDefinition("pedido", 3, definition);
    expect(JSON.stringify(published)).not.toContain("formId");
    expect(JSON.stringify(published)).not.toContain("internalComment");
    expect(JSON.stringify(published)).not.toContain("secretNote");
    expect(JSON.stringify(published)).not.toContain("adminOnly");
    expect(published).toMatchObject({ slug: "pedido", version: 3, title: "Pedido" });

    const row: FormPushRow = { slug: "pedido", latestVersion: 3, isAccepting: true, definition };
    expect(planFormPush(row)).toEqual([
      expect.objectContaining({ type: "PUT_FORM", form: expect.objectContaining({ version: 3 }) }),
    ]);
    expect(planFormPush({ ...row, isAccepting: false })).toEqual([
      { type: "DELETE_FORM", slug: "pedido" },
    ]);
    expect(planFormPush(null)).toEqual([]);
    expect(() => publicFormDefinition("pedido", 1, { title: "sem campos" })).toThrow(
      GatewayPermanentError,
    );
  });
});

describe("gateway sync resilience", () => {
  it("dead-letters a row that keeps failing locally after 10 failures, keeps it remote and then skips it", async () => {
    const { remote, rows } = fakeRemote({ rows: [REMOTE_ROW] });
    const { local, deadLetters } = fakeLocal({ failLocally: true });

    for (let run = 1; run < GATEWAY_PULL_MAX_FAILURES; run += 1) {
      const result = await runGatewaySync({ remote, local }, run);
      expect(result).toMatchObject({ errors: 1, deadLetters: 0 });
    }
    const last = await runGatewaySync({ remote, local }, 100);
    expect(last).toMatchObject({ errors: 0, deadLetters: 1 });
    expect(rows).toHaveLength(1);
    expect(deadLetters).toEqual([
      { kind: "SUBMISSION", ref: REMOTE_ROW.id, errorKind: "LOCAL_FAILURES" },
    ]);
    const after = await runGatewaySync({ remote, local }, 101);
    expect(after).toMatchObject({ errors: 0, deadLetters: 0 });
  });

  it("stops at the time cap, records PARTIAL and handles the rest on the next run", async () => {
    const { local, runs, leads } = fakeLocal();
    let clock = 0;
    // Each item takes 20 s of the fake wall clock.
    const slowLocal: GatewayLocalPort = {
      ...local,
      importSubmission: async (submission) => {
        clock += 20_000;
        return local.importSubmission(submission);
      },
    };
    const more = [
      { ...REMOTE_ROW, id: "22222222-2222-4222-8222-222222222224" },
      { ...REMOTE_ROW, id: "22222222-2222-4222-8222-222222222225" },
      { ...REMOTE_ROW, id: "22222222-2222-4222-8222-222222222226" },
    ];
    const fresh = fakeRemote({ rows: more });
    clock = 0;
    const second = await runGatewaySync({ remote: fresh.remote, local: slowLocal }, 2, {
      maxRunMs: 30_000,
      clock: () => clock,
    });
    expect(second).toMatchObject({ pulledSubmissions: 2, partial: true, errors: 0 });
    expect(runs.at(-1)).toMatchObject({ outcome: "PARTIAL", errorKind: null });
    expect(fresh.rows).toHaveLength(1);
    clock = 0;
    const third = await runGatewaySync({ remote: fresh.remote, local: slowLocal }, 3, {
      maxRunMs: 30_000,
      clock: () => clock,
    });
    expect(third).toMatchObject({ pulledSubmissions: 1, partial: false });
    expect(leads.size).toBe(3);
  });

  it("refuses a nested key outside the customer contract at push time", () => {
    const base = quoteRow().payload as Record<string, unknown>;
    const nested = quoteRow({
      payload: {
        ...base,
        flights: [{ direction: "OUTBOUND", netSupplierMinor: "123" }],
      },
    });
    expect(() => planQuotePush([nested], 0)).toThrow(GatewayPermanentError);
    const deep = quoteRow({
      payload: {
        ...base,
        totals: { pvpFinal: { minorUnits: "1", currency: "EUR", scale: 2, margin: "9" } },
      },
    });
    expect(() => planQuotePush([deep], 0)).toThrow(GatewayPermanentError);
    const ok = quoteRow({
      payload: {
        ...base,
        flights: [{ direction: "OUTBOUND", carrier: "TP" }],
        excluded: ["Seguro"],
      },
    });
    expect(planQuotePush([ok], 0)[0]).toMatchObject({ type: "PUT_DOCUMENT" });
  });
});

describe("gateway sync rejected pushes", () => {
  it("classifies a remote rejection apart from an unreachable website and records the kind", async () => {
    const quoteId = "66666666-6666-4666-8666-666666666666";
    const rejecting = fakeRemote();
    const remote: GatewayRemotePort = {
      ...rejecting.remote,
      putDocument: async () => {
        throw new GatewayRemoteRejectedError();
      },
    };
    const store = fakeLocal({ queue: [job()], quoteRows: { [quoteId]: [quoteRow()] } });
    const result = await runGatewaySync({ remote, local: store.local }, 1_000);
    expect(result.errors).toBe(1);
    expect(store.failures[0]).toMatchObject({ errorKind: "REMOTE_REJECTED", permanent: false });
    expect(store.runs.at(-1)).toMatchObject({ outcome: "FAILED", errorKind: "REMOTE_REJECTED" });

    // Unreachable plus rejected in one run: the run is reported as unreachable (it decides the re-queue).
    const second = fakeLocal({
      queue: [job(), job({ id: "77777777-7777-4777-8777-777777777777" })],
      quoteRows: { [quoteId]: [quoteRow()] },
    });
    let calls = 0;
    const mixed: GatewayRemotePort = {
      ...rejecting.remote,
      putDocument: async () => {
        calls += 1;
        if (calls === 1) throw new Error("connection reset");
        throw new GatewayRemoteRejectedError();
      },
    };
    await runGatewaySync({ remote: mixed, local: second.local }, 1_000);
    expect(second.runs.at(-1)).toMatchObject({ errorKind: "REMOTE_UNAVAILABLE" });
  });
});

describe("gateway sync purge", () => {
  it("purges the website only when asked, and a failed purge marks the run failed", async () => {
    const quiet = fakeRemote();
    const { local } = fakeLocal();
    const without = await runGatewaySync({ remote: quiet.remote, local }, 1_000);
    expect(without.purged).toBe(false);
    const withPurge = await runGatewaySync({ remote: quiet.remote, local }, 2_000, { purge: true });
    expect(withPurge.purged).toBe(true);
    expect(quiet.calls).toContain("purge");

    const failing = fakeRemote({ failPurge: true });
    const other = fakeLocal();
    const failed = await runGatewaySync({ remote: failing.remote, local: other.local }, 3_000, {
      purge: true,
    });
    expect(failed).toMatchObject({ purged: false, errors: 1 });
    expect(other.runs.at(-1)).toMatchObject({ outcome: "FAILED", errorKind: "REMOTE_UNAVAILABLE" });
  });
});

describe("gateway sync error detail and refused traveller data", () => {
  it("records the sanitized class of an unreachable website on the failed run, once", async () => {
    const { remote } = fakeRemote({ rows: [REMOTE_ROW] });
    let pending: string | null = "TLS_ERROR";
    const broken: GatewayRemotePort = {
      ...remote,
      listSubmissions: async () => {
        throw new Error("self-signed certificate in certificate chain");
      },
      takeErrorDetail: () => {
        const detail = pending;
        pending = null;
        return detail;
      },
    };
    const first = fakeLocal();
    // The detail left over from before the run is dropped; this run sets its own.
    const withRunDetail: GatewayRemotePort = {
      ...broken,
      listSubmissions: async () => {
        pending = "AUTH_FAILED";
        throw new Error("boom");
      },
    };
    await runGatewaySync({ remote: withRunDetail, local: first.local }, 1_000);
    expect(first.runs.at(-1)).toMatchObject({
      outcome: "FAILED",
      errorKind: "REMOTE_UNAVAILABLE",
      errorDetail: "AUTH_FAILED",
    });
    const quiet = fakeLocal();
    await runGatewaySync({ remote: fakeRemote().remote, local: quiet.local }, 2_000);
    expect(quiet.runs.at(-1)).toMatchObject({ outcome: "SUCCEEDED", errorKind: null });
    expect(quiet.runs.at(-1)?.errorDetail ?? null).toBeNull();
  });

  it("shows the detail in the status only when there is an error", () => {
    const base = {
      lastSuccessAt: null,
      lastErrorKind: "REMOTE_UNAVAILABLE" as const,
      lastErrorDetail: "TLS_ERROR",
      pendingPush: 0,
      deadLetterCount: 0,
      oldestDeadLetterAgeSeconds: null,
      pendingUploads: 0,
      oldestUploadAgeSeconds: null,
    };
    expect(toGatewayStatus(true, base)).toMatchObject({
      lastError: "REMOTE_UNAVAILABLE",
      lastErrorDetail: "TLS_ERROR",
    });
    expect(toGatewayStatus(true, { ...base, lastErrorKind: null })).not.toHaveProperty(
      "lastErrorDetail",
    );
  });

  it("keeps refused traveller data on the website as a dead letter instead of deleting it", async () => {
    const event: RemoteEvent = {
      ...EVENT,
      kind: "TRAVELLER_DATA",
      payload: { travellers: [{ name: "x" }] },
    };
    const { remote, events } = fakeRemote({ events: [event] });
    const { local, deadLetters } = fakeLocal({ eventOutcome: "INVALID" });
    const result = await runGatewaySync({ remote, local }, 1_000);
    expect(events).toHaveLength(1);
    expect(deadLetters).toEqual([
      { kind: "EVENT", ref: EVENT.id, errorKind: "TRAVELLER_DATA_INVALID" },
    ]);
    expect(result).toMatchObject({ pulledEvents: 0, deadLetters: 1 });
    // The dead letter is skipped on the next run: no second record, the row stays.
    const again = await runGatewaySync({ remote, local }, 2_000);
    expect(again.deadLetters).toBe(0);
    expect(events).toHaveLength(1);

    // A refused change request (not traveller data) is still answered and removed.
    const comment = fakeRemote({ events: [{ ...EVENT, kind: "REQUEST_CHANGES" }] });
    await runGatewaySync(
      { remote: comment.remote, local: fakeLocal({ eventOutcome: "INVALID" }).local },
      3_000,
    );
    expect(comment.events).toHaveLength(0);
  });
});

describe("gateway sync purge with a backlog", () => {
  it("skips the purge in a run whose pull returned a full batch, and purges once it is short", async () => {
    const full = Array.from({ length: GATEWAY_PULL_BATCH_SIZE }, (_, index) => ({
      ...REMOTE_ROW,
      id: `22222222-2222-4222-8222-${String(index).padStart(12, "0")}`,
    }));
    const backlog = fakeRemote({ rows: full });
    const { local } = fakeLocal();
    const first = await runGatewaySync({ remote: backlog.remote, local }, 1_000, { purge: true });
    expect(first.purged).toBe(false);
    expect(backlog.calls).not.toContain("purge");
    const second = await runGatewaySync({ remote: backlog.remote, local }, 2_000, { purge: true });
    expect(second.purged).toBe(true);
    expect(backlog.calls).toContain("purge");
  });
});

describe("gateway status", () => {
  it("reports the recorded state and no error when the last run succeeded", () => {
    const status = toGatewayStatus(true, {
      lastSuccessAt: new Date("2026-11-30T10:01:00.000Z"),
      lastErrorKind: null,
      pendingPush: 3,
      deadLetterCount: 0,
      oldestDeadLetterAgeSeconds: null,
      pendingUploads: 0,
      oldestUploadAgeSeconds: null,
    });
    expect(status).toEqual({
      enabled: true,
      lastSuccessAt: "2026-11-30T10:01:00.000Z",
      pendingPush: 3,
      deadLetters: 0,
      oldestDeadLetterAgeSeconds: null,
      pendingUploads: 0,
      oldestUploadAgeSeconds: null,
    });
  });

  it("reports the error kind and an empty success time before the first success", () => {
    expect(
      toGatewayStatus(true, {
        lastSuccessAt: null,
        lastErrorKind: "REMOTE_UNAVAILABLE",
        pendingPush: 0,
        deadLetterCount: 2,
        oldestDeadLetterAgeSeconds: 172_800,
        pendingUploads: 5,
        oldestUploadAgeSeconds: 2_500_000,
      }),
    ).toEqual({
      enabled: true,
      lastSuccessAt: null,
      lastError: "REMOTE_UNAVAILABLE",
      pendingPush: 0,
      deadLetters: 2,
      oldestDeadLetterAgeSeconds: 172_800,
      pendingUploads: 5,
      oldestUploadAgeSeconds: 2_500_000,
    });
    expect(toGatewayStatus(false, null)).toEqual({
      enabled: false,
      lastSuccessAt: null,
      pendingPush: 0,
      deadLetters: 0,
      oldestDeadLetterAgeSeconds: null,
      pendingUploads: 0,
      oldestUploadAgeSeconds: null,
    });
  });
});

describe("staff gateway status: public website address", () => {
  const AGENCY = "abcdef12-3456-7abc-8def-000000000001";
  const operations = (enabled: boolean, publicBaseUrl?: string) =>
    createStaffGatewayStatusOperations({
      enabled,
      publicBaseUrl,
      readState: async () => null,
      retryDeadLetters: async () => ({ pushes: 0, pulls: 0, conversions: 0 }),
      authorizationRepository: {
        getStaffAuthorizationSnapshot: async () => ({
          staffPrincipalId: "staff-principal-1",
          agencyId: AGENCY as never,
          membershipState: "ACTIVE" as const,
          authorizationEpoch: 2n,
          assignments: [
            {
              agencyId: AGENCY as never,
              permissionId: "agency.view" as const,
              scopeKind: "AGENCY" as const,
              organizationUnitId: null,
              accessLevel: "ALL" as const,
              active: true,
            },
          ],
        }),
      },
      sessionResolver: {
        resolveStaffSession: async () => ({
          sessionId: "staff-session-1",
          staffPrincipalId: "staff-principal-1",
          agencyId: AGENCY as never,
          authorizationEpoch: 2n,
          expiresAtEpochMs: Date.now() + 60_000,
          recentMfaVerifiedAtEpochMs: null,
        }),
      },
      nowEpochMs: Date.now,
    } as never);

  it("reports the public address only while the sync is on", async () => {
    const on = await operations(true, "https://site.example.test").getStatus("cookie");
    expect(on.publicBaseUrl).toBe("https://site.example.test");
    const off = await operations(false, "https://site.example.test").getStatus("cookie");
    expect(off.publicBaseUrl).toBeUndefined();
  });
});
