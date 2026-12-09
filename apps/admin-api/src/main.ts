import "reflect-metadata";

import {
  createStaffAuthRealm,
  createStaffInvitationEnrollmentService,
  createStaffInvitationToken,
  digestStaffInvitationToken,
} from "@travelos/auth-adapters";
import {
  createPublicShareOperations,
  createStaffAgencyProfileOperations,
  createStaffReadyMessageOperations,
  createStaffGatewayStatusOperations,
  createStaffRequestFormOperations,
  createStaffInvitationOperations,
  createCommonsImageSource,
  createCommonsPacer,
  createPixabayClient,
  createPixabayImageSource,
  createStaffPixabayOperations,
  createStaffPlaceOperations,
  type TripSnapshotV1,
} from "@travelos/backend-core";
import { createStructuredLogger } from "@travelos/observability";
import {
  loadDevelopmentInstanceManifest,
  readDocumentKeyFile,
  readSystemdCredentialText,
  type DevelopmentInstanceManifest,
} from "@travelos/config";
import {
  createGatewayConversionSweep,
  createPostgresPublicQuoteImageOperations,
  createPostgresPublicQuoteOperations,
  createPostgresStaffQuoteImageOperations,
  createQuoteImageCopier,
  createCatalogImageToQuoteCopier,
  createLineImageToCatalogCopier,
  createPostgresStaffCatalogImageOperations,
  createPostgresStaffQuoteOperations,
  createPostgresStaffCatalogOperations,
  createPostgresAgencyProfileRepository,
  createPostgresReadyMessageRepository,
  createPostgresRequestFormRepository,
  createPostgresPublicShareReader,
  createPostgresStaffShareLinkOperations,
  createPostgresStaffTripPreviewOperations,
  createShareTokenCrypto,
  createPostgresStaffCrmOperations,
  createPostgresStaffDocumentOperations,
  openEncryptedFileStore,
  createPostgresStaffLeadOperations,
  createPostgresStaffPipelineOperations,
  createPostgresStaffTripOperations,
  createPostgresStaffTripWorkspaceOperations,
  createPostgresStaffTripWorkspaceWriteOperations,
  createPostgresPersistence,
  createStaffAccessRepository,
  createPostgresStaffInvitationRepository,
  readGatewayStateRow,
  retryGatewayDeadLetters,
} from "@travelos/database";
import { FormDraftV1Schema, TripSnapshotV1Schema } from "@travelos/contracts/admin";

import { createAdminApi, type CreateAdminApiOptions } from "./app.js";
import { createAdminStaffSessionResolver } from "./staff-session-resolver.js";
import { createStaffInvitationRateLimiter } from "./staff-invitation-rate-limit.js";
import {
  createFetchPlaceHttpClient,
  placeLookupClock,
  placeLookupUserAgent,
} from "./place-http-client.js";
import { createPixabayKeySource } from "./pixabay-key.js";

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

/** True when the manifest enables the gateway and its sync credential is readable by this process. */
const gatewayCredentialLoads = async (manifest: DevelopmentInstanceManifest): Promise<boolean> => {
  const gateway = manifest.gateway;
  if (gateway?.enabled !== true) return false;
  try {
    await readSystemdCredentialText(gateway.syncCredentialReference);
    return true;
  } catch {
    console.error(
      JSON.stringify({ event: "gateway_links_disabled", reason: "CREDENTIAL_UNAVAILABLE" }),
    );
    return false;
  }
};

