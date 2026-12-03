import { describe, expect, it } from "vitest";

import {
  GatewayDocumentKeyError,
  planTripDocsPush,
  runGatewaySync,
  type GatewayDocumentPort,
  type GatewayLocalPort,
  type GatewayRemotePort,
  type GatewayRunRecord,
  type RemoteUpload,
  type TripDocsPushContent,
  type UploadStoreOutcome,
  type UploadTarget,
} from "../../src/index.js";

const HASH = "ab".repeat(32);
const UPLOAD: RemoteUpload = {
  id: "66666666-6666-4666-8666-666666666666",
  tokenHash: HASH,
  travellerIndex: 0,
  filename: "passaporte.pdf",
  mime: "application/pdf",
  sizeBytes: 12,
  createdAt: "2026-11-02T10:00:00.000Z",
};

interface Harness {
  readonly remote: GatewayRemotePort;
  readonly local: GatewayLocalPort;
  readonly calls: string[];
  readonly runs: GatewayRunRecord[];
  readonly backlog: { count: number; oldest: string | null }[];
  readonly uploads: RemoteUpload[];
}

const harness = (options: {
  readonly documents: GatewayDocumentPort | null | undefined;
  readonly uploads?: RemoteUpload[];
}): Harness => {
  const uploads = options.uploads ?? [{ ...UPLOAD }];
  const calls: string[] = [];
  const runs: GatewayRunRecord[] = [];
  const backlog: { count: number; oldest: string | null }[] = [];
  const remote: GatewayRemotePort = {
    listSubmissions: async () => [],
    deleteSubmission: async () => undefined,
    listEvents: async () => [],
    deleteEvent: async () => undefined,
    putDocument: async () => undefined,
    deleteDocument: async () => undefined,
    expireDocument: async () => undefined,
    putFormDefinition: async () => undefined,
    deleteFormDefinition: async () => undefined,
    purgeStale: async () => undefined,
    uploads: {
      list: async (limit, skip, after) =>
        uploads
          .filter((upload) => !skip.includes(upload.id))
          .toSorted((a, b) => (a.createdAt + a.id).localeCompare(b.createdAt + b.id))
          .filter(
            (upload) => after === null || upload.createdAt + upload.id > after.createdAt + after.id,
          )
          .slice(0, limit),
      readBytes: async () => {
        calls.push("readBytes");
        return new Uint8Array(12).fill(1);
      },
      delete: async (id) => {
        calls.push("remoteDelete");
        uploads.splice(
          uploads.findIndex((upload) => upload.id === id),
          1,
        );
      },
      backlog: async () => ({
        count: uploads.length,
        oldestCreatedAt: uploads.map((upload) => upload.createdAt).toSorted()[0] ?? null,
      }),
    },
  };
  const deadLetters: { kind: string; ref: string }[] = [];
  const local: GatewayLocalPort = {
    findFormIdBySlug: async () => null,
    importSubmission: async () => ({ leadId: "x", created: true }),
    recordRun: async (run) => {
      runs.push(run);
    },
    deadLetterRefs: async (kind) =>
      deadLetters.filter((letter) => letter.kind === kind).map((letter) => letter.ref),
    recordPullFailure: async () => false,
    recordDeadLetter: async (kind, ref) => {
      deadLetters.push({ kind, ref });
    },
    applyEvent: async () => "DUPLICATE",
    claimPush: async () => [],
    readQuotePushRows: async () => [],
    readFormPushRow: async () => null,
    completePush: async () => undefined,
    failPush: async () => undefined,
    ...(options.documents === undefined ? {} : { documents: options.documents }),
    recordPendingUploads: async (count, oldest) => {
      backlog.push({ count, oldest });
    },
  };
  return { remote, local, calls, runs, backlog, uploads };
};

const documentPort = (
  target: UploadTarget,
  stored: UploadStoreOutcome,
  calls: string[] = [],
): GatewayDocumentPort => ({
  target: async () => target,
  store: async () => {
    calls.push("store");
    return stored;
  },
});

const NOW = Date.parse("2026-12-01T10:00:00.000Z");

