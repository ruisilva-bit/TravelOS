import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(`../${relative}`, import.meta.url)), "utf8");

describe("deployment files", () => {
  const headers = read("public/_headers");
  const csp = /Content-Security-Policy: (.*)/u.exec(headers)?.[1] ?? "";

  it("never sends a referrer and only trusts Turnstile as a third party", () => {
    expect(headers).toContain("Referrer-Policy: no-referrer");
    expect(csp).toContain("script-src 'self' https://challenges.cloudflare.com");
    expect(csp).toContain("frame-src https://challenges.cloudflare.com");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("connect-src 'self' __FUNCTIONS_ORIGIN__");
  });

  it("allows no inline styles or scripts", () => {
    expect(csp).toContain("style-src 'self';");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
  });

  it("the page asks for no referrer and loads no script but its own", () => {
    const html = read("p/index.html");
    expect(html).toContain('<meta name="referrer" content="no-referrer" />');
    const scripts = html.match(/<script[^>]*>/gu) ?? [];
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain('src="/src/main.ts"');
    expect(html).not.toMatch(/https?:\/\//u);
  });
});
