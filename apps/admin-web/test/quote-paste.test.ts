import { describe, expect, it } from "vitest";

import { looksLikeBlock, parsePastedLines } from "../src/quote-paste.js";

describe("pasted lines", () => {
  it("recognises a block (several lines or several columns) and not one typed phrase", () => {
    expect(looksLikeBlock("Hotel Vila Baleira")).toBe(false);
    expect(looksLikeBlock("Hotel\tForn")).toBe(true);
    expect(looksLikeBlock("Linha 1\nLinha 2")).toBe(true);
  });

  it("reads serviço, fornecedor, NET, recomendado, PVP, início, fim in that order", () => {
    const lines = parsePastedLines(
      "Hotel Vila Baleira\tMadeira Hotels\t1.200,50\t1400\t1.650\t10/5\t14/5\r\nTransfer privado\t\t30\t\t45\n\n",
      "EUR",
      "2027-05-01",
    );
    expect(lines).toEqual([
      {
        service: "Hotel Vila Baleira",
        category: "ACCOMMODATION",
        supplier: "Madeira Hotels",
        netSupplierMinor: "120050",
        recommendedMinor: "140000",
        pvpMinor: "165000",
        startDate: "2027-05-10",
        endDate: "2027-05-14",
      },
      {
        service: "Transfer privado",
        category: "TRANSFER",
        supplier: null,
        netSupplierMinor: "3000",
        recommendedMinor: "0",
        pvpMinor: "4500",
        startDate: null,
        endDate: null,
      },
    ]);
  });

  it("skips a header row, rows without a service, and drops an end date before the start", () => {
    const lines = parsePastedLines(
      "Serviço\tFornecedor\tNET\n\t\t10\nSeguro\tSeg\tabc\t\t\t14/5\t10/5",
      "EUR",
      "2027-05-01",
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      service: "Seguro",
      category: "INSURANCE",
      netSupplierMinor: "0",
      startDate: "2027-05-14",
      endDate: null,
    });
  });
});
