import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_PIXABAY_KEY_FILE,
  readDocumentKeyFile,
  readPixabayKeyFile,
  readSystemdCredentialBytes,
  readSystemdCredentialText,
  systemdCredentialFileNameFor,
} from "../src/index.js";

let temporaryDirectory: string | undefined;

afterEach(async () => {
  if (temporaryDirectory !== undefined) {
    await rm(temporaryDirectory, { force: true, recursive: true });
    temporaryDirectory = undefined;
  }
});

describe("systemd credential references", () => {
  it("maps an opaque reference to exactly one credential filename segment", () => {
    expect(systemdCredentialFileNameFor("systemd-credential:staff-auth-realm")).toBe(
      "staff-auth-realm",
    );
  });

  it("reads only a credential material file from an explicit absolute directory", async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), "travelos-config-test-"));
    await writeFile(join(temporaryDirectory, "staff-auth-realm"), "opaque-test-material", "utf8");

    await expect(
      readSystemdCredentialText("systemd-credential:staff-auth-realm", {
        credentialDirectory: temporaryDirectory,
      }),
    ).resolves.toBe("opaque-test-material");
  });

  it("reads raw credential bytes without text decoding", async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), "travelos-config-test-"));
    const key = Uint8Array.from({ length: 32 }, (_, index) => (index * 37 + 200) % 256);
    await writeFile(join(temporaryDirectory, "document-key"), key);

    const bytes = await readSystemdCredentialBytes("systemd-credential:document-key", {
      credentialDirectory: temporaryDirectory,
    });
    expect(Array.from(bytes)).toEqual(Array.from(key));
  });

  it("reads the document key from TRAVELOS_DOCUMENT_KEY_FILE and fails (without crashing the caller) when missing", async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), "travelos-config-test-"));
    await writeFile(join(temporaryDirectory, "k"), "abc");
    const bytes = await readDocumentKeyFile({
      TRAVELOS_DOCUMENT_KEY_FILE: join(temporaryDirectory, "k"),
    });
    expect(Buffer.from(bytes).toString()).toBe("abc");
    await expect(
      readDocumentKeyFile({ TRAVELOS_DOCUMENT_KEY_FILE: join(temporaryDirectory, "missing") }),
    ).rejects.toThrow();
    await expect(readDocumentKeyFile({ TRAVELOS_DOCUMENT_KEY_FILE: "relativo" })).rejects.toThrow();
  });

  it("reads the Pixabay key from TRAVELOS_PIXABAY_KEY_FILE, defaults to the credentials folder and rejects bad paths", async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), "travelos-config-test-"));
    await writeFile(join(temporaryDirectory, "px"), "00000000-0123456789abcdef\n");
    expect(
      await readPixabayKeyFile({ TRAVELOS_PIXABAY_KEY_FILE: join(temporaryDirectory, "px") }),
    ).toBe("00000000-0123456789abcdef\n");
    await expect(
      readPixabayKeyFile({ TRAVELOS_PIXABAY_KEY_FILE: join(temporaryDirectory, "missing") }),
    ).rejects.toThrow();
    await expect(readPixabayKeyFile({ TRAVELOS_PIXABAY_KEY_FILE: "relativo" })).rejects.toThrow();
    expect(DEFAULT_PIXABAY_KEY_FILE).toBe("/etc/travelos/credentials/pixabay-api-key");
  });

  it("rejects a relative credential directory", async () => {
    await expect(
      readSystemdCredentialText("systemd-credential:staff-auth-realm", {
        credentialDirectory: "relative-credentials",
      }),
    ).rejects.toThrow(/absolute CREDENTIALS_DIRECTORY/);
  });
});
