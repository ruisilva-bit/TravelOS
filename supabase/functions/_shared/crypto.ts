// Crypto port used by the handlers. The web implementation uses only standard Web APIs, so the same code
// runs in Node (Vitest) and in the Supabase Edge Function runtime (Deno).
export interface CryptoPort {
  sha256(data: Uint8Array): Promise<Uint8Array>;
  hmacSha256Hex(key: string, message: string): Promise<string>;
  randomUuid(): string;
}

const encoder = new TextEncoder();

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export const webCrypto: CryptoPort = {
  async sha256(data) {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>));
  },
  async hmacSha256Hex(key, message) {
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      encoder.encode(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(message));
    return toHex(new Uint8Array(signature));
  },
  randomUuid: () => crypto.randomUUID(),
};
