import {
  asOpaqueId,
  InputValidationError,
  OptimisticConflictError,
  TransactionConflictError,
  StaffAuthorizationError,
  StaffPublicationInputError,
  ShareLinkInputError,
  ShareLinkNotFoundError,
  ReadyMessageConflictError,
  DocumentIntegrityError,
  DocumentStoreUnavailableError,
  TripDocumentError,
  ReservationStateError,
  TripNotFoundError,
  IdempotencyConflictError,
  TripPublicationNotFoundError,
  LeadIdempotencyConflictError,
  LeadNotFoundError,
  LeadNotOpenError,
  CrmIdempotencyConflictError,
  CrmMergeRejectedError,
  CrmNotFoundError,
  type StaffCrmOperations,
  type StaffLeadOperations,
  type StaffTripWorkspaceWriteOperations,
  type StaffTripOperations,
  type StaffTripWorkspaceOperations,
  type StaffTripPreviewOperations,
  type StaffShareLinkOperations,
  type StaffQuoteOperations,
  type StaffCatalogImageOperations,
  type StaffPixabayOperations,
  type StaffQuoteImageOperations,
  type StaffPipelineOperations,
  type StaffAgencyProfileOperations,
  type StaffGatewayStatusOperations,
  type StaffReadyMessageOperations,
  type StaffDocumentOperations,
  type StaffRequestFormOperations,
  QuoteNotFoundError,
  QuoteLineNotFoundError,
  QuoteTemplateNotFoundError,
  CatalogItemArchivedError,
  CatalogItemNotFoundError,
  CatalogItemStaleError,
  type StaffCatalogOperations,
  type StaffPlaceOperations,
  QuoteStaleError,
  QuoteRuleError,
} from "@travelos/backend-core";
import { recordRequestFailure } from "@travelos/observability";
import type { AuthSurfacePolicy } from "@travelos/auth-adapters";

import { ADMIN_PRIVATE_NO_STORE } from "./http-security.js";
import { surfaceRejectionStatus as boundarySurfaceRejectionStatus } from "./request-boundary.js";

export interface IncomingHttpRequest {
  readonly method: string;
  readonly originalUrl?: string;
  readonly url: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body?: unknown;
  readonly rawHeaders?: readonly string[];
  readonly params?: Readonly<Record<string, string | undefined>>;
  readonly query?: Readonly<Record<string, string | readonly string[] | undefined>>;
}

export interface OutgoingHttpResponse {
  status(statusCode: number): OutgoingHttpResponse;
  setHeader(name: string, value: string | readonly string[]): void;
  end(body?: Uint8Array): void;
  json(body: unknown): void;
}

export type Next = (error?: unknown) => void;
export type HttpHandler = (
  request: IncomingHttpRequest,
  response: OutgoingHttpResponse,
  next: Next,
) => void;

export interface AdminExpressApplication {
  get(path: string, handler: HttpHandler): void;
  post(path: string, handler: HttpHandler): void;
  patch(path: string, handler: HttpHandler): void;
  put(path: string, handler: HttpHandler): void;
  /** Optional so existing harnesses stay valid; quote routes require it when registered. */
  delete?(path: string, handler: HttpHandler): void;
}

export interface AdminRouteOptions {
  readonly policy: AuthSurfacePolicy;
  readonly tripOperations: StaffTripOperations;
  readonly workspaceOperations?: StaffTripWorkspaceOperations;
  readonly workspaceWriteOperations?: StaffTripWorkspaceWriteOperations;
  readonly previewOperations?: StaffTripPreviewOperations;
  readonly shareLinkOperations?: StaffShareLinkOperations;
  readonly leadOperations?: StaffLeadOperations;
  readonly crmOperations?: StaffCrmOperations;
  readonly quoteOperations?: StaffQuoteOperations;
  readonly quoteImageOperations?: StaffQuoteImageOperations;
  readonly catalogOperations?: StaffCatalogOperations;
  readonly catalogImageOperations?: StaffCatalogImageOperations;
  readonly placeOperations?: StaffPlaceOperations;
  readonly pixabayOperations?: StaffPixabayOperations;
  readonly pipelineOperations?: StaffPipelineOperations;
  readonly agencyProfileOperations?: StaffAgencyProfileOperations;
  readonly gatewayStatusOperations?: StaffGatewayStatusOperations;
  readonly formOperations?: StaffRequestFormOperations;
  readonly readyMessageOperations?: StaffReadyMessageOperations;
  readonly documentOperations?: StaffDocumentOperations;
}

/** Admin route policy: URL, Host, Authorization, X-Forwarded-Host and (when required) Origin. */
export const surfaceRejectionStatus = (
  request: IncomingHttpRequest,
  policy: AuthSurfacePolicy,
  requireCanonicalOrigin: boolean,
): 400 | 403 | 404 | null =>
  boundarySurfaceRejectionStatus(request, policy, {
    requireRoutableUrl: true,
    requireCanonicalOrigin,
    rejectQueryString: false,
  });

