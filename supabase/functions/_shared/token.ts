import type { CryptoPort } from "./crypto.ts";

// A link token is 32 random bytes in base64url (43 characters). The CT200 generates it when a document
// is shared and stores only its hash in Supabase. Only the hash is ever stored here.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export const isWellFormedToken = (token: string): boolean => TOKEN_PATTERN.test(token);

/** The 32 raw bytes of a canonical token, or null when the spelling is not the canonical one. */
const decodeCanonicalToken = (token: string): Uint8Array | null => {
  if (!TOKEN_PATTERN.test(token)) return null;
  const bytes = new Uint8Array(32);
  let accumulator = 0;
  let bits = 0;
  let written = 0;
  for (const character of token) {
    accumulator = (accumulator << 6) | ALPHABET.indexOf(character);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (written >= 32) return null;
      bytes[written] = (accumulator >> bits) & 255;
      written += 1;
      accumulator &= (1 << bits) - 1;
    }
  }
  // 43 characters carry 258 bits; the last two must be zero padding, or there are two spellings per token.
  return written === 32 && accumulator === 0 ? bytes : null;
};

/**
 * SHA-256 of the 32 raw token bytes, exactly what the CT200 stores for the share link (ADR-017). A token
 * whose spelling is not canonical hashes its text instead, which matches no stored link.
 */
export const hashToken = (crypto: CryptoPort, token: string): Promise<Uint8Array> =>
  crypto.sha256(decodeCanonicalToken(token) ?? new TextEncoder().encode(token));
