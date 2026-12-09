import { originAllowedForMethod } from "@travelos/auth-adapters";

import { isPublicShareAcceptPath, isPublicSharePath } from "./public-share-routes.js";
import { headerValues } from "./request-boundary.js";

export const ADMIN_PRIVATE_NO_STORE = "private, no-store";

interface IncomingHttpRequest {
  readonly method: string;
  readonly url?: string;
  readonly originalUrl?: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly rawHeaders?: readonly string[];
}

interface OutgoingHttpResponse {
  status(statusCode: number): OutgoingHttpResponse;
  setHeader(name: string, value: string | readonly string[]): unknown;
  end(): void;
  removeHeader?: (name: string) => unknown;
}

type Next = (error?: unknown) => void;
type HttpHandler = (
  request: IncomingHttpRequest,
  response: OutgoingHttpResponse,
  next: Next,
) => void;

/**
 * `GET /api/admin/quotes/:id/images/:id/content` is the one Admin response that may be cached by the browser
 * (private): the bytes of a picture id never change. Its route sets the header itself; errors keep no-store.
 */
const QUOTE_IMAGE_CONTENT_PATH = /^\/api\/admin\/quotes\/[^/]+\/images\/[^/]+\/content$/u;
/** The same for a catalog item picture. */
const CATALOG_IMAGE_CONTENT_PATH = /^\/api\/admin\/catalog\/[^/]+\/images\/[^/]+\/content$/u;
/** The free-photo thumbnails of the place search (Commons and Pixabay): cached by the browser for a day (private). */
const PLACE_THUMB_PATH = /^\/api\/admin\/places\/(?:photos|pixabay)\/thumb$/u;
/**
 * True for the privately cacheable GET routes: the quote and catalog image content routes and the place photo thumbnail route.
 */
export const isPrivateCacheablePath = (url: string | undefined): boolean => {
  const path = (url ?? "").split(/[?#]/u, 1)[0] ?? "";
  return (
    QUOTE_IMAGE_CONTENT_PATH.test(path) ||
    CATALOG_IMAGE_CONTENT_PATH.test(path) ||
    PLACE_THUMB_PATH.test(path)
  );
};

/** Pins the Admin cache policy before any route, parser, or error handler can write headers. */
export const createAdminCacheControlMiddleware = (): HttpHandler => (request, response, next) => {
  // The public share route (`/v/...`) owns its headers (`Cache-Control: no-store`).
  if (isPublicSharePath(request.originalUrl ?? request.url)) {
    next();
    return;
  }
  if (request.method === "GET" && isPrivateCacheablePath(request.originalUrl ?? request.url)) {
    response.setHeader("Cache-Control", ADMIN_PRIVATE_NO_STORE);
    next();
    return;
  }
  const originalSetHeader = response.setHeader.bind(response);
  response.setHeader = (name, value) =>
    originalSetHeader(
      name.toLowerCase() === "cache-control" ? "Cache-Control" : name,
      name.toLowerCase() === "cache-control" ? ADMIN_PRIVATE_NO_STORE : value,
    );

  const originalRemoveHeader = response.removeHeader?.bind(response);
  if (originalRemoveHeader !== undefined) {
    response.removeHeader = (name) =>
      name.toLowerCase() === "cache-control"
        ? response.setHeader("Cache-Control", ADMIN_PRIVATE_NO_STORE)
        : originalRemoveHeader(name);
  }

  response.setHeader("Cache-Control", ADMIN_PRIVATE_NO_STORE);
  next();
};

/** Rejects state-changing Admin requests unless Origin matches the configured Admin origin. */
export const createAdminOriginValidationMiddleware =
  (canonicalOrigin: string | null): HttpHandler =>
  (request, response, next) => {
    // The public proposal acceptance form is token-only; its route enforces its own same-origin check.
    if (isPublicShareAcceptPath(request.originalUrl ?? request.url)) {
      next();
      return;
    }
    const origins = headerValues(request, "origin");
    const origin = origins.length === 1 ? (origins[0] ?? null) : null;
    if (!originAllowedForMethod(request.method, origin, canonicalOrigin)) {
      response.status(403).end();
      return;
    }
    next();
  };
