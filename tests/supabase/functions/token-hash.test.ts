import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import { webCrypto } from "../../../supabase/functions/_shared/crypto.ts";
import { hashToken } from "../../../supabase/functions/_shared/token.ts";

// The CT200 stores SHA-256 of the 32 raw token bytes (ADR-017). The Edge Functions must compute the same
// value from the token text in the link, or no stored link would ever be found.
describe("hashToken", () => {
  it("is the SHA-256 of the raw token bytes, as the CT200 stores it", async () => {
    for (let round = 0; round < 20; round += 1) {
      const raw = randomBytes(32);
      const token = raw.toString("base64url");
      const expected = createHash("sha256").update(raw).digest();
      expect(Buffer.from(await hashToken(webCrypto, token))).toEqual(expected);
    }
  });

  it("does not match the stored hash for a non-canonical spelling of a token", async () => {
    const raw = randomBytes(32);
    const token = raw.toString("base64url");
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    // Change only the two padding bits carried by the last character.
    const last = alphabet.indexOf(token.slice(-1));
    const variant = token.slice(0, -1) + alphabet[last ^ 1];
    const stored = createHash("sha256").update(raw).digest();
    expect(Buffer.from(await hashToken(webCrypto, variant))).not.toEqual(stored);
  });
});
