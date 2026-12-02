import { vi } from "vitest";

import type { ApiResult, PageDataReply, PublicApi } from "../src/api.js";
import type { TokenSource } from "../src/turnstile.js";
import { sampleProposal } from "../../../packages/proposal-renderer/test/proposal-fixture.js";

export const TOKEN = "A".repeat(43);

export const ok = <T>(value: T): ApiResult<T> => ({ ok: true, value });
export const fail = (kind: string, status = 400): ApiResult<never> =>
  ({ ok: false, kind, status }) as ApiResult<never>;

export const fakeApi = (overrides: Partial<PublicApi> = {}): PublicApi => ({
  formDefinition: vi.fn(async () => fail("not_found", 404)),
  submitForm: vi.fn(async () => ok(null)),
  pageData: vi.fn(async () => fail("not_found", 404)),
  action: vi.fn(async () => ok(null)),
  upload: vi.fn(async () => ok(null)),
  downloadUrl: (token, id) => `https://functions.example.test/download?token=${token}&file=${id}`,
  ...overrides,
});

export const tokens = (): TokenSource => ({ getToken: vi.fn(async () => "turnstile-token") });

export const quoteReply = (over: Partial<PageDataReply["state"]> = {}): PageDataReply => ({
  kind: "QUOTE",
  payload: sampleProposal(),
  state: { latest: true, expired: false, accepted: false, expiresAt: null, ...over },
});

export const file = (name: string, size = 10, type = ""): File =>
  new File([new Uint8Array(size)], name, { type });

export const chooseFiles = (input: HTMLInputElement, files: File[]): void => {
  Object.defineProperty(input, "files", { value: files, configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
};

export const flush = async (): Promise<void> => {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};
