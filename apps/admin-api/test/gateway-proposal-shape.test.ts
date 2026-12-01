import { isCustomerProposalShape, planQuotePush } from "@travelos/backend-core";
import { QuoteProposalV1Schema } from "@travelos/contracts/share";
import { describe, expect, it } from "vitest";

import { sampleProposal } from "./proposal-fixture.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const HASH = "ab".repeat(32);
const row = (payload: unknown) => ({
  tokenHash: HASH,
  payload,
  quoteState: "SENT",
  linkExpiresAt: "2999-01-01T00:00:00.000Z",
  revokedAt: null,
  isLatest: true,
  acceptedAt: null,
});

// The push allowlist in backend-core is written by hand (backend-core may not import contracts). These tests
// tie it to the strict contract: whatever the contract accepts must pass, and nothing outside it may.
describe("gateway push allowlist against the strict QuoteProposalV1 contract", () => {
  it("accepts proposals the strict schema accepts, with and without images", () => {
    for (const withImages of [false, true]) {
      const proposal = sampleProposal({ withImages });
      expect(QuoteProposalV1Schema.safeParse(proposal).success).toBe(true);
      expect(isCustomerProposalShape(proposal)).toBe(true);
    }
  });

  it("refuses a poisoned key at any nesting level", () => {
    const proposal = JSON.parse(JSON.stringify(sampleProposal({ withImages: true }))) as Json;
    const poisons: ((p: Json) => void)[] = [
      (p) => (p["supplierCost"] = "1"),
      (p) => (p["agency"]["internalNotes"] = "x"),
      (p) => (p["quote"]["netSupplierMinor"] = "1"),
      (p) => (p["totals"]["pvpFinal"]["margin"] = "1"),
      (p) => (p["flights"][0]["supplier"] = "x"),
      (p) => (p["accommodations"][0]["recommendedMinor"] = "1"),
      (p) => (p["days"][0]["internalNote"] = "x"),
      (p) => (p["included"][0]["agencyNet"] = "x"),
    ];
    let exercised = 0;
    for (const poison of poisons) {
      const copy = JSON.parse(JSON.stringify(proposal)) as Json;
      try {
        poison(copy);
      } catch {
        continue; // the fixture has no such element; nothing to poison
      }
      expect(isCustomerProposalShape(copy)).toBe(false);
      expect(() => planQuotePush([row(copy)], 0)).toThrow();
      exercised += 1;
    }
    // Every poison case must have found its element in the fixture, or the test would pass vacuously.
    expect(exercised).toBe(poisons.length);
  });
});
