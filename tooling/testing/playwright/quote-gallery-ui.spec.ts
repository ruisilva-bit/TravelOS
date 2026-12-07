import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

import { expect, test, type Page, type Route } from "@playwright/test";

import { renderProposalPage } from "../../../packages/proposal-renderer/src/index.js";
import { sampleProposal } from "../../../packages/proposal-renderer/test/proposal-fixture.js";
import {
  CUSTOMER_ID,
  LEAD_ID,
  MockQuoteApi,
  QUOTE_ID,
} from "../../../apps/admin-web/test/quote-fixtures.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const shotsDir = process.env["QUOTES_UI_SHOTS_DIR"];
const AGENCY = "019b0301-0000-7000-8000-000000000009";

let server: ReturnType<typeof spawn> | null = null;
let origin = "";

test.beforeAll(async () => {
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  server = spawn(
    process.execPath,
    [
      resolve(repositoryRoot, "node_modules/vite/bin/vite.js"),
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    { cwd: resolve(repositoryRoot, "apps/admin-web"), stdio: "ignore" },
  );
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await fetch(origin)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error("Vite dev server did not start");
});

test.afterAll(() => {
  server?.kill("SIGTERM");
});

const json = (route: Route, status: number, body: unknown): Promise<void> =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

const crc = (buffer: Buffer): number => {
  let value = 0xffffffff;
  for (const byte of buffer) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
  }
  return (value ^ 0xffffffff) >>> 0;
};

/** A plain coloured PNG, enough to see thumbnails and the large view. */
const png = (r: number, g: number, b: number): Buffer => {
  const width = 480;
  const height = 320;
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) row.set([r, g, (b + (x >> 3)) % 256], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "latin1");
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

const install = async (page: Page, api: MockQuoteApi): Promise<void> => {
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/api/staff/session-context") {
      return json(route, 200, {
        principalId: "p",
        agencyId: AGENCY,
        authorizationEpoch: "1",
        recentMfaVerifiedAtEpochMs: 1,
        canInviteStaff: true,
      });
    }
    if (url.pathname.endsWith("/preview")) {
      return route.fulfill({
        status: 200,
        contentType: "text/html",
        body: renderProposalPage({
          payload: sampleProposal({ withImages: false }),
          token: "",
          isLatest: true,
          state: "PREVIEW",
          accepted: null,
          flash: null,
          today: "2027-02-01",
        }),
      });
    }
    const content = /\/images\/([^/]+)\/content$/u.exec(url.pathname);
    if (content !== null) {
      const n = Number((content[1] ?? "").slice(-2));
      return route.fulfill({
        status: 200,
        contentType: "image/png",
        body: png(40 + n * 30, 90 + n * 15, 120),
      });
    }
    if (url.pathname === `/api/admin/customers/${CUSTOMER_ID}` || url.pathname.includes(LEAD_ID)) {
      return json(route, 200, {});
    }
    const body =
      request.postData() === null ? undefined : (JSON.parse(request.postData() ?? "{}") as unknown);
    const answer = api.handle(request.method(), `${url.pathname}${url.search}`, body);
    if (answer?.[0] === 204) return route.fulfill({ status: 204 });
    return answer === null ? json(route, 404, {}) : json(route, answer[0], answer[1]);
  });
};

const shot = async (page: Page, name: string, fullPage = false): Promise<void> => {
  if (shotsDir === undefined) return;
  mkdirSync(shotsDir, { recursive: true });
  await page.screenshot({ path: resolve(shotsDir, `${name}.png`), fullPage });
};

test.describe("Gallery, programme and print (1440)", () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

  test("gallery open with several pictures and the large view", async ({ page }) => {
    const api = new MockQuoteApi();
    api.addImage({ caption: "Print do voo" });
    api.addImage({ purpose: "PROPOSAL", caption: "Vista do hotel", isCover: true });
    api.addImage({
      purpose: "PROPOSAL",
      caption: "Piscina",
      lineId: "019b0301-0000-7000-8000-000000000102",
    });
    api.addImage({ caption: "Print do transfer" });
    for (let n = 0; n < 8; n += 1) api.addImage({ caption: `Print ${String(n + 5)}` });
    await install(page, api);
    await page.goto(`${origin}/#/orcamentos/${QUOTE_ID}`);
    await page.getByRole("button", { name: /Imagens e prints/u }).click();
    await expect(page.getByRole("button", { name: "Ver imagem 4 em grande" })).toBeVisible();
    await page.waitForTimeout(400);
    await shot(page, "qd-gallery");
    await page.getByRole("button", { name: "Ver imagem 2 em grande" }).click();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("dialog", { name: "Imagem 3 de 12" })).toBeVisible();
    await page.waitForTimeout(300);
    await shot(page, "qd-lightbox");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: /Imagem 3 de 12/u })).toHaveCount(0);
  });

  test("programme with every day editable", async ({ page }) => {
    const api = new MockQuoteApi();
    await install(page, api);
    await page.goto(`${origin}/#/orcamentos/${QUOTE_ID}`);
    await page.getByRole("tab", { name: "Proposta ao cliente" }).click();
    await page.getByRole("button", { name: "Programa", exact: true }).click();
    await expect(page.getByLabel("Título do dia 8")).toBeVisible();
    await shot(page, "qd-programme", true);
  });

  test("print preview of the proposal", async ({ page }) => {
    const api = new MockQuoteApi();
    await install(page, api);
    await page.setViewportSize({ width: 794, height: 1123 });
    await page.goto(`${origin}/api/admin/quotes/${QUOTE_ID}/preview`);
    await page.emulateMedia({ media: "print" });
    await expect(page.locator(".top")).toBeHidden();
    await shot(page, "qd-print", true);
  });
});

async function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
  });
}
