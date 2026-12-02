import { formatLongDate } from "@travelos/proposal-renderer";

import type { PageDataReply, PublicApi } from "./api.js";
import { h } from "./dom.js";

interface TripDocsPayload {
  readonly trip: {
    readonly title: string;
    readonly startDate: string | null;
    readonly endDate: string | null;
    readonly items: readonly { readonly title: string; readonly description: string | null }[];
  };
  readonly files: readonly {
    readonly id: string;
    readonly filename: string;
    readonly mime: string;
    readonly sizeBytes: number;
  }[];
}

const isPayload = (value: unknown): value is TripDocsPayload => {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const trip = record["trip"] as Record<string, unknown> | undefined;
  return (
    typeof trip === "object" &&
    trip !== null &&
    typeof trip["title"] === "string" &&
    Array.isArray(trip["items"]) &&
    Array.isArray(record["files"])
  );
};

/** "1,2 MB" from a byte count, in the visitor's reading style. */
export const formatSize = (bytes: number): string => {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${String(Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
};

const dateLine = (trip: TripDocsPayload["trip"]): string | null =>
  trip.startDate !== null && trip.endDate !== null
    ? `${formatLongDate(trip.startDate)} a ${formatLongDate(trip.endDate)}`
    : trip.startDate !== null
      ? formatLongDate(trip.startDate)
      : null;

const expiredOn = (expiresAt: string | null): string => {
  if (expiresAt === null || Number.isNaN(Date.parse(expiresAt))) return "";
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Lisbon" }).format(
    new Date(expiresAt),
  );
  return ` em ${formatLongDate(day)}`;
};

/** The "Documentação da viagem" page, built from text nodes only. */
export const renderTripDocs = (
  root: HTMLElement,
  token: string,
  reply: PageDataReply,
  api: PublicApi,
): void => {
  if (!isPayload(reply.payload)) {
    root.replaceChildren(
      h(
        "main",
        { class: "wrap" },
        h(
          "div",
          { class: "banner info", role: "status" },
          reply.state.expired
            ? `Esta documentação expirou${expiredOn(reply.state.expiresAt)}. Contacte a agência.`
            : "Esta documentação foi atualizada. Peça o link mais recente à agência.",
        ),
      ),
    );
    document.title = "Documentação da viagem";
    return;
  }
  const { trip, files } = reply.payload;
  const dates = dateLine(trip);
  document.title = `Documentação da viagem · ${trip.title}`;
  root.replaceChildren(
    h(
      "header",
      { class: "top" },
      h("div", { class: "wrap" }, h("span", { class: "brand" }, "Documentação da viagem")),
    ),
    h(
      "main",
      { class: "wrap docs" },
      h(
        "section",
        { class: "hero noimg" },
        h(
          "div",
          { class: "in" },
          h("p", { class: "eyebrow" }, "Documentação da viagem"),
          h("h1", {}, trip.title),
          dates === null ? null : h("p", { class: "lead" }, dates),
        ),
      ),
      trip.items.length === 0
        ? null
        : h(
            "section",
            { class: "sec", id: "itinerario" },
            h(
              "div",
              { class: "sec-head" },
              h("p", { class: "eyebrow" }, "Itinerário"),
              h("h2", {}, "A sua viagem"),
            ),
            h(
              "ol",
              { class: "timeline" },
              ...trip.items.map((item, index) =>
                h(
                  "li",
                  {},
                  h(
                    "span",
                    { class: "n", "aria-hidden": "true" },
                    String(index + 1).padStart(2, "0"),
                  ),
                  h(
                    "div",
                    { class: "card" },
                    h("h3", {}, item.title),
                    item.description === null || item.description === ""
                      ? null
                      : h("p", { class: "desc" }, item.description),
                  ),
                ),
              ),
            ),
          ),
      files.length === 0
        ? null
        : h(
            "section",
            { class: "sec", id: "ficheiros" },
            h(
              "div",
              { class: "sec-head" },
              h("p", { class: "eyebrow" }, "Ficheiros"),
              h("h2", {}, "Para descarregar"),
            ),
            h(
              "ul",
              { class: "files" },
              ...files.map((file) =>
                h(
                  "li",
                  {},
                  h(
                    "a",
                    {
                      class: "file",
                      href: api.downloadUrl(token, file.id),
                      download: file.filename,
                      rel: "noreferrer noopener",
                    },
                    h("span", { class: "name" }, file.filename),
                    h("span", { class: "size" }, formatSize(file.sizeBytes)),
                  ),
                ),
              ),
            ),
          ),
    ),
  );
};
