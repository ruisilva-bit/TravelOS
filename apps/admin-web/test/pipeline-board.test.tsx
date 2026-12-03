// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { formatMoney } from "@travelos/design-system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PipelineBoardView } from "../src/pipeline/board-view.js";
import { StageSettingsView } from "../src/pipeline/stage-settings-view.js";

// Waits are for the state to appear, not for a fixed time: a busy machine (the whole suite runs in parallel) must not fail them.
configure({ asyncUtilTimeout: 5_000 });

const id = (n: number): string => `019b0401-0000-7000-8000-${String(n).padStart(12, "0")}`;
const STAGE_NEW = id(1);
const STAGE_WORK = id(2);
const STAGE_LOST = id(3);
const LEAD_A = id(10);
const LEAD_B = id(11);
const REASON = id(30);

const card = (overrides: Record<string, unknown> = {}) => ({
  leadId: LEAD_A,
  customerName: "Marta Quintela",
  destination: "Açores",
  startDate: "2027-06-10",
  endDate: "2027-06-17",
  valueMinor: "90000",
  valueCurrencyCode: "EUR",
  daysInStage: 3,
  tags: ["REVIEW", "POSSIBLE_DUPLICATE", "FOLLOW_UP_DUE"],
  lockVersion: "4",
  ...overrides,
});

const boardBody = () => ({
  stages: [
    {
      id: STAGE_NEW,
      name: "Novo pedido",
      color: "#1b6c80",
      type: "NOVO",
      position: 1,
      archived: false,
      cards: [
        card(),
        card({
          leadId: LEAD_B,
          customerName: "Rui Pires",
          destination: null,
          startDate: null,
          endDate: null,
          valueMinor: "35050",
          daysInStage: 1,
          tags: [],
          lockVersion: "7",
        }),
      ],
    },
    {
      id: STAGE_WORK,
      name: "Em orçamentação",
      color: "#7a4a00",
      type: "EM_TRABALHO",
      position: 2,
      archived: false,
      cards: [],
    },
    {
      id: STAGE_LOST,
      name: "Perdido",
      color: "#9b1c1f",
      type: "PERDIDO",
      position: 3,
      archived: false,
      cards: [],
    },
  ],
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}
const calls: Call[] = [];
const fetchMock = vi.fn();
const respondWith = (handler: (call: Call) => Response | Promise<Response>): void => {
  fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      path: String(input),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return handler(call);
  });
};
const callsTo = (method: string, path: string) =>
  calls.filter((call) => call.method === method && call.path === path);

const money = (amount: string): string => formatMoney(amount, "EUR").replace(/\s/gu, " ");
const dataTransfer = () => ({
  setData: vi.fn(),
  getData: vi.fn(),
  effectAllowed: "",
  dropEffect: "",
});
const column = (name: string) => screen.getByRole("region", { name });
const cardOf = (name: string) => screen.getByRole("article", { name: `Pedido de ${name}` });

