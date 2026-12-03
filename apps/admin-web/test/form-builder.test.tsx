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
import { defaultRequestFormDraft } from "@travelos/contracts/admin";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FormsView } from "../src/forms/forms-view.js";
import { PermissionsProvider } from "../src/permissions.js";

// Waits are for the state to appear, not for a fixed time: a busy machine (the whole suite runs in parallel) must not fail them.
configure({ asyncUtilTimeout: 5_000 });

const FORM = "019b0601-0000-7000-8000-000000000001";
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}
const calls: Call[] = [];
const fetchMock = vi.fn();
let gatewayOrigin: string | null = null;
let saveStatus = 200;
let startPublished = false;

const formBody = (overrides: Record<string, unknown> = {}) => ({
  formId: FORM,
  slug: "pedido-ferias",
  isAccepting: false,
  latestVersion: 0,
  lockVersion: "1",
  draft: defaultRequestFormDraft("Pedido de férias"),
  publishedVersion: null,
  ...overrides,
});

const gatewayBody = () => ({
  enabled: gatewayOrigin !== null,
  ...(gatewayOrigin === null ? {} : { publicBaseUrl: gatewayOrigin }),
  lastSuccessAt: null,
  pendingPush: 0,
  deadLetters: 0,
  oldestDeadLetterAgeSeconds: null,
  pendingUploads: 0,
  oldestUploadAgeSeconds: null,
});

const publishedBody = (draft: unknown, version = 1) =>
  formBody({
    isAccepting: true,
    latestVersion: version,
    lockVersion: "3",
    draft,
    publishedVersion: {
      version,
      publishedAt: "2026-12-02T10:00:00.000Z",
      definition: { ...(draft as object), formId: FORM, slug: "pedido-ferias", version },
    },
  });

