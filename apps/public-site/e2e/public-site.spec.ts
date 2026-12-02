import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { mkdirSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { expect, test, type Page, type Route } from "@playwright/test";

import { sampleProposal } from "../../../packages/proposal-renderer/test/proposal-fixture.js";

const here = dirname(fileURLToPath(import.meta.url));
const siteRoot = resolve(here, "..");
const dist = join(siteRoot, "dist");
const FUNCTIONS = "https://functions.example.test";
const TOKEN = "q3Zt9Bv0a1XkP7mN2cR5sT8wY4uE6iO0lH3gJ1dFbVA";
const shotsDir = process.env["PUBLIC_SITE_SHOTS_DIR"];
const viewports = [
  { name: "1440", width: 1440, height: 900 },
  { name: "390", width: 390, height: 844 },
] as const;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

let site: Server;
let host: Server;
let siteOrigin = "";
let hostOrigin = "";

/** The real dist folder with the real `_headers` applied to every answer, so the CSP is the shipped one. */
const startSite = (): Promise<Server> => {
  const headerLines = readFileSync(join(dist, "_headers"), "utf8")
    .split("/widget.js")[0]!
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.includes(": "));
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://x").pathname;
    const file = path.endsWith("/") ? `${path}index.html` : path;
    try {
      const body = readFileSync(join(dist, file));
      for (const line of headerLines) {
        const split = line.indexOf(": ");
        response.setHeader(line.slice(0, split), line.slice(split + 2));
      }
      response.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
      response.end(body);
    } catch {
      response.statusCode = 404;
      response.end("not found");
    }
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
};

/** The agency's own website: a different origin, with its own strict policy (no inline styles). */
const startHost = (): Promise<Server> => {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://x").pathname;
    const name = path === "/host.css" ? "host.css" : "host.html";
    const text = readFileSync(join(here, name), "utf8").replace("__WIDGET_ORIGIN__", siteOrigin);
    response.setHeader("content-type", TYPES[extname(name)] ?? "text/plain");
    response.setHeader(
      "content-security-policy",
      `default-src 'self'; script-src 'self' ${siteOrigin} https://challenges.cloudflare.com; style-src 'self'; frame-src https://challenges.cloudflare.com; connect-src ${FUNCTIONS}; img-src https: data:`,
    );
    response.end(text);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
};

test.beforeAll(async () => {
  const build = spawnSync("pnpm", ["--filter", "@travelos/public-site", "build"], {
    cwd: resolve(siteRoot, "../.."),
    env: {
      ...process.env,
      VITE_FUNCTIONS_ORIGIN: FUNCTIONS,
      VITE_TURNSTILE_SITE_KEY: "test-site-key",
    },
    encoding: "utf8",
  });
  expect(build.status, build.stderr).toBe(0);
  site = await startSite();
  siteOrigin = `http://127.0.0.1:${String((site.address() as AddressInfo).port)}`;
  host = await startHost();
  hostOrigin = `http://127.0.0.1:${String((host.address() as AddressInfo).port)}`;
});
test.afterAll(() => {
  site.close();
  host.close();
});

interface Mock {
  readonly calls: {
    path: string;
    method: string;
    body: string | null;
    headers: Record<string, string>;
  }[];
  pageData: () => unknown;
  submitStatus: number;
  actionStatus: number;
  uploadStatus: number;
  uploadBody: Record<string, unknown>;
}

