import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), "travelos-backup-test-"));
const bin = path.join(scratch, "bin");

const fake = (name: string, body: string): void => {
  const file = path.join(bin, name);
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
};

const run = (script: string, args: string[], env: Record<string, string>) =>
  spawnSync("bash", [path.join(root, "scripts", script), ...args], {
    encoding: "utf8",
    env: { PATH: `${bin}:${process.env["PATH"] ?? ""}`, HOME: scratch, ...env },
  });

beforeAll(() => {
  mkdirSync(bin);
  // pg_dump: writes the file given with --file. rsync: records its arguments. psql/createdb/pg_restore: no-ops.
  fake(
    "pg_dump",
    'while [[ $# -gt 0 ]]; do [[ "$1" == "--file" ]] && echo dump > "$2"; shift; done',
  );
  fake("rsync", `echo "$@" >> "${scratch}/rsync.log"`);
  fake("psql", 'if [[ "$*" == *pg_database* ]]; then exit 0; fi; echo 0');
  fake("createdb", "exit 0");
  fake("pg_restore", "exit 0");
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("backup.sh and restore.sh", () => {
  it("archives the documents folder next to the dump, copies both off the box, and never takes the key", () => {
    const backups = path.join(scratch, "backups");
    const documents = path.join(scratch, "state", "documents");
    mkdirSync(documents, { recursive: true });
    writeFileSync(path.join(documents, "a.enc"), "ciphertext");
    const result = run("backup.sh", [], {
      TRAVELOS_BACKUP_DIR: backups,
      TRAVELOS_DOCUMENTS_DIR: documents,
      TRAVELOS_BACKUP_COPY_TO: "nas:/volume/travelos/",
    });
    expect(result.status, result.stderr).toBe(0);
    const names = readdirSync(backups);
    const dump = names.find((name) => name.endsWith(".dump"));
    const archive = names.find((name) => name.startsWith("travelos-documents-"));
    expect(dump).toBeDefined();
    expect(archive).toBeDefined();
    // Same timestamp for both.
    expect(archive?.replace("travelos-documents-", "").replace(".tar", "")).toBe(
      dump?.replace("travelos-", "").replace(".dump", ""),
    );
    expect(names.some((name) => name.endsWith(".partial"))).toBe(false);
    const listing = spawnSync("tar", ["-tf", path.join(backups, archive ?? "")], {
      encoding: "utf8",
    });
    expect(listing.stdout).toContain("documents/a.enc");
    expect(listing.stdout).not.toContain("document-key");
    const copied = readFileSync(path.join(scratch, "rsync.log"), "utf8");
    expect(copied).toContain(String(dump));
    expect(copied).toContain(String(archive));
  });

  it("backs up the database alone when there is no documents folder yet", () => {
    const backups = path.join(scratch, "backups-empty");
    const result = run("backup.sh", [], {
      TRAVELOS_BACKUP_DIR: backups,
      TRAVELOS_DOCUMENTS_DIR: path.join(scratch, "missing"),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readdirSync(backups).filter((name) => name.startsWith("travelos-documents-"))).toEqual(
      [],
    );
  });

  it("restore.sh unpacks the matching archive only when asked, and says how otherwise", () => {
    const backups = path.join(scratch, "backups");
    const dump = path.join(
      backups,
      readdirSync(backups).find((name) => name.endsWith(".dump")) ?? "missing.dump",
    );
    const hint = run("restore.sh", [dump, "travelos_restore_test"], {});
    expect(hint.status, hint.stderr).toBe(0);
    expect(hint.stdout).toContain("Documents archive found");
    expect(hint.stdout).toContain("document key");

    const target = path.join(scratch, "restored");
    const restored = run("restore.sh", [dump, "travelos_restore_test"], {
      TRAVELOS_RESTORE_DOCUMENTS_TO: target,
    });
    expect(restored.status, restored.stderr).toBe(0);
    expect(existsSync(path.join(target, "a.enc"))).toBe(true);
  });
});
