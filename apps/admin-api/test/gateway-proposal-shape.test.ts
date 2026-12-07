import { isCustomerProposalShape, planQuotePush } from "@travelos/backend-core";
import { PublicQuotePayloadV1Schema, QuoteProposalV1Schema } from "@travelos/contracts/share";
import { describe, expect, it } from "vitest";

import { sampleProposal } from "../../../packages/proposal-renderer/test/proposal-fixture.js";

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

  it("accepts the credits of imported free pictures (imageCredits and per-picture attribution)", () => {
    const credit = {
      author: "Maria Silva",
      licence: "CC BY-SA 4.0",
      licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:Funchal.jpg",
    };
    const proposal = JSON.parse(JSON.stringify(sampleProposal({ withImages: true }))) as Json;
    const ref = {
      imageId: "0192f0a0-0000-7000-8000-000000000001",
      caption: null,
      attribution: credit,
    };
    proposal["quote"]["coverImage"] = ref;
    proposal["accommodations"][0]["images"] = [ref];
    proposal["imageCredits"] = [credit];
    expect(QuoteProposalV1Schema.safeParse(proposal).success).toBe(true);
    expect(PublicQuotePayloadV1Schema.safeParse(proposal).success).toBe(true);
    expect(isCustomerProposalShape(proposal)).toBe(true);
    expect(() => planQuotePush([row(proposal)], 0)).not.toThrow();

    // An unknown key inside a credit is still refused by both the contract and the push allowlist.
    const poisoned = JSON.parse(JSON.stringify(proposal)) as Json;
    poisoned["imageCredits"][0]["uploaderEmail"] = "x";
    expect(PublicQuotePayloadV1Schema.safeParse(poisoned).success).toBe(false);
    expect(isCustomerProposalShape(poisoned)).toBe(false);
    const poisonedRef = JSON.parse(JSON.stringify(proposal)) as Json;
    poisonedRef["quote"]["coverImage"]["attribution"]["internal"] = "x";
    expect(isCustomerProposalShape(poisonedRef)).toBe(false);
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

describe("public payment block of an accepted quote", () => {
  const accepted = (payment: unknown) => ({
    ...row(sampleProposal()),
    acceptedAt: "2027-02-02T10:00:00.000Z",
    payment: payment as never,
  });
  const pushed = (r: ReturnType<typeof accepted>): Json => {
    const [action] = planQuotePush([r], 0);
    if (action?.type !== "PUT_DOCUMENT") throw new Error("expected a put");
    return action.document.payload;
  };

  it("adds amounts, beneficiary and IBAN, and the result satisfies the public contract", () => {
    const payload = pushed(
      accepted({ iban: "PT50000201231234567890154", paymentInstructions: " Indique o ORC. " }),
    );
    expect(payload.payment).toEqual({
      currency: "EUR",
      depositMinor: "103500",
      balanceMinor: "241500",
      balanceDueDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u),
      iban: "PT50000201231234567890154",
      paymentInstructions: "Indique o ORC.",
      beneficiary: "Agência Exemplo Viagens",
    });
    expect(PublicQuotePayloadV1Schema.safeParse(payload).success).toBe(true);
    expect(QuoteProposalV1Schema.safeParse(payload).success).toBe(false);
  });

  it("without an IBAN the block has no iban key; before acceptance there is no block", () => {
    const noIban = pushed(accepted({ iban: null, paymentInstructions: null }));
    expect(noIban.payment).not.toHaveProperty("iban");
    expect(noIban.payment).not.toHaveProperty("paymentInstructions");
    expect(pushed(accepted(null)).payment).toMatchObject({ depositMinor: "103500" });
    expect(pushed({ ...accepted(null), acceptedAt: null as never }).payment).toBeUndefined();
  });

  it("a stored snapshot that already carries a payment key is refused", () => {
    const poisoned = { ...sampleProposal(), payment: { iban: "x" } };
    expect(() => planQuotePush([row(poisoned)], 0)).toThrow();
  });
});