export const send = (response: OutgoingHttpResponse, status: number, body: unknown): void => {
  response.status(status).json(body);
};

export const badRequest = (response: OutgoingHttpResponse): void =>
  send(response, 400, { error: "invalid_request" });

export const idFrom = (value: string | undefined): ReturnType<typeof asOpaqueId> | null => {
  if (value === undefined) return null;
  try {
    return asOpaqueId(value);
  } catch {
    return null;
  }
};

export const runHandler = (
  work: () => Promise<void>,
  response: OutgoingHttpResponse,
  next: Next,
): void => {
  response.setHeader("Cache-Control", ADMIN_PRIVATE_NO_STORE);
  void work().catch((error: unknown) => {
    if (error instanceof StaffAuthorizationError) {
      if (error.stale) {
        send(response, 403, { error: "AUTHORIZATION_STALE" });
        return;
      }
      response.status(error.code === "UNAUTHENTICATED" ? 401 : 403).end();
      return;
    }
    if (error instanceof OptimisticConflictError) {
      send(response, 409, { error: "optimistic_conflict" });
      return;
    }
    if (error instanceof TransactionConflictError) {
      send(response, 409, { error: "transaction_conflict" });
      return;
    }
    if (error instanceof IdempotencyConflictError) {
      send(response, 409, { error: "IDEMPOTENCY_KEY_CONFLICT" });
      return;
    }
    if (error instanceof LeadNotOpenError) {
      send(response, 409, { error: error.code });
      return;
    }
    if (error instanceof LeadIdempotencyConflictError) {
      send(response, 409, { error: error.code });
      return;
    }
    if (error instanceof LeadNotFoundError) {
      response.status(404).end();
      return;
    }
    if (error instanceof CrmIdempotencyConflictError) {
      send(response, 409, { error: error.code });
      return;
    }
    if (error instanceof CrmMergeRejectedError) {
      // Merging a Customer into itself is a bad request; the other refusals are state conflicts.
      send(response, error.code === "SAME_CUSTOMER" ? 422 : 409, { error: error.code });
      return;
    }
    if (error instanceof CrmNotFoundError) {
      response.status(404).end();
      return;
    }
    if (
      error instanceof QuoteNotFoundError ||
      error instanceof QuoteLineNotFoundError ||
      error instanceof QuoteTemplateNotFoundError ||
      error instanceof CatalogItemNotFoundError
    ) {
      response.status(404).end();
      return;
    }
    if (error instanceof CatalogItemStaleError) {
      send(response, 409, { error: "optimistic_conflict" });
      return;
    }
    if (error instanceof CatalogItemArchivedError) {
      send(response, 409, { error: error.code });
      return;
    }
    if (error instanceof QuoteStaleError) {
      send(response, 409, { error: "optimistic_conflict" });
      return;
    }
    if (error instanceof QuoteRuleError) {
      // A quote that cannot be sent yet is an unprocessable request, not a state conflict.
      send(response, error.code === "DATES_REQUIRED" ? 422 : 409, { error: error.code });
      return;
    }
    if (error instanceof ShareLinkNotFoundError) {
      response.status(404).end();
      return;
    }
    if (error instanceof ShareLinkInputError) {
      badRequest(response);
      return;
    }
    if (error instanceof TripPublicationNotFoundError) {
      response.status(404).end();
      return;
    }
    if (error instanceof TripNotFoundError) {
      response.status(404).end();
      return;
    }
    if (error instanceof ReservationStateError) {
      send(response, 409, { error: error.code });
      return;
    }
    if (error instanceof DocumentIntegrityError) {
      // A damaged or changed file: no bytes, no detail.
      recordRequestFailure(response, error);
      send(response, 500, { error: error.code });
      return;
    }
    if (error instanceof DocumentStoreUnavailableError) {
      recordRequestFailure(response, error);
      send(response, 503, { error: error.code });
      return;
    }
    if (error instanceof TripDocumentError) {
      if (error.code === "INVALID_FILE") {
        send(response, error.reason === "TOO_LARGE" ? 413 : 422, {
          error: error.code,
          reason: error.reason,
        });
        return;
      }
      send(response, 409, { error: error.code });
      return;
    }
    if (error instanceof ReadyMessageConflictError) {
      send(response, 409, { error: error.code });
      return;
    }
    if (error instanceof StaffPublicationInputError) {
      badRequest(response);
      return;
    }
    if (error instanceof InputValidationError) {
      badRequest(response);
      return;
    }
    // Writes to a merged Customer (Leads, Quotes, links) fail in the database guards of migration 0010.
    if (
      (error as { readonly constraint?: unknown } | null)?.constraint === "customer_already_merged"
    ) {
      send(response, 409, { error: "ALREADY_MERGED" });
      return;
    }
    recordRequestFailure(response, error);
    next(error);
  });
};
