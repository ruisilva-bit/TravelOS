import { describe, expect, it } from "vitest";

import { createTurnstileVerifier } from "../../../supabase/functions/_shared/turnstile.ts";

interface Captured {
  url: string;
  body: string;
}

const fakeFetch = (respond: () => Promise<Response>, captured: Captured[] = []): typeof fetch =>
  (async (input: string | URL | Request, init?: RequestInit) => {
    captured.push({ url: String(input), body: String(init?.body ?? "") });
    return respond();
  }) as typeof fetch;

describe("Turnstile verification", () => {
  it("accepts only an explicit success answer from siteverify", async () => {
    const verify = createTurnstileVerifier({
      secret: "synthetic-secret",
      fetch: fakeFetch(async () => Response.json({ success: true })),
    });
    await expect(verify("token-a", "203.0.113.7")).resolves.toBe(true);
  });

  it("fails closed on a rejection, an HTTP error, a malformed answer or a network error", async () => {
    const rejected = createTurnstileVerifier({
      secret: "synthetic-secret",
      fetch: fakeFetch(async () => Response.json({ success: false })),
    });
    const httpError = createTurnstileVerifier({
      secret: "synthetic-secret",
      fetch: fakeFetch(async () => new Response("nope", { status: 500 })),
    });
    const malformed = createTurnstileVerifier({
      secret: "synthetic-secret",
      fetch: fakeFetch(async () => new Response("not json")),
    });
    const network = createTurnstileVerifier({
      secret: "synthetic-secret",
      fetch: fakeFetch(async () => {
        throw new TypeError("network down");
      }),
    });
    await expect(rejected("token-a", "203.0.113.7")).resolves.toBe(false);
    await expect(httpError("token-a", "203.0.113.7")).resolves.toBe(false);
    await expect(malformed("token-a", "203.0.113.7")).resolves.toBe(false);
    await expect(network("token-a", "203.0.113.7")).resolves.toBe(false);
  });

  it("sends the secret, the widget token and the client IP to the Cloudflare siteverify endpoint", async () => {
    const captured: Captured[] = [];
    const verify = createTurnstileVerifier({
      secret: "synthetic-secret",
      fetch: fakeFetch(async () => Response.json({ success: true }), captured),
    });
    await verify("widget-token", "203.0.113.7");
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    const sent = new URLSearchParams(captured[0]?.body);
    expect(sent.get("secret")).toBe("synthetic-secret");
    expect(sent.get("response")).toBe("widget-token");
    expect(sent.get("remoteip")).toBe("203.0.113.7");
  });
});

describe("Turnstile timeout", () => {
  it("treats a siteverify call that never answers as a failure", async () => {
    const hangs = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      })) as typeof fetch;
    const verify = createTurnstileVerifier({
      secret: "synthetic-secret",
      fetch: hangs,
      timeoutMs: 20,
    });
    await expect(verify("token-a", "203.0.113.7")).resolves.toBe(false);
  });
});
