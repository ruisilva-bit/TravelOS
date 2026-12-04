import { Button, Dialog } from "@travelos/design-system";

import type { QuoteLine } from "../quote-format.js";
import type { CatalogItem } from "./catalog-cells.js";

/** Asked only when picking a catalog item would replace prices already typed on the line. */
export function CatalogPickDialog({
  picking,
  onClose,
  onChoose,
}: {
  readonly picking: { readonly line: QuoteLine; readonly item: CatalogItem } | null;
  readonly onClose: () => void;
  readonly onChoose: (withPrices: boolean) => void;
}) {
  return (
    <Dialog
      open={picking !== null}
      title="Substituir os preços da linha?"
      description={
        picking === null
          ? undefined
          : `“${picking.item.service}” tem preços diferentes dos que já escreveu nesta linha.`
      }
      confirmLabel="Substituir preços"
      onClose={onClose}
      onConfirm={() => onChoose(true)}
    >
      <Button onClick={() => onChoose(false)}>Manter os meus preços</Button>
    </Dialog>
  );
}
