import { afterEach, describe, expect, it, vi } from "vitest";

import { webCrypto } from "../../../supabase/functions/_shared/crypto.ts";
import type { ExchangeDb } from "../../../supabase/functions/_shared/db.ts";
import type { ExchangeDeps } from "../../../supabase/functions/_shared/deps.ts";
import {
  parseAllowedOrigins,
  rateKey,
  stripNul,
} from "../../../supabase/functions/_shared/http.ts";
import { route } from "../../../supabase/functions/_shared/runtime.ts";

const deps: ExchangeDeps = {
  db: {} as ExchangeDb,
  crypto: webCrypto,
  turnstile: async () => true,
  now: () => new Date(),
  siteOrigin: "https://propostas.example.com",
  allowedOrigins: ["https://www.agencia.example.com"],
  ipHashKey: "synthetic-ip-salt",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("route guard", () => {
  it("turns an unexpected exception into the constant 500 body with CORS headers, and logs no detail", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failing = route(deps, async () => {
      throw new Error("secret detail about token abc");
    });
    const response = await failing(
      new Request("https://exchange.example.test/x", {
        method: "POST",
        headers: { origin: "https://propostas.example.com" },
      }),
    );
    expect(response.status).toBe(500);
    expect(await response.text()).toBe(JSON.stringify({ error: "internal" }));
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "https://propostas.example.com",
    );
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain("secret detail");
    expect(logged).toContain("exchange_handler_failed");
  });
});

describe("rate key", () => {
  it("keeps IPv4 as is and reduces IPv6 to its /64 prefix", () => {
    expect(rateKey("203.0.113.7")).toBe("203.0.113.7");
    expect(rateKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("ipv6:2001:0db8:0001:0002::/64");
    expect(rateKey("2001:db8:1:2::1")).toBe(rateKey("2001:db8:1:2:ffff:ffff:ffff:ffff"));
    expect(rateKey("2001:db8:1:3::1")).not.toBe(rateKey("2001:db8:1:2::1"));
  });
});

describe("NUL stripping", () => {
  it("removes NUL characters from strings, keys and nested values", () => {
    expect(stripNul({ "a\u0000": ["b\u0000c", { d: "e\u0000" }] })).toEqual({
      a: ["bc", { d: "e" }],
    });
  });
});

describe("allowed origins secret", () => {
  it("parses comma-separated bare origins and drops wildcards and blanks", () => {
    expect(parseAllowedOrigins(" https://a.example.com, https://b.example.com/ ,*,")).toEqual([
      "https://a.example.com",
      "https://b.example.com",
    ]);
    expect(() => parseAllowedOrigins("https://a.example.com/path")).toThrow();
  });
});