describe("customer uploads in the gateway sync", () => {
  it("stores the upload locally first and deletes the remote row only after", async () => {
    const h = harness({ documents: undefined });
    const documents = documentPort("READY", "STORED", h.calls);
    const result = await runGatewaySync(
      { remote: h.remote, local: { ...h.local, documents } },
      NOW,
    );
    expect(h.calls).toEqual(["readBytes", "store", "remoteDelete"]);
    expect(result).toMatchObject({ pulledBlobs: 1, errors: 0 });
    expect(h.backlog.at(-1)).toEqual({ count: 0, oldest: null });
  });

  it("keeps the remote row when the local store fails, and retries it", async () => {
    const h = harness({ documents: undefined });
    const failing: GatewayDocumentPort = {
      target: async () => "READY",
      store: async () => {
        throw new Error("disk full");
      },
    };
    const result = await runGatewaySync(
      { remote: h.remote, local: { ...h.local, documents: failing } },
      NOW,
    );
    expect(result.errors).toBe(1);
    expect(h.uploads).toHaveLength(1);
    expect(h.calls).not.toContain("remoteDelete");
    expect(h.runs.at(-1)).toMatchObject({ outcome: "FAILED", errorKind: "LOCAL_UNAVAILABLE" });
  });

  it("deletes the remote row of an upload that was stored before a crash, without storing it again", async () => {
    const h = harness({ documents: undefined });
    await runGatewaySync(
      {
        remote: h.remote,
        local: { ...h.local, documents: documentPort("RECORDED", "DUPLICATE", h.calls) },
      },
      NOW,
    );
    expect(h.calls).toEqual(["remoteDelete"]);
  });

  it("leaves an upload alone while its traveller is unknown, and records it as waiting", async () => {
    const h = harness({
      documents: undefined,
      uploads: [{ ...UPLOAD, createdAt: "2026-11-30T10:00:00.000000Z" }],
    });
    const result = await runGatewaySync(
      {
        remote: h.remote,
        local: { ...h.local, documents: documentPort("PERSON_PENDING", "STORED", h.calls) },
      },
      NOW,
    );
    expect(result).toMatchObject({ pulledBlobs: 0, errors: 0, deadLetters: 0 });
    expect(h.calls).toEqual([]);
    expect(h.backlog.at(-1)).toEqual({ count: 1, oldest: "2026-11-30T10:00:00.000000Z" });
  });

  it("dead-letters an unknown link or a rejected file and never deletes it", async () => {
    const unknown = harness({ documents: undefined });
    const a = await runGatewaySync(
      {
        remote: unknown.remote,
        local: { ...unknown.local, documents: documentPort("UNKNOWN_LINK", "STORED") },
      },
      NOW,
    );
    expect(a.deadLetters).toBe(1);
    const rejected = harness({ documents: undefined });
    const b = await runGatewaySync(
      {
        remote: rejected.remote,
        local: { ...rejected.local, documents: documentPort("READY", "REJECTED") },
      },
      NOW,
    );
    expect(b.deadLetters).toBe(1);
    expect(rejected.uploads).toHaveLength(1);
    // The dead letter is skipped next time.
    const again = await runGatewaySync(
      {
        remote: rejected.remote,
        local: { ...rejected.local, documents: documentPort("READY", "REJECTED") },
      },
      NOW,
    );
    expect(again.deadLetters).toBe(0);
  });

  it("walks the whole pending set: uploads that must wait never starve the ones behind them", async () => {
    const waiting = Array.from({ length: 45 }, (_, index) => ({
      ...UPLOAD,
      id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      createdAt: `2026-11-30T10:${String(index).padStart(2, "0")}:00.000000Z`,
      travellerIndex: 9,
    }));
    const ready = {
      ...UPLOAD,
      id: "99999999-9999-4999-8999-999999999999",
      createdAt: "2026-12-01T09:59:00.000000Z",
    };
    const h = harness({ documents: undefined, uploads: [...waiting, ready] });
    const documents: GatewayDocumentPort = {
      target: async (upload) => (upload.id === ready.id ? "READY" : "PERSON_PENDING"),
      store: async () => "STORED",
    };
    const result = await runGatewaySync(
      { remote: h.remote, local: { ...h.local, documents } },
      NOW,
    );
    expect(result).toMatchObject({ pulledBlobs: 1, errors: 0, deadLetters: 0 });
    expect(h.uploads).toHaveLength(45);
  });

  it("dead-letters an upload that waited over a week for its traveller, and one whose link data was refused", async () => {
    const old = { ...UPLOAD, createdAt: new Date(NOW - 8 * 86_400_000).toISOString() };
    const a = harness({ documents: undefined, uploads: [old] });
    const waiting = await runGatewaySync(
      {
        remote: a.remote,
        local: { ...a.local, documents: documentPort("PERSON_PENDING", "STORED") },
      },
      NOW,
    );
    expect(waiting.deadLetters).toBe(1);
    expect(a.uploads).toHaveLength(1);
    const b = harness({ documents: undefined });
    const refused = await runGatewaySync(
      {
        remote: b.remote,
        local: { ...b.local, documents: documentPort("TRAVELLER_REFUSED", "STORED") },
      },
      NOW,
    );
    expect(refused.deadLetters).toBe(1);
    expect(b.uploads).toHaveLength(1);
  });

  it("pauses with DOCUMENT_KEY_MISSING when the key is missing: nothing is fetched or deleted", async () => {
    const h = harness({ documents: null });
    const result = await runGatewaySync({ remote: h.remote, local: h.local }, NOW);
    expect(result.errors).toBe(1);
    expect(h.calls).toEqual([]);
    expect(h.uploads).toHaveLength(1);
    expect(h.runs.at(-1)).toEqual({
      at: NOW,
      outcome: "FAILED",
      errorKind: "DOCUMENT_KEY_MISSING",
    });
    // The purge alert still gets its numbers while the key is missing.
    expect(h.backlog.at(-1)).toEqual({ count: 1, oldest: UPLOAD.createdAt });
  });

  it("treats a key error raised while storing as the same pause", async () => {
    const h = harness({ documents: undefined });
    const keyless: GatewayDocumentPort = {
      target: async () => "READY",
      store: async () => {
        throw new GatewayDocumentKeyError();
      },
    };
    const result = await runGatewaySync(
      { remote: h.remote, local: { ...h.local, documents: keyless } },
      NOW,
    );
    expect(result.errors).toBe(1);
    expect(h.uploads).toHaveLength(1);
    expect(h.runs.at(-1)).toMatchObject({ errorKind: "DOCUMENT_KEY_MISSING" });
  });

  it("does not touch uploads when the remote or the local side has no upload support", async () => {
    const h = harness({ documents: undefined });
    const { uploads: _uploads, ...withoutUploads } = h.remote;
    void _uploads;
    const result = await runGatewaySync({ remote: withoutUploads, local: h.local }, NOW);
    expect(result).toMatchObject({ errors: 0, pulledBlobs: 0 });
    expect(h.backlog).toEqual([]);
  });
});

