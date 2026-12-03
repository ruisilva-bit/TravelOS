// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { ToastProvider } from "@travelos/design-system";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PermissionsProvider } from "../src/permissions.js";
import { MockQuoteApi } from "./quote-fixtures.js";
import { AgencySettingsView } from "../src/next-steps/agency-settings-view.js";
import { NextSteps } from "../src/next-steps/next-steps.js";
import { TripDocuments, documentFileProblem } from "../src/next-steps/trip-documents.js";
import { TripReservations } from "../src/next-steps/trip-reservations.js";

const id = (n: number): string => `019b0501-0000-7000-8000-${String(n).padStart(12, "0")}`;
const LEAD = id(1);
const TRIP = id(2);
const DOC = id(3);
const PERSON = id(4);
const RES = id(5);

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}
const calls: Call[] = [];
const fetchMock = vi.fn();
type Handler = (call: Call) => Response | undefined;
const serve = (handler: Handler): void => {
  fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      path: String(input),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
    };
    calls.push(call);
    return handler(call) ?? json({ error: "NOT_FOUND" }, 404);
  });
};
const sawCall = (method: string, path: string): boolean =>
  calls.some((call) => call.method === method && call.path === path);

const noAuth = vi.fn();

const pipelineInfo = (overrides: Record<string, unknown> = {}) => ({
  stageId: id(20),
  stageName: "Aceite",
  stageColor: "#1b6c80",
  stageType: "GANHO",
  depositReceivedAt: null,
  tags: [],
  intakeChannel: "WEBSITE",
  destination: null,
  travelStartDate: null,
  travelEndDate: null,
  adultCount: null,
  childCount: null,
  formAnswers: null,
  ...overrides,
});
const nextSteps = (
  pipeline: ReturnType<typeof pipelineInfo> | null = null,
  onChanged: () => void = vi.fn(),
) => (
  <NextSteps
    leadId={LEAD}
    pipeline={pipeline as never}
    qualified
    onChanged={onChanged}
    onAuthenticationRequired={noAuth}
  />
);

