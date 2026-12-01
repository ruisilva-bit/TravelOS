import type { CryptoPort } from "./crypto.ts";

// A link token is 32 random bytes in base64url (43 characters). The CT200 generates it when a document
// is shared and stores only its hash in Supabase. Only the hash is ever stored here.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export const isWellFormedToken = (token: string): boolean => TOKEN_PATTERN.test(token);

/** SHA-256 of the token text (UTF-8). The CT200 must compute exactly this when it publishes a link. */
export const hashToken = (crypto: CryptoPort, token: string): Promise<Uint8Array> =>
  crypto.sha256(new TextEncoder().encode(token));
