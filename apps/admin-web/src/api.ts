import {
  ADMIN_IDEMPOTENCY_KEY_HEADER,
  AdminAgencyProfileV1ResponseSchema,
  AdminReadyMessageV1ResponseSchema,
  AdminReservationConfirmRequestSchema,
  AdminReservationResponseSchema,
  AdminReservationUnconfirmRequestSchema,
  AdminAgencyProfileV1UpdateRequestSchema,
  AdminDocumentMetaV1Schema,
  AdminGatewayRetryV1ResponseSchema,
  AdminLeadTravellersV1ResponseSchema,
  AdminTripDocsPublishV1ResponseSchema,
  AdminTripDocsUnpublishV1ResponseSchema,
  AdminTripDocumentsV1ResponseSchema,
  AdminGatewayStatusV1ResponseSchema,
  AdminIdempotencyKeySchema,
  AdminCustomerCreateV1RequestSchema,
  AdminCustomerDetailV1ResponseSchema,
  AdminCustomerListV1QuerySchema,
  AdminCustomerListV1ResponseSchema,
  AdminCustomerDuplicateDismissV1RequestSchema,
  AdminCustomerMergeV1RequestSchema,
  AdminCustomerRolesV1RequestSchema,
  AdminCustomerUpdateV1RequestSchema,
  AdminPersonCreateV1RequestSchema,
  AdminPersonUpdateV1RequestSchema,
  AdminPersonV1ResponseSchema,
  AdminSearchV1QuerySchema,
  AdminSearchV1ResponseSchema,
  AdminLeadCreateV1RequestSchema,
  AdminLeadDisqualifyV1RequestSchema,
  AdminLeadListV1QuerySchema,
  AdminLeadListV1ResponseSchema,
  AdminLeadQualifyV1RequestSchema,
  AdminLeadUpdateV1RequestSchema,
  AdminLeadDetailV1ResponseSchema,
  AdminLeadV1ResponseSchema,
  AdminCreateShareLinkV1RequestSchema,
  AdminShareLinkCreatedV1ResponseSchema,
  AdminShareLinkListV1ResponseSchema,
  AdminShareLinkRevokedV1ResponseSchema,
  AdminTripPublicationPreviewV1Schema,
  AdminOpaqueIdSchema,
  AdminStaffSessionContextSchema,
  AdminTripWorkspaceAccommodationCreateV1RequestSchema,
  AdminTripWorkspaceAccommodationUpdateV1RequestSchema,
  AdminTripWorkspaceCreateV1RequestSchema,
  AdminTripWorkspaceFlightCreateV1RequestSchema,
  AdminTripWorkspaceFlightUpdateV1RequestSchema,
  AdminTripWorkspaceListV1QuerySchema,
  AdminTripWorkspaceListV1ResponseSchema,
  AdminTripWorkspaceTripUpdateV1RequestSchema,
  AdminTripWorkspaceV1ResponseSchema,
  type AdminCustomerCreateV1Request,
  type AdminCustomerDetailV1Response,
  type AdminCustomerListV1Response,
  type AdminCustomerMergeV1Request,
  type AdminCustomerRolesV1Request,
  type AdminAgencyProfileV1Response,
  type AdminLeadPipelineV1,
  type AdminAgencyProfileV1UpdateRequest,
  type AdminDocumentMetaV1,
  type AdminGatewayRetryV1Response,
  type AdminLeadTravellersV1Response,
  type AdminTripDocsPublishV1Response,
  type AdminTripDocsUnpublishV1Response,
  type AdminTripDocumentsV1Response,
  type AdminGatewayStatusV1Response,
  type AdminCustomerUpdateV1Request,
  type AdminPersonCreateV1Request,
  type AdminPersonUpdateV1Request,
  type AdminPersonV1Response,
  type AdminSearchV1Response,
  type AdminLeadCreateV1Request,
  type AdminLeadDisqualifyV1Request,
  type AdminLeadListV1Response,
  type AdminLeadQualifyV1Request,
  type AdminLeadUpdateV1Request,
  type AdminLeadV1Response,
  type AdminCreateShareLinkV1Request,
  type AdminShareLinkCreatedV1Response,
  type AdminShareLinkListV1Response,
  type AdminStaffSessionContext,
  type AdminTripPublicationPreviewV1,
  type AdminTripWorkspaceAccommodationCreateV1Request,
  type AdminTripWorkspaceAccommodationUpdateV1Request,
  type AdminTripWorkspaceCreateV1Request,
  type AdminTripWorkspaceFlightCreateV1Request,
  type AdminTripWorkspaceFlightUpdateV1Request,
  type AdminTripWorkspaceListV1Response,
  type AdminTripWorkspaceTripUpdateV1Request,
  type AdminTripWorkspaceV1Response,
  AdminQuoteAddLineV1RequestSchema,
  AdminQuoteApplyMarginV1RequestSchema,
  AdminQuoteConvertedV1ResponseSchema,
  AdminQuoteCreateV1RequestSchema,
  AdminQuoteDayV1RequestSchema,
  AdminQuoteDetailV1ResponseSchema,
  AdminQuoteExpectedVersionV1RequestSchema,
  AdminQuoteHeaderPatchV1RequestSchema,
  AdminQuoteListV1ResponseSchema,
  AdminQuoteReorderV1RequestSchema,
  AdminQuoteRoundingV1RequestSchema,
  AdminQuoteShiftDatesV1RequestSchema,
  AdminQuoteRevokedV1ResponseSchema,
  AdminQuoteSendV1RequestSchema,
  AdminQuoteSentV1ResponseSchema,
  AdminQuoteUpdateLineV1RequestSchema,
  AdminQuoteV1ResponseSchema,
  AdminLeadQuotesV1ResponseSchema,
  type AdminQuoteAddLineV1Request,
  type AdminQuoteApplyMarginV1Request,
  type AdminQuoteCreateV1Request,
  type AdminQuoteDayV1Request,
  type AdminQuoteExpectedVersionV1Request,
  type AdminQuoteHeaderPatchV1Request,
  type AdminQuoteListV1Response,
  type AdminQuoteReorderV1Request,
  type AdminQuoteRoundingV1Request,
  type AdminQuoteShiftDatesV1Request,
  type AdminQuoteSendV1Request,
  type AdminQuoteSentV1Response,
  type AdminQuoteUpdateLineV1Request,
  type AdminQuoteV1Response,
  type AdminQuoteDetailV1Response,
  AdminPipelineAutomationSetV1RequestSchema,
  AdminPipelineAutomationsV1ResponseSchema,
  AdminPipelineBoardV1QuerySchema,
  AdminPipelineBoardV1ResponseSchema,
  AdminPipelineEventSchema,
  AdminPipelineIdV1ResponseSchema,
  AdminRequestFormCreateV1RequestSchema,
  AdminRequestFormDraftUpdateV1RequestSchema,
  AdminRequestFormIdV1ResponseSchema,
  AdminRequestFormLockV1RequestSchema,
  AdminRequestFormV1ResponseSchema,
  AdminRequestFormsV1ResponseSchema,
  type AdminRequestFormCreateV1Request,
  type AdminRequestFormDraftUpdateV1Request,
  type AdminRequestFormLockV1Request,
  type AdminRequestFormV1Response,
  type AdminRequestFormsV1Response,
  AdminPipelineLostReasonUpsertV1RequestSchema,
  AdminPipelineLostReasonsV1ResponseSchema,
  AdminPipelineLostV1RequestSchema,
  AdminPipelineMoveV1RequestSchema,
  AdminPipelineOkV1ResponseSchema,
  AdminPipelineStageUpsertV1RequestSchema,
  AdminPipelineStagesV1ResponseSchema,
  type AdminPipelineAutomationsV1Response,
  type AdminPipelineBoardV1Query,
  type AdminPipelineBoardV1Response,
  type AdminPipelineEvent,
  type AdminPipelineLostReasonUpsertV1Request,
  type AdminPipelineLostReasonsV1Response,
  type AdminPipelineLostV1Request,
  type AdminPipelineMoveV1Request,
  type AdminPipelineStageUpsertV1Request,
  type AdminPipelineStagesV1Response,
  AdminCatalogArchiveV1RequestSchema,
  AdminCatalogCreateV1RequestSchema,
  AdminCatalogItemV1ResponseSchema,
  AdminCatalogListV1ResponseSchema,
  AdminCatalogSuppliersV1ResponseSchema,
  AdminCatalogUpdateV1RequestSchema,
  AdminPlaceDetailsV1ResponseSchema,
  AdminPlacePhotoSearchV1ResponseSchema,
  AdminPlaceSearchV1ResponseSchema,
  AdminCommonsImportV1RequestSchema,
  AdminCatalogFromPlaceV1RequestSchema,
  AdminQuoteAddLineFromCatalogV1RequestSchema,
  AdminQuoteDuplicateV1RequestSchema,
  AdminQuoteFromTemplateV1RequestSchema,
  AdminQuoteSaveTemplateV1RequestSchema,
  AdminQuoteTemplateArchivedV1ResponseSchema,
  AdminQuoteTemplateListV1ResponseSchema,
  AdminCatalogImageListV1ResponseSchema,
  AdminPixabayImportV1RequestSchema,
  AdminPixabaySearchV1ResponseSchema,
  type AdminPixabaySearchV1Response,
  AdminCatalogImagePatchV1RequestSchema,
  AdminCatalogImageV1Schema,
  AdminCatalogImagesCopiedV1ResponseSchema,
  AdminQuoteLineCatalogImagesV1RequestSchema,
  type AdminCatalogImagePatchV1Request,
  type AdminCatalogImageV1,
  AdminQuoteImageListV1ResponseSchema,
  AdminQuoteImagePatchV1RequestSchema,
  AdminQuoteImageV1Schema,
  type AdminQuoteImagePatchV1Request,
  type AdminQuoteImageV1,
  AdminQuoteTemplateV1ResponseSchema,
  type AdminQuoteTemplateListV1Response,
  type AdminQuoteTemplateV1Response,
  type AdminCatalogCreateV1Request,
  type AdminCatalogUpdateV1Request,
  type AdminCatalogItemV1Response,
  type AdminCatalogListV1Response,
  type AdminPlaceDetailsV1Response,
  type AdminPlacePhotoSearchV1Response,
  type AdminPlaceSearchV1Response,
  type AdminCatalogFromPlaceV1Request,
} from "@travelos/contracts/admin";

