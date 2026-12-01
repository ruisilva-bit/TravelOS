import { describe, expect, it } from "vitest";

import {
  DOCUMENT_MAX_BYTES,
  TRAVELLER_DOCUMENT_MIMES,
  TRIP_DOCUMENT_MIMES,
  checkDocumentBytes,
  sanitizeDocumentFilename,
  sniffDocumentMime,
} from "../../src/index.js";

const bytes = (...values: number[]): Uint8Array => new Uint8Array(values);
const PDF = bytes(0x25, 0x50, 0x44, 0x46, 0x2d, 0x31);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0x00);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0);
const HEIC = bytes(0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63);

describe("document type by magic bytes", () => {
  it("recognizes PDF, JPEG, PNG and HEIC from their first bytes", () => {
    expect(sniffDocumentMime(PDF)).toBe("application/pdf");
    expect(sniffDocumentMime(JPEG)).toBe("image/jpeg");
    expect(sniffDocumentMime(PNG)).toBe("image/png");
    expect(sniffDocumentMime(HEIC)).toBe("image/heic");
    expect(sniffDocumentMime(new Uint8Array(Buffer.from("<html>")))).toBeNull();
    expect(sniffDocumentMime(bytes())).toBeNull();
  });

  it("refuses a declared type that differs from the bytes, HEIC for trip documents, and empty or huge files", () => {
    expect(checkDocumentBytes(PDF, "application/pdf", TRAVELLER_DOCUMENT_MIMES)).toEqual({
      ok: true,
      mime: "application/pdf",
    });
    expect(checkDocumentBytes(PDF, "image/png", TRAVELLER_DOCUMENT_MIMES)).toEqual({
      ok: false,
      reason: "TYPE_MISMATCH",
    });
    expect(checkDocumentBytes(HEIC, null, TRIP_DOCUMENT_MIMES)).toEqual({
      ok: false,
      reason: "UNSUPPORTED_TYPE",
    });
    expect(checkDocumentBytes(HEIC, "image/heic", TRAVELLER_DOCUMENT_MIMES).ok).toBe(true);
    expect(checkDocumentBytes(bytes(), null, TRIP_DOCUMENT_MIMES)).toEqual({
      ok: false,
      reason: "EMPTY",
    });
    expect(
      checkDocumentBytes(new Uint8Array(DOCUMENT_MAX_BYTES + 1), null, TRIP_DOCUMENT_MIMES),
    ).toEqual({ ok: false, reason: "TOO_LARGE" });
  });
});

describe("document file names", () => {
  it("keeps only the last path segment and drops control characters and leading dots", () => {
    expect(sanitizeDocumentFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeDocumentFilename("C:\\docs\\voucher final.pdf")).toBe("voucher final.pdf");
    expect(sanitizeDocumentFilename("  .hidden\u0000name.pdf ")).toBe("hiddenname.pdf");
    expect(sanitizeDocumentFilename("a".repeat(400))?.length).toBe(255);
    expect(sanitizeDocumentFilename("///")).toBeNull();
    expect(sanitizeDocumentFilename("...")).toBeNull();
  });
});