beforeEach(() => {
  calls.length = 0;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Pedidos board", () => {
  const boardHandler = (call: Call): Response => {
    if (call.method === "GET" && call.path.startsWith("/api/admin/pipeline/board")) {
      return json(boardBody());
    }
    if (call.path === "/api/admin/pipeline/lost-reasons") {
      return json({
        reasons: [{ id: REASON, label: "Preço", position: 1, archived: false, lockVersion: "1" }],
      });
    }
    return json({ ok: true });
  };

  it("shows columns in the configured order with count and total value", async () => {
    respondWith(boardHandler);
    render(<PipelineBoardView onAuthenticationRequired={vi.fn()} />);
    await screen.findByRole("region", { name: "Novo pedido" });
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(["Novo pedido", "Em orçamentação", "Perdido"]);
    const first = column("Novo pedido");
    expect(within(first).getByLabelText("2 pedidos")).toBeInTheDocument();
    expect(within(first).getByText(money("1250.50"))).toBeInTheDocument();
    expect(within(column("Em orçamentação")).getByLabelText("0 pedidos")).toBeInTheDocument();
  });

  it("shows customer, destination, dates, days in stage and tags on the card", async () => {
    respondWith(boardHandler);
    render(<PipelineBoardView onAuthenticationRequired={vi.fn()} />);
    const marta = await screen.findByRole("article", { name: "Pedido de Marta Quintela" });
    expect(within(marta).getByRole("link", { name: "Marta Quintela" })).toHaveAttribute(
      "href",
      `#/leads/${LEAD_A}`,
    );
    expect(within(marta).getByText("Açores")).toBeInTheDocument();
    expect(within(marta).getByText("10/06/2027 – 17/06/2027")).toBeInTheDocument();
    expect(within(marta).getByText("3 dias na etapa")).toBeInTheDocument();
    expect(within(marta).getByText(money("900.00"))).toBeInTheDocument();
    for (const tag of ["Rever", "Possível duplicado", "Contactar cliente"]) {
      expect(within(marta).getByText(tag)).toBeInTheDocument();
    }
    const rui = cardOf("Rui Pires");
    expect(within(rui).getByText("1 dia na etapa")).toBeInTheDocument();
    expect(within(rui).getByText("Sem datas")).toBeInTheDocument();
  });

  it("moves a card by drag and drop and refreshes the board", async () => {
    respondWith(boardHandler);
    render(<PipelineBoardView onAuthenticationRequired={vi.fn()} />);
    const marta = await screen.findByRole("article", { name: "Pedido de Marta Quintela" });
    const transfer = dataTransfer();
    fireEvent.dragStart(marta, { dataTransfer: transfer });
    fireEvent.dragOver(column("Em orçamentação"), { dataTransfer: transfer });
    fireEvent.drop(column("Em orçamentação"), { dataTransfer: transfer });
    // Optimistic: the card is already in the new column before the server answers.
    expect(
      within(column("Em orçamentação")).getByRole("article", { name: "Pedido de Marta Quintela" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(callsTo("POST", `/api/admin/leads/${LEAD_A}/move`)[0]?.body).toEqual({
        toStageId: STAGE_WORK,
        expectedLockVersion: "4",
      }),
    );
    await waitFor(() => expect(calls.filter((c) => c.path.includes("/board")).length).toBe(2));
  });

  it("moves a focused card with Alt+Arrow keys", async () => {
    respondWith(boardHandler);
    render(<PipelineBoardView onAuthenticationRequired={vi.fn()} />);
    const marta = await screen.findByRole("article", { name: "Pedido de Marta Quintela" });
    marta.focus();
    fireEvent.keyDown(marta, { key: "ArrowRight", altKey: true });
    await waitFor(() =>
      expect(callsTo("POST", `/api/admin/leads/${LEAD_A}/move`)[0]?.body).toMatchObject({
        toStageId: STAGE_WORK,
      }),
    );
  });

  it("rolls back and explains when someone else changed the request (409)", async () => {
    let boardLoads = 0;
    respondWith((call) => {
      if (call.path.endsWith("/move")) return json({ error: "STALE" }, 409);
      if (call.method === "GET" && call.path.startsWith("/api/admin/pipeline/board")) {
        boardLoads += 1;
        // The refetch after the refusal never answers, so only the rollback can put the card back.
        if (boardLoads > 1) return new Promise<Response>(() => undefined);
      }
      return boardHandler(call);
    });
    render(<PipelineBoardView onAuthenticationRequired={vi.fn()} />);
    const marta = await screen.findByRole("article", { name: "Pedido de Marta Quintela" });
    const transfer = dataTransfer();
    fireEvent.dragStart(marta, { dataTransfer: transfer });
    fireEvent.drop(column("Em orçamentação"), { dataTransfer: transfer });
    expect(
      await screen.findByText(
        "Este pedido foi alterado por outra pessoa. O quadro foi atualizado.",
      ),
    ).toBeInTheDocument();
    expect(
      within(column("Novo pedido")).getByRole("article", { name: "Pedido de Marta Quintela" }),
    ).toBeInTheDocument();
    expect(
      within(column("Em orçamentação")).queryByRole("article", {
        name: "Pedido de Marta Quintela",
      }),
    ).not.toBeInTheDocument();
    expect(boardLoads).toBe(2);
  });

  it("keeps keyboard focus on the card across two consecutive Alt+Right moves", async () => {
    const withExtraStage = () => {
      const body = boardBody();
      body.stages.splice(2, 0, {
        id: id(4),
        name: "Proposta enviada",
        color: "#1b5a8c",
        type: "A_ESPERA_CLIENTE",
        position: 3,
        archived: false,
        cards: [],
      });
      const lost = body.stages[3];
      if (lost) lost.position = 4;
      return body;
    };
    let boardLoads = 0;
    respondWith((call) => {
      if (call.method === "GET" && call.path.startsWith("/api/admin/pipeline/board")) {
        boardLoads += 1;
        if (boardLoads > 1) return new Promise<Response>(() => undefined);
        return json(withExtraStage());
      }
      return boardHandler(call);
    });
    render(<PipelineBoardView onAuthenticationRequired={vi.fn()} />);
    const marta = await screen.findByRole("article", { name: "Pedido de Marta Quintela" });
    marta.focus();
    fireEvent.keyDown(marta, { key: "ArrowRight", altKey: true });
    await waitFor(() =>
      expect(
        within(column("Em orçamentação")).getByRole("article", {
          name: "Pedido de Marta Quintela",
        }),
      ).toHaveFocus(),
    );
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowRight", altKey: true });
    await waitFor(() =>
      expect(
        within(column("Proposta enviada")).getByRole("article", {
          name: "Pedido de Marta Quintela",
        }),
      ).toHaveFocus(),
    );
  });

  it("opens the lost-reason dialog when dropping on a Perdido stage", async () => {
    respondWith(boardHandler);
    render(<PipelineBoardView onAuthenticationRequired={vi.fn()} />);
    const marta = await screen.findByRole("article", { name: "Pedido de Marta Quintela" });
    const transfer = dataTransfer();
    fireEvent.dragStart(marta, { dataTransfer: transfer });
    fireEvent.drop(column("Perdido"), { dataTransfer: transfer });
    const dialog = await screen.findByRole("dialog", { name: "Marcar como perdido" });
    expect(callsTo("POST", `/api/admin/leads/${LEAD_A}/move`)).toHaveLength(0);
    await within(dialog).findByRole("option", { name: "Preço" });
    fireEvent.change(within(dialog).getByLabelText("Motivo"), { target: { value: REASON } });
    fireEvent.change(within(dialog).getByLabelText("Nota (opcional)"), {
      target: { value: "Escolheu outro destino" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Marcar como perdido" }));
    await waitFor(() =>
      expect(callsTo("POST", `/api/admin/leads/${LEAD_A}/lost`)[0]?.body).toEqual({
        lostReasonId: REASON,
        expectedLockVersion: "4",
        note: "Escolheu outro destino",
      }),
    );
  });

  it("filters by text and tag through the API query", async () => {
    respondWith(boardHandler);
    render(<PipelineBoardView onAuthenticationRequired={vi.fn()} />);
    await screen.findByRole("region", { name: "Novo pedido" });
    fireEvent.change(screen.getByLabelText("Pesquisar"), { target: { value: "Açores" } });
    await waitFor(() =>
      expect(calls.some((c) => c.path === "/api/admin/pipeline/board?q=A%C3%A7ores")).toBe(true),
    );
    fireEvent.change(screen.getByLabelText("Etiqueta"), { target: { value: "REVIEW" } });
    await waitFor(() =>
      expect(
        calls.some((c) => c.path === "/api/admin/pipeline/board?q=A%C3%A7ores&tag=REVIEW"),
      ).toBe(true),
    );
  });
});

describe("Stage settings", () => {
  const stagesBody = () => ({
    stages: [
      {
        id: STAGE_NEW,
        name: "Novo pedido",
        color: "#1b6c80",
        position: 1,
        type: "NOVO",
        archived: false,
        lockVersion: "1",
      },
      {
        id: STAGE_WORK,
        name: "Em orçamentação",
        color: "#7a4a00",
        position: 2,
        type: "EM_TRABALHO",
        archived: false,
        lockVersion: "2",
      },
      {
        id: STAGE_LOST,
        name: "Perdido",
        color: "#9b1c1f",
        position: 3,
        type: "PERDIDO",
        archived: false,
        lockVersion: "3",
      },
    ],
  });
  const handler = (call: Call): Response => {
    if (call.method === "GET" && call.path === "/api/admin/pipeline/stages")
      return json(stagesBody());
    if (call.method === "GET" && call.path === "/api/admin/pipeline/automations") {
      return json({
        automations: [
          { event: "QUOTE_SENT", stageId: STAGE_WORK },
          { event: "MARKED_LOST", stageId: null },
        ],
      });
    }
    if (call.method === "PUT" && call.path === "/api/admin/pipeline/stages")
      return json({ id: STAGE_NEW });
    if (call.method === "GET" && call.path === "/api/admin/pipeline/lost-reasons") {
      return json({
        reasons: [
          { id: REASON, label: "Preço", position: 1, archived: false, lockVersion: "1" },
          { id: id(31), label: "Sem resposta", position: 2, archived: true, lockVersion: "2" },
        ],
      });
    }
    if (call.method === "PUT" && call.path === "/api/admin/pipeline/lost-reasons")
      return json({ id: id(32) });
    return json({ ok: true });
  };

  it("lists stages, creates and renames them", async () => {
    respondWith(handler);
    render(<StageSettingsView onAuthenticationRequired={vi.fn()} />);
    await screen.findByRole("button", { name: "Editar Em orçamentação" });

    fireEvent.change(screen.getByLabelText("Nome da nova etapa"), {
      target: { value: "Reservado" },
    });
    fireEvent.change(screen.getByLabelText("Tipo da nova etapa"), { target: { value: "GANHO" } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar etapa" }));
    await waitFor(() =>
      expect(callsTo("PUT", "/api/admin/pipeline/stages")[0]?.body).toMatchObject({
        stageId: null,
        expectedLockVersion: null,
        name: "Reservado",
        type: "GANHO",
        position: 4,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Editar Novo pedido" }));
    const dialog = await screen.findByRole("dialog", { name: "Editar etapa" });
    fireEvent.change(within(dialog).getByLabelText("Nome"), { target: { value: "Pedido novo" } });
    fireEvent.change(within(dialog).getByLabelText("Cor"), { target: { value: "#112233" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(callsTo("PUT", "/api/admin/pipeline/stages").at(-1)?.body).toMatchObject({
        stageId: STAGE_NEW,
        expectedLockVersion: "1",
        name: "Pedido novo",
        color: "#112233",
        position: 1,
      }),
    );
  });

  it("reorders a stage using a free temporary position so positions never clash", async () => {
    respondWith(handler);
    render(<StageSettingsView onAuthenticationRequired={vi.fn()} />);
    await screen.findByRole("button", { name: "Editar Em orçamentação" });
    fireEvent.click(screen.getByRole("button", { name: "Subir Em orçamentação" }));
    await waitFor(() => expect(callsTo("PUT", "/api/admin/pipeline/stages")).toHaveLength(3));
    const positions = callsTo("PUT", "/api/admin/pipeline/stages").map(
      (c) => (c.body as { stageId: string; position: number }).position,
    );
    expect(positions[1]).toBe(2);
    expect(positions[2]).toBe(1);
    expect(positions[0]).toBeGreaterThan(3);
  });

  it("archives a stage and explains when it is still in use", async () => {
    respondWith((call) =>
      call.path.endsWith("/archive") ? json({ error: "IN_USE" }, 409) : handler(call),
    );
    render(<StageSettingsView onAuthenticationRequired={vi.fn()} />);
    await screen.findByRole("button", { name: "Editar Em orçamentação" });
    fireEvent.click(screen.getByRole("button", { name: "Arquivar Novo pedido" }));
    fireEvent.click(await screen.findByRole("button", { name: "Arquivar etapa" }));
    expect(
      await screen.findByText("Esta etapa tem pedidos ou é usada por uma automação."),
    ).toBeInTheDocument();
  });

  it("will not add a stage without a name and asks for one when saving an edit", async () => {
    respondWith(handler);
    render(<StageSettingsView onAuthenticationRequired={vi.fn()} />);
    await screen.findByRole("button", { name: "Editar Novo pedido" });
    expect(screen.getByRole("button", { name: "Adicionar etapa" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Editar Novo pedido" }));
    const dialog = await screen.findByRole("dialog", { name: "Editar etapa" });
    fireEvent.change(within(dialog).getByLabelText("Nome"), { target: { value: "  " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Guardar" }));
    expect(within(dialog).getByText("Indique o nome da etapa.")).toBeInTheDocument();
    expect(callsTo("PUT", "/api/admin/pipeline/stages")).toHaveLength(0);
  });

  it("says the order is incomplete when a reorder fails half way", async () => {
    let puts = 0;
    respondWith((call) => {
      if (call.method === "PUT" && call.path === "/api/admin/pipeline/stages") {
        puts += 1;
        if (puts === 2) return json({ error: "STALE" }, 409);
      }
      return handler(call);
    });
    render(<StageSettingsView onAuthenticationRequired={vi.fn()} />);
    await screen.findByRole("button", { name: "Editar Novo pedido" });
    fireEvent.click(screen.getByRole("button", { name: "Subir Em orçamentação" }));
    expect(await screen.findByText("A ordem ficou incompleta. Tente de novo.")).toBeInTheDocument();
  });

  it("lists, adds, renames and archives lost reasons", async () => {
    respondWith(handler);
    render(<StageSettingsView onAuthenticationRequired={vi.fn()} />);
    expect(await screen.findByText("Preço")).toBeInTheDocument();
    expect(screen.getByText(/Arquivados: Sem resposta/u)).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "Adicionar motivo" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Novo motivo de perda"), {
      target: { value: "  Escolheu outra agência " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar motivo" }));
    await waitFor(() =>
      expect(callsTo("PUT", "/api/admin/pipeline/lost-reasons")[0]?.body).toEqual({
        reasonId: null,
        expectedLockVersion: null,
        label: "Escolheu outra agência",
        position: 3,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Renomear Preço" }));
    const dialog = await screen.findByRole("dialog", { name: "Renomear motivo" });
    fireEvent.change(within(dialog).getByLabelText("Nome do motivo"), {
      target: { value: "Preço alto" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(callsTo("PUT", "/api/admin/pipeline/lost-reasons").at(-1)?.body).toEqual({
        reasonId: REASON,
        expectedLockVersion: "1",
        label: "Preço alto",
        position: 1,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Arquivar motivo Preço" }));
    fireEvent.click(await screen.findByRole("button", { name: "Arquivar motivo" }));
    await waitFor(() =>
      expect(callsTo("POST", `/api/admin/pipeline/lost-reasons/${REASON}/archive`)).toHaveLength(1),
    );
  });

  it("says so when a lost reason was changed by someone else, and refuses an empty rename", async () => {
    respondWith((call) =>
      call.method === "PUT" && call.path === "/api/admin/pipeline/lost-reasons"
        ? json({ error: "STALE" }, 409)
        : handler(call),
    );
    render(<StageSettingsView onAuthenticationRequired={vi.fn()} />);
    await screen.findByText("Preço");
    fireEvent.click(screen.getByRole("button", { name: "Renomear Preço" }));
    const dialog = await screen.findByRole("dialog", { name: "Renomear motivo" });
    fireEvent.change(within(dialog).getByLabelText("Nome do motivo"), { target: { value: " " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Guardar" }));
    expect(within(dialog).getByText("Indique o nome do motivo.")).toBeInTheDocument();
    expect(callsTo("PUT", "/api/admin/pipeline/lost-reasons")).toHaveLength(0);
    fireEvent.change(within(dialog).getByLabelText("Nome do motivo"), {
      target: { value: "Novo" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Guardar" }));
    expect(
      await within(dialog).findByText(
        "Este motivo foi alterado por outra pessoa. A lista foi atualizada.",
      ),
    ).toBeInTheDocument();
  });

  it("shows the automation table and changes a target", async () => {
    respondWith(handler);
    render(<StageSettingsView onAuthenticationRequired={vi.fn()} />);
    const table = await screen.findByRole("table", { name: "Automatismos" });
    expect(within(table).getByText("Quando a proposta é enviada")).toBeInTheDocument();
    const select = within(table).getByLabelText("Mover para: Quando a proposta é enviada");
    expect(select).toHaveValue(STAGE_WORK);
    fireEvent.change(select, { target: { value: STAGE_NEW } });
    await waitFor(() =>
      expect(callsTo("PUT", "/api/admin/pipeline/automations/QUOTE_SENT")[0]?.body).toEqual({
        stageId: STAGE_NEW,
      }),
    );
  });
});