const definition = {
  slug: "pedido-ferias",
  version: 2,
  definition: {
    title: "Pedido de viagem",
    intro: "Conte-nos o que procura.",
    thankYou: "Obrigado! Entraremos em contacto muito em breve.",
    consentText: "Autorizo o tratamento dos meus dados para responder a este pedido.",
    style: { primary: "#1c5d73", font: "system", radius: 10 },
    fields: [
      { key: "name", label: "Nome completo", type: "text", required: true },
      { key: "email", label: "Email", type: "text", required: false },
      { key: "phone", label: "Telefone", type: "text", required: false },
      { key: "consent", label: "Consentimento", type: "boolean", required: true },
      { key: "destino", label: "Destino", type: "text", required: false, role: "DESTINATION" },
      { key: "datas", label: "Datas", type: "daterange", required: false, role: "TRAVEL_DATES" },
      { key: "adultos", label: "Adultos", type: "number", required: false, role: "ADULTS" },
      { key: "notas", label: "Notas", type: "longtext", required: false },
    ],
  },
};

const quotePageData = (accepted: boolean) => ({
  kind: "QUOTE",
  payload: {
    ...sampleProposal({ withImages: false }),
    ...(accepted
      ? {
          payment: {
            currency: "EUR",
            depositMinor: "103500",
            balanceMinor: "241500",
            balanceDueDate: "2027-05-15",
            iban: "PT50000201231234567890154",
            paymentInstructions: "Indique o número da proposta na transferência.",
            beneficiary: "Agência Exemplo Viagens",
          },
        }
      : {}),
  },
  state: { latest: true, expired: false, accepted },
});

const tripDocs = {
  kind: "TRIP_DOCS",
  payload: {
    schemaVersion: 1,
    trip: {
      title: "Madeira ao ritmo do Atlântico",
      startDate: "2027-06-14",
      endDate: "2027-06-20",
      items: [
        {
          title: "Voo Lisboa — Funchal",
          description: "TP1691, partida às 08:10. Check-in online 48 h antes.",
        },
        {
          title: "Hotel Quinta do Mar",
          description: "Quarto duplo vista mar, pequeno-almoço incluído.",
        },
        { title: "Levada do Caldeirão Verde", description: "Saída às 09:00 com guia local." },
      ],
    },
    files: [
      {
        id: "6f1c2a3e-1111-4222-8333-444455556666",
        filename: "bilhetes-voo.pdf",
        mime: "application/pdf",
        sizeBytes: 482_113,
      },
      {
        id: "6f1c2a3e-1111-4222-8333-444455557777",
        filename: "voucher-hotel.pdf",
        mime: "application/pdf",
        sizeBytes: 1_258_291,
      },
    ],
  },
  state: { latest: true, expired: false, accepted: true },
};

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, x-turnstile-token",
  "access-control-allow-methods": "GET, POST, OPTIONS",
};

