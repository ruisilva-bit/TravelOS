import { randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  loadDevelopmentInstanceManifest,
  readDocumentKeyFile,
  readSystemdCredentialText,
} from "@travelos/config";
import {
  createPostgresGatewayLocal,
  createPostgresPersistence,
  createPostgresPipelineJobPort,
  createPostgresQuoteExpiryPort,
  createSupabaseSyncRepository,
  createWorkerRepository,
  openEncryptedFileStore,
} from "@travelos/database";
import { runGatewaySync } from "@travelos/backend-core";
import { createStructuredLogger, serializeWorkerMetrics } from "@travelos/observability";

import { createGatewaySyncTask } from "./gateway-sync-task.js";
import { createQuoteExpiryTask } from "./quote-expiry-task.js";
import { createTripDatesTask } from "./trip-dates-task.js";
import { bootstrapWorkerProcess } from "./worker-process.js";
import { runWorkerCycle } from "./worker-cycle.js";

const readRequiredArgument = (name: string): string => {
  const prefix = `${name}=`;
  const inlineValue = process.argv.find((argument) => argument.startsWith(prefix));
  if (inlineValue !== undefined) {
    return inlineValue.slice(prefix.length);
  }

  const argumentIndex = process.argv.indexOf(name);
  const followingValue = process.argv[argumentIndex + 1];
  if (argumentIndex !== -1 && followingValue !== undefined) {
    return followingValue;
  }

  throw new Error(`Required argument is missing: ${name}`);
};

