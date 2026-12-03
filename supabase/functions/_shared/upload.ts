// POST /upload?token=...&traveller=N&filename=...  (raw file bytes as the body, Turnstile in x-turnstile-token).
// Order: method, Content-Length, query, Turnstile, token, document, caps, then the body is read.
// The file type comes from the leading bytes only; the file name and any declared type are ignored for that.
import type { ExchangeDeps } from "./deps.ts";
import { isOpenQuote } from "./document-state.ts";
import {
  clientIp,
  jsonResponse,
  MAX_UPLOAD_BYTES,
  notFoundResponse,
  readCappedBody,
  refusedResponse,
  tooManyResponse,
  corsContext,
} from "./http.ts";
import { hashToken, isWellFormedToken } from "./token.ts";

export const MAX_TOKEN_BYTES = 30 * 1024 * 1024;
export const MAX_TRAVELLER_INDEX = 19;
/** At most this many uploaded files per link. */
export const MAX_UPLOADS_PER_TOKEN = 20;

export type UploadMime = "application/pdf" | "image/jpeg" | "image/png" | "image/heic";

/** Copy of HEIC_BRANDS in packages/backend-core/.../document-file.ts: tests/supabase/functions/upload-type.test.ts keeps them equal. */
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

const startsWith = (bytes: Uint8Array, signature: readonly number[]): boolean =>
  bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value);

const ascii = (bytes: Uint8Array, start: number, end: number): string =>
  String.fromCharCode(...bytes.slice(start, end));

/** Recognises the four allowed types by their magic bytes. Anything else, including text, returns null. */
export const detectUploadMime = (bytes: Uint8Array): UploadMime | null => {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf"; // %PDF-
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (
    bytes.length >= 12 &&
    ascii(bytes, 4, 8) === "ftyp" &&
    HEIC_BRANDS.includes(ascii(bytes, 8, 12))
  ) {
    return "image/heic";
  }
  return null;
};

/** A display name only: no directories, no NUL or control characters, 1 to 255 characters. */
export const cleanFilename = (raw: string | null): string | null => {
  if (raw === null) return null;
  const base = (raw.split(String.fromCharCode(0)).join("").split(/[\\/]/u).pop() ?? "").trim();
  const hasControl = [...base].some(
    (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
  );
  if (base.length === 0 || base.length > 255 || hasControl) return null;
  return base;
};

export const handleUpload = async (req: Request, deps: ExchangeDeps): Promise<Response> => {
  const ctx = corsContext(req, deps, "public");
  if (req.method !== "POST") return jsonResponse(ctx, 405, { error: "method_not_allowed" });

  const declared = req.headers.get("content-length");
  if (declared === null || !/^\d+$/u.test(declared.trim())) {
    return jsonResponse(ctx, 411, { error: "length_required" });
  }
  if (Number(declared) > MAX_UPLOAD_BYTES) {
    return jsonResponse(ctx, 413, { error: "file_too_large", maxBytes: MAX_UPLOAD_BYTES });
  }

  const url = new URL(req.url);
  const token = url.searchParams.get("token") ?? "";
  const travellerRaw = url.searchParams.get("traveller") ?? "";
  const filename = cleanFilename(url.searchParams.get("filename"));
  const travellerIndex = /^\d{1,2}$/u.test(travellerRaw) ? Number(travellerRaw) : -1;

  if (!(await deps.turnstile(req.headers.get("x-turnstile-token") ?? "", clientIp(req)))) {
    return jsonResponse(ctx, 400, { error: "captcha_failed" });
  }
  if (!isWellFormedToken(token)) return notFoundResponse(ctx);
  if (travellerIndex < 0 || travellerIndex > MAX_TRAVELLER_INDEX || filename === null) {
    return jsonResponse(ctx, 400, { error: "invalid_request" });
  }

  const now = deps.now();
  const tokenHash = await hashToken(deps.crypto, token);
  const doc = await deps.db.getDocument(tokenHash);
  if (doc === null || !isOpenQuote(doc, now) || doc.acceptedAt === null) {
    return refusedResponse(ctx);
  }
  if ((await deps.db.countUploads(tokenHash)) >= MAX_UPLOADS_PER_TOKEN) return tooManyResponse(ctx);

  // Only now is the body read, and never more than the cap.
  const body = await readCappedBody(req, MAX_UPLOAD_BYTES, { requireLength: true });
  if (!body.ok) {
    return body.reason === "length_required"
      ? jsonResponse(ctx, 411, { error: "length_required" })
      : jsonResponse(ctx, 413, { error: "file_too_large", maxBytes: MAX_UPLOAD_BYTES });
  }
  if (body.bytes.byteLength === 0) return jsonResponse(ctx, 400, { error: "empty_file" });

  const mime = detectUploadMime(body.bytes);
  if (mime === null) return jsonResponse(ctx, 415, { error: "unsupported_file_type" });

  const used = await deps.db.getUploadedBytes(tokenHash);
  if (used + body.bytes.byteLength > MAX_TOKEN_BYTES) {
    return jsonResponse(ctx, 413, { error: "token_upload_limit", maxTotalBytes: MAX_TOKEN_BYTES });
  }

  const stored = await deps.db.insertUpload(
    {
      id: deps.crypto.randomUuid(),
      tokenHash,
      travellerIndex,
      filename,
      mime,
      bytes: body.bytes,
      createdAt: now,
    },
    MAX_TOKEN_BYTES,
  );
  if (!stored) return refusedResponse(ctx);
  return jsonResponse(ctx, 201, { ok: true });
};