export type AdminApiErrorCode =
  | "AUTHENTICATION_REQUIRED"
  | "ACCESS_DENIED"
  | "AUTHORIZATION_STALE"
  | "NOT_FOUND"
  | "CONFLICT"
  | "UNAVAILABLE"
  | "NETWORK_FAILURE"
  | "INVALID_RESPONSE"
  | "INVALID_REQUEST";

const messages: Record<AdminApiErrorCode, string> = {
  AUTHENTICATION_REQUIRED: "A sessão de equipa terminou. Inicie sessão novamente.",
  ACCESS_DENIED: "Acesso não autorizado.",
  AUTHORIZATION_STALE:
    "Sessão desatualizada. As suas permissões foram atualizadas. Termine a sessão e entre de novo para continuar.",
  NOT_FOUND: "A viagem não está disponível.",
  CONFLICT: "Os dados foram alterados. Atualize a página antes de continuar.",
  UNAVAILABLE: "O serviço está temporariamente indisponível.",
  NETWORK_FAILURE: "Não foi possível contactar o serviço.",
  INVALID_RESPONSE: "Não foi possível validar os dados recebidos.",
  INVALID_REQUEST: "O pedido não é válido.",
};

export class AdminApiError extends Error {
  readonly code: AdminApiErrorCode;
  readonly status: number | null;
  /** The server's own refusal code (for example STALE, IN_USE, LAST_OF_TYPE), when it sent one. */
  readonly reason: string | null;

  constructor(code: AdminApiErrorCode, status: number | null = null, reason: string | null = null) {
    super(messages[code]);
    this.name = "AdminApiError";
    this.code = code;
    this.status = status;
    this.reason = reason;
  }
}

const errorCodeForStatus = (status: number): AdminApiErrorCode => {
  if (status === 401) return "AUTHENTICATION_REQUIRED";
  if (status === 403) return "ACCESS_DENIED";
  if (status === 404) return "NOT_FOUND";
  if (status === 409) return "CONFLICT";
  if (status === 422) return "INVALID_REQUEST";
  return status >= 500 ? "UNAVAILABLE" : "INVALID_RESPONSE";
};

/** The `error` code a refusal body carries, or null when there is no JSON body with one. */
const errorReasonOf = async (response: Response): Promise<string | null> => {
  try {
    const body: unknown = await response.json();
    const error =
      typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
    return typeof error === "string" ? error : null;
  } catch {
    return null;
  }
};

/** A 403 whose body is exactly the stale-session marker; anything else stays a plain denial. */
const errorForResponse = async (response: Response): Promise<AdminApiError> => {
  const reason = await errorReasonOf(response);
  if (response.status === 403 && reason === "AUTHORIZATION_STALE") {
    return new AdminApiError("AUTHORIZATION_STALE", 403);
  }
  return new AdminApiError(errorCodeForStatus(response.status), response.status, reason);
};

const getJson = async <T>(
  path: string,
  schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } },
  method: "GET" | "DELETE" = "GET",
): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
    });
  } catch {
    throw new AdminApiError("NETWORK_FAILURE");
  }

  if (!response.ok) throw await errorForResponse(response);

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new AdminApiError("INVALID_RESPONSE", response.status);
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new AdminApiError("INVALID_RESPONSE", response.status);
  return parsed.data;
};

type SafeParseSchema<T> = {
  safeParse: (value: unknown) => { success: true; data: T } | { success: false };
};

const sendJson = async <TRequest, TResponse>(
  path: string,
  method: "POST" | "PATCH" | "PUT",
  input: unknown,
  requestSchema: SafeParseSchema<TRequest>,
  responseSchema: SafeParseSchema<TResponse>,
  extraHeaders: Readonly<Record<string, string>> = {},
): Promise<TResponse> => {
  const request = requestSchema.safeParse(input);
  if (!request.success) throw new AdminApiError("INVALID_REQUEST");

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        ...extraHeaders,
      },
      body: JSON.stringify(request.data),
    });
  } catch {
    throw new AdminApiError("NETWORK_FAILURE");
  }

  if (!response.ok) throw await errorForResponse(response);

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new AdminApiError("INVALID_RESPONSE", response.status);
  }

  const parsed = responseSchema.safeParse(payload);
  if (!parsed.success) throw new AdminApiError("INVALID_RESPONSE", response.status);
  return parsed.data;
};

const tripResourcePath = (tripId: string, resource: string): string => {
  const parsedId = AdminOpaqueIdSchema.safeParse(tripId);
  if (!parsedId.success) throw new AdminApiError("INVALID_REQUEST");
  return `/api/admin/trips/${encodeURIComponent(parsedId.data)}/${resource}`;
};

export const getAdminSessionContext = (): Promise<AdminStaffSessionContext> =>
  getJson("/api/staff/session-context", AdminStaffSessionContextSchema);

export const listAdminTrips = (input: {
  readonly limit: number;
  readonly cursor: string | null;
}): Promise<AdminTripWorkspaceListV1Response> => {
  const parsed = AdminTripWorkspaceListV1QuerySchema.safeParse({
    limit: String(input.limit),
    cursor: input.cursor,
  });
  if (!parsed.success) return Promise.reject(new AdminApiError("INVALID_REQUEST"));

  const query = new URLSearchParams({ limit: String(parsed.data.limit) });
  if (parsed.data.cursor !== null) query.set("cursor", parsed.data.cursor);
  return getJson(`/api/admin/trips?${query.toString()}`, AdminTripWorkspaceListV1ResponseSchema);
};

export const getAdminTripWorkspace = (tripId: string): Promise<AdminTripWorkspaceV1Response> => {
  const parsedId = AdminOpaqueIdSchema.safeParse(tripId);
  if (!parsedId.success) return Promise.reject(new AdminApiError("INVALID_REQUEST"));
  return getJson(
    `/api/admin/trips/${encodeURIComponent(parsedId.data)}/workspace`,
    AdminTripWorkspaceV1ResponseSchema,
  );
};

export const createAdminTripWorkspace = (
  input: AdminTripWorkspaceCreateV1Request,
): Promise<AdminTripWorkspaceV1Response> =>
  sendJson(
    "/api/admin/trips/workspace",
    "POST",
    input,
    AdminTripWorkspaceCreateV1RequestSchema,
    AdminTripWorkspaceV1ResponseSchema,
  );

