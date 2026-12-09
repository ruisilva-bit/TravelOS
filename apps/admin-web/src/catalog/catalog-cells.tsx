import { CategoryChip, formatMoney } from "@travelos/design-system";
import { useMemo } from "react";

import type { AdminCatalogItemV1Response } from "@travelos/contracts/admin";

import {
  adminCatalogImageContentUrl,
  listAdminCatalogItems,
  listAdminCatalogSuppliers,
} from "../api.js";
import { GridCell } from "../grid/index.js";
import type { GridCellProps, GridSuggestion } from "../grid/index.js";
import { useContentBlobUrl } from "../quote-image-blob.js";
import { CATEGORY_CHIP_LABELS, categoryTone, minorToDecimal } from "../quote-format.js";
import { useSuggestSearch } from "./use-suggest-search.js";

export type CatalogItem = AdminCatalogItemV1Response;

type CellProps = Omit<GridCellProps, "suggest" | "kind">;

/** Service cell with catalog autocomplete; Enter without picking keeps the typed text. */
export function CatalogServiceCell({
  onPick,
  ...cell
}: CellProps & { readonly onPick: (item: CatalogItem) => void }) {
  const search = useSuggestSearch<CatalogItem>(
    async (q) => (await listAdminCatalogItems({ q, limit: 8 })).items,
  );
  const options = useMemo<GridSuggestion[]>(
    () =>
      search.items.map((item) => ({
        id: item.id,
        label: item.service,
        detail: item.supplierName ?? undefined,
        chip: (
          <CategoryChip tone={categoryTone(item.category)}>
            {CATEGORY_CHIP_LABELS[item.category]}
          </CategoryChip>
        ),
        trailing:
          item.pvpMinor === null
            ? undefined
            : formatMoney(minorToDecimal(item.pvpMinor, item.currency), item.currency),
      })),
    [search.items],
  );
  return (
    <GridCell
      {...cell}
      suggest={{
        items: options,
        onInput: search.onInput,
        onClose: search.clear,
        onPick: (id) => {
          const item = search.items.find((entry) => entry.id === id);
          search.clear();
          if (item !== undefined) onPick(item);
        },
      }}
    />
  );
}

/** Supplier cell: suggestions are the supplier names already used in the catalog and quotes. */
export function SupplierCell({
  onPick,
  ...cell
}: CellProps & { readonly onPick: (supplier: string) => void }) {
  const search = useSuggestSearch<string>(async (q) => (await listAdminCatalogSuppliers(q)).items);
  const options = useMemo<GridSuggestion[]>(
    () => search.items.map((name) => ({ id: name, label: name })),
    [search.items],
  );
  return (
    <GridCell
      {...cell}
      suggest={{
        items: options,
        onInput: search.onInput,
        onClose: search.clear,
        onPick: (id) => {
          search.clear();
          onPick(id);
        },
      }}
    />
  );
}

/** The first picture of a catalog item as a small thumbnail (an empty box when it has none). */
export function CatalogThumb({ item }: { readonly item: CatalogItem }) {
  const url = useContentBlobUrl(
    item.firstImageId === null ? null : adminCatalogImageContentUrl(item.id, item.firstImageId),
  );
  return (
    <span className="cat-thumb">
      {url === null ? null : <img src={url} alt={`Imagem de ${item.service}`} />}
    </span>
  );
}
