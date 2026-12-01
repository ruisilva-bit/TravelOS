import { describe, expect, it, vi } from "vitest";

import {
  InputValidationError,
  OptimisticConflictError,
  asOpaqueId,
  createStaffRequestFormOperations,
  type RequestFormDetail,
  type RequestFormRepository,
  type StaffPermissionId,
} from "../../src/index.js";

const agencyId = asOpaqueId("abcdef12-3456-7abc-8def-000000000101");
const formId = asOpaqueId("abcdef12-3456-7abc-8def-000000000102");
const nowEpochMs = Date.parse("2026-11-30T12:00:00.000Z");
const session = {
  sessionId: "staff-session-forms",
  staffPrincipalId: "staff-principal-forms",
  agencyId,
  authorizationEpoch: 1n,
  expiresAtEpochMs: nowEpochMs + 60_000,
  recentMfaVerifiedAtEpochMs: null,
};
const cookie = "staff-session-cookie";

const detail = (overrides: Partial<RequestFormDetail> = {}): RequestFormDetail => ({
  formId,
  slug: "pedido-viagem",
  isAccepting: false,
  latestVersion: 0,
  lockVersion: 3n,
  draft: { title: "Pedido de viagem" },
  publishedVersion: null,
  ...overrides,
});

const makeOperations = (
  permissions: readonly StaffPermissionId[],
  isPublishableDraft: (draft: unknown) => boolean,
) => {
  const repository = {
    listForms: vi.fn(async () => []),
    readForm: vi.fn(async () => detail()),
    createForm: vi.fn(),
    updateDraft: vi.fn(),
    publish: vi.fn(async () => "PUBLISHED" as const),
    unpublish: vi.fn(),
  } satisfies Record<keyof RequestFormRepository, unknown>;
  const operations = createStaffRequestFormOperations({
    repository: repository as unknown as RequestFormRepository,
    authorizationRepository: {
      getStaffAuthorizationSnapshot: vi.fn(async () => ({
        staffPrincipalId: session.staffPrincipalId,
        agencyId,
        membershipState: "ACTIVE" as const,
        authorizationEpoch: session.authorizationEpoch,
        assignments: permissions.map((permissionId) => ({
          agencyId,
          permissionId,
          scopeKind: "AGENCY" as const,
          organizationUnitId: null,
          accessLevel: "ALL" as const,
          active: true,
        })),
      })),
    },
    sessionResolver: { resolveStaffSession: vi.fn(async () => session) },
    nowEpochMs: () => nowEpochMs,
    isPublishableDraft,
  } as Parameters<typeof createStaffRequestFormOperations>[0]);
  return { operations, repository };
};

describe("request form publish", () => {
  it("re-validates the stored draft and refuses to publish one the contract rejects, writing nothing", async () => {
    const { operations, repository } = makeOperations(["agency.manage_settings"], () => false);
    await expect(
      operations.publish(cookie, formId, { expectedLockVersion: 3n }),
    ).rejects.toBeInstanceOf(InputValidationError);
    expect(repository.publish).not.toHaveBeenCalled();
  });

  it("publishes a draft the contract accepts", async () => {
    const isPublishableDraft = vi.fn(() => true);
    const { operations, repository } = makeOperations(
      ["agency.manage_settings"],
      isPublishableDraft,
    );
    await operations.publish(cookie, formId, { expectedLockVersion: 3n });
    expect(isPublishableDraft).toHaveBeenCalledWith({ title: "Pedido de viagem" });
    expect(repository.publish).toHaveBeenCalledWith(agencyId, formId, 3n, expect.anything());
  });

  it("a stale lock version is a conflict and publishes nothing", async () => {
    const { operations, repository } = makeOperations(["agency.manage_settings"], () => true);
    await expect(
      operations.publish(cookie, formId, { expectedLockVersion: 2n }),
    ).rejects.toBeInstanceOf(OptimisticConflictError);
    expect(repository.publish).not.toHaveBeenCalled();
  });
});