export const updateAdminTripWorkspace = (
  tripId: string,
  input: AdminTripWorkspaceTripUpdateV1Request,
): Promise<AdminTripWorkspaceV1Response> =>
  sendJson(
    tripResourcePath(tripId, "workspace"),
    "PATCH",
    input,
    AdminTripWorkspaceTripUpdateV1RequestSchema,
    AdminTripWorkspaceV1ResponseSchema,
  );

export const createAdminFlight = (
  tripId: string,
  input: AdminTripWorkspaceFlightCreateV1Request,
): Promise<AdminTripWorkspaceV1Response> =>
  sendJson(
    tripResourcePath(tripId, "workspace/flights"),
    "POST",
    input,
    AdminTripWorkspaceFlightCreateV1RequestSchema,
    AdminTripWorkspaceV1ResponseSchema,
  );

export const updateAdminFlight = (
  tripId: string,
  flightId: string,
  input: AdminTripWorkspaceFlightUpdateV1Request,
): Promise<AdminTripWorkspaceV1Response> => {
  const parsedFlightId = AdminOpaqueIdSchema.safeParse(flightId);
  if (!parsedFlightId.success) return Promise.reject(new AdminApiError("INVALID_REQUEST"));
  return sendJson(
    tripResourcePath(tripId, `workspace/flights/${encodeURIComponent(parsedFlightId.data)}`),
    "PATCH",
    input,
    AdminTripWorkspaceFlightUpdateV1RequestSchema,
    AdminTripWorkspaceV1ResponseSchema,
  );
};

export const createAdminAccommodation = (
  tripId: string,
  input: AdminTripWorkspaceAccommodationCreateV1Request,
): Promise<AdminTripWorkspaceV1Response> =>
  sendJson(
    tripResourcePath(tripId, "workspace/accommodations"),
    "POST",
    input,
    AdminTripWorkspaceAccommodationCreateV1RequestSchema,
    AdminTripWorkspaceV1ResponseSchema,
  );

export const updateAdminAccommodation = (
  tripId: string,
  accommodationId: string,
  input: AdminTripWorkspaceAccommodationUpdateV1Request,
): Promise<AdminTripWorkspaceV1Response> => {
  const parsedAccommodationId = AdminOpaqueIdSchema.safeParse(accommodationId);
  if (!parsedAccommodationId.success) return Promise.reject(new AdminApiError("INVALID_REQUEST"));
  return sendJson(
    tripResourcePath(
      tripId,
      `workspace/accommodations/${encodeURIComponent(parsedAccommodationId.data)}`,
    ),
    "PATCH",
    input,
    AdminTripWorkspaceAccommodationUpdateV1RequestSchema,
    AdminTripWorkspaceV1ResponseSchema,
  );
};

export const getAdminPublicationPreview = (
  tripId: string,
): Promise<AdminTripPublicationPreviewV1> =>
  getJson(tripResourcePath(tripId, "publication-preview"), AdminTripPublicationPreviewV1Schema);

