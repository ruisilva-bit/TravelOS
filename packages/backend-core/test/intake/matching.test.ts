import { describe, expect, it } from "vitest";

import {
  matchCustomer,
  normalizeName,
  normalizePhone,
  type MatchPerson,
} from "../../src/modules/intake/matching.js";

const person = (overrides: Partial<MatchPerson> & Pick<MatchPerson, "personId">): MatchPerson => ({
  customerId: "0194a000-0000-7000-8000-0000000000c1",
  surname: "Silva",
  email: null,
  phone: null,
  isPrimaryContact: true,
  customerCreatedAt: "2026-01-10T10:00:00.000Z",
  ...overrides,
});

describe("normalizePhone", () => {
  it("reads a Portuguese mobile number without a prefix as +351", () => {
    expect(normalizePhone("912 345 678")).toBe("+351912345678");
    expect(normalizePhone("912345678")).toBe("+351912345678");
    expect(normalizePhone("21-345-6789")).toBe("+351213456789");
  });

  it("treats 00 as the international prefix and keeps an existing +", () => {
    expect(normalizePhone("00351 912 345 678")).toBe("+351912345678");
    expect(normalizePhone("+351 (912) 345.678")).toBe("+351912345678");
  });

  it("accepts digits, spaces, dashes, parentheses and dots, and nothing else", () => {
    expect(normalizePhone("+44 (0)20 7946.0958")).toBe("+4402079460958");
    expect(normalizePhone("912 345 678 ext")).toBeNull();
    expect(normalizePhone("912/345/678")).toBeNull();
  });

  it("returns null unless the result is + followed by 8 to 15 digits", () => {
    expect(normalizePhone("")).toBeNull();
    expect(normalizePhone("12345")).toBeNull();
    expect(normalizePhone("+1234567")).toBeNull();
    expect(normalizePhone("+1234567890123456")).toBeNull();
    expect(normalizePhone("+12 3 4")).toBeNull();
  });
});

describe("normalizeName", () => {
  it("ignores case, accents and repeated spaces", () => {
    expect(normalizeName("  Conceição  ")).toBe(normalizeName("CONCEICAO"));
    expect(normalizeName("Da  Silva")).toBe("da silva");
  });
});

describe("matchCustomer", () => {
  it("LINKs an exact email with a matching surname to the customer of its primary contact", () => {
    const result = matchCustomer({ email: "ana@example.com", surname: "Silva" }, [
      person({ personId: "p1", email: "Ana@Example.com" }),
    ]);
    expect(result).toEqual({
      kind: "LINK",
      customerId: "0194a000-0000-7000-8000-0000000000c1",
    });
  });

  it("LINKs an exact phone with a matching surname, ignoring accents and case", () => {
    const result = matchCustomer({ phone: "+351912345678", surname: "CONCEIÇÃO" }, [
      person({ personId: "p1", surname: "Conceição", phone: "912 345 678" }),
    ]);
    expect(result.kind).toBe("LINK");
  });

  it("shared email different surname: NEW customer, POSSIBLE_DUPLICATE with the candidate", () => {
    const result = matchCustomer({ email: "familia@example.com", surname: "Costa" }, [
      person({
        personId: "p1",
        customerId: "0194a000-0000-7000-8000-0000000000c1",
        email: "familia@example.com",
        surname: "Silva",
      }),
    ]);
    expect(result).toEqual({
      kind: "NEW",
      duplicateOf: ["0194a000-0000-7000-8000-0000000000c1"],
    });
  });

  it("a matching surname on a person who is not a primary contact is only a duplicate candidate", () => {
    const result = matchCustomer({ email: "ana@example.com", surname: "Silva" }, [
      person({ personId: "p1", email: "ana@example.com", isPrimaryContact: false }),
    ]);
    expect(result.kind).toBe("NEW");
    expect(result).toMatchObject({ duplicateOf: ["0194a000-0000-7000-8000-0000000000c1"] });
  });

  it("a surname alone, without email or phone, never links", () => {
    expect(matchCustomer({ surname: "Silva" }, [person({ personId: "p1" })])).toEqual({
      kind: "NEW",
      duplicateOf: [],
    });
  });

  it("with several primary contacts, links to the most recent customer", () => {
    const result = matchCustomer({ email: "ana@example.com", surname: "Silva" }, [
      person({
        personId: "p1",
        customerId: "0194a000-0000-7000-8000-00000000000a",
        email: "ana@example.com",
        customerCreatedAt: "2025-03-01T00:00:00.000Z",
      }),
      person({
        personId: "p2",
        customerId: "0194a000-0000-7000-8000-00000000000b",
        email: "ana@example.com",
        customerCreatedAt: "2026-06-01T00:00:00.000Z",
      }),
    ]);
    expect(result).toEqual({ kind: "LINK", customerId: "0194a000-0000-7000-8000-00000000000b" });
  });

  it("creates a new customer with no duplicate marker when nothing matches", () => {
    expect(
      matchCustomer({ email: "nova@example.com", phone: "+351910000000", surname: "Rocha" }, [
        person({ personId: "p1", email: "outra@example.com", phone: "+351920000000" }),
      ]),
    ).toEqual({ kind: "NEW", duplicateOf: [] });
  });
});
