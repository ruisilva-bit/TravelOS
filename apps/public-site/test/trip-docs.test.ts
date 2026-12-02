// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { formatSize, renderTripDocs } from "../src/trip-docs-page.js";
import { fakeApi, TOKEN } from "./fakes.js";

const reply = (
  payload: unknown,
  state: Partial<{ latest: boolean; expired: boolean; expiresAt: string | null }> = {},
) => ({
  kind: "TRIP_DOCS" as const,
  payload,
  state: { latest: true, expired: false, accepted: false, expiresAt: null, ...state },
});

const payload = {
  schemaVersion: 1,
  trip: {
    title: "Madeira <b>2027</b>",
    startDate: "2027-06-14",
    endDate: "2027-06-20",
    items: [
      { title: "Voo Lisboa - Funchal", description: "Saída às 08:10." },
      { title: "Hotel", description: null },
    ],
  },
  files: [
    {
      id: "6f1c2a3e-1111-4222-8333-444455556666",
      filename: "bilhete.pdf",
      mime: "application/pdf",
      sizeBytes: 1_258_291,
    },
  ],
};

describe("trip documentation page", () => {
  it("shows the itinerary and download links through the functions, as text only", () => {
    const root = document.createElement("div");
    renderTripDocs(root, TOKEN, reply(payload), fakeApi());
    expect(root.querySelector("h1")?.textContent).toBe("Madeira <b>2027</b>");
    expect(root.querySelector("h1 b")).toBeNull();
    expect(root.textContent).toContain("14 de junho de 2027 a 20 de junho de 2027");
    expect(root.querySelectorAll(".timeline li")).toHaveLength(2);
    const link = root.querySelector<HTMLAnchorElement>("a.file")!;
    expect(link.href).toBe(
      `https://functions.example.test/download?token=${TOKEN}&file=6f1c2a3e-1111-4222-8333-444455556666`,
    );
    expect(link.textContent).toContain("bilhete.pdf");
    expect(link.textContent).toContain("1,2 MB");
    expect(link.rel).toContain("noreferrer");
  });

  it("an expired or replaced link says so", () => {
    const root = document.createElement("div");
    renderTripDocs(root, TOKEN, reply(null, { expired: true }), fakeApi());
    expect(root.textContent).toContain("expirou");
    renderTripDocs(
      root,
      TOKEN,
      reply(null, { expired: true, expiresAt: "2027-03-15T12:00:00Z" }),
      fakeApi(),
    );
    expect(root.textContent).toContain("expirou em 15 de março de 2027");
    renderTripDocs(root, TOKEN, reply(null, { latest: false }), fakeApi());
    expect(root.textContent).toContain("foi atualizada");
  });

  it("formats sizes", () => {
    expect(formatSize(500)).toBe("500 B");
    expect(formatSize(2048)).toBe("2 KB");
  });
});
