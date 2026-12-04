import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { hostHeaderMatchesExpectedHost } from "@travelos/auth-adapters";
import { createRequestTelemetry } from "@travelos/observability";

import type { AdminHealthEnvironment } from "@travelos/contracts/admin";
import { AdminApiModule } from "./app.module.js";
import { registerAdminAuthBridge, type AdminAuthBridgeOptions } from "./auth-bridge.js";
import { registerPublicShareRoutes, type PublicShareRouteOptions } from "./public-share-routes.js";
import { createAdminHostValidationMiddleware } from "./host-validation.js";
import {
  createAdminCacheControlMiddleware,
  createAdminOriginValidationMiddleware,
} from "./http-security.js";

export interface CreateAdminApiOptions {
  readonly expectedHost: string;
  /** Manifest environment reported by liveness; test harnesses default to DEVELOPMENT. */
  readonly environment?: AdminHealthEnvironment;
  readonly auth?: AdminAuthBridgeOptions;
  /** Unauthenticated read-only customer share route, `/v/:token`. */
  readonly publicShare?: PublicShareRouteOptions;
}

const isCanonicalOriginForHost = (canonicalOrigin: string, expectedHost: string): boolean => {
  try {
    const parsedOrigin = new URL(canonicalOrigin);
    return (
      parsedOrigin.origin === canonicalOrigin &&
      parsedOrigin.host === expectedHost &&
      parsedOrigin.pathname === "/" &&
      parsedOrigin.search === "" &&
      parsedOrigin.hash === "" &&
      parsedOrigin.username === "" &&
      parsedOrigin.password === ""
    );
  } catch {
    return false;
  }
};

export const createAdminApi = async (
  options: CreateAdminApiOptions,
): Promise<NestExpressApplication> => {
  if (
    options.auth !== undefined &&
    (!hostHeaderMatchesExpectedHost(options.auth.policy.expectedHost, options.expectedHost) ||
      !isCanonicalOriginForHost(options.auth.policy.canonicalOrigin, options.expectedHost))
  ) {
    throw new Error("Admin API and Staff auth must use the same canonical manifest host");
  }

  const application = await NestFactory.create<NestExpressApplication>(
    AdminApiModule.register(options.environment ?? "DEVELOPMENT"),
    {
      abortOnError: true,
      logger: false,
      bodyParser: false,
    },
  );
  application.use(createAdminCacheControlMiddleware());
  application.use(createAdminHostValidationMiddleware(options.expectedHost));
  application.use(createRequestTelemetry("admin-api"));
  application.use(
    createAdminOriginValidationMiddleware(options.auth?.policy.canonicalOrigin ?? null),
  );
  application.useBodyParser("json");
  // Trip documents arrive as the raw file (PDF, JPEG or PNG, at most 10 MB), never as JSON or base64.
  // Quote pictures arrive the same way (PNG, JPEG or WEBP).
  application.useBodyParser("raw", {
    type: ["application/pdf", "image/jpeg", "image/png", "image/webp"],
    limit: "10mb",
  });
  // A file over the 10 MB cap is refused by the raw parser before any route runs: answer it with the documented
  // upload error instead of the framework's default page.
  application.use(
    (
      error: unknown,
      _request: unknown,
      response: {
        status(code: number): { json(body: unknown): void };
        headersSent?: boolean;
      },
      next: (error?: unknown) => void,
    ) => {
      const type = (error as { type?: unknown } | null)?.type;
      if (type === "entity.too.large" && response.headersSent !== true) {
        response.status(413).json({ error: "INVALID_FILE", reason: "TOO_LARGE" });
        return;
      }
      next(error);
    },
  );
  if (options.publicShare !== undefined) {
    registerPublicShareRoutes(
      application.getHttpAdapter().getInstance() as Parameters<typeof registerPublicShareRoutes>[0],
      options.publicShare,
    );
  }
  if (options.auth !== undefined) {
    registerAdminAuthBridge(application, options.auth);
  }
  await application.init();
  return application;
};