const install = async (page: Page, mock: Mock): Promise<void> => {
  await page.route("https://challenges.cloudflare.com/**", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.turnstile={render:function(_c,o){window.__ts=o;return"w1"},reset:function(){},execute:function(){window.__ts.callback("test-turnstile-token")}};`,
    }),
  );
  await page.route(`${FUNCTIONS}/**`, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    mock.calls.push({
      path: url.pathname + url.search,
      method: request.method(),
      body: request.postData(),
      headers: request.headers(),
    });
    const json = (status: number, body: unknown) =>
      route.fulfill({
        status,
        headers: { ...cors, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    if (url.pathname === "/form-definition") return json(200, definition);
    if (url.pathname === "/submit-form") {
      return mock.submitStatus === 0
        ? route.abort("failed")
        : json(mock.submitStatus, { ok: true });
    }
    if (url.pathname === "/page-data") return json(200, mock.pageData());
    if (url.pathname === "/public-action") return json(mock.actionStatus, { ok: true });
    if (url.pathname === "/upload") return json(mock.uploadStatus, mock.uploadBody);
    return json(404, { error: "not_found" });
  });
};

const newMock = (): Mock => ({
  calls: [],
  pageData: () => quotePageData(false),
  submitStatus: 201,
  actionStatus: 200,
  uploadStatus: 201,
  uploadBody: { ok: true },
});

const watch = (page: Page) => {
  const violations: string[] = [];
  const outside: { url: string; referer: string | undefined }[] = [];
  page.on("console", (message) => {
    if (/content security policy/iu.test(message.text())) violations.push(message.text());
  });
  page.on("request", (request) => {
    const url = request.url();
    if (url.startsWith("https://") && !url.startsWith(FUNCTIONS)) {
      outside.push({ url, referer: request.headers()["referer"] });
    }
  });
  return { violations, outside };
};

const shot = async (page: Page, name: string): Promise<void> => {
  if (shotsDir === undefined) return;
  mkdirSync(shotsDir, { recursive: true });
  await page.screenshot({ path: join(shotsDir, `task12-${name}.png`), fullPage: true });
};

test.describe("website widget on the agency's own site", () => {
  for (const viewport of viewports) {
    test(`sends a request and says thank you (${viewport.name})`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const mock = newMock();
      const seen = watch(page);
      await install(page, mock);
      await page.goto(`${hostOrigin}/host.html`);
      await page.getByLabel("Nome completo").fill("Ana Silva");
      await page.getByLabel("Email").fill("ana@example.test");
      await page.getByLabel("Destino").fill("Madeira");
      await page.getByLabel("Autorizo o tratamento dos meus dados").check();
      await shot(page, `widget-${viewport.name}`);
      await page.getByRole("button", { name: "Enviar pedido" }).click();
      await expect(
        page.getByText("Obrigado! Entraremos em contacto muito em breve."),
      ).toBeVisible();

      const submit = mock.calls.find((call) => call.path === "/submit-form")!;
      const body = JSON.parse(submit.body ?? "{}") as Record<string, unknown>;
      expect(body["slug"]).toBe("pedido-ferias");
      expect(body["turnstileToken"]).toBe("test-turnstile-token");
      expect(body["answers"]).toMatchObject({
        name: "Ana Silva",
        email: "ana@example.test",
        consent: true,
      });
      // The widget's own styles are in place (constructed stylesheet), under a policy with no inline styles.
      const radius = await page
        .locator(".tos-button, .tos-thanks")
        .first()
        .evaluate((node) => getComputedStyle(node).borderRadius);
      expect(radius).toBe("10px");
      expect(seen.violations).toEqual([]);
    });
  }

  test("keeps the draft when the network fails", async ({ page }) => {
    const mock = newMock();
    mock.submitStatus = 0;
    await install(page, mock);
    await page.goto(`${hostOrigin}/host.html`);
    await page.getByLabel("Nome completo").fill("Ana Silva");
    await page.getByLabel("Telefone").fill("+351 912 345 678");
    await page.getByLabel("Autorizo o tratamento dos meus dados").check();
    await page.getByRole("button", { name: "Enviar pedido" }).click();
    await expect(page.getByText("Não foi possível enviar, tente novamente.")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Nome completo")).toHaveValue("Ana Silva");
  });
});

test.describe("customer pages", () => {
  for (const viewport of viewports) {
    test(`proposal, accepted with traveller form, and trip documentation (${viewport.name})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const mock = newMock();
      const seen = watch(page);
      await install(page, mock);
      await page.goto(`${siteOrigin}/p/#${TOKEN}`);
      await expect(page.getByRole("heading", { level: 1 })).toContainText(
        "Madeira ao ritmo do Atlântico",
      );
      await expect(page.getByRole("button", { name: "Aceitar proposta" })).toBeVisible();
      await shot(page, `proposal-${viewport.name}`);

      // Pedir alterações
      await page
        .getByLabel("O que gostaria de mudar")
        .fill("Um hotel mais perto da praia, por favor.");
      await page.getByRole("button", { name: "Pedir alterações" }).click();
      await expect(
        page.getByText("Pedido enviado. A agência vai preparar uma nova proposta."),
      ).toBeVisible();

      // Aceitar
      mock.pageData = () => quotePageData(true);
      await page.getByLabel("Nome completo").fill("Maria Silva");
      await page.getByLabel("Li e aceito a proposta e as condições.").check();
      await page.getByRole("button", { name: "Aceitar proposta" }).click();
      await expect(
        page.getByRole("heading", { name: "O que falta para fechar a viagem" }),
      ).toBeVisible();
      await expect(page.locator(".tf-row")).toHaveCount(2);
      await expect(page.locator(".iban")).toHaveText("PT50 0002 0123 1234 5678 9015 4");

      for (const [index, who] of ["Maria Silva", "João Silva"].entries()) {
        const row = page.locator(".tf-row").nth(index);
        await row.getByLabel("Nome como no documento").fill(who);
        await row.getByLabel("Data de nascimento").fill("1985-04-12");
        await row.getByLabel("Nacionalidade").selectOption("PT");
        await row.getByLabel("Tipo de documento").selectOption("PASSPORT");
        await row.getByLabel("Número do documento").fill(`P12345${String(index)}`);
        await row.getByLabel("Validade do documento").fill("2031-09-30");
        await row.getByLabel("Cópia do documento").setInputFiles({
          name: "passaporte.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from("%PDF-1.4 test"),
        });
      }
      await shot(page, `proposal-accepted-${viewport.name}`);
      await page.getByRole("button", { name: "Enviar dados dos viajantes" }).click();
      await expect(page.getByText("Dados enviados. Obrigado!")).toBeVisible();

      const data = mock.calls.find((call) => call.body?.includes("TRAVELLER_DATA"));
      expect(JSON.parse(data!.body!)).toMatchObject({
        token: TOKEN,
        action: "TRAVELLER_DATA",
        turnstileToken: "test-turnstile-token",
        payload: {
          travellers: [
            { name: "Maria Silva", documentType: "PASSPORT", nationality: "PT" },
            { name: "João Silva" },
          ],
        },
      });
      const uploads = mock.calls.filter((call) => call.path.startsWith("/upload"));
      expect(uploads).toHaveLength(2);
      expect(uploads[0]!.headers["x-turnstile-token"]).toBe("test-turnstile-token");
      expect(uploads[1]!.path).toContain("traveller=1");

      // Documentação da viagem, same link format
      mock.pageData = () => tripDocs;
      await page.goto(`${siteOrigin}/p/#${TOKEN}`);
      await page.reload();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "Madeira ao ritmo do Atlântico",
      );
      await expect(page.getByRole("link", { name: /bilhetes-voo\.pdf/u })).toHaveAttribute(
        "href",
        `${FUNCTIONS}/download?token=${TOKEN}&file=6f1c2a3e-1111-4222-8333-444455556666`,
      );
      await shot(page, `trip-docs-${viewport.name}`);

      // The page runs under the shipped policy and talks to nobody but the functions and Turnstile.
      expect(seen.violations).toEqual([]);
      for (const request of seen.outside) {
        expect(request.url).not.toContain(TOKEN);
        expect(request.referer).toBeUndefined();
        expect(new URL(request.url).host).toBe("challenges.cloudflare.com");
      }
      for (const call of mock.calls) expect(call.headers["referer"]).toBeUndefined();
    });
  }

  test("superseded and expired links, and an unknown link", async ({ page }) => {
    const mock = newMock();
    await install(page, mock);
    mock.pageData = () => ({
      kind: "QUOTE",
      payload: null,
      state: { latest: false, expired: false, accepted: false },
    });
    await page.goto(`${siteOrigin}/p/#${TOKEN}`);
    await expect(
      page.getByText("Esta proposta foi atualizada. Peça o link mais recente à agência."),
    ).toBeVisible();
    mock.pageData = () => ({
      kind: "QUOTE",
      payload: null,
      state: { latest: true, expired: true, accepted: false },
    });
    await page.reload();
    await expect(page.getByText(/Esta proposta expirou\./u)).toBeVisible();
    await page.goto(`${siteOrigin}/p/#curto`);
    await expect(page.getByText("Esta ligação não existe, expirou ou foi revogada.")).toBeVisible();
  });
});