beforeEach(() => {
  calls.length = 0;
  gatewayOrigin = null;
  saveStatus = 200;
  startPublished = false;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      path: String(input),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    if (call.path === "/api/admin/gateway/status") return json(gatewayBody());
    if (call.path === `/api/admin/forms/${FORM}` && call.method === "GET") {
      return json(startPublished ? publishedBody(formBody().draft) : formBody());
    }
    if (call.path.endsWith("/draft")) {
      if (saveStatus === 409) return json({ error: "STALE" }, 409);
      const draft = (call.body as { draft: unknown }).draft;
      return json(formBody({ lockVersion: "2", draft }));
    }
    if (call.path.endsWith("/publish")) {
      const current = calls.filter((c) => c.path.endsWith("/draft")).at(-1);
      const draft = (current?.body as { draft?: unknown } | undefined)?.draft ?? formBody().draft;
      return json(publishedBody(draft));
    }
    if (call.path.endsWith("/unpublish")) {
      return json(formBody({ latestVersion: 1, lockVersion: "4" }));
    }
    return json({ error: "NOT_FOUND" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const openBuilder = async (permissions?: readonly string[]) => {
  render(
    <PermissionsProvider permissions={permissions}>
      <FormsView formId={FORM} onAuthenticationRequired={vi.fn()} />
    </PermissionsProvider>,
  );
  await screen.findByText("Campos");
  // The field list is ready when its rows are: the tests below read them right away.
  await screen.findByRole("button", { name: /^Destino\./u });
};
const fieldButton = (label: string): HTMLElement =>
  screen.getByRole("button", { name: new RegExp(`^${label}\\.`, "u") });

describe("Construtor de formulários", () => {
  it("shows the fixed fields locked, without remove or reorder buttons", async () => {
    await openBuilder();
    expect(screen.getAllByRole("img", { name: "Campo obrigatório do sistema" })).toHaveLength(4);
    expect(screen.queryByRole("button", { name: "Remover Nome completo" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Subir Nome completo" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remover Destino" })).toBeInTheDocument();
  });

  it("adds a field of the chosen type and removes it after confirming", async () => {
    await openBuilder();
    fireEvent.change(screen.getByLabelText("Tipo de campo"), { target: { value: "select" } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar campo" }));
    const options = (await screen.findByLabelText("Opções")) as HTMLTextAreaElement;
    expect(options.value).toBe("Opção 1\nOpção 2");
    fireEvent.change(screen.getByLabelText("Pergunta"), {
      target: { value: "Tipo de alojamento" },
    });
    expect(fieldButton("Tipo de alojamento")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remover Tipo de alojamento" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remover campo" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /^Tipo de alojamento\./u }),
      ).not.toBeInTheDocument(),
    );
  });

  const labels = (): string[] =>
    screen
      .getAllByRole("button", { name: /\. (Texto|Número|Data|Intervalo)/u })
      .map((button) => button.querySelector(".fb-field__label")?.textContent ?? "");

  it("reorders with Alt+arrows and keeps the focus on the moved field", async () => {
    await openBuilder();
    const before = labels();
    expect(before.indexOf("Destino")).toBeLessThan(before.indexOf("Datas da viagem"));
    fireEvent.keyDown(fieldButton("Destino"), { key: "ArrowDown", altKey: true });
    await waitFor(() => {
      const after = labels();
      expect(after.indexOf("Datas da viagem")).toBeLessThan(after.indexOf("Destino"));
    });
    expect(document.activeElement).toBe(fieldButton("Destino"));
    fireEvent.keyDown(fieldButton("Destino"), { key: "ArrowUp", altKey: true });
    await waitFor(() => expect(labels()).toEqual(before));
    expect(document.activeElement).toBe(fieldButton("Destino"));
    // The first free field cannot move above the fixed ones.
    fireEvent.keyDown(fieldButton("Destino"), { key: "ArrowUp", altKey: true });
    expect(labels()).toEqual(before);
  });

  it("reorders by dragging a field onto another", async () => {
    await openBuilder();
    const rowOf = (label: string): HTMLElement => fieldButton(label).closest("li") as HTMLElement;
    fireEvent.dragStart(rowOf("Adultos"));
    fireEvent.dragOver(rowOf("Destino"));
    fireEvent.drop(rowOf("Destino"));
    await waitFor(() => {
      const after = labels();
      expect(after.indexOf("Adultos")).toBeLessThan(after.indexOf("Destino"));
    });
  });

  it("offers only roles that fit the type and are not used by another field", async () => {
    await openBuilder();
    fireEvent.click(fieldButton("Adultos"));
    const select = screen.getByLabelText("Papel do campo");
    const names = within(select)
      .getAllByRole("option")
      .map((option) => option.textContent);
    // ADULTS is its own role; CHILDREN and BUDGET are number roles but already used elsewhere.
    expect(names).toEqual(["Nenhum", "Adultos"]);
    fireEvent.change(select, { target: { value: "" } });
    const freed = within(screen.getByLabelText("Papel do campo"))
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(freed).toEqual(["Nenhum", "Adultos"]);
    fireEvent.click(fieldButton("Adultos"));
    fireEvent.click(fieldButton("Destino"));
    const destination = within(screen.getByLabelText("Papel do campo"))
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(destination).toEqual(["Nenhum", "Destino"]);
  });

  it("does not offer a role to the fixed fields", async () => {
    await openBuilder();
    fireEvent.click(fieldButton("Nome completo"));
    expect(screen.queryByLabelText("Papel do campo")).not.toBeInTheDocument();
  });

  it("draws the live preview with the shared renderer and updates it as the draft changes", async () => {
    await openBuilder();
    const preview = document.querySelector(".fb-preview") as HTMLElement;
    // The shared renderer draws the form after the first paint: wait for it, never assume it is there.
    expect(
      await within(preview).findByText("Pré-visualização — o envio está desativado."),
    ).toBeInTheDocument();
    expect(await within(preview).findByRole("button", { name: "Enviar pedido" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Pedido de verão" } });
    await waitFor(() =>
      expect(within(preview).getByRole("heading", { name: "Pedido de verão" })).toBeInTheDocument(),
    );
  });

  it("saves the draft with the lock version and explains a 409", async () => {
    await openBuilder();
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Novo título" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar rascunho" }));
    await waitFor(() => expect(calls.some((call) => call.path.endsWith("/draft"))).toBe(true));
    const put = calls.find((call) => call.path.endsWith("/draft"));
    expect(put?.method).toBe("PUT");
    expect(put?.body).toMatchObject({ expectedLockVersion: "1", draft: { title: "Novo título" } });

    saveStatus = 409;
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Outro título" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar rascunho" }));
    expect(
      await screen.findByText("Este formulário foi alterado noutro lado. Recarregue."),
    ).toBeInTheDocument();
  });

  it("blocks saving a choice field without options and says why", async () => {
    await openBuilder();
    fireEvent.change(screen.getByLabelText("Tipo de campo"), { target: { value: "multiselect" } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar campo" }));
    fireEvent.change(await screen.findByLabelText("Opções"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar rascunho" }));
    expect(await screen.findByText(/precisa de pelo menos uma opção/u)).toBeInTheDocument();
    expect(calls.some((call) => call.path.endsWith("/draft"))).toBe(false);
  });

  it("publishes, shows the version and the embed snippet with a placeholder, and copies it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await openBuilder();
    fireEvent.click(screen.getByRole("button", { name: "Publicar" }));
    expect(await screen.findByText("Versão 1 publicada")).toBeInTheDocument();
    // The sync status decides the address shown: wait for it before looking at the snippet.
    await waitFor(() =>
      expect(calls.some((call) => call.path === "/api/admin/gateway/status")).toBe(true),
    );
    const snippet =
      '<div data-travelos-form="pedido-ferias"></div><script src="https://<subdomínio>/widget.js" async></script>';
    expect(await screen.findByText(snippet)).toBeInTheDocument();
    expect(
      await screen.findByText("O endereço fica disponível quando a ligação ao site estiver ativa."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copiar" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(snippet));
  });

  it("uses the gateway public address in the snippet when the sync is on", async () => {
    gatewayOrigin = "https://site.example.test";
    await openBuilder();
    fireEvent.click(screen.getByRole("button", { name: "Publicar" }));
    expect(
      await screen.findByText(
        '<div data-travelos-form="pedido-ferias"></div><script src="https://site.example.test/widget.js" async></script>',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("O endereço fica disponível quando a ligação ao site estiver ativa."),
    ).not.toBeInTheDocument();
  });

  it("unpublishes after confirming", async () => {
    await openBuilder();
    fireEvent.click(screen.getByRole("button", { name: "Publicar" }));
    await screen.findByText("Versão 1 publicada");
    fireEvent.click(screen.getByRole("button", { name: "Despublicar" }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Despublicar" }),
    );
    await waitFor(() => expect(calls.some((call) => call.path.endsWith("/unpublish"))).toBe(true));
  });

  it("is read-only without agency.manage_settings", async () => {
    await openBuilder(["agency.view"]);
    expect(screen.queryByRole("button", { name: "Guardar rascunho" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publicar" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Título")).toBeDisabled();
  });

  it("lets a read-only user copy the snippet of a published form", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    startPublished = true;
    await openBuilder(["agency.view"]);
    const copy = await screen.findByRole("button", { name: "Copiar" });
    expect(copy).toBeEnabled();
    fireEvent.click(copy);
    await waitFor(() => expect(writeText).toHaveBeenCalled());
  });
});

describe("Lista de formulários", () => {
  it("lists forms with state and latest version, and offers a new one", async () => {
    fetchMock.mockImplementation(async () =>
      json({
        forms: [
          {
            formId: FORM,
            slug: "pedido-ferias",
            title: "Pedido de férias",
            isAccepting: true,
            latestVersion: 3,
            lockVersion: "5",
            updatedAt: "2026-12-01T10:00:00.000Z",
          },
          {
            formId: "019b0601-0000-7000-8000-000000000002",
            slug: "rascunho",
            title: "Em preparação",
            isAccepting: false,
            latestVersion: 0,
            lockVersion: "1",
            updatedAt: "2026-12-01T10:00:00.000Z",
          },
        ],
      }),
    );
    render(<FormsView formId={null} onAuthenticationRequired={vi.fn()} />);
    expect(await screen.findByRole("link", { name: "Pedido de férias" })).toHaveAttribute(
      "href",
      `#/definicoes/formularios/${FORM}`,
    );
    expect(screen.getByText("Publicado")).toBeInTheDocument();
    expect(screen.getByText("Rascunho")).toBeInTheDocument();
    expect(screen.getByText("Versão 3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Novo formulário" })).toBeInTheDocument();
  });
});
