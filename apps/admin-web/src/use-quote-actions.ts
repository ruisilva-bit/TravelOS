import { useCallback } from "react";

import {
  addAdminQuoteLine,
  addAdminQuoteLineFromCatalog,
  deleteAdminQuoteLine,
  duplicateAdminQuoteLine,
  reorderAdminQuoteLines,
  setAdminQuoteRounding,
  shiftAdminQuoteDates,
  updateAdminQuote,
  updateAdminQuoteLine,
} from "./api.js";
import { cleanLinePatch, headerToRequest, lineToRequest } from "./quote-format.js";
import type {
  HeaderPatch,
  QuoteCategory,
  QuoteDetail,
  QuoteLine,
  QuoteSection,
} from "./quote-format.js";
import { applyOrder } from "./quote-order.js";
import type { OrderEntry } from "./quote-order.js";
import type { PastedLine } from "./quote-paste.js";
import type { useQuoteEditor } from "./use-quote-editor.js";

export interface NewLine {
  readonly section: QuoteSection;
  readonly service: string;
  readonly category: QuoteCategory;
  readonly supplier?: string | null;
  readonly netSupplierMinor?: string;
  readonly recommendedMinor?: string;
  readonly pvpMinor?: string;
  readonly startDate?: string | null;
  readonly endDate?: string | null;
}

const idsOf = (detail: QuoteDetail | null): Set<string> =>
  new Set(detail === null ? [] : detail.lines.map((line) => line.id));

/** Every write the quote sheet makes. Each goes through the editor's queue (fresh lock versions). */
export function useQuoteActions(
  editor: ReturnType<typeof useQuoteEditor>,
  quoteId: string,
  /** The pictures of a catalog item were copied into the proposal (how many, how many did not fit). */
  onCatalogImages?: (added: number, skipped: number, unavailable: boolean) => void,
) {
  const { run } = editor;

  const patchHeader = useCallback(
    (patch: HeaderPatch): void => {
      void run(
        (current) => updateAdminQuote(quoteId, headerToRequest(current, patch)),
        (current) => ({ ...current, quote: { ...current.quote, ...patch } }),
      );
    },
    [run, quoteId],
  );

  const patchLine = useCallback(
    (line: QuoteLine, patch: Partial<QuoteLine>): void => {
      const cleaned = cleanLinePatch(patch);
      void run(
        (current) => {
          const latest = current.lines.find((entry) => entry.id === line.id);
          return latest === undefined
            ? Promise.resolve(current)
            : updateAdminQuoteLine(quoteId, line.id, lineToRequest(latest, cleaned));
        },
        (current) => ({
          ...current,
          lines: current.lines.map((entry) =>
            entry.id === line.id ? { ...entry, ...cleaned } : entry,
          ),
        }),
      );
    },
    [run, quoteId],
  );

  /** Creates one line; resolves to its id (null when the write failed). */
  const addLine = useCallback(
    async (draft: NewLine): Promise<string | null> => {
      let before = new Set<string>();
      const { section, ...line } = draft;
      const after = await run((current) => {
        before = idsOf(current);
        return addAdminQuoteLine(quoteId, {
          section,
          category: line.category,
          service: line.service,
          ...(line.supplier === undefined ? {} : { supplier: line.supplier }),
          ...(line.netSupplierMinor === undefined
            ? {}
            : { netSupplierMinor: line.netSupplierMinor }),
          ...(line.recommendedMinor === undefined
            ? {}
            : { recommendedMinor: line.recommendedMinor }),
          ...(line.pvpMinor === undefined ? {} : { pvpMinor: line.pvpMinor }),
          ...(line.startDate == null ? {} : { startDate: line.startDate }),
          ...(line.endDate == null ? {} : { endDate: line.endDate }),
        });
      });
      return after?.lines.find((entry) => !before.has(entry.id))?.id ?? null;
    },
    [run, quoteId],
  );

  /** Creates a line from a catalog item; resolves to its id (null when the write failed). */
  const addFromCatalog = useCallback(
    async (section: QuoteSection, catalogItemId: string): Promise<string | null> => {
      let before = new Set<string>();
      const after = await run((current) => {
        before = idsOf(current);
        return addAdminQuoteLineFromCatalog(quoteId, { catalogItemId, sheet: section });
      });
      const added = after?.imagesAdded ?? 0;
      const skipped = after?.imagesSkipped ?? 0;
      const unavailable = after?.imagesUnavailable === true;
      if (added + skipped > 0 || unavailable) onCatalogImages?.(added, skipped, unavailable);
      return after?.lines.find((entry) => !before.has(entry.id))?.id ?? null;
    },
    [run, quoteId, onCatalogImages],
  );

  /** Pasted block: one line per row, created one after the other. */
  const addLines = useCallback(
    async (section: QuoteSection, lines: readonly PastedLine[]): Promise<string | null> => {
      let last: string | null = null;
      for (const line of lines) {
        last = (await addLine({ section, ...line })) ?? last;
      }
      return last;
    },
    [addLine],
  );

  const duplicate = useCallback(
    async (line: QuoteLine): Promise<string | null> => {
      let before = new Set<string>();
      const after = await run((current) => {
        before = idsOf(current);
        return duplicateAdminQuoteLine(quoteId, line.id);
      });
      return after?.lines.find((entry) => !before.has(entry.id))?.id ?? null;
    },
    [run, quoteId],
  );

  const remove = useCallback(
    async (line: QuoteLine): Promise<void> => {
      await run((current) => {
        const latest = current.lines.find((entry) => entry.id === line.id) ?? line;
        return deleteAdminQuoteLine(quoteId, line.id, latest.lockVersion);
      });
    },
    [run, quoteId],
  );

  const reorder = useCallback(
    (order: OrderEntry[]): void => {
      void run(
        (current) =>
          reorderAdminQuoteLines(quoteId, {
            expectedLockVersion: current.quote.lockVersion,
            order,
          }),
        (current) => applyOrder(current, order),
      );
    },
    [run, quoteId],
  );

  const setRounding = useCallback(
    (rounding: QuoteDetail["quote"]["roundingUnit"]): void => {
      void run(
        (current) =>
          setAdminQuoteRounding(quoteId, {
            expectedLockVersion: current.quote.lockVersion,
            rounding,
          }),
        (current) => ({ ...current, quote: { ...current.quote, roundingUnit: rounding } }),
      );
    },
    [run, quoteId],
  );

  /** Moves every line date and the trip dates by `days`, in one backend transaction. */
  const shiftDates = useCallback(
    (days: number): void => {
      void run((current) =>
        shiftAdminQuoteDates(quoteId, { expectedLockVersion: current.quote.lockVersion, days }),
      );
    },
    [run, quoteId],
  );

  return {
    patchHeader,
    patchLine,
    addLine,
    addLines,
    addFromCatalog,
    duplicate,
    remove,
    reorder,
    setRounding,
    shiftDates,
  };
}
