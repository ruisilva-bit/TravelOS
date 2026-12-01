import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  OptimisticConflictError,
  RequestFormNotFoundError,
  RequestFormNotPublishedError,
  RequestFormSlugTakenError,
  StaffAuthorizationError,
  createStaffRequestFormOperations,
  type StaffRequestFormOperations,
} from "../../packages/backend-core/src/index.js";
import {
  createPostgresRequestFormRepository,
  createStaffAccessRepository,
  createUuidV7,
  type PostgresPersistence,
} from "../../packages/database/src/index.js";
import {
  defaultRequestFormDraft,
  FormDraftV1Schema,
} from "../../packages/contracts/src/forms/form-definition-v1.js";
import {
  createOwnerClient,
  createStaff,
  registrySessionResolver,
  type StaffSessionRegistry,
} from "./helpers/postgres.js";
import {
  agencyId,
  databaseName,
  persistence as tripFixturePersistence,
  queryAsOwner,
  queryErrorCode,
  setupTripFixtures,
  teardownTripFixtures,
} from "./helpers/trip-fixtures.js";

const sessions: StaffSessionRegistry = new Map();
const sessionResolver = registrySessionResolver(sessions);

let operations: StaffRequestFormOperations;
let managerCookie: string;
let viewerCookie: string;

beforeAll(async () => {
  await setupTripFixtures("travelos_agency");
  const persistence = tripFixturePersistence as PostgresPersistence<Record<string, never>>;
  const owner = await createOwnerClient(databaseName);
  managerCookie = (
    await createStaff(owner, sessions, "form-manager", ["agency.manage_settings"], {
      agencyId: agencyId as string,
    })
  ).cookie;
  viewerCookie = (
    await createStaff(owner, sessions, "form-viewer", ["agency.view"], {
      agencyId: agencyId as string,
    })
  ).cookie;
  await owner.end();
  operations = createStaffRequestFormOperations({
    repository: createPostgresRequestFormRepository(persistence),
    authorizationRepository: createStaffAccessRepository(persistence),
    sessionResolver,
    isPublishableDraft: (draft) => FormDraftV1Schema.safeParse(draft).success,
  });
});

afterAll(async () => {
  await teardownTripFixtures();
});

const SLUG = "pedido-viagem";

