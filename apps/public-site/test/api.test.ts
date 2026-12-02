import { describe, expect, it, vi } from "vitest";

import { createApi } from "../src/api.js";
import { failureMessage } from "../src/messages.js";
import { TOKEN } from "./fakes.js";

const config = { functionsOrigin: "https://functions.example.test", turnstileSiteKey: "key" };
const reply = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status });

describe("functions client", () => {
  it("sends the Turnstile token in the body for actions and in a header for uploads", async () => {
    const fetchMock = vi.fn(async () => reply(200, { ok: true }));
    const api = createApi(config, fetchMock as unknown as typeof fetch);
    await api.action(TOKEN, "ACCEPT", {}, "ts1");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://functions.example.test/public-action");
    expect(JSON.parse(init.body as string)).toEqual({
      token: TOKEN,
      action: "ACCEPT",
      payload: {},
      turnstileToken: "ts1",
    });

    const file = new File([new Uint8Array(3)], "passaporte.pdf", { type: "application/pdf" });
    await api.upload(TOKEN, 1, file, "ts2");
    const [uploadUrl, uploadInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(uploadUrl).toBe(
      `https://functions.example.test/upload?token=${TOKEN}&traveller=1&filename=passaporte.pdf`,
    );
    expect((uploadInit.headers as Record<string, string>)["x-turnstile-token"]).toBe("ts2");
    expect(uploadInit.body).toBe(file);
  });

  it("never lets the browser send a referrer", async () => {
    const fetchMock = vi.fn(async () =>
      reply(200, { kind: "TRIP_DOCS", payload: null, state: {} }),
    );
    const api = createApi(config, fetchMock as unknown as typeof fetch);
    await api.pageData(TOKEN);
    await api.action(TOKEN, "ACCEPT", {}, "t");
    for (const call of fetchMock.mock.calls) {
      expect((call as unknown as [string, RequestInit])[1].referrerPolicy).toBe("no-referrer");
    }
  });

  it("turns statuses into kinds and kinds into pt-PT sentences", async () => {
    const cases: [number, unknown, string][] = [
      [404, { error: "not_found" }, "not_found"],
      [409, { error: "not_acceptable" }, "refused"],
      [429, { error: "too_many_requests" }, "too_many"],
      [429, { error: "rate_limited" }, "rate_limited"],
      [413, { error: "file_too_large" }, "file_too_large"],
      [413, { error: "token_upload_limit" }, "token_upload_limit"],
      [415, { error: "unsupported_file_type" }, "unsupported_type"],
      [400, { error: "captcha_failed" }, "captcha"],
      [422, { error: "invalid_answers" }, "invalid"],
      [500, { error: "internal" }, "server"],
    ];
    for (const [status, body, kind] of cases) {
      const api = createApi(config, (async () => reply(status, body)) as unknown as typeof fetch);
      const result = await api.action(TOKEN, "ACCEPT", {}, "t");
      expect(result).toMatchObject({ ok: false, kind });
      expect(failureMessage(kind as never)).not.toMatch(/[a-z]+_[a-z]+/u);
    }
  });

  it("reports an unreachable server as a network failure", async () => {
    const api = createApi(config, (async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch);
    expect(await api.pageData(TOKEN)).toMatchObject({ ok: false, kind: "network" });
    expect(failureMessage("network")).toBe("Não foi possível enviar, tente novamente.");
  });
});
