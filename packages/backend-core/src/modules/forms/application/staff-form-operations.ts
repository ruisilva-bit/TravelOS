import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
import type { StaffPermissionId } from "../../../staff-access/permission-registry.js";
import { asOpaqueId, type OpaqueId } from "../../../shared-kernel/opaque-id.js";
import {
  authorizeOperation,
  type StaffAuthorizationDependencies,
} from "../../trip-operations/application/staff-trip-operations.js";
import {
  InputValidationError,
  OptimisticConflictError,
} from "../../trip-operations/application/trip-slice.js";
import {
  REQUEST_FORM_SLUG,
  type RequestFormDetail,
  type RequestFormDraft,
  type RequestFormSummary,
} from "../domain/request-form.js";

/** Every request form operation is an agency settings operation. */
export const REQUEST_FORM_PERMISSION_REQUIREMENTS = Object.freeze({
  MANAGE: Object.freeze(["agency.manage_settings"] as const satisfies readonly StaffPermissionId[]),
});

export const REQUEST_FORM_LOCK_VERSION_MAXIMUM = 2_147_483_647n;

export type RequestFormCreateOutcome = "CREATED" | "SLUG_TAKEN";
export type RequestFormWriteOutcome = "UPDATED" | "STALE" | "NOT_FOUND";
export type RequestFormPublishOutcome = "PUBLISHED" | "STALE" | "NOT_FOUND";
export type RequestFormUnpublishOutcome =
  "UNPUBLISHED" | "UNCHANGED" | "NOT_PUBLISHED" | "STALE" | "NOT_FOUND";