beforeEach(() => {
  calls.length = 0;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  Object.defineProperty(URL, "createObjectURL", { value: () => "blob:thumb", configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: () => undefined, configurable: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const meta = (overrides: Record<string, unknown> = {}) => ({
  id: DOC,
  filename: "passaporte.png",
  mime: "image/png",
  sizeBytes: 2048,
  uploadedAt: "2027-01-10T10:00:00.000Z",
  ...overrides,
});

const travellers = (documents: unknown[] = [meta()]) => ({
  expected: 2,
  complete: false,
  travellers: [
    {
      index: 0,
      personId: PERSON,
      givenName: "Marta",
      familyName: "Quintela",
      birthDate: "1990-01-01",
      nationality: "PT",
      documentType: "PASSPORT",
      documentNumber: "X1",
      documentExpiry: "2030-01-01",
      complete: true,
      documents,
    },
  ],
});

const wonLead = (path: string): Response | undefined => {
  if (path === `/api/admin/leads/${LEAD}/quotes`) return json({ items: [quote("ACCEPTED")] });
  if (path === "/api/admin/pipeline/board") return json({ stages: [] });
  return undefined;
};

const quote = (state: string) => new MockQuoteApi({ state }).quote;

describe("Próximos passos", () => {
  it("stays hidden when the stage is earlier and no quote was accepted", async () => {
    serve(() => json({ items: [] }));
    render(nextSteps(pipelineInfo({ stageType: "NOVO" })));
    await waitFor(() => expect(sawCall("GET", `/api/admin/leads/${LEAD}/quotes`)).toBe(true));
    expect(screen.queryByText("Próximos passos")).not.toBeInTheDocument();
  });

  it("offers a retry when the accepted-quote lookup fails", async () => {
    let fail = true;
    serve((call) => {
      if (call.path.endsWith("/quotes")) {
        return fail ? json({}, 500) : json({ items: [quote("ACCEPTED")] });
      }
      if (call.path.endsWith("/travellers")) return json(travellers([]));
      return undefined;
    });
    render(nextSteps(pipelineInfo({ stageType: "NOVO" })));
    expect(
      await screen.findByText("Não foi possível verificar se a proposta foi aceite."),
    ).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Próximos passos")).toBeInTheDocument();
  });

  it("treats a refused quote lookup (403) as not won, without an error message", async () => {
    serve((call) => (call.path.endsWith("/quotes") ? json({}, 403) : undefined));
    render(nextSteps(pipelineInfo({ stageType: "NOVO" })));
    await waitFor(() => expect(sawCall("GET", `/api/admin/leads/${LEAD}/quotes`)).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText("Próximos passos")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Não foi possível verificar se a proposta foi aceite."),
    ).not.toBeInTheDocument();
  });

  it("uses the server deposit state and date, and asks for a refetch after each toggle", async () => {
    serve((call) => {
      if (call.path.endsWith("/travellers")) return json(travellers([]));
      if (call.path.includes("deposit-")) return json({ ok: true });
      return undefined;
    });
    const onChanged = vi.fn();
    const view = render(nextSteps(pipelineInfo(), onChanged));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Sinal recebido" }));
    await waitFor(() =>
      expect(sawCall("POST", `/api/admin/leads/${LEAD}/deposit-received`)).toBe(true),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    view.rerender(
      nextSteps(pipelineInfo({ depositReceivedAt: "2026-11-28T09:00:00.000Z" }), onChanged),
    );
    expect(screen.getByRole("checkbox", { name: "Sinal recebido" })).toBeChecked();
    expect(screen.getByText("Marcado em 28/11/2026.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Sinal recebido" }));
    await waitFor(() =>
      expect(sawCall("POST", `/api/admin/leads/${LEAD}/deposit-not-received`)).toBe(true),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
  });

  it("hides the traveller documents up front without traveller.view_sensitive", async () => {
    serve(() => json({ items: [] }));
    render(
      <PermissionsProvider permissions={["sales.view"]}>
        {nextSteps(pipelineInfo())}
      </PermissionsProvider>,
    );
    expect(await screen.findByText("Sem permissão para ver documentos.")).toBeInTheDocument();
    expect(calls.some((call) => call.path.endsWith("/travellers"))).toBe(false);
  });

  it("revokes the thumbnail blob URL when the checklist goes away", async () => {
    const revoke = vi.fn();
    Object.defineProperty(URL, "revokeObjectURL", { value: revoke, configurable: true });
    serve((call) => {
      if (call.path.endsWith("/travellers")) return json(travellers([meta()]));
      if (call.path.includes("/documents/")) return new Response(new Blob(["x"]), { status: 200 });
      return undefined;
    });
    const view = render(nextSteps(pipelineInfo()));
    await screen.findByAltText("Pré-visualização de passaporte.png");
    view.unmount();
    expect(revoke).toHaveBeenCalledWith("blob:thumb");
  });

  it("lists travellers with thumbnails and downloads, pending ones included", async () => {
    serve((call) => {
      const won = wonLead(call.path);
      if (won) return won;
      if (call.path.endsWith("/travellers")) {
        return json(
          travellers([
            meta(),
            meta({ id: id(6), filename: "bilhete.pdf", mime: "application/pdf" }),
          ]),
        );
      }
      if (call.path.includes("/documents/")) return new Response(new Blob(["x"]), { status: 200 });
      return undefined;
    });
    render(nextSteps());
    expect(await screen.findByText("Marta Quintela")).toBeInTheDocument();
    expect(screen.getByText("✓ Dados completos")).toBeInTheDocument();
    expect(screen.getByText("Viajante 2")).toBeInTheDocument();
    expect(screen.getAllByText("Pendente").length).toBeGreaterThan(0);
    expect(await screen.findByAltText("Pré-visualização de passaporte.png")).toBeInTheDocument();
    const links = screen.getAllByRole("link", { name: "Descarregar" });
    expect(links[0]).toHaveAttribute("href", `/api/admin/documents/${DOC}/download`);
    expect(screen.getByText("bilhete.pdf")).toBeInTheDocument();
  });

  it("warns when the customer sent data that could not be accepted", async () => {
    serve((call) => {
      const won = wonLead(call.path);
      if (won) return won;
      if (call.path.endsWith("/travellers")) {
        return json({ ...travellers([]), rejectedSubmissions: 1 });
      }
      return undefined;
    });
    render(nextSteps());
    expect(
      await screen.findByText("O cliente enviou dados que não foi possível aceitar."),
    ).toBeInTheDocument();
  });

  it("shows no data warning when nothing was refused", async () => {
    serve((call) => {
      const won = wonLead(call.path);
      if (won) return won;
      if (call.path.endsWith("/travellers"))
        return json({ ...travellers([]), rejectedSubmissions: 0 });
      return undefined;
    });
    render(nextSteps());
    await screen.findByText("Marta Quintela");
    expect(
      screen.queryByText("O cliente enviou dados que não foi possível aceitar."),
    ).not.toBeInTheDocument();
  });

  it("explains missing permission to see documents", async () => {
    serve((call) => {
      const won = wonLead(call.path);
      if (won) return won;
      if (call.path.endsWith("/travellers")) return json({ error: "ACCESS_DENIED" }, 403);
      return undefined;
    });
    render(nextSteps());
    expect(await screen.findByText("Sem permissão para ver documentos.")).toBeInTheDocument();
  });

  it("opens the acceptance message with the IBAN hint, copy, email and WhatsApp", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    serve((call) => {
      const won = wonLead(call.path);
      if (won) return won;
      if (call.path.endsWith("/travellers")) return json(travellers([]));
      if (call.path.endsWith("/messages/acceptance")) {
        return json({
          text: "Olá Marta",
          mailtoUrl: "mailto:m@example.test?subject=Sinal",
          whatsappUrl: "https://wa.me/?text=x",
        });
      }
      if (call.path === "/api/admin/agency/profile") {
        return json({
          agencyId: id(8),
          displayName: "Agência",
          email: null,
          phone: null,
          website: null,
          iban: null,
          paymentInstructions: null,
          lockVersion: "1",
        });
      }
      return undefined;
    });
    render(nextSteps());
    fireEvent.click(await screen.findByRole("button", { name: "Mensagem para o cliente" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        "Adicione o IBAN da agência nas Definições para o incluir na mensagem.",
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "Enviar por email" })).toHaveAttribute(
      "href",
      expect.stringContaining("mailto:m@example.test"),
    );
    expect(within(dialog).getByRole("link", { name: "Enviar por WhatsApp" })).toHaveAttribute(
      "href",
      expect.stringContaining("wa.me"),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Copiar mensagem" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Olá Marta"));
  });

  it("shows a clear error when the message is refused", async () => {
    serve((call) => {
      const won = wonLead(call.path);
      if (won) return won;
      if (call.path.endsWith("/travellers")) return json(travellers([]));
      if (call.path.endsWith("/messages/acceptance")) return json({ error: "FORBIDDEN" }, 403);
      return undefined;
    });
    render(nextSteps());
    fireEvent.click(await screen.findByRole("button", { name: "Mensagem para o cliente" }));
    expect(
      await screen.findByText("Não tem permissão para preparar a mensagem ao cliente."),
    ).toBeInTheDocument();
  });
});

const renderDocs = () =>
  render(
    <ToastProvider>
      <TripDocuments tripId={TRIP} onAuthenticationRequired={noAuth} />
    </ToastProvider>,
  );
const docsPath = `/api/admin/trips/${TRIP}/documents`;

describe("Documentação da viagem", () => {
  it("checks type and size on the client", () => {
    expect(documentFileProblem({ name: "a.gif", type: "image/gif", size: 5 })).toBe(
      "«a.gif» não é PDF, JPG ou PNG.",
    );
    expect(
      documentFileProblem({ name: "b.pdf", type: "application/pdf", size: 11 * 1024 * 1024 }),
    ).toBe("«b.pdf» tem mais de 10 MB.");
    expect(documentFileProblem({ name: "c.png", type: "image/png", size: 10 })).toBeNull();
  });

  it("refuses a bad file without calling the server and uploads a good one", async () => {
    let list = { documents: [] as unknown[], activeLinks: 0, published: false };
    serve((call) => {
      if (call.method === "GET" && call.path === docsPath) return json(list);
      if (call.method === "POST" && call.path.startsWith(`${docsPath}?filename=`)) {
        list = { ...list, documents: [meta({ filename: "voucher.pdf", mime: "application/pdf" })] };
        return json(meta({ filename: "voucher.pdf", mime: "application/pdf" }), 201);
      }
      return undefined;
    });
    renderDocs();
    await screen.findByText("Ainda não há documentos carregados.");
    const input = screen.getByLabelText("Carregar documentos");
    fireEvent.change(input, {
      target: { files: [new File(["x"], "foto.gif", { type: "image/gif" })] },
    });
    expect(await screen.findByText("«foto.gif» não é PDF, JPG ou PNG.")).toBeInTheDocument();
    expect(calls.some((call) => call.method === "POST")).toBe(false);
    fireEvent.change(input, {
      target: { files: [new File(["x"], "voucher.pdf", { type: "application/pdf" })] },
    });
    expect(await screen.findByText("voucher.pdf")).toBeInTheDocument();
  });

  it("publishes and shows the ready message; unpublishes after confirmation", async () => {
    let published = false;
    serve((call) => {
      if (call.method === "GET" && call.path === docsPath) {
        return json({
          documents: [meta({ filename: "v.pdf", mime: "application/pdf" })],
          activeLinks: published ? 1 : 0,
          published,
        });
      }
      if (call.path === `${docsPath}/publish`) {
        published = true;
        return json({
          url: "https://site.test/d/abc",
          expiresAt: "2027-06-01T00:00:00.000Z",
          message: {
            text: "Documentos prontos",
            mailtoUrl: "mailto:a@example.test",
            whatsappUrl: "https://wa.me/?text=",
          },
        });
      }
      if (call.path === `${docsPath}/unpublish`) {
        published = false;
        return json({ revoked: 1 });
      }
      return undefined;
    });
    renderDocs();
    fireEvent.click(await screen.findByRole("button", { name: "Publicar documentação" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByDisplayValue("Documentos prontos")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Fechar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Despublicar" }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Despublicar" }),
    );
    await waitFor(() => expect(sawCall("POST", `${docsPath}/unpublish`)).toBe(true));
  });

  it("explains GATEWAY_REQUIRED", async () => {
    serve((call) => {
      if (call.method === "GET") {
        return json({ documents: [meta()], activeLinks: 0, published: false });
      }
      return json({ error: "GATEWAY_REQUIRED" }, 409);
    });
    renderDocs();
    fireEvent.click(await screen.findByRole("button", { name: "Publicar documentação" }));
    expect(
      await screen.findByText("A publicação precisa da ligação ao site (ainda não ativa)."),
    ).toBeInTheDocument();
  });

  it("deletes after confirmation and hides the section content without permission", async () => {
    serve((call) => {
      if (call.method === "GET")
        return json({ documents: [meta()], activeLinks: 0, published: false });
      if (call.method === "DELETE") return json({ ok: true });
      return undefined;
    });
    renderDocs();
    fireEvent.click(await screen.findByRole("button", { name: "Apagar" }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Apagar" }),
    );
    await waitFor(() => expect(sawCall("DELETE", `${docsPath}/${DOC}`)).toBe(true));
    cleanup();
    serve(() => json({ error: "ACCESS_DENIED" }, 403));
    renderDocs();
    expect(
      await screen.findByText("Sem permissão para ver a documentação desta viagem."),
    ).toBeInTheDocument();
  });
});

const reservation = (overrides: Record<string, unknown> = {}) => ({
  id: RES,
  state: "PROVISIONAL",
  supplierName: "Hotel Sol",
  supplierReference: "",
  lockVersion: "3",
  ...overrides,
});
const renderReservations = (reservations: unknown) =>
  render(
    <ToastProvider>
      <TripReservations
        tripId={TRIP}
        reservations={reservations as never}
        onAuthenticationRequired={noAuth}
      />
    </ToastProvider>,
  );
const resPath = (action: string) => `/api/admin/trips/${TRIP}/reservations/${RES}/${action}`;
const reservationBody = (overrides: Record<string, unknown>) => ({
  id: RES,
  agencyId: id(8),
  tripId: TRIP,
  supplierName: "Hotel Sol",
  supplierReference: "ABC123",
  customerBookingReference: null,
  state: "CONFIRMED",
  lockVersion: "4",
  ...overrides,
});

describe("Reservas da viagem", () => {
  it("renders nothing when reservations are not visible", () => {
    renderReservations(undefined);
    expect(screen.queryByText("Reservas")).not.toBeInTheDocument();
  });

  it("confirms with a localizador and undoes the confirmation", async () => {
    serve((call) => {
      if (call.path === resPath("confirm")) return json(reservationBody({}));
      if (call.path === resPath("unconfirm")) {
        return json(reservationBody({ state: "PROVISIONAL", lockVersion: "5" }));
      }
      return undefined;
    });
    renderReservations([reservation()]);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Localizador"), { target: { value: "ABC123" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirmar reserva" }));
    await screen.findByText("Confirmada");
    expect(calls.find((call) => call.path === resPath("confirm"))?.body).toEqual({
      expectedLockVersion: "3",
      supplierReference: "ABC123",
    });
    fireEvent.click(screen.getByRole("button", { name: "Anular confirmação" }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Anular confirmação" }),
    );
    await screen.findByText("Por confirmar");
    expect(calls.find((call) => call.path === resPath("unconfirm"))?.body).toEqual({
      expectedLockVersion: "4",
    });
  });

  it("blocks an over-long localizador and shows the stale message on 409", async () => {
    serve(() => json({ error: "STALE" }, 409));
    renderReservations([reservation()]);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Localizador"), {
      target: { value: "x".repeat(61) },
    });
    expect(within(dialog).getByText("No máximo 60 caracteres.")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Localizador"), { target: { value: "OK1" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirmar reserva" }));
    // The error shows once, inside the dialog, which stays open.
    expect(await within(dialog).findByText(/alterada por outra pessoa/u)).toBeInTheDocument();
    expect(screen.getAllByText(/alterada por outra pessoa/u)).toHaveLength(1);
  });
});

