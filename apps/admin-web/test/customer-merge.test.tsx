// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "./user-shim.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminCustomerDetailV1Response } from "@travelos/contracts/admin";
import type * as apiModule from "../src/api.js";
import * as api from "../src/api.js";
import { CustomersView } from "../src/customers-view.js";

vi.mock("../src/api.js", async () => {
  const original = await vi.importActual<typeof apiModule>("../src/api.js");
  return {
    ...original,
    getAdminCustomer: vi.fn(),
    mergeAdminCustomers: vi.fn(),
    dismissAdminDuplicate: vi.fn(),
  };
});

const agencyId = "019b0101-0000-7000-8000-000000000001";
const newId = "019b0101-0000-7000-8000-000000000020";
const oldId = "019b0101-0000-7000-8000-000000000021";

const detail = (
  id: string,
  displayName: string,
  overrides: Partial<AdminCustomerDetailV1Response> = {},
): AdminCustomerDetailV1Response => ({
  id,
  agencyId,
  displayName,
  email: null,
  phone: null,
  notes: null,
  lockVersion: id === newId ? "3" : "5",
  createdAt: id === newId ? "2026-11-20T10:00:00.000Z" : "2026-10-01T10:00:00.000Z",
  updatedAt: "2026-11-27T10:00:00.000Z",
  people: [],
  canViewSensitive: true,
  mergedIntoCustomerId: null,
  duplicateCandidates: [],
  leads: [],
  trips: [],
  ...overrides,
});

const withCandidate = detail(newId, "Marta Quintela", {
  duplicateCandidates: [{ customerId: oldId, displayName: "Marta Q." }],
});
const older = detail(oldId, "Marta Q.");

const renderRecord = () =>
  render(<CustomersView customerId={newId} onAuthenticationRequired={vi.fn()} />);

const openDialog = async () => {
  await userEvent.click(await screen.findByRole("button", { name: "Fundir com este cliente…" }));
  return screen.findByRole("dialog");
};

beforeEach(() => {
  window.location.hash = "";
  vi.mocked(api.getAdminCustomer).mockImplementation((id: string) =>
    Promise.resolve(id === newId ? withCandidate : older),
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("possible duplicate notice and merge", () => {
  it("lists the candidate and merges keeping the older customer by default", async () => {
    vi.mocked(api.mergeAdminCustomers).mockResolvedValue(older);
    renderRecord();
    expect(await screen.findByText("Possível duplicado")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Marta Q." })).toHaveAttribute(
      "href",
      `#/clientes/${oldId}`,
    );
    const dialog = await openDialog();
    expect(
      within(dialog).getByText(/O outro cliente fica arquivado — nada é apagado\./),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole("radio", { name: "Manter Marta Q." })).toBeChecked(),
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Fundir clientes" }));
    await waitFor(() =>
      expect(api.mergeAdminCustomers).toHaveBeenCalledWith(oldId, {
        mergeCustomerId: newId,
        expectedKeepLockVersion: "5",
        expectedMergeLockVersion: "3",
      }),
    );
    expect(await screen.findByText("Clientes fundidos.")).toBeInTheDocument();
    expect(window.location.hash).toBe(`#/clientes/${oldId}`);
  });

  it.each([
    ["ALREADY_MERGED", 409, "Um dos clientes foi alterado entretanto. Atualize e tente de novo."],
    [
      "optimistic_conflict",
      409,
      "Um dos clientes foi alterado entretanto. Atualize e tente de novo.",
    ],
    [
      "PRIMARY_CONFLICT",
      409,
      "Não foi possível fundir assim: o cliente a arquivar tem viajantes principais em viagens. Experimente manter o outro cliente.",
    ],
    ["SAME_CUSTOMER", 422, "Escolha dois clientes diferentes."],
  ])("shows the message for %s", async (reason, status, message) => {
    vi.mocked(api.mergeAdminCustomers).mockRejectedValue(
      new api.AdminApiError(status === 409 ? "CONFLICT" : "INVALID_REQUEST", status, reason),
    );
    renderRecord();
    const dialog = await openDialog();
    await waitFor(() =>
      expect(within(dialog).getByRole("radio", { name: "Manter Marta Q." })).toBeChecked(),
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Fundir clientes" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(message);
  });

  it("keeps the customers separate", async () => {
    vi.mocked(api.dismissAdminDuplicate).mockResolvedValue(withCandidate);
    renderRecord();
    await userEvent.click(await screen.findByRole("button", { name: "Manter separado" }));
    await waitFor(() => expect(api.dismissAdminDuplicate).toHaveBeenCalledWith(newId, oldId));
    expect(await screen.findByText("Marcado como cliente diferente.")).toBeInTheDocument();
  });

  it("shows a banner on a merged customer without redirecting", async () => {
    vi.mocked(api.getAdminCustomer).mockResolvedValue(
      detail(newId, "Marta Quintela", { mergedIntoCustomerId: oldId }),
    );
    renderRecord();
    expect(await screen.findByText("Este cliente foi fundido com outro.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Abrir cliente atual" })).toHaveAttribute(
      "href",
      `#/clientes/${oldId}`,
    );
    expect(screen.queryByText("Possível duplicado")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Editar cliente" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Adicionar pessoa" })).not.toBeInTheDocument();
  });
});

describe("board card", () => {
  it("links a possible duplicate to the request", async () => {
    const { BoardCardView } = await import("../src/pipeline/board-card.js");
    render(
      <BoardCardView
        card={{
          leadId: "lead-1",
          customerName: "Marta",
          destination: null,
          startDate: null,
          endDate: null,
          valueMinor: null,
          valueCurrencyCode: null,
          daysInStage: 1,
          tags: ["POSSIBLE_DUPLICATE"],
          lockVersion: "1",
        }}
        stages={[]}
        stageId="s"
        dragging={false}
        onDragStart={vi.fn()}
        onDragEnd={vi.fn()}
        onMove={vi.fn()}
      />,
    );
    expect(screen.getByRole("link", { name: "Rever duplicado" })).toHaveAttribute(
      "href",
      "#/leads/lead-1",
    );
  });
});
