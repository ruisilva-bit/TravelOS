import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

describe("form answer validation copy in the browser package", () => {
  it("stays byte-identical to the backend-core source so the widget cannot drift", async () => {
    const source = await readFile(
      path.join(repositoryRoot, "packages/backend-core/src/modules/forms/domain/form-answers.ts"),
    );
    const copy = await readFile(
      path.join(repositoryRoot, "packages/form-widget/src/form-answers.ts"),
    );
    expect(copy.equals(source)).toBe(true);
  });
});
