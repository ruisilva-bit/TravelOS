// Configurable request forms: a mutable draft per form, immutable published versions, and protected
// compare-and-swap functions for create, draft update, publish and unpublish. A published version copies
// the draft at publish time and is never changed. The same migration adds lead.remoteSubmissionId, the
// idempotency key that website submissions carry into the pipeline (Task 6).
//
// Applied migrations are never edited: this file is only ever applied once, after 0007.
exports.up = (pgm) => {
  // Fail closed unless this runs as the migrator login with the owner role assumed (the runner does
  // both), and unless the pipeline jobs head from 0007 is present.
  pgm.sql(String.raw`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '120s';

    DO $migration_context$
    BEGIN
      IF current_user <> 'travelos_owner' OR session_user <> 'travelos_migrator' THEN
        RAISE EXCEPTION 'Unexpected migration object-creation context';
      END IF;
      IF to_regclass('travelos_meta.schema_migrations') IS NULL
        OR to_regclass('sales.lead') IS NULL
        OR to_regproc('sales.move_lead_stage') IS NULL
        OR to_regproc('job_runtime.add_follow_up_due_tag') IS NULL THEN
        RAISE EXCEPTION '0008 applies only to a database at the 0007 head';
      END IF;
    END
    $migration_context$;
  `);

  // 1. Tables. The draft is replaced in place under lockVersion; a version row is never changed.
  pgm.sql(String.raw`
    CREATE TABLE sales.request_form (
      id uuid NOT NULL,
      "agencyId" uuid NOT NULL,
      slug text NOT NULL,
      draft jsonb NOT NULL,
      "isAccepting" boolean DEFAULT false NOT NULL,
      "latestVersion" integer DEFAULT 0 NOT NULL,
      "lockVersion" bigint DEFAULT 1 NOT NULL,
      "createdAt" timestamp with time zone DEFAULT date_trunc('milliseconds'::text, clock_timestamp()) NOT NULL,
      "updatedAt" timestamp with time zone DEFAULT date_trunc('milliseconds'::text, clock_timestamp()) NOT NULL,
      CONSTRAINT request_form_pkey PRIMARY KEY (id),
      CONSTRAINT request_form_agency_id_key UNIQUE (id, "agencyId"),
      CONSTRAINT request_form_agency_slug_key UNIQUE ("agencyId", slug),
      CONSTRAINT request_form_agency_fk FOREIGN KEY ("agencyId") REFERENCES organization.agency(id) ON DELETE CASCADE,
      CONSTRAINT request_form_slug_shape CHECK (slug ~ '^[a-z0-9-]{3,40}$'),
      CONSTRAINT request_form_draft_object CHECK (jsonb_typeof(draft) = 'object'),
      CONSTRAINT request_form_latest_version_nonnegative CHECK ("latestVersion" >= 0),
      CONSTRAINT request_form_lock_version_positive CHECK ("lockVersion" >= 1)
    );
    COMMENT ON TABLE sales.request_form IS 'Configurable request form. The draft is edited only by sales.update_request_form_draft.';

    CREATE TABLE sales.request_form_version (
      id uuid NOT NULL,
      "agencyId" uuid NOT NULL,
      "formId" uuid NOT NULL,
      version integer NOT NULL,
      definition jsonb NOT NULL,
      "publishedAt" timestamp with time zone DEFAULT date_trunc('milliseconds'::text, clock_timestamp()) NOT NULL,
      CONSTRAINT request_form_version_pkey PRIMARY KEY (id),
      CONSTRAINT request_form_version_form_key UNIQUE ("formId", version),
      CONSTRAINT request_form_version_form_fk FOREIGN KEY ("formId", "agencyId") REFERENCES sales.request_form(id, "agencyId") ON DELETE RESTRICT,
      CONSTRAINT request_form_version_positive CHECK (version >= 1),
      CONSTRAINT request_form_version_definition_object CHECK (jsonb_typeof(definition) = 'object')
    );
    COMMENT ON TABLE sales.request_form_version IS 'Immutable published request form versions. Written only by sales.publish_request_form.';

    CREATE FUNCTION sales.reject_request_form_version_mutation() RETURNS trigger
      LANGUAGE plpgsql
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        RAISE EXCEPTION 'Published request form versions are immutable'
          USING ERRCODE = '55000', CONSTRAINT = 'request_form_version_immutable';
      END
      $$;
    CREATE TRIGGER request_form_version_immutable_trigger BEFORE UPDATE OR DELETE ON sales.request_form_version FOR EACH ROW EXECUTE FUNCTION sales.reject_request_form_version_mutation();
    CREATE TRIGGER request_form_version_no_truncate_trigger BEFORE TRUNCATE ON sales.request_form_version FOR EACH STATEMENT EXECUTE FUNCTION sales.reject_request_form_version_mutation();
  `);

  // 2. Website intake key. Unique so a retried website submission cannot create a second Lead.
  pgm.sql(String.raw`
    ALTER TABLE sales.lead
      ADD COLUMN "remoteSubmissionId" text NULL,
      ADD CONSTRAINT lead_remote_submission_id_key UNIQUE ("remoteSubmissionId"),
      ADD CONSTRAINT lead_remote_submission_id_shape CHECK ("remoteSubmissionId" IS NULL OR length("remoteSubmissionId") BETWEEN 1 AND 200);
    COMMENT ON COLUMN sales.lead."remoteSubmissionId" IS 'Idempotency key of a website submission that created this Lead (Task 6 import).';
  `);

  // 3. Protected compare-and-swap functions. Outcomes are text values the application maps to errors.
  pgm.sql(String.raw`
    CREATE FUNCTION sales.create_request_form(p_agency_id uuid, p_form_id uuid, p_slug text, p_draft jsonb) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_constraint text;
      BEGIN
        IF p_agency_id IS NULL OR p_form_id IS NULL OR p_slug IS NULL OR p_slug !~ '^[a-z0-9-]{3,40}$' OR
           p_draft IS NULL OR jsonb_typeof(p_draft) <> 'object' THEN
          RAISE EXCEPTION 'Request form create inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'request_form_create_input';
        END IF;
        BEGIN
          INSERT INTO sales.request_form (id, "agencyId", slug, draft)
          VALUES (p_form_id, p_agency_id, p_slug, p_draft);
        EXCEPTION WHEN unique_violation THEN
          GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
          IF v_constraint = 'request_form_agency_slug_key' THEN
            RETURN 'SLUG_TAKEN';
          END IF;
          RAISE;
        END;
        RETURN 'CREATED';
      END
      $$;

    CREATE FUNCTION sales.update_request_form_draft(p_agency_id uuid, p_form_id uuid, p_expected_lock_version bigint, p_draft jsonb) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_lock_version bigint;
      BEGIN
        IF p_agency_id IS NULL OR p_form_id IS NULL OR p_expected_lock_version IS NULL OR
           p_expected_lock_version < 1 OR p_draft IS NULL OR jsonb_typeof(p_draft) <> 'object' THEN
          RAISE EXCEPTION 'Request form draft inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'request_form_draft_input';
        END IF;
        SELECT form."lockVersion" INTO v_lock_version
          FROM sales.request_form AS form
         WHERE form."agencyId" = p_agency_id AND form.id = p_form_id
           FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF v_lock_version <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        UPDATE sales.request_form AS form
           SET draft = p_draft,
               "lockVersion" = form."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds'::text, clock_timestamp())
         WHERE form."agencyId" = p_agency_id AND form.id = p_form_id;
        RETURN 'UPDATED';
      END
      $$;

    -- Copies the draft into the next immutable version. The version number and identity are added here,
    -- so the stored definition is exactly the draft plus formId, slug and version.
    CREATE FUNCTION sales.publish_request_form(p_agency_id uuid, p_form_id uuid, p_expected_lock_version bigint) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_form sales.request_form%ROWTYPE;
        v_next integer;
      BEGIN
        IF p_agency_id IS NULL OR p_form_id IS NULL OR p_expected_lock_version IS NULL OR
           p_expected_lock_version < 1 THEN
          RAISE EXCEPTION 'Request form publish inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'request_form_publish_input';
        END IF;
        SELECT * INTO v_form
          FROM sales.request_form AS form
         WHERE form."agencyId" = p_agency_id AND form.id = p_form_id
           FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF v_form."lockVersion" <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        v_next := v_form."latestVersion" + 1;
        INSERT INTO sales.request_form_version (id, "agencyId", "formId", version, definition)
        VALUES (uuidv7(), p_agency_id, p_form_id, v_next,
                v_form.draft || jsonb_build_object('formId', p_form_id::text, 'slug', v_form.slug, 'version', v_next));
        UPDATE sales.request_form AS form
           SET "latestVersion" = v_next,
               "isAccepting" = true,
               "lockVersion" = form."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds'::text, clock_timestamp())
         WHERE form."agencyId" = p_agency_id AND form.id = p_form_id;
        RETURN 'PUBLISHED';
      END
      $$;

    -- Stops accepting submissions. Published versions are kept.
    CREATE FUNCTION sales.unpublish_request_form(p_agency_id uuid, p_form_id uuid, p_expected_lock_version bigint) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_form sales.request_form%ROWTYPE;
      BEGIN
        IF p_agency_id IS NULL OR p_form_id IS NULL OR p_expected_lock_version IS NULL OR
           p_expected_lock_version < 1 THEN
          RAISE EXCEPTION 'Request form unpublish inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'request_form_unpublish_input';
        END IF;
        SELECT * INTO v_form
          FROM sales.request_form AS form
         WHERE form."agencyId" = p_agency_id AND form.id = p_form_id
           FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF v_form."lockVersion" <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        IF v_form."latestVersion" = 0 THEN
          RETURN 'NOT_PUBLISHED';
        END IF;
        IF NOT v_form."isAccepting" THEN
          RETURN 'UNCHANGED';
        END IF;
        UPDATE sales.request_form AS form
           SET "isAccepting" = false,
               "lockVersion" = form."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds'::text, clock_timestamp())
         WHERE form."agencyId" = p_agency_id AND form.id = p_form_id;
        RETURN 'UNPUBLISHED';
      END
      $$;

    REVOKE EXECUTE ON FUNCTION sales.reject_request_form_version_mutation() FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION sales.create_request_form(uuid, uuid, text, jsonb) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION sales.update_request_form_draft(uuid, uuid, bigint, jsonb) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION sales.publish_request_form(uuid, uuid, bigint) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION sales.unpublish_request_form(uuid, uuid, bigint) FROM PUBLIC;
  `);

  // 4. Grants. The admin runtime reads the tables and changes forms only through the functions above.
  pgm.sql(String.raw`
    GRANT USAGE ON SCHEMA sales TO travelos_admin_runtime;
    GRANT SELECT ON TABLE sales.request_form, sales.request_form_version TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.create_request_form(uuid, uuid, text, jsonb) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.update_request_form_draft(uuid, uuid, bigint, jsonb) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.publish_request_form(uuid, uuid, bigint) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.unpublish_request_form(uuid, uuid, bigint) TO travelos_admin_runtime;
  `);
};

exports.down = () => {
  throw new Error(
    "0008_request_forms is forward-only: restore a backup or roll forward with a new migration",
  );
};
