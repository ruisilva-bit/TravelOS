import { describe, expect, it } from "vitest";

import {
  formatIbanGroups,
  isValidCompactIban,
  validateAgencyIban,
} from "../../src/modules/agency-profile/domain/iban.js";
import { InputValidationError } from "../../src/modules/trip-operations/application/trip-slice.js";
import { validateAgencyProfileDraft } from "../../src/modules/agency-profile/domain/agency-profile.js";

describe("agency IBAN validation", () => {
  it("accepts a valid Portuguese IBAN and stores it compact and uppercase", () => {
    expect(validateAgencyIban("pt50 0002 0123 1234 5678 9015 4")).toBe("PT50000201231234567890154");
  });

  it("accepts valid IBANs of other countries through the generic mod-97 check", () => {
    expect(isValidCompactIban("GB82WEST12345698765432")).toBe(true);
    expect(isValidCompactIban("DE89370400440532013000")).toBe(true);
  });

  it("refuses a wrong checksum, a wrong Portuguese length and bad shapes", () => {
    expect(isValidCompactIban("PT50000201231234567890155")).toBe(false);
    expect(isValidCompactIban("PT5000020123123456789015")).toBe(false);
    expect(isValidCompactIban("PT5000020123123456789015A")).toBe(false);
    expect(isValidCompactIban("1234567890123456")).toBe(false);
    expect(isValidCompactIban("XX")).toBe(false);
    expect(() => validateAgencyIban("PT50000201231234567890155")).toThrow(InputValidationError);
    expect(() => validateAgencyIban(42)).toThrow(InputValidationError);
  });

  it("treats null and blank as no IBAN", () => {
    expect(validateAgencyIban(null)).toBeNull();
    expect(validateAgencyIban(undefined)).toBeNull();
    expect(validateAgencyIban("   ")).toBeNull();
  });

  it("prints the IBAN in groups of four", () => {
    expect(formatIbanGroups("PT50000201231234567890154")).toBe("PT50 0002 0123 1234 5678 9015 4");
    expect(formatIbanGroups("GB82WEST12345698765432")).toBe("GB82 WEST 1234 5698 7654 32");
  });

  it("validates iban and payment instructions inside the agency profile draft", () => {
    const draft = validateAgencyProfileDraft({
      displayName: "Agência Teste",
      iban: "PT50 0002 0123 1234 5678 9015 4",
      paymentInstructions: "Indicar o nome na transferência.\r\nReferência: a sua viagem",
    });
    expect(draft.iban).toBe("PT50000201231234567890154");
    expect(draft.paymentInstructions).toBe(
      "Indicar o nome na transferência.\nReferência: a sua viagem",
    );

    expect(() =>
      validateAgencyProfileDraft({ displayName: "A", iban: "PT50000201231234567890155" }),
    ).toThrow(InputValidationError);
    expect(() =>
      validateAgencyProfileDraft({ displayName: "A", paymentInstructions: "x".repeat(1001) }),
    ).toThrow(InputValidationError);
    expect(() =>
      validateAgencyProfileDraft({ displayName: "A", paymentInstructions: "linha\u0007" }),
    ).toThrow(InputValidationError);
    expect(validateAgencyProfileDraft({ displayName: "A" })).toMatchObject({
      iban: null,
      paymentInstructions: null,
    });
  });
});