describe.sequential("configurable request forms (0008)", () => {
  const formId = createUuidV7();

  it("denies a viewer without agency.manage_settings", async () => {
    await expect(operations.listForms(viewerCookie)).rejects.toBeInstanceOf(
      StaffAuthorizationError,
    );
    await expect(
      operations.createForm(viewerCookie, {
        formId: createUuidV7(),
        slug: "negado",
        draft: defaultRequestFormDraft("Negado"),
      }),
    ).rejects.toBeInstanceOf(StaffAuthorizationError);
  });

  it("creates a form from the default draft with no published version", async () => {
    expect(
      await operations.createForm(managerCookie, {
        formId,
        slug: SLUG,
        draft: defaultRequestFormDraft("Pedido de viagem"),
      }),
    ).toBe(formId);

    const form = await operations.getForm(managerCookie, formId);
    expect(form).toMatchObject({
      formId,
      slug: SLUG,
      isAccepting: false,
      latestVersion: 0,
      lockVersion: 1n,
      publishedVersion: null,
    });
    expect(form.draft).toMatchObject({ title: "Pedido de viagem" });
  });

  it("lists the form with its title and rejects a second form with the same slug", async () => {
    const forms = await operations.listForms(managerCookie);
    expect(forms).toEqual([
      expect.objectContaining({ formId, slug: SLUG, title: "Pedido de viagem", latestVersion: 0 }),
    ]);
    await expect(
      operations.createForm(managerCookie, {
        formId: createUuidV7(),
        slug: SLUG,
        draft: defaultRequestFormDraft("Outro"),
      }),
    ).rejects.toBeInstanceOf(RequestFormSlugTakenError);
  });

  it("rejects an invalid slug before reaching the database", async () => {
    await expect(
      operations.createForm(managerCookie, {
        formId: createUuidV7(),
        slug: "Com Espaços",
        draft: defaultRequestFormDraft("X"),
      }),
    ).rejects.toThrow("Request form slug is invalid");
  });

  it("saves a draft under compare-and-swap and refuses a stale lock version", async () => {
    const draft = {
      ...defaultRequestFormDraft("Pedido de viagem"),
      intro: "Diga-nos para onde quer ir.",
    };
    await expect(
      operations.updateDraft(managerCookie, formId, { expectedLockVersion: 99n, draft }),
    ).rejects.toBeInstanceOf(OptimisticConflictError);

    const saved = await operations.updateDraft(managerCookie, formId, {
      expectedLockVersion: 1n,
      draft,
    });
    expect(saved).toMatchObject({
      lockVersion: 2n,
      draft: { intro: "Diga-nos para onde quer ir." },
    });
  });

  it("publishes version 1 as an immutable copy of the draft with its identity", async () => {
    const published = await operations.publish(managerCookie, formId, { expectedLockVersion: 2n });
    expect(published).toMatchObject({ isAccepting: true, latestVersion: 1, lockVersion: 3n });
    expect(published.publishedVersion).toMatchObject({ version: 1 });
    expect(published.publishedVersion?.definition).toMatchObject({
      formId,
      slug: SLUG,
      version: 1,
      intro: "Diga-nos para onde quer ir.",
    });
  });

  it("publishes version 2 after an edit and keeps version 1 unchanged", async () => {
    const edited = await operations.updateDraft(managerCookie, formId, {
      expectedLockVersion: 3n,
      draft: {
        ...defaultRequestFormDraft("Pedido de viagem"),
        thankYou: "Obrigado pela versão 2.",
      },
    });
    const republished = await operations.publish(managerCookie, formId, {
      expectedLockVersion: edited.lockVersion,
    });
    expect(republished.publishedVersion?.version).toBe(2);
    expect(republished.publishedVersion?.definition).toMatchObject({
      version: 2,
      thankYou: "Obrigado pela versão 2.",
    });

    const [firstVersion] = await queryAsOwner<{ definition: { intro?: string; version: number } }>(
      `SELECT definition FROM sales.request_form_version
        WHERE "formId" = '${formId}'::uuid AND version = 1`,
    );
    expect(firstVersion?.definition).toMatchObject({
      version: 1,
      intro: "Diga-nos para onde quer ir.",
    });
  });

  it("refuses to change or delete a published version in the database", async () => {
    expect(
      await queryErrorCode(() =>
        queryAsOwner(
          `UPDATE sales.request_form_version SET definition = '{}'::jsonb WHERE "formId" = '${formId}'::uuid`,
        ),
      ),
    ).toBe("55000");
    expect(
      await queryErrorCode(() =>
        queryAsOwner(`DELETE FROM sales.request_form_version WHERE "formId" = '${formId}'::uuid`),
      ),
    ).toBe("55000");
  });

  it("unpublishes by stopping acceptance and keeps every version", async () => {
    const form = await operations.getForm(managerCookie, formId);
    const unpublished = await operations.unpublish(managerCookie, formId, {
      expectedLockVersion: form.lockVersion,
    });
    expect(unpublished).toMatchObject({ isAccepting: false, latestVersion: 2 });
    expect(unpublished.publishedVersion?.version).toBe(2);

    const again = await operations.unpublish(managerCookie, formId, {
      expectedLockVersion: unpublished.lockVersion,
    });
    expect(again.lockVersion).toBe(unpublished.lockVersion);
  });

  it("refuses to unpublish a form that never had a version, and reports missing forms", async () => {
    const draftOnly = createUuidV7();
    await operations.createForm(managerCookie, {
      formId: draftOnly,
      slug: "rascunho-apenas",
      draft: defaultRequestFormDraft("Rascunho"),
    });
    await expect(
      operations.unpublish(managerCookie, draftOnly, { expectedLockVersion: 1n }),
    ).rejects.toBeInstanceOf(RequestFormNotPublishedError);
    await expect(operations.getForm(managerCookie, createUuidV7())).rejects.toBeInstanceOf(
      RequestFormNotFoundError,
    );
  });

  it("adds the website intake key to leads as a nullable column", async () => {
    const rows = await queryAsOwner<{ count: string }>(
      `SELECT count(*)::text AS count FROM information_schema.columns
        WHERE table_schema = 'sales' AND table_name = 'lead' AND column_name = 'remoteSubmissionId'
          AND is_nullable = 'YES'`,
    );
    expect(rows[0]?.count).toBe("1");
  });
});
