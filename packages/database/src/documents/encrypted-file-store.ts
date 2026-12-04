// Encrypted document files on disk (spec section 7). AES-256-GCM with a random 12-byte IV per file; the auth
// tag and the IV are returned for the database, the file holds only the ciphertext. The storage path is bound
// into the cipher as additional data, so a file copied over another one fails to decrypt. The plaintext SHA-256
// is stored and checked again on every read. Files are written 0600 in a 0700 directory, outside the web root.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { chmod, link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  DocumentIntegrityError,
  DocumentStoreUnavailableError,
  type DocumentFileStore,
  type StoredDocumentFile,
} from "@travelos/backend-core";

export const DEFAULT_DOCUMENTS_DIRECTORY = "/var/lib/travelos/documents";

const KEY_BYTES = 32;
const IV_BYTES = 12;
const STORAGE_PATH_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$/u;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/**
 * The credential holds the key either as 32 raw bytes or as base64 (standard or URL-safe, padding optional) of
 * 32 bytes. Anything else is refused: a wrong-sized key must never be used silently.
 */
export const parseDocumentKey = (material: Uint8Array): Uint8Array => {
  if (material.length === KEY_BYTES) return new Uint8Array(material);
  const text = Buffer.from(material).toString("utf8").trim();
  if (/^[A-Za-z0-9+/_-]+={0,2}$/u.test(text)) {
    const decoded = Buffer.from(text.replace(/-/gu, "+").replace(/_/gu, "/"), "base64");
    if (decoded.length === KEY_BYTES) return new Uint8Array(decoded);
  }
  throw new DocumentStoreUnavailableError();
};

export const sha256Hex = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

export interface EncryptedFileStoreOptions {
  readonly directory: string;
  readonly key: Uint8Array;
}

export const createEncryptedFileStore = (options: EncryptedFileStoreOptions): DocumentFileStore => {
  if (options.key.length !== KEY_BYTES) throw new DocumentStoreUnavailableError();
  if (!path.isAbsolute(options.directory)) throw new DocumentStoreUnavailableError();
  const directory = path.resolve(options.directory);
  const key = Buffer.from(options.key);

  const pathOf = (storagePath: string): string => {
    if (!STORAGE_PATH_PATTERN.test(storagePath)) throw new DocumentStoreUnavailableError();
    return path.join(directory, storagePath);
  };

  return {
    async put(id, plaintext) {
      if (!ID_PATTERN.test(id)) throw new DocumentStoreUnavailableError();
      const storagePath = `${id}.enc`;
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(storagePath, "utf8"));
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const authTag = cipher.getAuthTag();

      await mkdir(directory, { recursive: true, mode: 0o700 });
      const target = pathOf(storagePath);
      const temporary = `${target}.${randomBytes(6).toString("hex")}.tmp`;
      try {
        await writeFile(temporary, ciphertext, { mode: 0o600, flag: "wx" });
        await chmod(temporary, 0o600);
        // A hard link never replaces: an existing target (EEXIST) is kept and this write fails, so a stored
        // file can not be overwritten with different bytes and a different IV.
        await link(temporary, target);
      } finally {
        await unlink(temporary).catch(() => undefined);
      }
      return {
        storagePath,
        encryptionIv: new Uint8Array(iv),
        authTag: new Uint8Array(authTag),
        sha256: sha256Hex(plaintext),
        sizeBytes: plaintext.length,
      };
    },

    async read(file: StoredDocumentFile) {
      let ciphertext: Buffer;
      try {
        ciphertext = await readFile(pathOf(file.storagePath));
      } catch (error) {
        if (error instanceof DocumentStoreUnavailableError) throw error;
        // A missing or unreadable file is a failed integrity check from the caller's point of view.
        throw new DocumentIntegrityError();
      }
      let plaintext: Buffer;
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(file.encryptionIv), {
          authTagLength: 16,
        });
        decipher.setAAD(Buffer.from(file.storagePath, "utf8"));
        decipher.setAuthTag(Buffer.from(file.authTag));
        plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      } catch {
        throw new DocumentIntegrityError();
      }
      const expected = Buffer.from(file.sha256, "hex");
      const actual = createHash("sha256").update(plaintext).digest();
      if (
        expected.length !== actual.length ||
        !timingSafeEqual(expected, actual) ||
        plaintext.length !== file.sizeBytes
      ) {
        throw new DocumentIntegrityError();
      }
      return new Uint8Array(plaintext);
    },

    async remove(storagePath) {
      await unlink(pathOf(storagePath)).catch((error: unknown) => {
        if ((error as { code?: unknown } | null)?.code !== "ENOENT") throw error;
      });
    },
  };
};

/**
 * Opens the store for a process: the key comes from the systemd credential `document-key` (read by the
 * caller), the directory from TRAVELOS_DOCUMENTS_DIR or /var/lib/travelos/documents. Null when the key cannot
 * be read or is not 32 bytes: callers then pause document work with a status error and never drop data.
 */
export const openEncryptedFileStore = async (options: {
  readonly readKey: () => Promise<Uint8Array>;
  readonly directory?: string | undefined;
  /** A fixed sub-folder of the directory (for example `quote-images`); a separate store, same key. */
  readonly subdirectory?: string | undefined;
}): Promise<DocumentFileStore | null> => {
  try {
    const key = parseDocumentKey(await options.readKey());
    const configured = options.directory;
    const base =
      configured !== undefined && configured.length > 0 ? configured : DEFAULT_DOCUMENTS_DIRECTORY;
    const directory =
      options.subdirectory === undefined ? base : path.join(base, options.subdirectory);
    return createEncryptedFileStore({ directory, key });
  } catch {
    return null;
  }
};
