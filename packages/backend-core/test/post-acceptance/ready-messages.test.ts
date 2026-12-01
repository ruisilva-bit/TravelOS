import { describe, expect, it } from "vitest";

import {
  buildWhatsappLink,
  formatMoneyPt,
  messageForAcceptance,
  messageForTripDocs,
  type AcceptanceMessageInput,
} from "../../src/modules/post-acceptance/domain/ready-messages.js";

const agency = {
  displayName: "Agência Teste",
  iban: "PT50000201231234567890154",
  paymentInstructions: "Indicar o nome do titular na transferência.",
};

const acceptance = (overrides: Partial<AcceptanceMessageInput> = {}): AcceptanceMessageInput => ({
  agency,
  customerFirstName: "Marta",
  customer: { email: "marta@example.test", phone: "+351912345678" },
  quote: {
    totalMinor: 250_000n,
    currency: "EUR",
    scale: 2,
    depositMinor: 75_050n,
    balanceDueDate: "2027-04-01",
  },
  travellerDataUrl: "https://site.example.test/p/#abc123",
  ...overrides,
});

describe("pt-PT money formatting", () => {
  it("formats with a no-break thousands space, comma decimals and the euro sign", () => {
    expect(formatMoneyPt({ minorUnits: 123_450n, currency: "EUR", scale: 2 })).toBe("1 234,50 €");
    expect(formatMoneyPt({ minorUnits: 5n, currency: "EUR", scale: 2 })).toBe("0,05 €");
    expect(formatMoneyPt({ minorUnits: 100_000_000n, currency: "EUR", scale: 2 })).toBe(
      "1 000 000,00 €",
    );
    expect(formatMoneyPt({ minorUnits: 1200n, currency: "USD", scale: 0 })).toBe("1 200 USD");
  });

  it("refuses negative amounts and invalid scales instead of producing text", () => {
    expect(() => formatMoneyPt({ minorUnits: -1n, currency: "EUR", scale: 2 })).toThrow(RangeError);
    expect(() => formatMoneyPt({ minorUnits: 1n, currency: "EUR", scale: 9 })).toThrow(RangeError);
  });
});

describe("messageForAcceptance", () => {
  it("states the deposit, the IBAN in groups of four, the instructions and the balance date", () => {
    const message = messageForAcceptance(acceptance());
    expect(message.text).toContain("Olá Marta,");
    expect(message.text).toContain("o sinal de 750,50 €");
    expect(message.text).toContain("IBAN: PT50 0002 0123 1234 5678 9015 4");
    expect(message.text).toContain("Indicar o nome do titular na transferência.");
    expect(message.text).toContain("O saldo de 1 749,50 € deve ser pago até 01/04/2027.");
    expect(message.text).toContain("https://site.example.test/p/#abc123");
    expect(message.text).not.toContain("Enviaremos");
  });

  it("says the payment data follows soon when the agency has no IBAN", () => {
    const message = messageForAcceptance(
      acceptance({
        agency: { displayName: "Agência Teste", iban: null, paymentInstructions: null },
      }),
    );
    expect(message.text).toContain("Enviaremos os dados para pagamento em breve.");
    expect(message.text).not.toContain("IBAN:");
  });

  it("omits the amount line when the quote has no deposit field, and omits the link when unknown", () => {
    const message = messageForAcceptance(
      acceptance({
        quote: { totalMinor: 250_000n, currency: "EUR", scale: 2 },
        travellerDataUrl: null,
      }),
    );
    expect(message.text).toContain("Para avançar com a reserva, pedimos o sinal.");
    expect(message.text).not.toContain("€ deve ser pago");
    expect(message.text).not.toContain("https://");
  });

  it("builds the mailto subject and the WhatsApp link with the E.164 number only", () => {
    const message = messageForAcceptance(acceptance());
    expect(message.mailtoUrl.startsWith("mailto:marta%40example.test?subject=")).toBe(true);
    expect(message.mailtoUrl).toContain(encodeURIComponent("Próximos passos para a sua viagem"));
    expect(message.whatsappUrl.startsWith("https://wa.me/351912345678?text=")).toBe(true);
    expect(message.whatsappUrl).toContain(encodeURIComponent("IBAN: PT50 0002"));

    const unknownPhone = messageForAcceptance(
      acceptance({ customer: { email: null, phone: "912 345 678" } }),
    );
    expect(unknownPhone.whatsappUrl.startsWith("https://wa.me/?text=")).toBe(true);
    expect(unknownPhone.mailtoUrl.startsWith("mailto:?subject=")).toBe(true);
  });

  it("uses a neutral greeting when the first name is unknown", () => {
    expect(
      messageForAcceptance(acceptance({ customerFirstName: null })).text.startsWith("Olá,"),
    ).toBe(true);
  });
});

describe("messageForTripDocs", () => {
  it("links the trip documents and signs with the agency name", () => {
    const message = messageForTripDocs({
      agency,
      customerFirstName: "Marta",
      customer: { email: null, phone: null },
      docsUrl: "https://site.example.test/d/xyz",
    });
    expect(message.text).toContain("Olá Marta,");
    expect(message.text).toContain("https://site.example.test/d/xyz");
    expect(message.text.endsWith("Agência Teste")).toBe(true);
    expect(message.mailtoUrl).toContain(encodeURIComponent("Documentação da sua viagem"));
    expect(message.whatsappUrl).toBe(`https://wa.me/?text=${encodeURIComponent(message.text)}`);
  });
});

describe("buildWhatsappLink", () => {
  it("includes digits only for an E.164 phone", () => {
    expect(buildWhatsappLink("+351 912", "x")).toBe("https://wa.me/?text=x");
    expect(buildWhatsappLink("+351912345678", "x")).toBe("https://wa.me/351912345678?text=x");
    expect(buildWhatsappLink(null, "x")).toBe("https://wa.me/?text=x");
  });
});

describe("accepted amounts from the snapshot", () => {
  const snapshot = (deposit: unknown) => ({
    totals: {
      pvpFinal: { minorUnits: "90000", currency: "EUR", scale: 2 },
      deposit,
      balanceDueDate: "2029-08-01",
    },
  });

  it("keeps a deposit in the same currency and scale, and drops one that differs", async () => {
    const { acceptedAmountsFromSnapshot } = await import("../../src/index.js");
    expect(
      acceptedAmountsFromSnapshot(snapshot({ minorUnits: "30000", currency: "EUR", scale: 2 }))
        ?.depositMinor,
    ).toBe(30000n);
    // A deposit in another currency or scale cannot be subtracted from the total: it is treated as unknown.
    expect(
      acceptedAmountsFromSnapshot(snapshot({ minorUnits: "30000", currency: "USD", scale: 2 }))
        ?.depositMinor,
    ).toBeNull();
    expect(
      acceptedAmountsFromSnapshot(snapshot({ minorUnits: "300", currency: "EUR", scale: 0 }))
        ?.depositMinor,
    ).toBeNull();
  });
});