const createAdminAuthOptions = async (
  manifest: DevelopmentInstanceManifest,
): Promise<{
  readonly options: Omit<CreateAdminApiOptions, "expectedHost">;
  readonly destroy: () => Promise<void>;
}> => {
  const databaseCredential = await readSystemdCredentialText(
    manifest.database.runtimeRoles.adminApi.credentialReference,
  );
  const realmKeyMaterial = await readSystemdCredentialText(
    manifest.authentication.staffRealmCredentialReference,
  );
  const persistence = createPostgresPersistence<Record<string, never>>({
    host: manifest.database.host,
    port: manifest.database.port,
    database: manifest.database.name,
    user: manifest.database.runtimeRoles.adminApi.roleName,
    password: databaseCredential,
    tls: { mode: manifest.database.tlsPolicy },
    applicationName: "travelos-admin-api",
    maxConnections: 10,
  });
  try {
    const realm = await persistence.withConnection(async (database) =>
      createStaffAuthRealm({
        database,
        canonicalOrigin: `http://${manifest.hosts.admin}`,
        realmKeyMaterial,
        environment: manifest.environment,
      }),
    );
    const policy = {
      canonicalOrigin: `http://${manifest.hosts.admin}`,
      expectedHost: manifest.hosts.admin,
    };
    const staffAccessRepository = createStaffAccessRepository(persistence);
    const sessionResolver = createAdminStaffSessionResolver(realm, policy);
    const tripOperations = createPostgresStaffTripOperations(persistence, sessionResolver);
    const workspaceOperations = createPostgresStaffTripWorkspaceOperations(
      persistence,
      sessionResolver,
    );
    const workspaceWriteOperations = createPostgresStaffTripWorkspaceWriteOperations(
      persistence,
      sessionResolver,
    );
    const snapshotValidator = {
      validate: (value: unknown) => void TripSnapshotV1Schema.parse(value),
    };
    const previewOperations = createPostgresStaffTripPreviewOperations(
      persistence,
      sessionResolver,
      snapshotValidator,
    );
    const shareLinkOperations = createPostgresStaffShareLinkOperations(
      persistence,
      sessionResolver,
      snapshotValidator,
      policy.canonicalOrigin,
    );
    const shareTokenCrypto = createShareTokenCrypto();
    const publicShareOperations = createPublicShareOperations({
      reader: createPostgresPublicShareReader(persistence),
      crypto: shareTokenCrypto,
      parseSnapshot: (value) => TripSnapshotV1Schema.parse(value) as TripSnapshotV1,
      // Failure kind only: the token and payload never reach the log.
      onFailure: (failure) =>
        console.error(JSON.stringify({ event: "public_share_read_failed", failure })),
    });
    // 60 requests per minute per client; every request counts (complete() is never called).
    const publicShareRateLimiter = createStaffInvitationRateLimiter({
      maxAttempts: 60,
      windowMs: 60_000,
    });
    const leadOperations = createPostgresStaffLeadOperations(persistence, sessionResolver);
    const pipelineOperations = createPostgresStaffPipelineOperations(persistence, {
      sessionResolver,
      nowEpochMs: Date.now,
    });
    const crmOperations = createPostgresStaffCrmOperations(persistence, sessionResolver);
    const agencyProfileOperations = createStaffAgencyProfileOperations({
      repository: createPostgresAgencyProfileRepository(persistence),
      authorizationRepository: staffAccessRepository,
      sessionResolver,
    });
    const gatewayStatusOperations = createStaffGatewayStatusOperations({
      enabled: manifest.gateway?.enabled === true,
      publicBaseUrl: manifest.gateway?.publicBaseUrl,
      readState: () => readGatewayStateRow(persistence),
      retryDeadLetters: () => retryGatewayDeadLetters(persistence),
      authorizationRepository: staffAccessRepository,
      sessionResolver,
    });
    const formOperations = createStaffRequestFormOperations({
      repository: createPostgresRequestFormRepository(persistence),
      authorizationRepository: staffAccessRepository,
      sessionResolver,
      isPublishableDraft: (draft) => FormDraftV1Schema.safeParse(draft).success,
    });
    // The website link goes to customers only when the gateway is enabled AND its sync credential can be
    // read at startup; otherwise the page would not exist yet, so the LAN link stays.
    const gatewayLinksAvailable = await gatewayCredentialLoads(manifest);
    // Quote pictures use the same key in their own folder (quote-images), never in the web root.
    const quoteImageStore = await openEncryptedFileStore({
      readKey: () => readDocumentKeyFile(),
      directory: process.env["TRAVELOS_DOCUMENTS_DIR"],
      subdirectory: "quote-images",
    });
    // Catalog pictures: same key, their own folder (catalog-images).
    const catalogImageStore = await openEncryptedFileStore({
      readKey: () => readDocumentKeyFile(),
      directory: process.env["TRAVELOS_DOCUMENTS_DIR"],
      subdirectory: "catalog-images",
    });
    const imageStores = { catalogStore: catalogImageStore, quoteStore: quoteImageStore };
    const quoteOperations = createPostgresStaffQuoteOperations(persistence, {
      sessionResolver,
      copyProposalImages: createQuoteImageCopier(persistence, quoteImageStore),
      copyCatalogImages: createCatalogImageToQuoteCopier(persistence, imageStores),
      shareTokens: shareTokenCrypto,
      publicBaseUrl: `http://${manifest.hosts.admin}`,
      // Customers get the website link when the gateway is on; staff keep the LAN page.
      ...(gatewayLinksAvailable
        ? { gatewayPublicBaseUrl: manifest.gateway?.publicBaseUrl as string }
        : {}),
      nowEpochMs: Date.now,
    });
    const catalogOperations = createPostgresStaffCatalogOperations(persistence, {
      sessionResolver,
      copyLineImages: createLineImageToCatalogCopier(persistence, imageStores),
      nowEpochMs: Date.now,
    });
    // Hotel and place lookups (OpenStreetMap, Wikimedia Commons): no database, staff permission checked first.
    const placeHttp = createFetchPlaceHttpClient();
    const placeUserAgent = placeLookupUserAgent();
    const commonsPace = createCommonsPacer(placeLookupClock);
    const placeOperations = createStaffPlaceOperations({
      authorizationRepository: staffAccessRepository,
      sessionResolver,
      nowEpochMs: Date.now,
      clock: placeLookupClock,
      http: placeHttp,
      userAgent: placeUserAgent,
      commonsPace,
    });
    // The Commons import (quote pictures) uses the same client and pacing rules as the picture search.
    // Pixabay (primary free photos): one client (key file, pacing, 24 h cache) for the search, the thumbnails
    // and both imports. Without the key file the Pixabay tab says so; Wikimedia Commons keeps working.
    const pixabayClient = createPixabayClient({
      http: placeHttp,
      userAgent: placeUserAgent,
      clock: placeLookupClock,
      key: createPixabayKeySource(),
    });
    const pixabayImageSource = createPixabayImageSource(pixabayClient);
    const pixabayOperations = createStaffPixabayOperations({
      authorizationRepository: staffAccessRepository,
      sessionResolver,
      nowEpochMs: Date.now,
      client: pixabayClient,
      clock: placeLookupClock,
    });
    const commonsImageSource = createCommonsImageSource({
      http: placeHttp,
      userAgent: placeUserAgent,
      clock: placeLookupClock,
      commonsPace,
    });
    const publicQuoteOperations = createPostgresPublicQuoteOperations(
      persistence,
      shareTokenCrypto,
    );
    // Messages mint their customer links when asked (raw tokens are never stored): the website page when the
    // gateway is on, the LAN page otherwise.
    const readyMessageRepository = createPostgresReadyMessageRepository(persistence, {
      shareTokens: shareTokenCrypto,
      lanBaseUrl: `http://${manifest.hosts.admin}`,
      ...(gatewayLinksAvailable
        ? { gatewayPublicBaseUrl: manifest.gateway?.publicBaseUrl as string }
        : {}),
    });
    const readyMessageOperations = createStaffReadyMessageOperations({
      repository: readyMessageRepository,
      authorizationRepository: staffAccessRepository,
      sessionResolver,
    });
    // The document key (systemd credential `document-key`). Without it, document reads and uploads answer 503
    // and nothing is written; the rest of the API keeps working.
    const documentStore = await openEncryptedFileStore({
      readKey: () => readDocumentKeyFile(),
      directory: process.env["TRAVELOS_DOCUMENTS_DIR"],
    });
    if (documentStore === null) {
      console.error(
        JSON.stringify({ event: "documents_disabled", reason: "DOCUMENT_KEY_MISSING" }),
      );
    }
    const quoteImageOperations = createPostgresStaffQuoteImageOperations(persistence, {
      sessionResolver,
      nowEpochMs: Date.now,
      fileStore: quoteImageStore,
      commons: commonsImageSource,
      pixabay: pixabayImageSource,
    });
    const catalogImageOperations = createPostgresStaffCatalogImageOperations(persistence, {
      sessionResolver,
      nowEpochMs: Date.now,
      fileStore: catalogImageStore,
      commons: commonsImageSource,
      pixabay: pixabayImageSource,
    });
    const publicQuoteImageOperations = createPostgresPublicQuoteImageOperations(persistence, {
      fileStore: quoteImageStore,
    });
    const documentOperations = createPostgresStaffDocumentOperations(persistence, {
      sessionResolver,
      fileStore: documentStore,
      gatewayPublicBaseUrl: gatewayLinksAvailable
        ? (manifest.gateway?.publicBaseUrl as string)
        : null,
      readyMessages: readyMessageRepository,
    });
    const staffInvitationOperations = createStaffInvitationOperations({
      repository: createPostgresStaffInvitationRepository(persistence),
      authorizationRepository: staffAccessRepository,
      sessionResolver,
      tokenFactory: {
        create: createStaffInvitationToken,
        digest: digestStaffInvitationToken,
      },
      identityEnrollment: {
        enroll: (context, input) =>
          persistence.withTransactionContext(context, async (database) =>
            createStaffInvitationEnrollmentService({
              database,
              canonicalOrigin: policy.canonicalOrigin,
              realmKeyMaterial,
              environment: manifest.environment,
            }).enroll(input),
          ),
      },
      nowEpochMs: Date.now,
    });
    const staffInvitationRateLimiter = createStaffInvitationRateLimiter();
    // Website accepts get their trip here: this process holds the grants. Once at start, then every minute.
    const conversionSweep = createGatewayConversionSweep(
      persistence,
      createStructuredLogger("admin-api"),
    );
    let sweeping = false;
    const sweep = (): void => {
      if (sweeping) return;
      sweeping = true;
      void conversionSweep.run().finally(() => {
        sweeping = false;
      });
    };
    sweep();
    const sweepTimer = setInterval(sweep, 60_000);
    sweepTimer.unref();
    return {
      options: {
        auth: {
          realm,
          policy,
          environment: manifest.environment,
          staffAccessRepository,
          tripOperations,
          workspaceOperations,
          workspaceWriteOperations,
          previewOperations,
          shareLinkOperations,
          leadOperations,
          crmOperations,
          agencyProfileOperations,
          readyMessageOperations,
          documentOperations,
          gatewayStatusOperations,
          formOperations,
          quoteOperations,
          quoteImageOperations,
          catalogOperations,
          catalogImageOperations,
          placeOperations,
          pixabayOperations,
          pipelineOperations,
          staffInvitationOperations,
          staffInvitationRateLimiter,
        },
        publicShare: {
          operations: publicShareOperations,
          rateLimiter: publicShareRateLimiter,
          quoteOperations: publicQuoteOperations,
          quoteImageOperations: publicQuoteImageOperations,
          canonicalOrigin: policy.canonicalOrigin,
        },
      },
      destroy: () => {
        clearInterval(sweepTimer);
        return persistence.destroy();
      },
    };
  } catch (error) {
    await persistence.destroy();
    throw error;
  }
};

