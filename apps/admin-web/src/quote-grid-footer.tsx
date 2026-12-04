import { formatMoney } from "@travelos/design-system";

import { agencyNetMinor, formatBp, minorToDecimal, sumMinor } from "./quote-format.js";
import type { QuoteDetail, QuoteLine } from "./quote-format.js";

export interface QuoteGridFooterProps {
  readonly lines: readonly QuoteLine[];
  readonly quote: QuoteDetail["quote"];
  /** Number of columns on screen. */
  readonly columns: number;
}

/** Subtotals of the included lines and, apart, of the optional ones (quantity times unit price). */
export function QuoteGridFooter({ lines, quote, columns }: QuoteGridFooterProps) {
  const money = (minor: string): string =>
    formatMoney(minorToDecimal(minor, quote.currencyCode), quote.currencyCode);
  const rows = (["BASE", "OPTION"] as const).map((section) => {
    const own = lines.filter((line) => line.section === section);
    const times = (pick: (line: QuoteLine) => string): string =>
      sumMinor(own.map((line) => (BigInt(pick(line)) * BigInt(line.quantity)).toString()));
    return {
      section,
      count: own.length,
      net: times((line) => line.netSupplierMinor),
      recommended: times((line) => line.recommendedMinor),
      pvp: times((line) => line.pvpMinor),
      agency: times((line) =>
        agencyNetMinor(line.netSupplierMinor, line.recommendedMinor, quote.agencyNetShareBp),
      ),
    };
  });
  return (
    <tfoot>
      {rows.map((row) =>
        row.section === "OPTION" && row.count === 0 ? null : (
          <tr
            key={row.section}
            className="q-subtotal"
            data-type={row.section === "OPTION" ? "option" : "base"}
          >
            <th scope="row" colSpan={5}>
              {row.section === "BASE" ? "Total incluído" : "Total opcional (à parte)"}
            </th>
            <td className="q-num">{money(row.net)}</td>
            <td className="q-num">{money(row.recommended)}</td>
            <td className="q-num q-num--strong">{money(row.pvp)}</td>
            <td className="q-num" title="Margem sobre o NET da agência">
              {BigInt(row.pvp) > 0n
                ? formatBp(
                    Number(((BigInt(row.pvp) - BigInt(row.agency)) * 10_000n) / BigInt(row.pvp)),
                  )
                : ""}
            </td>
            <td colSpan={Math.max(columns - 9, 1)} />
          </tr>
        ),
      )}
    </tfoot>
  );
}