export const createAdminShareLink = (
  tripId: string,
  input: AdminCreateShareLinkV1Request,
  idempotencyKey: string,
): Promise<AdminShareLinkCreatedV1Response> => {
  try {
    return sendJson(
      tripResourcePath(tripId, "share-links"),
      "POST",
      input,
      AdminCreateShareLinkV1RequestSchema,
      AdminShareLinkCreatedV1ResponseSchema,
      idempotencyHeaders(idempotencyKey),
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const listAdminShareLinks = (tripId: string): Promise<AdminShareLinkListV1Response> => {
  try {
    return getJson(tripResourcePath(tripId, "share-links"), AdminShareLinkListV1ResponseSchema);
  } catch (error) {
    return Promise.reject(error);
  }
};

export const revokeAdminShareLink = async (shareLinkId: string): Promise<void> => {
  const parsedId = AdminOpaqueIdSchema.safeParse(shareLinkId);
  if (!parsedId.success) throw new AdminApiError("INVALID_REQUEST");
  await sendJson(
    `/api/admin/share-links/${encodeURIComponent(parsedId.data)}/revoke`,
    "POST",
    {},
    AdminCreateShareLinkV1RequestSchema,
    AdminShareLinkRevokedV1ResponseSchema,
  );
};

const leadResourcePath = (leadId: string, resource = ""): string => {
  const parsedId = AdminOpaqueIdSchema.safeParse(leadId);
  if (!parsedId.success) throw new AdminApiError("INVALID_REQUEST");
  return `/api/admin/leads/${encodeURIComponent(parsedId.data)}${resource}`;
};

const idempotencyHeaders = (idempotencyKey: string): Readonly<Record<string, string>> => {
  const parsed = AdminIdempotencyKeySchema.safeParse(idempotencyKey);
  if (!parsed.success) throw new AdminApiError("INVALID_REQUEST");
  return { [ADMIN_IDEMPOTENCY_KEY_HEADER]: parsed.data };
};

export const listAdminLeads = (input: {
  readonly limit: number;
  readonly cursor: string | null;
  readonly state: AdminLeadV1Response["state"] | null;
}): Promise<AdminLeadListV1Response> => {
  const parsed = AdminLeadListV1QuerySchema.safeParse({
    limit: String(input.limit),
    cursor: input.cursor,
    state: input.state,
  });
  if (!parsed.success) return Promise.reject(new AdminApiError("INVALID_REQUEST"));
  const query = new URLSearchParams({ limit: String(parsed.data.limit) });
  if (parsed.data.cursor !== null) query.set("cursor", parsed.data.cursor);
  if (parsed.data.state !== null) query.set("state", parsed.data.state);
  return getJson(`/api/admin/leads?${query.toString()}`, AdminLeadListV1ResponseSchema);
};

/** The Lead page read: the Lead plus its stage, deposit and intake data (null when the pipeline is not readable). */
export const getAdminLead = async (
  leadId: string,
): Promise<{
  readonly lead: AdminLeadV1Response;
  readonly pipeline: AdminLeadPipelineV1 | null;
}> => {
  const { pipeline, ...lead } = await getJson(
    leadResourcePath(leadId),
    AdminLeadDetailV1ResponseSchema,
  );
  return { lead, pipeline };
};

export const createAdminLead = (
  input: AdminLeadCreateV1Request,
  idempotencyKey: string,
): Promise<AdminLeadV1Response> => {
  try {
    return sendJson(
      "/api/admin/leads",
      "POST",
      input,
      AdminLeadCreateV1RequestSchema,
      AdminLeadV1ResponseSchema,
      idempotencyHeaders(idempotencyKey),
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const updateAdminLead = (
  leadId: string,
  input: AdminLeadUpdateV1Request,
): Promise<AdminLeadV1Response> => {
  try {
    return sendJson(
      leadResourcePath(leadId),
      "PATCH",
      input,
      AdminLeadUpdateV1RequestSchema,
      AdminLeadV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const qualifyAdminLead = (
  leadId: string,
  input: AdminLeadQualifyV1Request,
  idempotencyKey: string,
): Promise<AdminLeadV1Response> => {
  try {
    return sendJson(
      leadResourcePath(leadId, "/qualification"),
      "POST",
      input,
      AdminLeadQualifyV1RequestSchema,
      AdminLeadV1ResponseSchema,
      idempotencyHeaders(idempotencyKey),
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const disqualifyAdminLead = (
  leadId: string,
  input: AdminLeadDisqualifyV1Request,
  idempotencyKey: string,
): Promise<AdminLeadV1Response> => {
  try {
    return sendJson(
      leadResourcePath(leadId, "/disqualification"),
      "POST",
      input,
      AdminLeadDisqualifyV1RequestSchema,
      AdminLeadV1ResponseSchema,
      idempotencyHeaders(idempotencyKey),
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

const customerResourcePath = (customerId: string, resource = ""): string => {
  const parsedId = AdminOpaqueIdSchema.safeParse(customerId);
  if (!parsedId.success) throw new AdminApiError("INVALID_REQUEST");
  return `/api/admin/customers/${encodeURIComponent(parsedId.data)}${resource}`;
};

const personResourcePath = (personId: string): string => {
  const parsedId = AdminOpaqueIdSchema.safeParse(personId);
  if (!parsedId.success) throw new AdminApiError("INVALID_REQUEST");
  return `/api/admin/persons/${encodeURIComponent(parsedId.data)}`;
};

export const listAdminCustomers = (input: {
  readonly limit: number;
  readonly cursor: string | null;
  readonly q: string | null;
}): Promise<AdminCustomerListV1Response> => {
  const parsed = AdminCustomerListV1QuerySchema.safeParse({
    limit: String(input.limit),
    cursor: input.cursor,
    q: input.q,
  });
  if (!parsed.success) return Promise.reject(new AdminApiError("INVALID_REQUEST"));
  const query = new URLSearchParams({ limit: String(parsed.data.limit) });
  if (parsed.data.cursor !== null) query.set("cursor", parsed.data.cursor);
  if (parsed.data.q !== null) query.set("q", parsed.data.q);
  return getJson(`/api/admin/customers?${query.toString()}`, AdminCustomerListV1ResponseSchema);
};

export const getAdminCustomer = (customerId: string): Promise<AdminCustomerDetailV1Response> => {
  try {
    return getJson(customerResourcePath(customerId), AdminCustomerDetailV1ResponseSchema);
  } catch (error) {
    return Promise.reject(error);
  }
};

export const createAdminCustomer = (
  input: AdminCustomerCreateV1Request,
  idempotencyKey: string,
): Promise<AdminCustomerDetailV1Response> => {
  try {
    return sendJson(
      "/api/admin/customers",
      "POST",
      input,
      AdminCustomerCreateV1RequestSchema,
      AdminCustomerDetailV1ResponseSchema,
      idempotencyHeaders(idempotencyKey),
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const updateAdminCustomer = (
  customerId: string,
  input: AdminCustomerUpdateV1Request,
): Promise<AdminCustomerDetailV1Response> => {
  try {
    return sendJson(
      customerResourcePath(customerId),
      "PATCH",
      input,
      AdminCustomerUpdateV1RequestSchema,
      AdminCustomerDetailV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

/** Merges mergeCustomerId into keepCustomerId (kept). Resolves with the kept Customer. */
export const mergeAdminCustomers = (
  keepCustomerId: string,
  input: AdminCustomerMergeV1Request,
): Promise<AdminCustomerDetailV1Response> => {
  try {
    return sendJson(
      customerResourcePath(keepCustomerId, "/merge"),
      "POST",
      input,
      AdminCustomerMergeV1RequestSchema,
      AdminCustomerDetailV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

/** Keeps customerId and candidateCustomerId separate ("Manter separado"). Resolves with the Customer. */
export const dismissAdminDuplicate = (
  customerId: string,
  candidateCustomerId: string,
): Promise<AdminCustomerDetailV1Response> => {
  try {
    const candidate = AdminOpaqueIdSchema.safeParse(candidateCustomerId);
    if (!candidate.success) throw new AdminApiError("INVALID_REQUEST");
    return sendJson(
      customerResourcePath(customerId, `/duplicates/${encodeURIComponent(candidate.data)}/dismiss`),
      "POST",
      {},
      AdminCustomerDuplicateDismissV1RequestSchema,
      AdminCustomerDetailV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const getAdminAgencyProfile = (): Promise<AdminAgencyProfileV1Response> =>
  getJson("/api/admin/agency/profile", AdminAgencyProfileV1ResponseSchema);

export const getAdminGatewayStatus = (): Promise<AdminGatewayStatusV1Response> =>
  getJson("/api/admin/gateway/status", AdminGatewayStatusV1ResponseSchema);

export const retryAdminGatewayDeadLetters = (): Promise<AdminGatewayRetryV1Response> =>
  sendJson(
    "/api/admin/gateway/dead-letters/retry",
    "POST",
    {},
    noBody,
    AdminGatewayRetryV1ResponseSchema,
  );

export const updateAdminAgencyProfile = (
  input: AdminAgencyProfileV1UpdateRequest,
): Promise<AdminAgencyProfileV1Response> =>
  sendJson(
    "/api/admin/agency/profile",
    "PATCH",
    input,
    AdminAgencyProfileV1UpdateRequestSchema,
    AdminAgencyProfileV1ResponseSchema,
  );

/** Marks a trip reservation CONFIRMED with its supplier reference (localizador). */
export const confirmAdminReservation = (
  tripId: string,
  reservationId: string,
  input: { readonly expectedLockVersion: string; readonly supplierReference: string },
) =>
  sendJson(
    `/api/admin/trips/${encodeURIComponent(tripId)}/reservations/${encodeURIComponent(reservationId)}/confirm`,
    "POST",
    input,
    AdminReservationConfirmRequestSchema,
    AdminReservationResponseSchema,
  );

/** Puts a CONFIRMED reservation back to pending; the stored reference is kept. */
export const unconfirmAdminReservation = (
  tripId: string,
  reservationId: string,
  input: { readonly expectedLockVersion: string },
) =>
  sendJson(
    `/api/admin/trips/${encodeURIComponent(tripId)}/reservations/${encodeURIComponent(reservationId)}/unconfirm`,
    "POST",
    input,
    AdminReservationUnconfirmRequestSchema,
    AdminReservationResponseSchema,
  );

export const markAdminLeadDepositNotReceived = (leadId: string): Promise<{ readonly ok: true }> =>
  sendJson(
    leadResourcePath(leadId, "/deposit-not-received"),
    "POST",
    {},
    noBody,
    AdminPipelineOkV1ResponseSchema,
  );

/**
 * Ready message after acceptance (POST: it mints a link). Each call mints a fresh customer link to the accepted proposal (raw links are
 * never stored), so call it when the agent asks for the message, not on every render.
 */
export const getAdminAcceptanceMessage = (leadId: string) =>
  sendJson(
    leadResourcePath(leadId, "/messages/acceptance"),
    "POST",
    {},
    noBody,
    AdminReadyMessageV1ResponseSchema,
  );

/**
 * Ready message with the trip documents link; answers 409 until the documents are published. Mints a fresh
 * link on each call.
 */
export const getAdminTripDocsMessage = (leadId: string) =>
  sendJson(
    leadResourcePath(leadId, "/messages/trip-docs"),
    "POST",
    {},
    noBody,
    AdminReadyMessageV1ResponseSchema,
  );

/** Travellers of a Lead with their documents. Needs traveller.view_sensitive (403 otherwise). */
export const getAdminLeadTravellers = (leadId: string): Promise<AdminLeadTravellersV1Response> =>
  getJson(leadResourcePath(leadId, "/travellers"), AdminLeadTravellersV1ResponseSchema);

/** Download URL of a traveller document (an attachment; open it in a new tab). */
export const adminPersonDocumentUrl = (documentId: string): string => {
  const parsed = AdminOpaqueIdSchema.safeParse(documentId);
  if (!parsed.success) throw new AdminApiError("INVALID_REQUEST");
  return `/api/admin/documents/${encodeURIComponent(parsed.data)}/download`;
};

export const getAdminTripDocuments = (tripId: string): Promise<AdminTripDocumentsV1Response> =>
  getJson(tripResourcePath(tripId, "documents"), AdminTripDocumentsV1ResponseSchema);

export const adminTripDocumentUrl = (tripId: string, documentId: string): string => {
  const parsed = AdminOpaqueIdSchema.safeParse(documentId);
  if (!parsed.success) throw new AdminApiError("INVALID_REQUEST");
  return tripResourcePath(tripId, `documents/${encodeURIComponent(parsed.data)}/download`);
};

/** Uploads one PDF, JPEG or PNG (at most 10 MB) as the raw request body. */
export const uploadAdminTripDocument = async (
  tripId: string,
  file: File,
): Promise<AdminDocumentMetaV1> => {
  const query = new URLSearchParams({ filename: file.name });
  let response: Response;
  try {
    response = await fetch(`${tripResourcePath(tripId, "documents")}?${query.toString()}`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json", "content-type": file.type },
      body: file,
    });
  } catch {
    throw new AdminApiError("NETWORK_FAILURE");
  }
  if (!response.ok) throw await errorForResponse(response);
  const parsed = AdminDocumentMetaV1Schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new AdminApiError("INVALID_RESPONSE", response.status);
  return parsed.data;
};

export const deleteAdminTripDocument = async (
  tripId: string,
  documentId: string,
): Promise<{ readonly ok: true }> => {
  const parsed = AdminOpaqueIdSchema.safeParse(documentId);
  if (!parsed.success) throw new AdminApiError("INVALID_REQUEST");
  return getJson(
    tripResourcePath(tripId, `documents/${encodeURIComponent(parsed.data)}`),
    AdminPipelineOkV1ResponseSchema,
    "DELETE",
  );
};

/** Publishes the trip documents: the answer carries the one-time link and the ready message. */
export const publishAdminTripDocuments = (
  tripId: string,
): Promise<AdminTripDocsPublishV1Response> =>
  sendJson(
    tripResourcePath(tripId, "documents/publish"),
    "POST",
    {},
    noBody,
    AdminTripDocsPublishV1ResponseSchema,
  );

export const unpublishAdminTripDocuments = (
  tripId: string,
): Promise<AdminTripDocsUnpublishV1Response> =>
  sendJson(
    tripResourcePath(tripId, "documents/unpublish"),
    "POST",
    {},
    noBody,
    AdminTripDocsUnpublishV1ResponseSchema,
  );

export const addAdminPerson = (
  customerId: string,
  input: AdminPersonCreateV1Request,
): Promise<AdminCustomerDetailV1Response> => {
  try {
    return sendJson(
      customerResourcePath(customerId, "/persons"),
      "POST",
      input,
      AdminPersonCreateV1RequestSchema,
      AdminCustomerDetailV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const updateAdminPerson = (
  personId: string,
  input: AdminPersonUpdateV1Request,
): Promise<AdminPersonV1Response> => {
  try {
    return sendJson(
      personResourcePath(personId),
      "PATCH",
      input,
      AdminPersonUpdateV1RequestSchema,
      AdminPersonV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const setAdminPersonRoles = (
  customerId: string,
  personId: string,
  input: AdminCustomerRolesV1Request,
): Promise<AdminCustomerDetailV1Response> => {
  try {
    const parsedPersonId = AdminOpaqueIdSchema.safeParse(personId);
    if (!parsedPersonId.success) throw new AdminApiError("INVALID_REQUEST");
    return sendJson(
      customerResourcePath(customerId, `/persons/${encodeURIComponent(parsedPersonId.data)}/roles`),
      "PUT",
      input,
      AdminCustomerRolesV1RequestSchema,
      AdminCustomerDetailV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const searchAdmin = (q: string): Promise<AdminSearchV1Response> => {
  const parsed = AdminSearchV1QuerySchema.safeParse({ q });
  if (!parsed.success) return Promise.reject(new AdminApiError("INVALID_REQUEST"));
  return getJson(
    `/api/admin/search?${new URLSearchParams({ q: parsed.data.q }).toString()}`,
    AdminSearchV1ResponseSchema,
  );
};

const quoteIdPath = (quoteId: string, resource = ""): string => {
  const parsedId = AdminOpaqueIdSchema.safeParse(quoteId);
  if (!parsedId.success) throw new AdminApiError("INVALID_REQUEST");
  return `/api/admin/quotes/${encodeURIComponent(parsedId.data)}${resource}`;
};

const quoteEntityPath = (kind: "quote-lines" | "quote-share-links", id: string, resource = "") => {
  const parsedId = AdminOpaqueIdSchema.safeParse(id);
  if (!parsedId.success) throw new AdminApiError("INVALID_REQUEST");
  return `/api/admin/${kind}/${encodeURIComponent(parsedId.data)}${resource}`;
};

/** Requests without a body; the empty object is accepted as-is. */
const noBody = { safeParse: (value: unknown) => ({ success: true as const, data: value }) };

export const listAdminQuotes = (input: {
  readonly state?: string;
  readonly customerId?: string;
  readonly leadId?: string;
  readonly q?: string;
  readonly cursor?: string;
  readonly limit?: number;
}): Promise<AdminQuoteListV1Response> => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  return getJson(`/api/admin/quotes?${query.toString()}`, AdminQuoteListV1ResponseSchema);
};

export const getAdminQuote = (quoteId: string): Promise<AdminQuoteDetailV1Response> =>
  getJson(quoteIdPath(quoteId), AdminQuoteDetailV1ResponseSchema);

export const createAdminQuote = (input: AdminQuoteCreateV1Request): Promise<AdminQuoteV1Response> =>
  sendJson(
    "/api/admin/quotes",
    "POST",
    input,
    AdminQuoteCreateV1RequestSchema,
    AdminQuoteV1ResponseSchema,
  );

export const updateAdminQuote = (
  quoteId: string,
  input: AdminQuoteHeaderPatchV1Request,
): Promise<AdminQuoteDetailV1Response> =>
  sendJson(
    quoteIdPath(quoteId),
    "PATCH",
    input,
    AdminQuoteHeaderPatchV1RequestSchema,
    AdminQuoteDetailV1ResponseSchema,
  );

export const addAdminQuoteLine = (
  quoteId: string,
  input: AdminQuoteAddLineV1Request,
): Promise<AdminQuoteDetailV1Response> =>
  sendJson(
    quoteIdPath(quoteId, "/lines"),
    "POST",
    input,
    AdminQuoteAddLineV1RequestSchema,
    AdminQuoteDetailV1ResponseSchema,
  );

export const updateAdminQuoteLine = (
  quoteId: string,
  lineId: string,
  input: AdminQuoteUpdateLineV1Request,
): Promise<AdminQuoteDetailV1Response> =>
  sendJson(
    `${quoteIdPath(quoteId, "/lines/")}${encodeURIComponent(AdminOpaqueIdSchema.parse(lineId))}`,
    "PATCH",
    input,
    AdminQuoteUpdateLineV1RequestSchema,
    AdminQuoteDetailV1ResponseSchema,
  );

export const deleteAdminQuoteLine = (
  quoteId: string,
  lineId: string,
  expectedLockVersion: string,
): Promise<AdminQuoteDetailV1Response> => {
  const query = new URLSearchParams({ expectedLockVersion });
  return getJson(
    `${quoteIdPath(quoteId, "/lines/")}${encodeURIComponent(AdminOpaqueIdSchema.parse(lineId))}?${query.toString()}`,
    AdminQuoteDetailV1ResponseSchema,
    "DELETE",
  );
};

export const duplicateAdminQuoteLine = (
  quoteId: string,
  lineId: string,
): Promise<AdminQuoteDetailV1Response> =>
  sendJson(
    `${quoteIdPath(quoteId, "/lines/")}${encodeURIComponent(AdminOpaqueIdSchema.parse(lineId))}/duplicate`,
    "POST",
    {},
    noBody,
    AdminQuoteDetailV1ResponseSchema,
  );

export const reorderAdminQuoteLines = (
  quoteId: string,
  input: AdminQuoteReorderV1Request,
): Promise<AdminQuoteDetailV1Response> =>
  sendJson(
    quoteIdPath(quoteId, "/line-order"),
    "PUT",
    input,
    AdminQuoteReorderV1RequestSchema,
    AdminQuoteDetailV1ResponseSchema,
  );

export const setAdminQuoteRounding = (
  quoteId: string,
  input: AdminQuoteRoundingV1Request,
): Promise<AdminQuoteDetailV1Response> =>
  sendJson(
    quoteIdPath(quoteId, "/rounding"),
    "PUT",
    input,
    AdminQuoteRoundingV1RequestSchema,
    AdminQuoteDetailV1ResponseSchema,
  );

export const shiftAdminQuoteDates = (
  quoteId: string,
  input: AdminQuoteShiftDatesV1Request,
): Promise<AdminQuoteDetailV1Response> =>
  sendJson(
    quoteIdPath(quoteId, "/shift-dates"),
    "POST",
    input,
    AdminQuoteShiftDatesV1RequestSchema,
    AdminQuoteDetailV1ResponseSchema,
  );

export const applyAdminQuoteMargin = (
  quoteId: string,
  input: AdminQuoteApplyMarginV1Request,
): Promise<AdminQuoteDetailV1Response> =>
  sendJson(
    quoteIdPath(quoteId, "/apply-margin"),
    "POST",
    input,
    AdminQuoteApplyMarginV1RequestSchema,
    AdminQuoteDetailV1ResponseSchema,
  );

export const upsertAdminQuoteDay = (
  quoteId: string,
  dayIndex: number,
  input: AdminQuoteDayV1Request,
): Promise<AdminQuoteDetailV1Response> =>
  sendJson(
    quoteIdPath(quoteId, `/days/${String(dayIndex)}`),
    "PUT",
    input,
    AdminQuoteDayV1RequestSchema,
    AdminQuoteDetailV1ResponseSchema,
  );

/** Puts one day back to its generated suggestion. */
export const resetAdminQuoteDay = (
  quoteId: string,
  dayIndex: number,
  expectedLockVersion: string,
): Promise<AdminQuoteDetailV1Response> => {
  const query = new URLSearchParams({ expectedLockVersion });
  return getJson(
    `${quoteIdPath(quoteId, `/days/${String(dayIndex)}`)}?${query.toString()}`,
    AdminQuoteDetailV1ResponseSchema,
    "DELETE",
  );
};

export const resetAdminQuoteDays = (
  quoteId: string,
  expectedLockVersion: string,
): Promise<AdminQuoteDetailV1Response> => {
  const query = new URLSearchParams({ expectedLockVersion });
  return getJson(
    `${quoteIdPath(quoteId, "/days")}?${query.toString()}`,
    AdminQuoteDetailV1ResponseSchema,
    "DELETE",
  );
};

export const sendAdminQuote = (
  quoteId: string,
  input: AdminQuoteSendV1Request,
): Promise<AdminQuoteSentV1Response> =>
  sendJson(
    quoteIdPath(quoteId, "/send"),
    "POST",
    input,
    AdminQuoteSendV1RequestSchema,
    AdminQuoteSentV1ResponseSchema,
  );

const quoteTransition = (
  quoteId: string,
  action: "revise" | "decline" | "archive",
  input: AdminQuoteExpectedVersionV1Request,
): Promise<AdminQuoteDetailV1Response> =>
  sendJson(
    quoteIdPath(quoteId, `/${action}`),
    "POST",
    input,
    AdminQuoteExpectedVersionV1RequestSchema,
    AdminQuoteDetailV1ResponseSchema,
  );

export const reviseAdminQuote = (quoteId: string, input: AdminQuoteExpectedVersionV1Request) =>
  quoteTransition(quoteId, "revise", input);

export const declineAdminQuote = (quoteId: string, input: AdminQuoteExpectedVersionV1Request) =>
  quoteTransition(quoteId, "decline", input);

export const archiveAdminQuote = (quoteId: string, input: AdminQuoteExpectedVersionV1Request) =>
  quoteTransition(quoteId, "archive", input);

export const revokeAdminQuoteShareLink = async (shareLinkId: string): Promise<void> => {
  await sendJson(
    quoteEntityPath("quote-share-links", shareLinkId, "/revoke"),
    "POST",
    {},
    noBody,
    AdminQuoteRevokedV1ResponseSchema,
  );
};

/** Pictures of a quote (prints and proposal photos). PNG, JPEG or WEBP, at most 10 MB, at most 60 per quote. */
export const listAdminQuoteImages = async (
  quoteId: string,
): Promise<readonly AdminQuoteImageV1[]> =>
  (await getJson(quoteIdPath(quoteId, "/images"), AdminQuoteImageListV1ResponseSchema)).images;

/** The URL of the picture bytes (same origin, staff cookie), for an <img> or a large view. */
export const adminQuoteImageContentUrl = (quoteId: string, imageId: string): string => {
  const parsed = AdminOpaqueIdSchema.safeParse(imageId);
  if (!parsed.success) throw new AdminApiError("INVALID_REQUEST");
  return quoteIdPath(quoteId, `/images/${encodeURIComponent(parsed.data)}/content`);
};

/** Uploads one picture as the raw request body (a pasted print is a File too). */
const uploadImageTo = async <T>(
  path: string,
  file: Blob,
  schema: SafeParseSchema<T>,
): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json", "content-type": file.type },
      body: file,
    });
  } catch {
    throw new AdminApiError("NETWORK_FAILURE");
  }
  if (!response.ok) throw await errorForResponse(response);
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new AdminApiError("INVALID_RESPONSE", response.status);
  return parsed.data;
};

/** New pictures of a quote are REFERENCE (internal) until staff mark them for the proposal. */
export const uploadAdminQuoteImage = (quoteId: string, file: Blob): Promise<AdminQuoteImageV1> =>
  uploadImageTo(quoteIdPath(quoteId, "/images"), file, AdminQuoteImageV1Schema);

/** Changes purpose, line, cover, caption or position. Absent fields keep their value; the lock version guards it. */
export const updateAdminQuoteImage = (
  quoteId: string,
  imageId: string,
  input: AdminQuoteImagePatchV1Request,
): Promise<AdminQuoteImageV1> =>
  sendJson(
    quoteIdPath(quoteId, `/images/${encodeURIComponent(AdminOpaqueIdSchema.parse(imageId))}`),
    "PATCH",
    input,
    AdminQuoteImagePatchV1RequestSchema,
    AdminQuoteImageV1Schema,
  );

/** DELETE of a picture; `expectedLockVersion` makes it a compare-and-set on that picture. */
const deleteImageAt = async (path: string, expectedLockVersion?: string): Promise<void> => {
  let response: Response;
  try {
    response = await fetch(
      `${path}${
        expectedLockVersion === undefined
          ? ""
          : `?${new URLSearchParams({ expectedLockVersion }).toString()}`
      }`,
      {
        method: "DELETE",
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json" },
      },
    );
  } catch {
    throw new AdminApiError("NETWORK_FAILURE");
  }
  if (!response.ok) throw await errorForResponse(response);
};

export const deleteAdminQuoteImage = (
  quoteId: string,
  imageId: string,
  expectedLockVersion?: string,
): Promise<void> =>
  deleteImageAt(
    quoteIdPath(quoteId, `/images/${encodeURIComponent(AdminOpaqueIdSchema.parse(imageId))}`),
    expectedLockVersion,
  );

/** Pictures of a catalog item (at most 12): the same rules as quote pictures. */
const catalogImagesPath = (itemId: string, suffix = ""): string =>
  `/api/admin/catalog/${encodeURIComponent(AdminOpaqueIdSchema.parse(itemId))}/images${suffix}`;

const catalogImagePath = (itemId: string, imageId: string): string =>
  catalogImagesPath(itemId, `/${encodeURIComponent(AdminOpaqueIdSchema.parse(imageId))}`);

export const listAdminCatalogImages = async (
  itemId: string,
): Promise<readonly AdminCatalogImageV1[]> =>
  (await getJson(catalogImagesPath(itemId), AdminCatalogImageListV1ResponseSchema)).images;

export const adminCatalogImageContentUrl = (itemId: string, imageId: string): string =>
  `${catalogImagePath(itemId, imageId)}/content`;

export const uploadAdminCatalogImage = (itemId: string, file: Blob): Promise<AdminCatalogImageV1> =>
  uploadImageTo(catalogImagesPath(itemId), file, AdminCatalogImageV1Schema);

export const updateAdminCatalogImage = (
  itemId: string,
  imageId: string,
  input: AdminCatalogImagePatchV1Request,
): Promise<AdminCatalogImageV1> =>
  sendJson(
    catalogImagePath(itemId, imageId),
    "PATCH",
    input,
    AdminCatalogImagePatchV1RequestSchema,
    AdminCatalogImageV1Schema,
  );

export const deleteAdminCatalogImage = (
  itemId: string,
  imageId: string,
  expectedLockVersion?: string,
): Promise<void> => deleteImageAt(catalogImagePath(itemId, imageId), expectedLockVersion);

/** A catalog item was picked into an existing line: its pictures are copied into the proposal. */
export const addAdminCatalogImagesToQuoteLine = (
  quoteId: string,
  lineId: string,
  catalogItemId: string,
): Promise<{
  readonly imagesAdded: number;
  readonly imagesSkipped: number;
  readonly imagesUnavailable: boolean;
}> =>
  sendJson(
    `${quoteIdPath(quoteId, "/lines/")}${encodeURIComponent(AdminOpaqueIdSchema.parse(lineId))}/catalog-images`,
    "POST",
    { catalogItemId },
    AdminQuoteLineCatalogImagesV1RequestSchema,
    AdminCatalogImagesCopiedV1ResponseSchema,
  );

export const convertAdminQuoteToTrip = (quoteId: string): Promise<{ readonly tripId: string }> =>
  sendJson(
    quoteIdPath(quoteId, "/convert-to-trip"),
    "POST",
    {},
    noBody,
    AdminQuoteConvertedV1ResponseSchema,
  );

export const listAdminLeadQuotes = (
  leadId: string,
): Promise<{ readonly items: AdminQuoteV1Response[] }> =>
  getJson(leadResourcePath(leadId, "/quotes"), AdminLeadQuotesV1ResponseSchema);

/** Catalog (catalogo): reusable service lines. Money is a string of minor units, supplier data is internal. */
export const listAdminCatalogItems = (input: {
  readonly q?: string;
  readonly category?: string;
  readonly limit?: number;
}): Promise<AdminCatalogListV1Response> => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  return getJson(`/api/admin/catalog?${query.toString()}`, AdminCatalogListV1ResponseSchema);
};

export const listAdminCatalogSuppliers = (q?: string): Promise<{ readonly items: string[] }> => {
  const query = q === undefined || q === "" ? "" : `?${new URLSearchParams({ q }).toString()}`;
  return getJson(`/api/admin/catalog/suppliers${query}`, AdminCatalogSuppliersV1ResponseSchema);
};

/** Hotel and place search (OpenStreetMap). Free-text only; upstream failures answer 502 LOOKUP_UNAVAILABLE. */
export const searchAdminPlaces = (input: {
  readonly q: string;
  readonly kind?: "hotel" | "place";
}): Promise<AdminPlaceSearchV1Response> => {
  const query = new URLSearchParams({ q: input.q, kind: input.kind ?? "place" });
  return getJson(`/api/admin/places/search?${query.toString()}`, AdminPlaceSearchV1ResponseSchema);
};

/** Stars and website of a place picked from a hotel search (best effort: nulls when OpenStreetMap has none). */
export const getAdminPlaceDetails = (osmId: string): Promise<AdminPlaceDetailsV1Response> =>
  getJson(
    `/api/admin/places/details?${new URLSearchParams({ osmId }).toString()}`,
    AdminPlaceDetailsV1ResponseSchema,
  );

/** Free photos (Wikimedia Commons) for a place name. Only free licences; attribution comes with each one. */
export const searchAdminPlacePhotos = (q: string): Promise<AdminPlacePhotoSearchV1Response> =>
  getJson(
    `/api/admin/places/photos?${new URLSearchParams({ q }).toString()}`,
    AdminPlacePhotoSearchV1ResponseSchema,
  );

/** Same-origin address of a photo thumbnail: the server fetches it, so the browser never calls Wikimedia. */
export const placePhotoThumbPath = (fileTitle: string): string =>
  `/api/admin/places/photos/thumb?${new URLSearchParams({ fileTitle }).toString()}`;

/** Imports a free Commons picture into a quote as a PROPOSAL picture, with its credits. */
export const importAdminCommonsImage = (
  quoteId: string,
  fileTitle: string,
): Promise<AdminQuoteImageV1> =>
  sendJson(
    `/api/admin/quotes/${encodeURIComponent(quoteId)}/images/from-commons`,
    "POST",
    { fileTitle },
    AdminCommonsImportV1RequestSchema,
    AdminQuoteImageV1Schema,
  );

/** Free Pixabay photos (primary source) for a place name. 503 PIXABAY_NOT_CONFIGURED when the key file is missing. */
export const searchAdminPixabayPhotos = (q: string): Promise<AdminPixabaySearchV1Response> =>
  getJson(
    `/api/admin/places/pixabay?${new URLSearchParams({ q }).toString()}`,
    AdminPixabaySearchV1ResponseSchema,
  );

/** Same-origin address of a Pixabay thumbnail: the server fetches it, so the browser never calls Pixabay. */
export const placePixabayThumbPath = (id: number): string =>
  `/api/admin/places/pixabay/thumb?${new URLSearchParams({ id: String(id) }).toString()}`;

/** Imports a Pixabay photo into a quote as a PROPOSAL picture; the server finds it again by id and downloads it. */
export const importAdminPixabayImage = (
  quoteId: string,
  pixabayId: number,
): Promise<AdminQuoteImageV1> =>
  sendJson(
    quoteIdPath(quoteId, "/images/from-pixabay"),
    "POST",
    { pixabayId },
    AdminPixabayImportV1RequestSchema,
    AdminQuoteImageV1Schema,
  );

/** The same for a catalog item. */
export const importAdminPixabayCatalogImage = (
  itemId: string,
  pixabayId: number,
): Promise<AdminCatalogImageV1> =>
  sendJson(
    catalogImagesPath(itemId, "/from-pixabay"),
    "POST",
    { pixabayId },
    AdminPixabayImportV1RequestSchema,
    AdminCatalogImageV1Schema,
  );

/** Imports a free Commons picture into a catalog item, with its credits. */
export const importAdminCommonsCatalogImage = (
  itemId: string,
  fileTitle: string,
): Promise<AdminCatalogImageV1> =>
  sendJson(
    catalogImagesPath(itemId, "/from-commons"),
    "POST",
    { fileTitle },
    AdminCommonsImportV1RequestSchema,
    AdminCatalogImageV1Schema,
  );

/** Catalog item (accommodation) from a place found by the search. */
export const createAdminCatalogItemFromPlace = (
  input: AdminCatalogFromPlaceV1Request,
): Promise<AdminCatalogItemV1Response> =>
  sendJson(
    "/api/admin/catalog/from-place",
    "POST",
    input,
    AdminCatalogFromPlaceV1RequestSchema,
    AdminCatalogItemV1ResponseSchema,
  );

export const createAdminCatalogItem = (
  input: AdminCatalogCreateV1Request,
): Promise<AdminCatalogItemV1Response> =>
  sendJson(
    "/api/admin/catalog",
    "POST",
    input,
    AdminCatalogCreateV1RequestSchema,
    AdminCatalogItemV1ResponseSchema,
  );

export const updateAdminCatalogItem = (
  itemId: string,
  input: AdminCatalogUpdateV1Request,
): Promise<AdminCatalogItemV1Response> =>
  sendJson(
    `/api/admin/catalog/${encodeURIComponent(AdminOpaqueIdSchema.parse(itemId))}`,
    "PUT",
    input,
    AdminCatalogUpdateV1RequestSchema,
    AdminCatalogItemV1ResponseSchema,
  );

export const archiveAdminCatalogItem = (
  itemId: string,
  expectedLockVersion: string,
): Promise<AdminCatalogItemV1Response> =>
  sendJson(
    `/api/admin/catalog/${encodeURIComponent(AdminOpaqueIdSchema.parse(itemId))}/archive`,
    "POST",
    { expectedLockVersion },
    AdminCatalogArchiveV1RequestSchema,
    AdminCatalogItemV1ResponseSchema,
  );

/** Saves a quote line as a catalog item ("Guardar no catálogo"). */
export const saveAdminQuoteLineToCatalog = (
  quoteId: string,
  lineId: string,
): Promise<AdminCatalogItemV1Response> =>
  sendJson(
    `${quoteIdPath(quoteId, "/lines/")}${encodeURIComponent(AdminOpaqueIdSchema.parse(lineId))}/save-to-catalog`,
    "POST",
    {},
    noBody,
    AdminCatalogItemV1ResponseSchema,
  );

/** Fills a new line from a catalog item; the sheet is BASE or OPTION. */
export const addAdminQuoteLineFromCatalog = (
  quoteId: string,
  input: { readonly catalogItemId: string; readonly sheet: "BASE" | "OPTION" },
): Promise<AdminQuoteDetailV1Response> =>
  sendJson(
    quoteIdPath(quoteId, "/lines/from-catalog"),
    "POST",
    input,
    AdminQuoteAddLineFromCatalogV1RequestSchema,
    AdminQuoteDetailV1ResponseSchema,
  );

/** A new DRAFT copy of a quote; leadId absent keeps the same lead. */
export const duplicateAdminQuote = (
  quoteId: string,
  input: { readonly leadId?: string | null } = {},
): Promise<AdminQuoteDetailV1Response> =>
  sendJson(
    quoteIdPath(quoteId, "/duplicate"),
    "POST",
    input,
    AdminQuoteDuplicateV1RequestSchema,
    AdminQuoteDetailV1ResponseSchema,
  );

export const saveAdminQuoteAsTemplate = (
  quoteId: string,
  input: { readonly name: string },
): Promise<AdminQuoteTemplateV1Response> =>
  sendJson(
    quoteIdPath(quoteId, "/save-as-template"),
    "POST",
    input,
    AdminQuoteSaveTemplateV1RequestSchema,
    AdminQuoteTemplateV1ResponseSchema,
  );

export const listAdminQuoteTemplates = (): Promise<AdminQuoteTemplateListV1Response> =>
  getJson("/api/admin/quote-templates", AdminQuoteTemplateListV1ResponseSchema);

export const archiveAdminQuoteTemplate = (
  templateId: string,
): Promise<{ readonly archived: true }> =>
  sendJson(
    `/api/admin/quote-templates/${encodeURIComponent(AdminOpaqueIdSchema.parse(templateId))}/archive`,
    "POST",
    {},
    noBody,
    AdminQuoteTemplateArchivedV1ResponseSchema,
  );

/** A new DRAFT for a lead; line dates follow the lead's trip start plus each template offset. */
export const createAdminQuoteFromTemplate = (input: {
  readonly templateId: string;
  readonly leadId: string;
}): Promise<AdminQuoteDetailV1Response> =>
  sendJson(
    "/api/admin/quotes/from-template",
    "POST",
    input,
    AdminQuoteFromTemplateV1RequestSchema,
    AdminQuoteDetailV1ResponseSchema,
  );

const PIPELINE_BASE = "/api/admin/pipeline";

const pipelineStageIdPath = (stageId: string, resource = ""): string => {
  const parsedId = AdminOpaqueIdSchema.safeParse(stageId);
  if (!parsedId.success) throw new AdminApiError("INVALID_REQUEST");
  return `${PIPELINE_BASE}/stages/${encodeURIComponent(parsedId.data)}${resource}`;
};

const pipelineLostReasonIdPath = (reasonId: string): string => {
  const parsedId = AdminOpaqueIdSchema.safeParse(reasonId);
  if (!parsedId.success) throw new AdminApiError("INVALID_REQUEST");
  return `${PIPELINE_BASE}/lost-reasons/${encodeURIComponent(parsedId.data)}/archive`;
};

/** Kanban board: stages in order, each with its cards. Filters are exact text, never patterns. */
export const getAdminPipelineBoard = (
  input: AdminPipelineBoardV1Query = {},
): Promise<AdminPipelineBoardV1Response> => {
  try {
    const parsed = AdminPipelineBoardV1QuerySchema.safeParse(input);
    if (!parsed.success) return Promise.reject(new AdminApiError("INVALID_REQUEST"));
    const query = new URLSearchParams();
    if (parsed.data.q !== undefined) query.set("q", parsed.data.q);
    if (parsed.data.tag !== undefined) query.set("tag", parsed.data.tag);
    const suffix = query.toString() === "" ? "" : `?${query.toString()}`;
    return getJson(`${PIPELINE_BASE}/board${suffix}`, AdminPipelineBoardV1ResponseSchema);
  } catch (error) {
    return Promise.reject(error);
  }
};

/** Moves a card. Send the card's lockVersion from the board; a STALE reply means reload and retry. */
export const moveAdminLead = (
  leadId: string,
  input: AdminPipelineMoveV1Request,
): Promise<{ readonly ok: true }> => {
  try {
    return sendJson(
      leadResourcePath(leadId, "/move"),
      "POST",
      input,
      AdminPipelineMoveV1RequestSchema,
      AdminPipelineOkV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const markAdminLeadLost = (
  leadId: string,
  input: AdminPipelineLostV1Request,
): Promise<{ readonly ok: true }> => {
  try {
    return sendJson(
      leadResourcePath(leadId, "/lost"),
      "POST",
      input,
      AdminPipelineLostV1RequestSchema,
      AdminPipelineOkV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const markAdminLeadDepositReceived = (leadId: string): Promise<{ readonly ok: true }> => {
  try {
    return sendJson(
      leadResourcePath(leadId, "/deposit-received"),
      "POST",
      {},
      noBody,
      AdminPipelineOkV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const listAdminPipelineStages = (): Promise<AdminPipelineStagesV1Response> =>
  getJson(`${PIPELINE_BASE}/stages`, AdminPipelineStagesV1ResponseSchema);

/**
 * Creates a stage (no stageId and no expectedLockVersion) or updates one (both from the list).
 * Resolves with the stage id.
 */
export const saveAdminPipelineStage = (
  input: AdminPipelineStageUpsertV1Request,
): Promise<{ readonly id: string }> => {
  try {
    return sendJson(
      `${PIPELINE_BASE}/stages`,
      "PUT",
      input,
      AdminPipelineStageUpsertV1RequestSchema,
      AdminPipelineIdV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const archiveAdminPipelineStage = (stageId: string): Promise<{ readonly ok: true }> => {
  try {
    return sendJson(
      pipelineStageIdPath(stageId, "/archive"),
      "POST",
      {},
      noBody,
      AdminPipelineOkV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const listAdminPipelineAutomations = (): Promise<AdminPipelineAutomationsV1Response> =>
  getJson(`${PIPELINE_BASE}/automations`, AdminPipelineAutomationsV1ResponseSchema);

/** Points an event at a stage; null clears the target. */
export const setAdminPipelineAutomation = (
  event: AdminPipelineEvent,
  stageId: string | null,
): Promise<{ readonly ok: true }> => {
  try {
    const parsedEvent = AdminPipelineEventSchema.safeParse(event);
    if (!parsedEvent.success) return Promise.reject(new AdminApiError("INVALID_REQUEST"));
    return sendJson(
      `${PIPELINE_BASE}/automations/${encodeURIComponent(parsedEvent.data)}`,
      "PUT",
      { stageId },
      AdminPipelineAutomationSetV1RequestSchema,
      AdminPipelineOkV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const listAdminLostReasons = (): Promise<AdminPipelineLostReasonsV1Response> =>
  getJson(`${PIPELINE_BASE}/lost-reasons`, AdminPipelineLostReasonsV1ResponseSchema);

/** Creates a lost reason (no reasonId, no expectedLockVersion) or updates one. Resolves with its id. */
export const saveAdminLostReason = (
  input: AdminPipelineLostReasonUpsertV1Request,
): Promise<{ readonly id: string }> => {
  try {
    return sendJson(
      `${PIPELINE_BASE}/lost-reasons`,
      "PUT",
      input,
      AdminPipelineLostReasonUpsertV1RequestSchema,
      AdminPipelineIdV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const archiveAdminLostReason = (reasonId: string): Promise<{ readonly ok: true }> => {
  try {
    return sendJson(
      pipelineLostReasonIdPath(reasonId),
      "POST",
      {},
      noBody,
      AdminPipelineOkV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

const REQUEST_FORMS_BASE = "/api/admin/forms";

const requestFormIdPath = (formId: string, resource = ""): string => {
  const parsedId = AdminOpaqueIdSchema.safeParse(formId);
  if (!parsedId.success) throw new AdminApiError("INVALID_REQUEST");
  return `${REQUEST_FORMS_BASE}/${encodeURIComponent(parsedId.data)}${resource}`;
};

/** Request forms (Pedidos): every form with its title, acceptance and latest version. */
export const adminListRequestForms = (): Promise<AdminRequestFormsV1Response> =>
  getJson(REQUEST_FORMS_BASE, AdminRequestFormsV1ResponseSchema);

/** Creates a form with the standard draft. Resolves with the new form id. */
export const adminCreateRequestForm = (
  input: AdminRequestFormCreateV1Request,
): Promise<{ readonly formId: string }> => {
  try {
    return sendJson(
      REQUEST_FORMS_BASE,
      "POST",
      input,
      AdminRequestFormCreateV1RequestSchema,
      AdminRequestFormIdV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

export const adminGetRequestForm = (formId: string): Promise<AdminRequestFormV1Response> => {
  try {
    return getJson(requestFormIdPath(formId), AdminRequestFormV1ResponseSchema);
  } catch (error) {
    return Promise.reject(error);
  }
};

/** Saves the draft. A STALE reply means someone else saved first: reload the form and merge. */
export const adminSaveRequestFormDraft = (
  formId: string,
  input: AdminRequestFormDraftUpdateV1Request,
): Promise<AdminRequestFormV1Response> => {
  try {
    return sendJson(
      requestFormIdPath(formId, "/draft"),
      "PUT",
      input,
      AdminRequestFormDraftUpdateV1RequestSchema,
      AdminRequestFormV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

/** Publishes the saved draft as the next immutable version. */
export const adminPublishRequestForm = (
  formId: string,
  input: AdminRequestFormLockV1Request,
): Promise<AdminRequestFormV1Response> => {
  try {
    return sendJson(
      requestFormIdPath(formId, "/publish"),
      "POST",
      input,
      AdminRequestFormLockV1RequestSchema,
      AdminRequestFormV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};

/** Stops accepting submissions. Published versions are kept. */
export const adminUnpublishRequestForm = (
  formId: string,
  input: AdminRequestFormLockV1Request,
): Promise<AdminRequestFormV1Response> => {
  try {
    return sendJson(
      requestFormIdPath(formId, "/unpublish"),
      "POST",
      input,
      AdminRequestFormLockV1RequestSchema,
      AdminRequestFormV1ResponseSchema,
    );
  } catch (error) {
    return Promise.reject(error);
  }
};