const main = async (): Promise<void> => {
  const log = createStructuredLogger("worker");
  const directory = process.env["RUNTIME_DIRECTORY"];
  if (process.argv.includes("--health")) {
    if (directory === undefined || !path.isAbsolute(directory) || directory.includes(":"))
      throw new Error("Worker runtime directory is required");
    const input: unknown = JSON.parse(await readFile(path.join(directory, "health.json"), "utf8"));
    if (typeof input !== "object" || input === null) throw new Error("Invalid worker health");
    const record = input as Record<string, unknown>;
    const fresh =
      typeof record["checkedAt"] === "number" &&
      Date.now() - record["checkedAt"] >= 0 &&
      Date.now() - record["checkedAt"] < 30_000;
    const live = fresh && record["live"] === true;
    const ready = live && record["ready"] === true;
    console.log(JSON.stringify({ live, ready }));
    process.exitCode = ready ? 0 : 1;
    return;
  }
  const manifestPath = readRequiredArgument("--manifest");
  const manifest = await loadDevelopmentInstanceManifest(manifestPath);

  if (process.argv.includes("--smoke")) {
    const worker = bootstrapWorkerProcess();
    console.log(
      JSON.stringify({ event: "process_bootstrap", service: "worker", state: worker.state() }),
    );
    await worker.shutdown();
    console.log(
      JSON.stringify({
        event: "process_shutdown",
        service: "worker",
        state: worker.state(),
      }),
    );
    return;
  }

  if (directory === undefined || !path.isAbsolute(directory) || directory.includes(":"))
    throw new Error("Worker runtime directory is required");
  const persistence = createPostgresPersistence<Record<string, never>>({
    host: manifest.database.host,
    port: manifest.database.port,
    database: manifest.database.name,
    user: manifest.database.runtimeRoles.worker.roleName,
    password: await readSystemdCredentialText(
      manifest.database.runtimeRoles.worker.credentialReference,
    ),
    tls: { mode: manifest.database.tlsPolicy },
    applicationName: "travelos-worker",
    maxConnections: 2,
    connectionTimeoutMs: 5000,
    statementTimeoutMs: 5000,
    idleInTransactionTimeoutMs: 5000,
  });
  const worker = bootstrapWorkerProcess({
    repository: createWorkerRepository(persistence),
    owner: randomUUID(),
    log,
  });
  const quoteExpiry = createQuoteExpiryTask({
    port: createPostgresQuoteExpiryPort(persistence),
    clock: Date.now,
    log,
  });
  const tripDates = createTripDatesTask({
    port: createPostgresPipelineJobPort(persistence),
    clock: Date.now,
    log,
  });
  // The gateway runs only when the manifest enables it. A failed credential read disables the task for this
  // process and logs the kind, so a broken secret never stops the other tasks.
  const gatewayReference = manifest.gateway?.syncCredentialReference;
  const gatewayEnabled = manifest.gateway?.enabled === true;
  let supabaseSync: ReturnType<typeof createSupabaseSyncRepository> | null = null;
  if (gatewayEnabled && gatewayReference !== undefined) {
    try {
      supabaseSync = createSupabaseSyncRepository(
        await readSystemdCredentialText(gatewayReference),
      );
    } catch {
      log({ action: "gateway_sync", outcome: "FAILED", errorCode: "CREDENTIAL_UNAVAILABLE" });
    }
  }
  // Customer uploads and trip documents need the document key (systemd credential `document-key`). Without it
  // the store is null: uploads stay on the website and the status says DOCUMENT_KEY_MISSING.
  const documentStore =
    supabaseSync === null
      ? null
      : await openEncryptedFileStore({
          readKey: () => readDocumentKeyFile(),
          directory: process.env["TRAVELOS_DOCUMENTS_DIR"],
        });
  if (supabaseSync !== null && documentStore === null) {
    log({ action: "gateway_sync", outcome: "DOCUMENTS_PAUSED", errorCode: "DOCUMENT_KEY_MISSING" });
  }
  // The quote pictures live in their own sub-folder of the same directory, under the same key.
  const quoteImageStore =
    supabaseSync === null
      ? null
      : await openEncryptedFileStore({
          readKey: () => readDocumentKeyFile(),
          directory: process.env["TRAVELOS_DOCUMENTS_DIR"],
          subdirectory: "quote-images",
        });
  const gatewaySync = createGatewaySyncTask({
    enabled: supabaseSync !== null,
    run: (now, runOptions) => {
      if (supabaseSync === null) throw new Error("Gateway sync is not configured");
      return runGatewaySync(
        {
          remote: supabaseSync,
          local: createPostgresGatewayLocal(persistence, { documentStore, quoteImageStore }),
        },
        now,
        runOptions,
      );
    },
    clock: Date.now,
    log,
  });
  let stopped = false;
  let wake: (() => void) | null = null;
  const stop = (): void => {
    stopped = true;
    wake?.();
    void worker.shutdown();
  };
  const publishHealth = async (): Promise<void> => {
    const health = worker.diagnostics();
    const temporary = path.join(directory, "health.next.json");
    await writeFile(
      temporary,
      JSON.stringify({
        checkedAt: Date.now(),
        live: health.live,
        ready: health.ready,
        stats: health.stats,
      }),
      { mode: 0o600 },
    );
    await rename(temporary, path.join(directory, "health.json"));
  };
  const publishMetrics = async (): Promise<void> => {
    const health = worker.diagnostics();
    const temporary = path.join(directory, `.metrics-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, serializeWorkerMetrics(health.ready ? health.stats : null), {
        mode: 0o600,
        flag: "wx",
      });
      await rename(temporary, path.join(directory, "metrics.prom"));
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    log({ action: "process_bootstrap", outcome: "NOT_READY" });
    while (!stopped) {
      await runWorkerCycle({
        quoteExpiry,
        gatewaySync,
        tripDates,
        worker,
        publishHealth,
        publishMetrics,
      });
      if (!stopped)
        await new Promise<void>((resolve) => {
          const handle = setTimeout(resolve, 1000);
          wake = () => {
            clearTimeout(handle);
            resolve();
          };
        });
      wake = null;
    }
  } finally {
    await worker.shutdown();
    await publishHealth();
    await publishMetrics();
    await supabaseSync?.close().catch(() => undefined);
    await persistence.destroy();
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    log({ action: "process_shutdown", outcome: "STOPPED" });
  }
};

void main().catch(() => {
  console.error(
    JSON.stringify({
      event: "process_bootstrap_failed",
      service: "worker",
    }),
  );
  process.exitCode = 1;
});
