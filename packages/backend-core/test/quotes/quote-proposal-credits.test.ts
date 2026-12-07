import { describe, expect, it } from "vitest";

import {
  asOpaqueId,
  buildQuoteProposalV1,
  type OpaqueId,
  type QuoteImageRecord,
  type QuoteLineRecord,
  type QuoteRecord,
} from "../../src/index.js";

const id = (n: number) => asOpaqueId(`abcdef12-3456-7abc-8def-${n.toString().padStart(12, "0")}`);
const quoteId = id(4);
const credit = (author: string) => ({
  author,
  licence: "CC BY-SA 4.0",
  licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0",
  sourceUrl: `https://commons.wikimedia.org/wiki/File:${author.replace(/\s/gu, "_")}.jpg`,
});

const quote: QuoteRecord = {
  id: quoteId,
  agencyId: id(1),
  customerId: id(3),
  customerDisplayName: "Cliente Teste",
  leadId: id(2),
  number: "ORC-2026-0009",
  title: "Algarve",
  proposalTitle: null,
  destination: "Algarve",
  startDate: "2027-03-10",
  endDate: "2027-03-17",
  adults: 2,
  children: 0,
  state: "SENT",
  validUntil: "2027-02-01",
  currencyCode: "EUR",
  pvpOverrideMinor: null,
  targetMarginBp: 1500,
  agencyNetShareBp: 2000,
  roundingUnit: "EURO",
  depositBp: 3000,
  balanceDueDays: 45,
  heroImageUrl: null,
  intro: null,
  internalNotes: "nota interna",
  excludedItems: [],
  convertedTripId: null,
  lockVersion: 3n,
  createdAt: "2026-11-27T09:00:00.000Z",
  updatedAt: "2026-11-27T09:00:00.000Z",
};

const line = (lineId: OpaqueId, customerVisible: boolean): QuoteLineRecord => ({
  id: lineId,
  quoteId,
  section: "BASE",
  position: 0,
  category: "ACCOMMODATION",
  service: "Hotel Algarve",
  supplier: null,
  description: null,
  startDate: "2027-03-10",
  endDate: "2027-03-17",
  quantity: 1,
  netSupplierMinor: 70_000n,
  recommendedMinor: 95_000n,
  pvpMinor: 100_000n,
  customerVisible,
  imageUrl: null,
  internalNote: null,
  fromIata: null,
  toIata: null,
  departTime: null,
  arriveTime: null,
  carrier: null,
  flightNumber: null,
  baggage: null,
  roomType: null,
  boardBasis: null,
  location: "Albufeira",
  lockVersion: 1n,
});

const picture = (imageId: string, overrides: Partial<QuoteImageRecord>): QuoteImageRecord => ({
  id: imageId,
  quoteId,
  mime: "image/jpeg",
  sizeBytes: 100,
  width: 1600,
  height: 900,
  purpose: "PROPOSAL",
  lineId: null,
  isCover: false,
  caption: null,
  position: 0,
  attribution: null,
  lockVersion: 0n,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...overrides,
});

const build = (images: readonly QuoteImageRecord[], lines: readonly QuoteLineRecord[]) =>
  buildQuoteProposalV1({
    agency: { displayName: "Agência" },
    quote,
    lines,
    days: [],
    images,
  });

describe("credits of the pictures in a proposal", () => {
  const shown = id(20);
  const hidden = id(21);
  const lines = [line(shown, true), line(hidden, false)];

  it("lists the credits of shown pictures (line and cover) and never of hidden ones", () => {
    const proposal = build(
      [
        picture(id(30), { lineId: shown, attribution: credit("Ana Silva") }),
        picture(id(31), { lineId: hidden, attribution: credit("Rui Escondido") }),
        picture(id(32), { isCover: true, attribution: credit("Joana Capa") }),
        picture(id(33), { lineId: shown, attribution: null }),
      ],
      lines,
    );
    expect(proposal.imageCredits?.map((entry) => entry.author)).toEqual([
      "Ana Silva",
      "Joana Capa",
    ]);
    expect(proposal.quote.coverImage?.attribution?.author).toBe("Joana Capa");
    const lineRef = proposal.accommodations.flatMap((entry) => entry.images ?? [])[0];
    expect(lineRef?.attribution?.author).toBe("Ana Silva");
  });

  it("keeps the snapshot shape when no shown picture has credits", () => {
    const proposal = build([picture(id(30), { lineId: shown })], lines);
    expect(proposal).not.toHaveProperty("imageCredits");
    const lineRef = proposal.accommodations.flatMap((entry) => entry.images ?? [])[0];
    expect(lineRef).not.toHaveProperty("attribution");
  });
});
