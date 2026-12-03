import { describe, expect, it } from "vitest";

import { HEIC_BRANDS as BACKEND_HEIC_BRANDS } from "../../../packages/backend-core/src/modules/documents/domain/document-file.js";
import { detectUploadMime, HEIC_BRANDS } from "../../../supabase/functions/_shared/upload.ts";

const bytes = (...values: number[]): Uint8Array => new Uint8Array(values);
const ascii = (text: string): number[] => Array.from(text, (character) => character.charCodeAt(0));

describe("upload type detection", () => {
  it("recognises PDF, JPEG, PNG and HEIC by their leading bytes", () => {
    expect(detectUploadMime(new TextEncoder().encode("%PDF-1.7\n"))).toBe("application/pdf");
    expect(detectUploadMime(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0))).toBe("image/jpeg");
    expect(detectUploadMime(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0))).toBe(
      "image/png",
    );
    expect(detectUploadMime(bytes(0, 0, 0, 0x18, ...ascii("ftypheic")))).toBe("image/heic");
  });

  it("ignores the file name and declared type: text, executables and short files are refused", () => {
    expect(detectUploadMime(new TextEncoder().encode("hello, I am a PDF"))).toBeNull();
    expect(detectUploadMime(bytes(0x4d, 0x5a, 0x90, 0x00))).toBeNull();
    expect(detectUploadMime(bytes(0xff, 0xd8))).toBeNull();
    expect(detectUploadMime(bytes(0, 0, 0, 0x18, ...ascii("ftypmp42")))).toBeNull();
    expect(detectUploadMime(new Uint8Array(0))).toBeNull();
  });
});

describe("HEIC brands", () => {
  it("are the same set on the website and on the CT200", () => {
    expect([...HEIC_BRANDS].sort()).toEqual([...BACKEND_HEIC_BRANDS].sort());
    for (const brand of HEIC_BRANDS) {
      expect(detectUploadMime(bytes(0, 0, 0, 0x18, ...ascii(`ftyp${brand}`)))).toBe("image/heic");
    }
  });
});