describe("trip documents push plan", () => {
  const content = (overrides: Partial<TripDocsPushContent> = {}): TripDocsPushContent => ({
    links: [{ tokenHash: HASH, expiresAt: "2027-01-01T00:00:00.000Z", revokedAt: null }],
    summary: {
      title: "Açores",
      startDate: "2027-05-01",
      endDate: "2027-05-08",
      items: [{ title: "Voo", description: "Lisboa a Ponta Delgada" }],
    },
    files: [
      {
        id: "77777777-7777-4777-8777-777777777777",
        filename: "voucher.pdf",
        mime: "application/pdf",
        sizeBytes: 3,
        bytes: new Uint8Array([1, 2, 3]),
      },
    ],
    ...overrides,
  });

  it("publishes an allowlisted summary and the files of a live link", () => {
    const [action] = planTripDocsPush(content(), NOW);
    expect(action?.type).toBe("PUT_DOCUMENT");
    if (action?.type !== "PUT_DOCUMENT") return;
    expect(action.document.kind).toBe("TRIP_DOCS");
    expect(Object.keys(action.document.payload).toSorted()).toEqual([
      "files",
      "schemaVersion",
      "trip",
    ]);
    expect(action.document.payload["files"]).toEqual([
      {
        id: "77777777-7777-4777-8777-777777777777",
        filename: "voucher.pdf",
        mime: "application/pdf",
        sizeBytes: 3,
      },
    ]);
    expect(action.document.files).toHaveLength(1);
    expect(JSON.stringify(action.document.payload)).not.toContain("storagePath");
  });

  it("removes revoked and expired links, and every link of a trip that is gone", () => {
    const revoked = planTripDocsPush(
      content({
        links: [
          {
            tokenHash: HASH,
            expiresAt: "2027-01-01T00:00:00.000Z",
            revokedAt: "2026-11-30T00:00:00.000Z",
          },
        ],
      }),
      NOW,
    );
    expect(revoked).toEqual([{ type: "DELETE_DOCUMENT", tokenHash: HASH }]);
    const expired = planTripDocsPush(
      content({
        links: [{ tokenHash: HASH, expiresAt: "2026-11-01T00:00:00.000Z", revokedAt: null }],
      }),
      NOW,
    );
    expect(expired).toEqual([
      {
        type: "EXPIRE_DOCUMENT",
        document: {
          tokenHash: HASH,
          kind: "TRIP_DOCS",
          expiresAt: "2026-11-01T00:00:00.000Z",
          acceptedAt: null,
        },
      },
    ]);
    expect(planTripDocsPush(content({ summary: null }), NOW)[0]?.type).toBe("DELETE_DOCUMENT");
  });
});