const main = async (): Promise<void> => {
  const manifestPath = readRequiredArgument("--manifest");
  const manifest = await loadDevelopmentInstanceManifest(manifestPath);
  const listener = manifest.runtime.listeners.adminApi;
  const smoke = process.argv.includes("--smoke");
  const smokeListener = process.argv.includes("--smoke-listener");
  const runtime = smoke || smokeListener ? null : await createAdminAuthOptions(manifest);
  const application = await createAdminApi({
    expectedHost: manifest.hosts.admin,
    environment: manifest.environment,
    ...(runtime?.options ?? {}),
  }).catch(async (error: unknown) => {
    await runtime?.destroy();
    throw error;
  });

  if (smokeListener) {
    await application.listen(0, listener.host);
    const applicationUrl = new URL(await application.getUrl());
    const boundPort = Number.parseInt(applicationUrl.port, 10);
    if (applicationUrl.hostname !== listener.host || !Number.isInteger(boundPort)) {
      await application.close();
      throw new Error("Admin API smoke did not bind an ephemeral IPv4 loopback listener");
    }
    const healthPath = "/health/live";
    const binding = {
      requestedPort: 0,
      boundAddress: applicationUrl.hostname,
      boundPort,
      ephemeralPortRequested: true,
    };
    let shutdownStarted = false;
    const shutdownSmokeListener = (): void => {
      if (shutdownStarted) return;
      shutdownStarted = true;
      void application
        .close()
        .then(async () => {
          await runtime?.destroy();
          console.log(
            JSON.stringify({
              event: "process_smoke_shutdown",
              service: "admin-api",
              state: "STOPPED",
              cleanShutdown: true,
            }),
          );
        })
        .catch(() => {
          process.exitCode = 1;
        });
    };
    process.once("SIGINT", shutdownSmokeListener);
    process.once("SIGTERM", shutdownSmokeListener);
    console.log(
      JSON.stringify({
        event: "process_smoke_listening",
        service: "admin-api",
        environment: manifest.environment,
        initialized: true,
        listening: true,
        binding,
        healthRequest: { method: "GET", path: healthPath },
      }),
    );
    return;
  }

  if (smoke) {
    await application.listen(0, listener.host);
    const applicationUrl = new URL(await application.getUrl());
    const boundPort = Number.parseInt(applicationUrl.port, 10);
    if (applicationUrl.hostname !== listener.host || !Number.isInteger(boundPort)) {
      await application.close();
      throw new Error("Admin API smoke did not bind an ephemeral IPv4 loopback listener");
    }
    await application.close();
    console.log(
      JSON.stringify({
        event: "process_smoke",
        service: "admin-api",
        environment: manifest.environment,
        initialized: true,
        listening: true,
        binding: {
          requestedPort: 0,
          boundAddress: applicationUrl.hostname,
          boundPort,
          ephemeralPortRequested: true,
        },
        cleanShutdown: true,
      }),
    );
    return;
  }

  const shutdown = (): void => {
    void application.close().finally(() => runtime?.destroy());
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  await application.listen(listener.port, listener.host);
};

void main().catch(() => {
  console.error(
    JSON.stringify({
      event: "process_bootstrap_failed",
      service: "admin-api",
    }),
  );
  process.exitCode = 1;
});
