import { fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";

import { QuoteEditor } from "../src/quote-editor.js";
import type { MockQuoteApi } from "./quote-fixtures.js";
import { QUOTE_ID } from "./quote-fixtures.js";

/** fetch stand-in backed by the stateful mock; 204 answers carry no body. */
export const stubFetch = (api: MockQuoteApi): void => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const answer = api.handle(
        init?.method ?? "GET",
        String(input),
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      );
      const status = answer?.[0] ?? 404;
      return new Response(status === 204 ? null : JSON.stringify(answer?.[1] ?? {}), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  URL.createObjectURL = vi.fn(() => "blob:test");
  URL.revokeObjectURL = vi.fn();
};

export const openEditor = async (
  api: MockQuoteApi,
  tab: "Orçamento" | "Proposta ao cliente" = "Orçamento",
): Promise<void> => {
  stubFetch(api);
  render(<QuoteEditor quoteId={QUOTE_ID} onAuthenticationRequired={vi.fn()} />);
  await screen.findByRole("heading", { name: "Orçamento ORC-2027-0007" });
  if (tab !== "Orçamento") fireEvent.click(screen.getByRole("tab", { name: tab }));
};

export const pngFile = (name = "print.png", type = "image/png"): File =>
  new File([new Uint8Array([137, 80, 78, 71])], name, { type });

export const clipboardWith = (files: File[], text = ""): unknown => ({
  getData: () => text,
  items: files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
  files,
});
