// Uploaded documents (traveller identity documents, trip vouchers): what a file may be, checked by its content
// and not by what the sender claims. The type is sniffed from the magic bytes; a file whose bytes do not match
// the declared type is refused.

export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

export type DocumentMime = "application/pdf" | "image/jpeg" | "image/png" | "image/heic";

/** Types a customer may upload as an identity document. */
export const TRAVELLER_DOCUMENT_MIMES: readonly DocumentMime[] = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/heic",
];

/** Types staff may upload as trip documentation (the website serves them as attachments). */
export const TRIP_DOCUMENT_MIMES: readonly DocumentMime[] = [
  "application/pdf",
  "image/jpeg",
  "image/png",
];

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0): boolean =>
  bytes.length >= offset + signature.length &&
  signature.every((value, index) => bytes[offset + index] === value);

/** The same set as the website's upload check (supabase/functions/_shared/upload.ts): a file the website accepted must be accepted here. */
export const HEIC_BRANDS: readonly string[] = [
  "heic",
  "heix",
  "hevc",
  "hevx",
  "heim",
  "heis",
  "mif1",
  "msf1",
];

/** The type the bytes say they are, or null when they are none of the allowed types. */
export const sniffDocumentMime = (bytes: Uint8Array): DocumentMime | null => {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4) && bytes.length >= 12) {
    const brand = String.fromCharCode(bytes[8] ?? 0, bytes[9] ?? 0, bytes[10] ?? 0, bytes[11] ?? 0);
    if (HEIC_BRANDS.includes(brand)) return "image/heic";
  }
  return null;
};

export type DocumentRejection = "EMPTY" | "TOO_LARGE" | "UNSUPPORTED_TYPE" | "TYPE_MISMATCH";

/**
 * The sniffed type when the file is acceptable. A declared type that differs from the sniffed one is refused;
 * a null declared type accepts whatever the bytes say (when it is in the allowed list).
 */
export const checkDocumentBytes = (
  bytes: Uint8Array,
  declaredMime: string | null,
  allowed: readonly DocumentMime[],
):
  | { readonly ok: true; readonly mime: DocumentMime }
  | { readonly ok: false; readonly reason: DocumentRejection } => {
  if (bytes.length === 0) return { ok: false, reason: "EMPTY" };
  if (bytes.length > DOCUMENT_MAX_BYTES) return { ok: false, reason: "TOO_LARGE" };
  const sniffed = sniffDocumentMime(bytes);
  if (sniffed === null || !allowed.includes(sniffed))
    return { ok: false, reason: "UNSUPPORTED_TYPE" };
  if (declaredMime !== null && declaredMime !== sniffed)
    return { ok: false, reason: "TYPE_MISMATCH" };
  return { ok: true, mime: sniffed };
};

/**
 * A file name that is safe to store and to put in a header: no path, no control characters, at most 255
 * characters. Null when nothing usable is left.
 */
export const sanitizeDocumentFilename = (value: string): string | null => {
  // Only the last path segment is a file name: a path (../x, C:\\x) never survives.
  const lastSegment = value.normalize("NFC").split(/[/\\]/u).pop() ?? "";
  let name = "";
  for (const character of lastSegment) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || codePoint === 0x7f) continue;
    name += character;
  }
  name = name.trim();
  while (name.startsWith(".")) name = name.slice(1);
  name = name.slice(0, 255).trim();
  return name.length === 0 ? null : name;
};

/** An encrypted file on disk: where it is and what is needed to read it back. */
export interface StoredDocumentFile {
  /** Relative to the documents directory: `<uuid>.enc`. */
  readonly storagePath: string;
  readonly encryptionIv: Uint8Array;
  readonly authTag: Uint8Array;
  /** SHA-256 (hex) of the plaintext. */
  readonly sha256: string;
  readonly sizeBytes: number;
}

/** The decrypted bytes did not match what was stored (a changed or damaged file). */
export class DocumentIntegrityError extends Error {
  readonly code = "DOCUMENT_INTEGRITY" as const;

  constructor() {
    super("The stored document failed its integrity check");
    this.name = "DocumentIntegrityError";
  }
}

/** The document store has no key (or the file cannot be read at all). */
export class DocumentStoreUnavailableError extends Error {
  readonly code = "DOCUMENTS_UNAVAILABLE" as const;

  constructor() {
    super("The document store is not available");
    this.name = "DocumentStoreUnavailableError";
  }
}

export interface DocumentFileStore {
  /** Encrypts and writes the bytes under `<id>.enc` (id is a UUID). Never overwrites: an existing file fails the call. */
  put(id: string, plaintext: Uint8Array): Promise<StoredDocumentFile>;
  /** Decrypts and verifies. Throws DocumentIntegrityError when anything does not match. */
  read(file: StoredDocumentFile): Promise<Uint8Array>;
  /** Removes the file; a file that is already gone is not an error. */
  remove(storagePath: string): Promise<void>;
}
