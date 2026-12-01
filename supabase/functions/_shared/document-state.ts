import type { DocumentRecord } from "./db.ts";

// Rules for a link, evaluated at the moment of the request (never trusted from the client).
// A document is "live" when it is not revoked, is the latest version and has not expired yet.

export const isLive = (doc: DocumentRecord, now: Date): boolean =>
  doc.revokedAt === null && doc.latest && now.getTime() < doc.expiresAt.getTime();

/** Client actions and uploads are allowed only on a live QUOTE. */
export const isOpenQuote = (doc: DocumentRecord, now: Date): boolean =>
  doc.kind === "QUOTE" && isLive(doc, now);
