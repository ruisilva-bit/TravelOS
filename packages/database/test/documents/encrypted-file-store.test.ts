import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DocumentIntegrityError } from "@travelos/backend-core";

import {
  createEncryptedFileStore,
  openEncryptedFileStore,
  parseDocumentKey,
} from "../../src/documents/encrypted-file-store.js";

let directory = "";
const key = randomBytes(32);

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "travelos-store-test-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("encrypted file store", () => {
  it("writes ciphertext (mode 0600), returns IV, tag and SHA-256, and reads the plaintext back", async () => {
    const store = createEncryptedFileStore({ directory, key });
    const id = randomUUID();
    const plaintext = new Uint8Array(Buffer.from("%PDF-1.4 conteudo secreto 12345"));
    const file = await store.put(id, plaintext);

    expect(file.storagePath).toBe(`${id}.enc`);
    expect(file.encryptionIv).toHaveLength(12);
    expect(file.authTag).toHaveLength(16);
    expect(file.sha256).toBe(createHash("sha256").update(plaintext).digest("hex"));
    const raw = await readFile(path.join(directory, file.storagePath));
    expect(raw.equals(Buffer.from(plaintext))).toBe(false);
    expect(raw.includes(Buffer.from("secreto"))).toBe(false);
    expect((await stat(path.join(directory, file.storagePath))).mode & 0o777).toBe(0o600);
    expect(Buffer.from(await store.read(file)).equals(Buffer.from(plaintext))).toBe(true);
  });

  it("never overwrites an existing file", async () => {
    const store = createEncryptedFileStore({ directory, key });
    const id = randomUUID();
    const first = await store.put(id, new Uint8Array(Buffer.from("original")));
    await expect(store.put(id, new Uint8Array(Buffer.from("outro")))).rejects.toThrow();
    expect(Buffer.from(await store.read(first)).toString()).toBe("original");
    expect((await readdir(directory)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("uses a new random IV for every file", async () => {
    const store = createEncryptedFileStore({ directory, key });
    const a = await store.put(randomUUID(), new Uint8Array([1, 2, 3]));
    const b = await store.put(randomUUID(), new Uint8Array([1, 2, 3]));
    expect(Buffer.from(a.encryptionIv).equals(Buffer.from(b.encryptionIv))).toBe(false);
  });

  it("fails the integrity check when the file, the tag, the checksum or the key changed", async () => {
    const store = createEncryptedFileStore({ directory, key });
    const file = await store.put(randomUUID(), new Uint8Array(Buffer.from("conteudo")));
    const target = path.join(directory, file.storagePath);
    const original = await readFile(target);

    const flipped = Buffer.from(original);
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    await writeFile(target, flipped);
    await expect(store.read(file)).rejects.toBeInstanceOf(DocumentIntegrityError);
    await writeFile(target, original);

    await expect(store.read({ ...file, sha256: "0".repeat(64) })).rejects.toBeInstanceOf(
      DocumentIntegrityError,
    );
    const badTag = Buffer.from(file.authTag);
    badTag[0] = (badTag[0] ?? 0) ^ 1;
    await expect(store.read({ ...file, authTag: badTag })).rejects.toBeInstanceOf(
      DocumentIntegrityError,
    );
    const other = createEncryptedFileStore({ directory, key: randomBytes(32) });
    await expect(other.read(file)).rejects.toBeInstanceOf(DocumentIntegrityError);
  });

  it("does not decrypt a file copied over another document (the path is bound into the cipher)", async () => {
    const store = createEncryptedFileStore({ directory, key });
    const first = await store.put(randomUUID(), new Uint8Array(Buffer.from("primeiro")));
    const second = await store.put(randomUUID(), new Uint8Array(Buffer.from("segundo")));
    await writeFile(
      path.join(directory, second.storagePath),
      await readFile(path.join(directory, first.storagePath)),
    );
    await expect(
      store.read({
        ...second,
        encryptionIv: first.encryptionIv,
        authTag: first.authTag,
        sha256: first.sha256,
      }),
    ).rejects.toBeInstanceOf(DocumentIntegrityError);
  });

  it("removes a file and tolerates one that is already gone; refuses odd paths and ids", async () => {
    const store = createEncryptedFileStore({ directory, key });
    const file = await store.put(randomUUID(), new Uint8Array([9]));
    await store.remove(file.storagePath);
    await store.remove(file.storagePath);
    await expect(store.remove("../../etc/passwd")).rejects.toThrow();
    await expect(store.put("not-a-uuid", new Uint8Array([1]))).rejects.toThrow();
    expect(() => createEncryptedFileStore({ directory, key: randomBytes(16) })).toThrow();
  });
});

describe("document key", () => {
  it("accepts 32 raw bytes or base64 of 32 bytes and nothing else", () => {
    const raw = randomBytes(32);
    expect(Buffer.from(parseDocumentKey(raw)).equals(raw)).toBe(true);
    expect(
      Buffer.from(parseDocumentKey(Buffer.from(`${raw.toString("base64")}\n`))).equals(raw),
    ).toBe(true);
    expect(Buffer.from(parseDocumentKey(Buffer.from(raw.toString("base64url")))).equals(raw)).toBe(
      true,
    );
    expect(() => parseDocumentKey(randomBytes(16))).toThrow();
    expect(() => parseDocumentKey(Buffer.from("curta"))).toThrow();
  });

  it("opens no store when the key cannot be read or is the wrong size", async () => {
    expect(
      await openEncryptedFileStore({
        readKey: async () => {
          throw new Error("missing");
        },
        directory,
      }),
    ).toBeNull();
    expect(
      await openEncryptedFileStore({ readKey: async () => randomBytes(7), directory }),
    ).toBeNull();
    expect(
      await openEncryptedFileStore({ readKey: async () => randomBytes(32), directory }),
    ).not.toBeNull();
  });
});
