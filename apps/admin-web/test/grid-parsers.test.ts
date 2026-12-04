import { describe, expect, it } from "vitest";

import {
  isoToEditable,
  isoToShort,
  parseDateInput,
  parseDecimalInput,
  parseIntegerInput,
} from "../src/grid/parsers.js";

describe("parseDecimalInput (pt-PT)", () => {
  it("reads a decimal comma, thousands dots and spaces", () => {
    expect(parseDecimalInput("12,5")).toBe("12.50");
    expect(parseDecimalInput("1.234,56")).toBe("1234.56");
    expect(parseDecimalInput("1 234,5 €")).toBe("1234.50");
    expect(parseDecimalInput("1.234")).toBe("1234.00");
    expect(parseDecimalInput("12.5")).toBe("12.50");
    expect(parseDecimalInput("0.05")).toBe("0.05");
    expect(parseDecimalInput(",5")).toBe("0.50");
    expect(parseDecimalInput("7")).toBe("7.00");
  });

  it("rounds half up beyond the currency decimals and supports zero-decimal currencies", () => {
    expect(parseDecimalInput("1,005")).toBe("1.01");
    expect(parseDecimalInput("1,004")).toBe("1.00");
    expect(parseDecimalInput("1.500", 0)).toBe("1500");
    expect(parseDecimalInput("9999999999999999,99")).toBe("9999999999999999.99");
  });

  it("returns empty for empty text and null for anything unreadable", () => {
    expect(parseDecimalInput("")).toBe("");
    expect(parseDecimalInput("  ")).toBe("");
    for (const bad of ["abc", "-5", "1,2,3", "12,5x", ","]) {
      expect(parseDecimalInput(bad)).toBeNull();
    }
  });
});

describe("parseDateInput", () => {
  const ref = "2027-05-01";
  it("accepts dd/mm, dd/mm/yy, dd/mm/yyyy and ISO", () => {
    expect(parseDateInput("12/6", ref)).toBe("2027-06-12");
    expect(parseDateInput("12-06", ref)).toBe("2027-06-12");
    expect(parseDateInput("12.6.27", ref)).toBe("2027-06-12");
    expect(parseDateInput("12/06/2027", ref)).toBe("2027-06-12");
    expect(parseDateInput("2027-06-12", ref)).toBe("2027-06-12");
    expect(parseDateInput("2027-6-2", ref)).toBe("2027-06-02");
    expect(parseDateInput("", ref)).toBe("");
  });

  it("completes the year from the reference, rolling into the next year when needed", () => {
    expect(parseDateInput("30/4", ref)).toBe("2027-04-30");
    expect(parseDateInput("3/1", "2027-12-28")).toBe("2028-01-03");
    expect(parseDateInput("3/1", null, new Date("2027-02-02T00:00:00Z"))).toBe("2027-01-03");
  });

  it("rejects impossible dates and unreadable text", () => {
    for (const bad of ["31/2", "30/2/2027", "0/5", "13/13", "abc", "12/6/2", "2027-13-01"]) {
      expect(parseDateInput(bad, ref)).toBeNull();
    }
    // No 29 February in 2027: the year rolls over to the next one that has it.
    expect(parseDateInput("29/2", "2027-01-01")).toBe("2028-02-29");
  });

  it("formats for typing and for a narrow cell", () => {
    expect(isoToEditable("2027-06-12")).toBe("12/06/2027");
    expect(isoToShort("2027-06-12")).toBe("12/06/27");
  });
});

describe("parseIntegerInput", () => {
  it("reads whole numbers only", () => {
    expect(parseIntegerInput("12")).toBe(12);
    expect(parseIntegerInput("")).toBe("");
    expect(parseIntegerInput("1,5")).toBeNull();
    expect(parseIntegerInput("-1")).toBeNull();
  });
});