/** Persistence port. Each write is a protected database function; the adapter re-checks authorization. */
export interface RequestFormRepository {
  listForms(
    agencyId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<RequestFormSummary[]>;
  readForm(
    agencyId: OpaqueId,
    formId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<RequestFormDetail | null>;
  createForm(
    agencyId: OpaqueId,
    formId: OpaqueId,
    slug: string,
    draft: RequestFormDraft,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<RequestFormCreateOutcome>;
  updateDraft(
    agencyId: OpaqueId,
    formId: OpaqueId,
    expectedLockVersion: bigint,
    draft: RequestFormDraft,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<RequestFormWriteOutcome>;
  publish(
    agencyId: OpaqueId,
    formId: OpaqueId,
    expectedLockVersion: bigint,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<RequestFormPublishOutcome>;
  unpublish(
    agencyId: OpaqueId,
    formId: OpaqueId,
    expectedLockVersion: bigint,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<RequestFormUnpublishOutcome>;
}

export interface StaffRequestFormOperationsDependencies extends StaffAuthorizationDependencies {
  readonly repository: RequestFormRepository;
  /**
   * The FormDraftV1 contract, supplied by the composition root: this module cannot import the zod schema.
   * Publish refuses a draft this returns false for, before any database write.
   */
  readonly isPublishableDraft: (draft: unknown) => boolean;
}

export class RequestFormNotFoundError extends Error {
  readonly code = "REQUEST_FORM_NOT_FOUND" as const;

  constructor() {
    super("Request form not found");
    this.name = "RequestFormNotFoundError";
  }
}

export class RequestFormSlugTakenError extends Error {
  readonly code = "SLUG_TAKEN" as const;

  constructor() {
    super("Request form slug is already used");
    this.name = "RequestFormSlugTakenError";
  }
}

export class RequestFormNotPublishedError extends Error {
  readonly code = "NOT_PUBLISHED" as const;

  constructor() {
    super("Request form has no published version");
    this.name = "RequestFormNotPublishedError";
  }
}

export interface StaffRequestFormOperations {
  listForms(cookieHeader: unknown): Promise<RequestFormSummary[]>;
  getForm(cookieHeader: unknown, formId: OpaqueId): Promise<RequestFormDetail>;
  createForm(
    cookieHeader: unknown,
    input: { readonly formId: OpaqueId; readonly slug: string; readonly draft: RequestFormDraft },
  ): Promise<OpaqueId>;
  updateDraft(
    cookieHeader: unknown,
    formId: OpaqueId,
    input: { readonly expectedLockVersion: bigint; readonly draft: RequestFormDraft },
  ): Promise<RequestFormDetail>;
  publish(
    cookieHeader: unknown,
    formId: OpaqueId,
    input: { readonly expectedLockVersion: bigint },
  ): Promise<RequestFormDetail>;
  unpublish(
    cookieHeader: unknown,
    formId: OpaqueId,
    input: { readonly expectedLockVersion: bigint },
  ): Promise<RequestFormDetail>;
}

const validateLockVersion = (value: unknown): bigint => {
  if (typeof value !== "bigint" || value < 1n || value > REQUEST_FORM_LOCK_VERSION_MAXIMUM) {
    throw new InputValidationError("Request form expected lock version is invalid");
  }
  return value;
};

const validateDraft = (value: unknown): RequestFormDraft => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new InputValidationError("Request form draft must be an object");
  }
  return value as RequestFormDraft;
};

const validateSlug = (value: unknown): string => {
  if (typeof value !== "string" || !REQUEST_FORM_SLUG.test(value)) {
    throw new InputValidationError("Request form slug is invalid");
  }
  return value;
};

export const createStaffRequestFormOperations = (
  dependencies: StaffRequestFormOperationsDependencies,
): StaffRequestFormOperations => {
  const { repository } = dependencies;

  const authorize = async (cookieHeader: unknown) => {
    const authorization = await authorizeOperation(
      dependencies,
      cookieHeader,
      null,
      REQUEST_FORM_PERMISSION_REQUIREMENTS.MANAGE,
    );
    return {
      agencyId: asOpaqueId(authorization.session.agencyId),
      authorization,
    };
  };

  const requireDetail = async (
    agencyId: OpaqueId,
    formId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<RequestFormDetail> => {
    const detail = await repository.readForm(agencyId, formId, authorization);
    if (detail === null) throw new RequestFormNotFoundError();
    return detail;
  };

  return {
    async listForms(cookieHeader) {
      const { agencyId, authorization } = await authorize(cookieHeader);
      return repository.listForms(agencyId, authorization);
    },

    async getForm(cookieHeader, formId) {
      const { agencyId, authorization } = await authorize(cookieHeader);
      return requireDetail(agencyId, formId, authorization);
    },

    async createForm(cookieHeader, input) {
      const slug = validateSlug(input.slug);
      const draft = validateDraft(input.draft);
      const { agencyId, authorization } = await authorize(cookieHeader);
      const outcome = await repository.createForm(
        agencyId,
        input.formId,
        slug,
        draft,
        authorization,
      );
      if (outcome === "SLUG_TAKEN") throw new RequestFormSlugTakenError();
      return input.formId;
    },

    async updateDraft(cookieHeader, formId, input) {
      const expectedLockVersion = validateLockVersion(input.expectedLockVersion);
      const draft = validateDraft(input.draft);
      const { agencyId, authorization } = await authorize(cookieHeader);
      const outcome = await repository.updateDraft(
        agencyId,
        formId,
        expectedLockVersion,
        draft,
        authorization,
      );
      if (outcome === "NOT_FOUND") throw new RequestFormNotFoundError();
      if (outcome === "STALE") throw new OptimisticConflictError();
      return requireDetail(agencyId, formId, authorization);
    },

    async publish(cookieHeader, formId, input) {
      const expectedLockVersion = validateLockVersion(input.expectedLockVersion);
      const { agencyId, authorization } = await authorize(cookieHeader);
      // Re-validate the stored draft with the FormDraftV1 contract before the publish writes a version.
      const current = await requireDetail(agencyId, formId, authorization);
      if (current.lockVersion !== expectedLockVersion) throw new OptimisticConflictError();
      if (!dependencies.isPublishableDraft(current.draft)) {
        throw new InputValidationError("Request form draft is not publishable");
      }
      const outcome = await repository.publish(
        agencyId,
        formId,
        expectedLockVersion,
        authorization,
      );
      if (outcome === "NOT_FOUND") throw new RequestFormNotFoundError();
      if (outcome === "STALE") throw new OptimisticConflictError();
      return requireDetail(agencyId, formId, authorization);
    },

    async unpublish(cookieHeader, formId, input) {
      const expectedLockVersion = validateLockVersion(input.expectedLockVersion);
      const { agencyId, authorization } = await authorize(cookieHeader);
      const outcome = await repository.unpublish(
        agencyId,
        formId,
        expectedLockVersion,
        authorization,
      );
      if (outcome === "NOT_FOUND") throw new RequestFormNotFoundError();
      if (outcome === "STALE") throw new OptimisticConflictError();
      if (outcome === "NOT_PUBLISHED") throw new RequestFormNotPublishedError();
      return requireDetail(agencyId, formId, authorization);
    },
  };
};
