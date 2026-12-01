import { GatewayRemoteRejectedError } from "@travelos/backend-core";
import { describe, expect, it } from "vitest";

import { classifyRemoteError } from "../../src/gateway/supabase-sync-repository.js";

const withCode = (code: string): Error => Object.assign(new Error("secret-host detail"), { code });

describe("classifyRemoteError", () => {
  it("treats statements the website database refused as rejected", () => {
    for (const code of ["23505", "23514", "22P02", "42P01", "42501", "57014"]) {
      expect(classifyRemoteError(withCode(code))).toBeInstanceOf(GatewayRemoteRejectedError);
    }
  });

  it("treats connection, shutdown and driver errors as unreachable, without the driver text", () => {
    for (const error of [
      withCode("08006"),
      withCode("57P01"),
      withCode("53300"),
      withCode("ECONNRESET"),
      withCode("ETIMEDOUT"),
      new Error("timeout exceeded when trying to connect"),
      "not an error",
    ]) {
      const classified = classifyRemoteError(error);
      expect(classified).not.toBeInstanceOf(GatewayRemoteRejectedError);
      expect(classified.message).toBe("REMOTE_UNAVAILABLE");
    }
  });
});
