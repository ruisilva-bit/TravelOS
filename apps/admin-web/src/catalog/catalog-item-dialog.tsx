import { Dialog, Select, StateMessage, TextArea, TextField } from "@travelos/design-system";
import { useState } from "react";

import { AdminApiError, createAdminCatalogItem, updateAdminCatalogItem } from "../api.js";
import { crmErrorMessage, isAuthenticationRequired } from "../crm-shared.js";
import { decimalToEditable, parseDecimalInput } from "../grid/index.js";
import {
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  decimalToMinor,
  minorToDecimal,
} from "../quote-format.js";
import type { QuoteCategory } from "../quote-format.js";
import type { CatalogItem } from "./catalog-cells.js";
import { CatalogImagesSection } from "./catalog-images-section.js";

type Form = Record<string, string>;

const FLIGHT_FIELDS: readonly (readonly [string, string])[] = [
  ["fromIata", "Origem (IATA)"],
  ["toIata", "Destino (IATA)"],
  ["departTime", "Partida (HH:MM)"],
  ["arriveTime", "Chegada (HH:MM)"],
  ["carrier", "Companhia"],
  ["flightNumber", "Nº do voo"],
  ["baggage", "Bagagem"],
];
const HOTEL_FIELDS: readonly (readonly [string, string])[] = [
  ["roomType", "Tipo de quarto"],
  ["boardBasis", "Regime"],
  ["location", "Localização"],
];
const DETAIL_FIELDS: Partial<Record<QuoteCategory, readonly (readonly [string, string])[]>> = {
  FLIGHT: FLIGHT_FIELDS,
  ACCOMMODATION: HOTEL_FIELDS,
};

const money = (minor: string | null, currency: string): string =>
  minor === null ? "" : decimalToEditable(minorToDecimal(minor, currency));

const initial = (item: CatalogItem | null): Form => ({
  category: item?.category ?? "OTHER",
  service: item?.service ?? "",
  supplierName: item?.supplierName ?? "",
  description: item?.description ?? "",
  net: money(item?.netSupplierMinor ?? null, item?.currency ?? "EUR"),
  recommended: money(item?.recommendedMinor ?? null, item?.currency ?? "EUR"),
  pvp: money(item?.pvpMinor ?? null, item?.currency ?? "EUR"),
  imageUrl: item?.imageUrl ?? "",
  ...Object.fromEntries(
    [...FLIGHT_FIELDS, ...HOTEL_FIELDS].map(([key]) => [
      key,
      String((item?.details as Record<string, unknown> | null | undefined)?.[key] ?? ""),
    ]),
  ),
});

/** Add or edit a catalog item (a new one when `item` is null). Saved with the lock version. */
export function CatalogItemDialog({
  item,
  onClose,
  onSaved,
  onImagesChanged,
  onAuthenticationRequired,
}: {
  readonly item: CatalogItem | null;
  readonly onClose: () => void;
  readonly onSaved: () => void;
  /** The pictures of the item changed (they save at once, not with «Guardar»): the list should reload. */
  readonly onImagesChanged: () => void;
  readonly onAuthenticationRequired: () => void;
}) {
  const [form, setForm] = useState<Form>(() => initial(item));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currency = item?.currency ?? "EUR";
  const category = form["category"] as QuoteCategory;
  const set = (key: string) => (value: string) =>
    setForm((current) => ({ ...current, [key]: value }));
  const text = (key: string): string => (form[key] ?? "").trim();

  const priceOf = (key: string): string | null | undefined => {
    const parsed = parseDecimalInput(text(key), 2);
    if (parsed === null) return undefined;
    return parsed === "" ? null : decimalToMinor(parsed, currency);
  };

  const save = async (): Promise<void> => {
    const prices = {
      net: priceOf("net"),
      recommended: priceOf("recommended"),
      pvp: priceOf("pvp"),
    };
    if (text("service") === "") return setError("Indique o nome do serviço.");
    if (Object.values(prices).includes(undefined)) return setError("Os preços têm de ser números.");
    if (text("imageUrl") !== "" && !text("imageUrl").startsWith("https://"))
      return setError("O endereço da imagem tem de começar por https://.");
    const fields = DETAIL_FIELDS[category];
    const details =
      fields === undefined
        ? null
        : Object.fromEntries(
            fields.map(([key]) => [
              key,
              text(key) === "" ? null : key.endsWith("Iata") ? text(key).toUpperCase() : text(key),
            ]),
          );
    const body = {
      category,
      service: text("service"),
      supplierName: text("supplierName") === "" ? null : text("supplierName"),
      description: text("description") === "" ? null : text("description"),
      netSupplierMinor: prices.net ?? null,
      recommendedMinor: prices.recommended ?? null,
      pvpMinor: prices.pvp ?? null,
      currency,
      details,
      imageUrl: text("imageUrl") === "" ? null : text("imageUrl"),
    };
    setBusy(true);
    setError(null);
    try {
      if (item === null) await createAdminCatalogItem(body);
      else
        await updateAdminCatalogItem(item.id, { ...body, expectedLockVersion: item.lockVersion });
      onSaved();
    } catch (failure) {
      if (isAuthenticationRequired(failure)) onAuthenticationRequired();
      setError(
        failure instanceof AdminApiError && failure.status === 409
          ? "Este item foi alterado por outra pessoa. Feche e abra de novo."
          : crmErrorMessage(failure),
      );
      setBusy(false);
    }
  };

  const field = (key: string, label: string, extra: { hint?: string; maxLength?: number } = {}) => (
    <TextField
      key={key}
      label={label}
      value={form[key] ?? ""}
      onChange={(event) => set(key)(event.target.value)}
      {...extra}
    />
  );

  return (
    <Dialog
      open
      title={item === null ? "Novo item do catálogo" : "Editar item do catálogo"}
      confirmLabel="Guardar"
      busy={busy}
      onClose={onClose}
      onConfirm={() => void save()}
    >
      <div className="cat-form">
        {error === null ? null : (
          <StateMessage tone="error" role="alert">
            {error}
          </StateMessage>
        )}
        <Select
          label="Categoria"
          value={category}
          onChange={(event) => set("category")(event.target.value)}
        >
          {CATEGORY_ORDER.map((value) => (
            <option key={value} value={value}>
              {CATEGORY_LABELS[value]}
            </option>
          ))}
        </Select>
        {field("service", "Serviço", { maxLength: 200 })}
        {field("supplierName", "Fornecedor", { maxLength: 200 })}
        <TextArea
          label="Descrição"
          value={form["description"] ?? ""}
          maxLength={2000}
          onChange={(event) => set("description")(event.target.value)}
        />
        <div className="cat-form__row">
          {field("net", "NET fornecedor", { hint: "Em euros" })}
          {field("recommended", "Recomendado")}
          {field("pvp", "PVP habitual")}
        </div>
        {(DETAIL_FIELDS[category] ?? []).length === 0 ? null : (
          <div className="cat-form__row cat-form__row--wrap">
            {(DETAIL_FIELDS[category] ?? []).map(([key, label]) => field(key, label))}
          </div>
        )}
        {field("imageUrl", "Imagem externa (endereço) — opcional", { maxLength: 1000 })}
        {item === null ? (
          <p className="pe-hint">Guarde o item para poder adicionar imagens.</p>
        ) : (
          <CatalogImagesSection
            itemId={item.id}
            query={item.service}
            known={`${String(item.imageCount)}:${item.firstImageId ?? ""}`}
            onAuthenticationRequired={onAuthenticationRequired}
            onChanged={onImagesChanged}
          />
        )}
      </div>
    </Dialog>
  );
}
