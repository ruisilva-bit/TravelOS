// The Pixabay API key is a plain file on the server (see readPixabayKeyFile). It is read when first needed and kept
// in memory; it is never logged, never returned and never sent to the browser. No file (or an unreadable or odd
// one) means "not configured": the Pixabay tab says so and the Wikimedia tab keeps working.

import type { PixabayKeySource } from "@travelos/backend-core";
import { readPixabayKeyFile } from "@travelos/config";

/** Pixabay keys are letters, digits and dashes; anything else is not a key. */
const KEY_PATTERN = /^[0-9A-Za-z-]{10,100}$/u;

export const createPixabayKeySource = (
  read: () => Promise<string> = () => readPixabayKeyFile(),
): PixabayKeySource => {
  let key: string | null = null;
  return {
    async read() {
      if (key !== null) return key;
      try {
        const text = (await read()).trim();
        if (KEY_PATTERN.test(text)) key = text;
      } catch {
        // Missing or unreadable: not configured (checked again on the next call, so adding the file works).
      }
      return key;
    },
  };
};
