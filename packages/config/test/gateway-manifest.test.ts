import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { describe, expect, it } from "vitest";

import { parseDevelopmentInstanceManifest } from "../src/index.js";

const examplePath = fileURLToPath(
  new URL("../../../deploy/manifests/development.example.json", import.meta.url),
);
const baseManifest = (): Record<string, unknown> =>
  JSON.parse(readFileSync(examplePath, "utf8")) as Record<string, unknown>;

const withGateway = (gateway: unknown): Record<string, unknown> => ({
  ...baseManifest(),
  gateway,
});

describe("manifest gateway section", () => {
  it("keeps existing manifests without a gateway section valid", () => {
    expect(() => parseDevelopmentInstanceManifest(baseManifest())).not.toThrow();
  });

  it("accepts an enabled gateway with an https origin", () => {
    const manifest = parseDevelopmentInstanceManifest(
      withGateway({
        enabled: true,
        syncCredentialReference: "systemd-credential:supabase-sync-url",
        publicBaseUrl: "https://propostas.example.com",
      }),
    );
    expect(manifest.gateway?.enabled).toBe(true);
  });

  it("accepts a disabled gateway", () => {
    expect(() =>
      parseDevelopmentInstanceManifest(
        withGateway({
          enabled: false,
          syncCredentialReference: "systemd-credential:supabase-sync-url",
          publicBaseUrl: "https://propostas.example.com",
        }),
      ),
    ).not.toThrow();
  });

  it.each([
    ["a path", "https://propostas.example.com/p"],
    ["a trailing slash", "https://propostas.example.com/"],
    ["http", "http://propostas.example.com"],
    ["a wildcard", "https://*.example.com"],
    ["a port", "https://propostas.example.com:8443"],
  ])("rejects publicBaseUrl with %s", (_label, publicBaseUrl) => {
    expect(() =>
      parseDevelopmentInstanceManifest(
        withGateway({
          enabled: true,
          syncCredentialReference: "systemd-credential:supabase-sync-url",
          publicBaseUrl,
        }),
      ),
    ).toThrow();
  });

  it("rejects a different credential reference and unknown keys", () => {
    expect(() =>
      parseDevelopmentInstanceManifest(
        withGateway({
          enabled: true,
          syncCredentialReference: "systemd-credential:other",
          publicBaseUrl: "https://propostas.example.com",
        }),
      ),
    ).toThrow();
    expect(() =>
      parseDevelopmentInstanceManifest(
        withGateway({
          enabled: true,
          syncCredentialReference: "systemd-credential:supabase-sync-url",
          publicBaseUrl: "https://propostas.example.com",
          extra: true,
        }),
      ),
    ).toThrow();
  });
});

describe("gateway example fragment", () => {
  it("is valid when added to the CT200 example manifest", () => {
    const read = (name: string) =>
      JSON.parse(
        readFileSync(
          fileURLToPath(new URL(`../../../deploy/manifests/${name}`, import.meta.url)),
          "utf8",
        ),
      ) as Record<string, unknown>;
    const merged = { ...read("travelos.example.json"), ...read("gateway.example.json") };
    expect(() => parseDevelopmentInstanceManifest(merged)).not.toThrow();
  });
});