const profile = (overrides: Record<string, unknown> = {}) => ({
  agencyId: id(8),
  displayName: "Agência Sol",
  email: "geral@example.test",
  phone: null,
  website: null,
  iban: null,
  paymentInstructions: null,
  lockVersion: "2",
  ...overrides,
});
const statusBody = (overrides: Record<string, unknown> = {}) => ({
  enabled: true,
  lastSuccessAt: "2027-01-10T10:00:00.000Z",
  pendingPush: 2,
  deadLetters: 0,
  oldestDeadLetterAgeSeconds: null,
  pendingUploads: 0,
  oldestUploadAgeSeconds: null,
  ...overrides,
});

describe("Definições da agência", () => {
  it("validates a Portuguese IBAN length before saving, then saves a compact IBAN", async () => {
    serve((call) => {
      if (call.path === "/api/admin/agency/profile" && call.method === "GET")
        return json(profile());
      if (call.path === "/api/admin/agency/profile" && call.method === "PATCH") {
        return json(profile({ iban: "PT50000201231234567890154", lockVersion: "3" }));
      }
      if (call.path === "/api/admin/gateway/status") return json(statusBody());
      return undefined;
    });
    render(<AgencySettingsView onAuthenticationRequired={noAuth} />);
    const iban = await screen.findByLabelText("IBAN");
    fireEvent.change(iban, { target: { value: "PT50 0002" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(
      await screen.findByText("Um IBAN português tem 25 caracteres (PT50 mais 21 dígitos)."),
    ).toBeInTheDocument();
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);
    fireEvent.change(iban, { target: { value: "pt50 0002 0123 1234 5678 9015 4" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await screen.findByText("Definições da agência guardadas.");
    expect(calls.find((call) => call.method === "PATCH")?.body).toMatchObject({
      iban: "PT50000201231234567890154",
      expectedLockVersion: "2",
      paymentInstructions: null,
    });
  });

  it("shows the server error for an IBAN it rejects", async () => {
    serve((call) => {
      if (call.method === "GET" && call.path === "/api/admin/agency/profile")
        return json(profile());
      if (call.method === "PATCH") return json({ error: "INVALID_IBAN" }, 422);
      if (call.path === "/api/admin/gateway/status") return json(statusBody());
      return undefined;
    });
    render(<AgencySettingsView onAuthenticationRequired={noAuth} />);
    fireEvent.change(await screen.findByLabelText("IBAN"), {
      target: { value: "ES9121000418450200051332" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(
      await screen.findByText("O IBAN não é válido. Confirme os números e tente de novo."),
    ).toBeInTheDocument();
  });

  it("turns read-only when saving is forbidden", async () => {
    serve((call) => {
      if (call.method === "GET" && call.path === "/api/admin/agency/profile")
        return json(profile());
      if (call.method === "PATCH") return json({ error: "ACCESS_DENIED" }, 403);
      if (call.path === "/api/admin/gateway/status") return json({ error: "ACCESS_DENIED" }, 403);
      return undefined;
    });
    render(<AgencySettingsView onAuthenticationRequired={noAuth} />);
    await screen.findByLabelText("IBAN");
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(
      await screen.findByText("Não tem permissão para alterar as definições da agência."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Guardar" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Nome")).toHaveAttribute("readonly");
    expect(
      screen.getByText("Sem permissão para ver o estado da sincronização."),
    ).toBeInTheDocument();
  });

  it("shows the sync state, the 30-day warning and retries dead letters", async () => {
    let status = statusBody({
      deadLetters: 3,
      pendingUploads: 2,
      oldestUploadAgeSeconds: 26 * 24 * 3600,
      lastError: "REMOTE_UNAVAILABLE",
    });
    serve((call) => {
      if (call.path === "/api/admin/agency/profile") return json(profile());
      if (call.path === "/api/admin/gateway/status") return json(status);
      if (call.path === "/api/admin/gateway/dead-letters/retry") {
        status = statusBody();
        return json({ pushes: 2, pulls: 1, conversions: 0 });
      }
      return undefined;
    });
    render(<AgencySettingsView onAuthenticationRequired={noAuth} />);
    expect(await screen.findByText("Ativa")).toBeInTheDocument();
    expect(screen.getByText("O site não respondeu.")).toBeInTheDocument();
    expect(screen.getByText(/aos 30 dias/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await screen.findByText(/Posto de novo em fila: 2 envios/u);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument(),
    );
  });

  it("adds the short class of an unreachable site, to help with the first setup", async () => {
    serve((call) => {
      if (call.path === "/api/admin/agency/profile") return json(profile());
      if (call.path === "/api/admin/gateway/status") {
        return json(statusBody({ lastError: "REMOTE_UNAVAILABLE", lastErrorDetail: "TLS_ERROR" }));
      }
      return undefined;
    });
    render(<AgencySettingsView onAuthenticationRequired={noAuth} />);
    expect(
      await screen.findByText(/O site não respondeu\. Problema com o certificado/u),
    ).toBeInTheDocument();
  });

  it("says when the sync is off", async () => {
    serve((call) => {
      if (call.path === "/api/admin/agency/profile") return json(profile());
      if (call.path === "/api/admin/gateway/status") {
        return json(statusBody({ enabled: false, lastSuccessAt: null }));
      }
      return undefined;
    });
    render(<AgencySettingsView onAuthenticationRequired={noAuth} />);
    expect(await screen.findByText("Desativada")).toBeInTheDocument();
    expect(screen.getByText("Ainda nenhuma")).toBeInTheDocument();
  });
});

describe("Demasiados links", () => {
  const MESSAGE =
    "Há demasiados links ativos para este cliente. Revogue links antigos antes de criar outro.";

  it("explains TOO_MANY_LINKS when preparing the acceptance message", async () => {
    serve((call) => {
      if (call.path.endsWith("/travellers")) return json(travellers([]));
      if (call.path.endsWith("/messages/acceptance")) return json({ error: "TOO_MANY_LINKS" }, 409);
      return undefined;
    });
    render(nextSteps(pipelineInfo()));
    fireEvent.click(await screen.findByRole("button", { name: "Mensagem para o cliente" }));
    expect(await screen.findByText(MESSAGE)).toBeInTheDocument();
  });

  it("explains TOO_MANY_LINKS when publishing the trip documents", async () => {
    serve((call) => {
      if (call.method === "GET")
        return json({ documents: [meta()], activeLinks: 0, published: false });
      return json({ error: "TOO_MANY_LINKS" }, 409);
    });
    renderDocs();
    fireEvent.click(await screen.findByRole("button", { name: "Publicar documentação" }));
    expect(await screen.findByText(MESSAGE)).toBeInTheDocument();
  });
});

describe("Pontos de acessibilidade e permissões", () => {
  it("moves focus into the confirm dialog and keeps Confirmar disabled while the localizador is empty", async () => {
    serve(() => json({}));
    renderReservations([reservation()]);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(within(dialog).getByRole("button", { name: "Confirmar reserva" })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Localizador"), { target: { value: "AB1" } });
    expect(within(dialog).getByRole("button", { name: "Confirmar reserva" })).toBeEnabled();
    fireEvent.change(within(dialog).getByLabelText("Localizador"), {
      target: { value: "x".repeat(61) },
    });
    expect(within(dialog).getByRole("button", { name: "Confirmar reserva" })).toBeDisabled();
  });

  it("follows new reservations passed in as props", () => {
    serve(() => json({}));
    const view = render(
      <ToastProvider>
        <TripReservations
          tripId={TRIP}
          reservations={[reservation()] as never}
          onAuthenticationRequired={noAuth}
        />
      </ToastProvider>,
    );
    expect(screen.getByText("Hotel Sol")).toBeInTheDocument();
    view.rerender(
      <ToastProvider>
        <TripReservations
          tripId={TRIP}
          reservations={[reservation({ supplierName: "Hotel Mar" })] as never}
          onAuthenticationRequired={noAuth}
        />
      </ToastProvider>,
    );
    expect(screen.getByText("Hotel Mar")).toBeInTheDocument();
  });

  it("moves focus into the publish dialog and closes the link-only dialog", async () => {
    serve((call) => {
      if (call.method === "GET")
        return json({ documents: [meta()], activeLinks: 0, published: false });
      return json({
        url: "https://site.test/d/x",
        expiresAt: "2027-06-01T00:00:00.000Z",
        message: null,
      });
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    renderDocs();
    fireEvent.click(await screen.findByRole("button", { name: "Publicar documentação" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.click(within(dialog).getByRole("button", { name: "Copiar link" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("ignores a drop while an upload is running", async () => {
    let release: () => void = () => undefined;
    let posts = 0;
    fetchMock.mockImplementation((_input: unknown, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST") {
        posts += 1;
        return new Promise((resolve) => {
          release = () => resolve(json(meta(), 201));
        });
      }
      return Promise.resolve(json({ documents: [], activeLinks: 0, published: false }));
    });
    const { container } = renderDocs();
    await screen.findByText("Ainda não há documentos carregados.");
    fireEvent.change(screen.getByLabelText("Carregar documentos"), {
      target: { files: [new File(["x"], "a.pdf", { type: "application/pdf" })] },
    });
    await waitFor(() => expect(posts).toBe(1));
    const zone = container.querySelector(".ns-drop") as HTMLElement;
    fireEvent.drop(zone, {
      dataTransfer: { files: [new File(["y"], "b.pdf", { type: "application/pdf" })] },
    });
    expect(posts).toBe(1);
    release();
    await waitFor(() => expect(screen.getByLabelText("Carregar documentos")).toBeInTheDocument());
  });

  it("renders the settings read-only on first load without agency.manage_settings", async () => {
    serve((call) => {
      if (call.path === "/api/admin/agency/profile") return json(profile());
      if (call.path === "/api/admin/gateway/status") return json(statusBody({ deadLetters: 2 }));
      return undefined;
    });
    render(
      <PermissionsProvider permissions={["agency.view"]}>
        <AgencySettingsView onAuthenticationRequired={noAuth} />
      </PermissionsProvider>,
    );
    const name = await screen.findByLabelText("Nome");
    expect(name).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: "Guardar" })).not.toBeInTheDocument();
    await screen.findByText("Ativa");
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
  });
});
