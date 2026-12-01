// Ready-to-send messages for the agent: after a quote is accepted (payment and traveller data) and once the
// trip documents are published. Nothing is sent automatically; the agent copies the text or opens the mailto
// or WhatsApp link. Money is bigint minor units formatted pt-PT with integer arithmetic only.

import { formatIbanGroups } from "../../agency-profile/domain/iban.js";
import { buildMailtoUrl, formatPtDate } from "../../quotes/domain/quote-proposal.js";

export interface ReadyMessage {
  readonly text: string;
  readonly mailtoUrl: string;
  readonly whatsappUrl: string;
}

export interface ReadyMessageAgency {
  readonly displayName: string;
  /** Compact IBAN (no spaces) or null when the agency has not set one. */
  readonly iban: string | null;
  readonly paymentInstructions: string | null;
}

export interface ReadyMessageContact {
  readonly email: string | null;
  /** Phone as stored; only an E.164 number (+ and digits) gives a WhatsApp number. */
  readonly phone: string | null;
}

export interface AcceptedQuoteAmounts {
  readonly totalMinor: bigint;
  readonly currency: string;
  /** Decimal places of the currency (2 for EUR). */
  readonly scale: number;
  /** Deposit (sinal) in minor units; omitted or null when the quote has no deposit field. */
  readonly depositMinor?: bigint | null;
  /** ISO calendar date by which the balance is due, or null. */
  readonly balanceDueDate?: string | null;
}

export interface AcceptanceMessageInput {
  readonly agency: ReadyMessageAgency;
  readonly customerFirstName: string | null;
  readonly customer: ReadyMessageContact;
  readonly quote: AcceptedQuoteAmounts;
  /** Customer link where the traveller form is shown; null when it is not known here. */
  readonly travellerDataUrl: string | null;
}

export interface TripDocsMessageInput {
  readonly agency: ReadyMessageAgency;
  readonly customerFirstName: string | null;
  readonly customer: ReadyMessageContact;
  readonly docsUrl: string;
}

const NBSP = " ";
const MAXIMUM_SCALE = 4;
const E164 = /^\+[1-9]\d{6,14}$/u;

/** pt-PT amount: thousands separated by a no-break space, comma decimals, euro sign: "1 234,50 €". */
export const formatMoneyPt = (amount: {
  readonly minorUnits: bigint;
  readonly currency: string;
  readonly scale: number;
}): string => {
  if (!Number.isInteger(amount.scale) || amount.scale < 0 || amount.scale > MAXIMUM_SCALE) {
    throw new RangeError("Money scale must be an integer between 0 and 4");
  }
  if (amount.minorUnits < 0n)
    throw new RangeError("Money amounts shown to customers are not negative");
  const divisor = 10n ** BigInt(amount.scale);
  const whole = (amount.minorUnits / divisor).toString().replace(/\B(?=(\d{3})+(?!\d))/gu, NBSP);
  const fraction =
    amount.scale === 0
      ? ""
      : `,${(amount.minorUnits % divisor).toString().padStart(amount.scale, "0")}`;
  const symbol = amount.currency === "EUR" ? "€" : amount.currency;
  return `${whole}${fraction}${NBSP}${symbol}`;
};

/** wa.me link: the number is included only for a stored E.164 phone; otherwise the chooser opens. */
export const buildWhatsappLink = (phone: string | null, text: string): string => {
  const digits = phone !== null && E164.test(phone.trim()) ? phone.trim().slice(1) : "";
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
};

const greeting = (firstName: string | null): string => {
  const trimmed = firstName?.trim() ?? "";
  return trimmed === "" ? "Olá," : `Olá ${trimmed},`;
};

const paymentLines = (agency: ReadyMessageAgency): string[] => {
  if (agency.iban === null) return ["Enviaremos os dados para pagamento em breve."];
  const lines = ["Pagamento por transferência bancária:", `IBAN: ${formatIbanGroups(agency.iban)}`];
  const instructions = agency.paymentInstructions?.trim() ?? "";
  if (instructions !== "") lines.push(instructions);
  return lines;
};

const finish = (text: string, subject: string, contact: ReadyMessageContact): ReadyMessage => ({
  text,
  mailtoUrl: buildMailtoUrl(contact.email, subject, text),
  whatsappUrl: buildWhatsappLink(contact.phone, text),
});

export const messageForAcceptance = (input: AcceptanceMessageInput): ReadyMessage => {
  const { quote, agency } = input;
  const deposit = quote.depositMinor ?? 0n;
  const balance = quote.totalMinor - deposit;
  const lines: string[] = [
    greeting(input.customerFirstName),
    "",
    "Obrigado pela aceitação da proposta.",
  ];

  if (deposit > 0n) {
    lines.push(
      `Para avançar com a reserva, pedimos o sinal de ${formatMoneyPt({ minorUnits: deposit, currency: quote.currency, scale: quote.scale })}.`,
    );
  } else {
    lines.push("Para avançar com a reserva, pedimos o sinal.");
  }
  lines.push("", ...paymentLines(agency));

  if (balance > 0n && quote.balanceDueDate) {
    lines.push(
      "",
      `O saldo de ${formatMoneyPt({ minorUnits: balance, currency: quote.currency, scale: quote.scale })} deve ser pago até ${formatPtDate(quote.balanceDueDate)}.`,
    );
  }
  if (input.travellerDataUrl !== null) {
    lines.push(
      "",
      `Entretanto, pode preencher os dados dos viajantes neste link: ${input.travellerDataUrl}`,
    );
  }
  lines.push("", "Qualquer dúvida, estou disponível.", agency.displayName);

  return finish(lines.join("\n"), "Próximos passos para a sua viagem", input.customer);
};

export const messageForTripDocs = (input: TripDocsMessageInput): ReadyMessage => {
  const text = [
    greeting(input.customerFirstName),
    "",
    `A documentação da sua viagem já está disponível: ${input.docsUrl}`,
    "",
    "Pode descarregar aqui os bilhetes, vouchers e o itinerário final. Qualquer dúvida, estou disponível.",
    input.agency.displayName,
  ].join("\n");
  return finish(text, "Documentação da sua viagem", input.customer);
};
