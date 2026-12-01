// Customer merge and possible-duplicate resolution (Task 7).
//
// A Customer that another Customer duplicates is archived, never deleted: crm.customer gains
// mergedIntoCustomerId and mergedAt. crm.merge_customers moves the merged Customer's links, Leads and Quotes to
// the kept Customer in one transaction. crm.dismiss_duplicate resolves one "Manter separado" decision. Both are
// SECURITY DEFINER with a pinned search_path and return text outcomes that the application maps to errors.
//
// The lead transition trigger freezes the customer link of a Lead that left OPEN. The merge sets a
// transaction-local flag (travelos.lead_customer_merge) that the trigger accepts for that one change, as
// sales.move_lead_stage does for the stage.
//
// History is not rewritten: lead events and customer creation idempotency rows keep the Customer they named.
// Applied migrations are never edited.
exports.up = (pgm) => {
  pgm.sql(String.raw`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '120s';

    DO $migration_context$
    BEGIN
      IF current_user <> 'travelos_owner' OR session_user <> 'travelos_migrator' THEN
        RAISE EXCEPTION 'Unexpected migration object-creation context';
      END IF;
      IF to_regclass('crm.customer_duplicate_candidate') IS NULL
        OR to_regclass('sales.lead') IS NULL
        OR to_regclass('sales.quote') IS NULL
        OR to_regproc('sales.enforce_lead_transition') IS NULL
        OR to_regproc('job_runtime.import_request') IS NULL THEN
        RAISE EXCEPTION '0010 applies only to a database at the 0009 head';
      END IF;
    END
    $migration_context$;
  `);

  // 1. Archive columns. A merged Customer points at the Customer that kept its history.
  pgm.sql(String.raw`
    ALTER TABLE crm.customer
      ADD COLUMN "mergedIntoCustomerId" uuid NULL,
      ADD COLUMN "mergedAt" timestamp with time zone NULL,
      ADD CONSTRAINT customer_merged_into_agency_fk FOREIGN KEY ("mergedIntoCustomerId", "agencyId")
        REFERENCES crm.customer(id, "agencyId") ON DELETE RESTRICT,
      ADD CONSTRAINT customer_merged_shape CHECK (
        ("mergedIntoCustomerId" IS NULL) = ("mergedAt" IS NULL)
        AND ("mergedIntoCustomerId" IS NULL OR "mergedIntoCustomerId" <> id)
      );
    COMMENT ON COLUMN crm.customer."mergedIntoCustomerId" IS 'Customer that kept this Customer''s relationships after a merge. Set only by crm.merge_customers; a merged Customer is never deleted.';
  `);

  // 2. The lead transition trigger accepts a Lead customer change only inside crm.merge_customers.
  pgm.sql(String.raw`
    CREATE OR REPLACE FUNCTION sales.enforce_lead_transition() RETURNS trigger
      LANGUAGE plpgsql
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF NEW."id" <> OLD."id" OR NEW."agencyId" <> OLD."agencyId" OR
           NEW."createdAt" <> OLD."createdAt" THEN
          RAISE EXCEPTION 'Lead identity and creation time are immutable'
            USING ERRCODE = '55000', CONSTRAINT = 'lead_identity_immutable';
        END IF;
        IF NEW."stageId" IS DISTINCT FROM OLD."stageId" AND
           current_setting('travelos.lead_stage_move', true) IS DISTINCT FROM 'on' THEN
          RAISE EXCEPTION 'Lead stage changes go through sales.move_lead_stage'
            USING ERRCODE = '55000', CONSTRAINT = 'lead_stage_move_required';
        END IF;
        IF OLD."state" <> 'OPEN' AND (
             NEW."state" IS DISTINCT FROM OLD."state" OR
             NEW."source" IS DISTINCT FROM OLD."source" OR
             NEW."contactGivenName" IS DISTINCT FROM OLD."contactGivenName" OR
             NEW."contactFamilyName" IS DISTINCT FROM OLD."contactFamilyName" OR
             NEW."contactEmail" IS DISTINCT FROM OLD."contactEmail" OR
             NEW."contactPhone" IS DISTINCT FROM OLD."contactPhone" OR
             NEW."internalNote" IS DISTINCT FROM OLD."internalNote" OR
             NEW."disqualificationReason" IS DISTINCT FROM OLD."disqualificationReason" OR
             NEW."closedAt" IS DISTINCT FROM OLD."closedAt" OR
             NEW."intakeChannel" IS DISTINCT FROM OLD."intakeChannel" OR
             NEW."formAnswers" IS DISTINCT FROM OLD."formAnswers" OR
             ((NEW."qualifiedCustomerId" IS DISTINCT FROM OLD."qualifiedCustomerId" OR
               NEW."customerId" IS DISTINCT FROM OLD."customerId") AND
              current_setting('travelos.lead_customer_merge', true) IS DISTINCT FROM 'on')) THEN
          RAISE EXCEPTION 'A Lead that left OPEN is immutable'
            USING ERRCODE = '55000', CONSTRAINT = 'lead_terminal_immutable';
        END IF;
        IF NEW."lockVersion" <> OLD."lockVersion" + 1 THEN
          RAISE EXCEPTION 'Lead lock version must advance by exactly one'
            USING ERRCODE = '55000', CONSTRAINT = 'lead_lock_version_monotonic';
        END IF;
        RETURN NEW;
      END
      $$;
  `);

  // 3. Possible-duplicate tags. A Lead keeps POSSIBLE_DUPLICATE only while its Customer has candidate rows.
  pgm.sql(String.raw`
    CREATE FUNCTION crm.clear_resolved_duplicate_tags(p_agency_id uuid, p_customer_ids uuid[]) RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        UPDATE sales.lead AS lead
           SET tags = array_remove(lead.tags, 'POSSIBLE_DUPLICATE'),
               "lockVersion" = lead."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE lead."agencyId" = p_agency_id
           AND COALESCE(lead."customerId", lead."qualifiedCustomerId") = ANY(p_customer_ids)
           AND 'POSSIBLE_DUPLICATE' = ANY(lead.tags)
           AND NOT EXISTS (
             SELECT 1 FROM crm.customer_duplicate_candidate AS candidate
              WHERE candidate."agencyId" = lead."agencyId"
                AND candidate."customerId" = COALESCE(lead."customerId", lead."qualifiedCustomerId")
           );
      END
      $$;

    -- Outcomes: 'MERGED', 'NOT_FOUND', 'SAME_CUSTOMER', 'ALREADY_MERGED', 'STALE' or 'PRIMARY_CONFLICT'.
    CREATE FUNCTION crm.merge_customers(
      p_agency_id uuid, p_keep_id uuid, p_merge_id uuid,
      p_expected_keep_lock_version bigint, p_expected_merge_lock_version bigint
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_keep_lock bigint;
        v_merge_lock bigint;
        v_keep_archived uuid;
        v_merge_archived uuid;
        v_keep_primary uuid;
        v_merge_primary uuid;
        v_affected uuid[];
      BEGIN
        IF p_agency_id IS NULL OR p_keep_id IS NULL OR p_merge_id IS NULL OR
           (p_expected_keep_lock_version IS NOT NULL AND p_expected_keep_lock_version < 0) OR
           (p_expected_merge_lock_version IS NOT NULL AND p_expected_merge_lock_version < 0) THEN
          RAISE EXCEPTION 'Customer merge inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'crm_customer_merge_input';
        END IF;
        IF p_keep_id = p_merge_id THEN
          RETURN 'SAME_CUSTOMER';
        END IF;

        -- Both Customers are locked in identifier order, so two crossing merges cannot deadlock.
        PERFORM 1 FROM "crm"."customer" AS customer
         WHERE customer."agencyId" = p_agency_id AND customer."id" IN (p_keep_id, p_merge_id)
         ORDER BY customer."id"
           FOR UPDATE;

        SELECT customer."lockVersion", customer."mergedIntoCustomerId"
          INTO v_keep_lock, v_keep_archived
          FROM "crm"."customer" AS customer
         WHERE customer."agencyId" = p_agency_id AND customer."id" = p_keep_id;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        SELECT customer."lockVersion", customer."mergedIntoCustomerId"
          INTO v_merge_lock, v_merge_archived
          FROM "crm"."customer" AS customer
         WHERE customer."agencyId" = p_agency_id AND customer."id" = p_merge_id;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF v_keep_archived IS NOT NULL OR v_merge_archived IS NOT NULL THEN
          RETURN 'ALREADY_MERGED';
        END IF;
        IF (p_expected_keep_lock_version IS NOT NULL AND p_expected_keep_lock_version <> v_keep_lock) OR
           (p_expected_merge_lock_version IS NOT NULL AND p_expected_merge_lock_version <> v_merge_lock) THEN
          RETURN 'STALE';
        END IF;

        SELECT link."personId" INTO v_keep_primary
          FROM "crm"."customer_person" AS link
         WHERE link."agencyId" = p_agency_id AND link."customerId" = p_keep_id AND link."isPrimary";
        SELECT link."personId" INTO v_merge_primary
          FROM "crm"."customer_person" AS link
         WHERE link."agencyId" = p_agency_id AND link."customerId" = p_merge_id AND link."isPrimary";

        -- A different primary contact is demoted. That is allowed only when the person is no primary traveller:
        -- a primary traveller needs a primary contact link (trip_ops continuity), and the kept Customer has one.
        IF v_merge_primary IS NOT NULL AND v_keep_primary IS NOT NULL AND v_keep_primary <> v_merge_primary AND
           EXISTS (
             SELECT 1 FROM "trip_ops"."trip_traveller" AS traveller
              WHERE traveller."agencyId" = p_agency_id AND traveller."personId" = v_merge_primary
                AND traveller."role" = 'PRIMARY_TRAVELLER'
           ) THEN
          RETURN 'PRIMARY_CONFLICT';
        END IF;

        -- Links the kept Customer already has for the same person and role are one link: drop the merged copy.
        DELETE FROM "crm"."customer_person" AS link
         WHERE link."agencyId" = p_agency_id AND link."customerId" = p_merge_id
           AND EXISTS (
             SELECT 1 FROM "crm"."customer_person" AS kept
              WHERE kept."agencyId" = p_agency_id AND kept."customerId" = p_keep_id
                AND kept."personId" = link."personId" AND kept."role" = link."role"
           );

        -- The kept Customer takes the merged primary contact only when it has no primary contact of its own.
        IF v_merge_primary IS NOT NULL AND v_keep_primary IS NULL THEN
          UPDATE "crm"."customer_person" AS link
             SET "isPrimary" = true
           WHERE link."agencyId" = p_agency_id AND link."customerId" = p_keep_id
             AND link."personId" = v_merge_primary AND link."role" = 'PRIMARY_CONTACT';
        END IF;

        UPDATE "crm"."customer_person" AS link
           SET "customerId" = p_keep_id,
               "isPrimary" = (
                 v_keep_primary IS NULL AND v_merge_primary IS NOT NULL AND
                 link."personId" = v_merge_primary AND link."role" = 'PRIMARY_CONTACT'
               )
         WHERE link."agencyId" = p_agency_id AND link."customerId" = p_merge_id;

        PERFORM set_config('travelos.lead_customer_merge', 'on', true);
        UPDATE sales.lead AS lead
           SET "customerId" = CASE WHEN lead."customerId" = p_merge_id THEN p_keep_id ELSE lead."customerId" END,
               "qualifiedCustomerId" = CASE
                 WHEN lead."qualifiedCustomerId" = p_merge_id THEN p_keep_id
                 ELSE lead."qualifiedCustomerId"
               END,
               "lockVersion" = lead."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE lead."agencyId" = p_agency_id
           AND (lead."customerId" = p_merge_id OR lead."qualifiedCustomerId" = p_merge_id);
        PERFORM set_config('travelos.lead_customer_merge', 'off', true);

        -- Runs after the Leads move, so the quote customer check sees the kept Customer on its Lead.
        UPDATE sales.quote AS quote
           SET "customerId" = p_keep_id,
               "lockVersion" = quote."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE quote."agencyId" = p_agency_id AND quote."customerId" = p_merge_id;

        -- Candidate rows that name the merged Customer are dropped; the Customers they belonged to are rechecked.
        WITH removed AS (
          DELETE FROM "crm"."customer_duplicate_candidate" AS candidate
           WHERE candidate."agencyId" = p_agency_id
             AND (candidate."customerId" = p_merge_id OR candidate."candidateCustomerId" = p_merge_id)
          RETURNING candidate."customerId"
        )
        SELECT coalesce(array_agg(DISTINCT removed."customerId"), '{}'::uuid[]) INTO v_affected FROM removed;
        v_affected := v_affected || ARRAY[p_keep_id, p_merge_id];
        PERFORM crm.clear_resolved_duplicate_tags(p_agency_id, v_affected);

        UPDATE "crm"."customer" AS customer
           SET "mergedIntoCustomerId" = p_keep_id,
               "mergedAt" = date_trunc('milliseconds', clock_timestamp()),
               "lockVersion" = customer."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE customer."agencyId" = p_agency_id AND customer."id" = p_merge_id;
        UPDATE "crm"."customer" AS customer
           SET "lockVersion" = customer."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE customer."agencyId" = p_agency_id AND customer."id" = p_keep_id;
        RETURN 'MERGED';
      END
      $$;

    -- Outcomes: 'DISMISSED' or 'NOT_FOUND'. The Lead tag is cleared when no candidate row remains.
    CREATE FUNCTION crm.dismiss_duplicate(p_agency_id uuid, p_customer_id uuid, p_candidate_id uuid) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF p_agency_id IS NULL OR p_customer_id IS NULL OR p_candidate_id IS NULL THEN
          RAISE EXCEPTION 'Duplicate dismissal inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'crm_duplicate_dismiss_input';
        END IF;
        DELETE FROM "crm"."customer_duplicate_candidate" AS candidate
         WHERE candidate."agencyId" = p_agency_id AND candidate."customerId" = p_customer_id
           AND candidate."candidateCustomerId" = p_candidate_id;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        PERFORM crm.clear_resolved_duplicate_tags(p_agency_id, ARRAY[p_customer_id]);
        RETURN 'DISMISSED';
      END
      $$;

    REVOKE ALL ON FUNCTION crm.clear_resolved_duplicate_tags(uuid, uuid[]) FROM PUBLIC;
    REVOKE ALL ON FUNCTION crm.merge_customers(uuid, uuid, uuid, bigint, bigint) FROM PUBLIC;
    REVOKE ALL ON FUNCTION crm.dismiss_duplicate(uuid, uuid, uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION crm.merge_customers(uuid, uuid, uuid, bigint, bigint) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION crm.dismiss_duplicate(uuid, uuid, uuid) TO travelos_admin_runtime;
    COMMENT ON FUNCTION crm.merge_customers(uuid, uuid, uuid, bigint, bigint) IS 'Moves a Customer''s links, Leads and Quotes to the kept Customer and archives the merged one, in one transaction.';
    COMMENT ON FUNCTION crm.dismiss_duplicate(uuid, uuid, uuid) IS 'Resolves one possible duplicate as kept separate (Manter separado).';
  `);

  // 4. A merged Customer is read-only. Triggers guard every write path at once (customer, its links, Leads and
  //    Quotes that name it), so no caller can bypass the rule. The error carries the constraint name
  //    customer_already_merged, which the application maps to 409 ALREADY_MERGED.
  pgm.sql(String.raw`
    CREATE FUNCTION crm.reject_merged_customer_update() RETURNS trigger
      LANGUAGE plpgsql
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF OLD."mergedIntoCustomerId" IS NOT NULL THEN
          RAISE EXCEPTION 'A merged Customer is read-only'
            USING ERRCODE = '55000', CONSTRAINT = 'customer_already_merged';
        END IF;
        RETURN NEW;
      END
      $$;
    CREATE TRIGGER customer_merged_readonly_trigger BEFORE UPDATE ON crm.customer FOR EACH ROW EXECUTE FUNCTION crm.reject_merged_customer_update();

    CREATE FUNCTION crm.customer_is_merged(p_agency_id uuid, p_customer_id uuid) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT EXISTS (
          SELECT 1 FROM crm.customer AS customer
           WHERE customer."agencyId" = p_agency_id AND customer.id = p_customer_id
             AND customer."mergedIntoCustomerId" IS NOT NULL
        )
      $$;

    CREATE FUNCTION crm.reject_merged_customer_link_write() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF TG_OP <> 'INSERT' AND crm.customer_is_merged(OLD."agencyId", OLD."customerId") THEN
          RAISE EXCEPTION 'A merged Customer is read-only'
            USING ERRCODE = '55000', CONSTRAINT = 'customer_already_merged';
        END IF;
        IF TG_OP <> 'DELETE' AND crm.customer_is_merged(NEW."agencyId", NEW."customerId") THEN
          RAISE EXCEPTION 'A merged Customer is read-only'
            USING ERRCODE = '55000', CONSTRAINT = 'customer_already_merged';
        END IF;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END
      $$;
    CREATE TRIGGER customer_person_merged_readonly_trigger BEFORE INSERT OR UPDATE OR DELETE ON crm.customer_person
      FOR EACH ROW EXECUTE FUNCTION crm.reject_merged_customer_link_write();

    CREATE FUNCTION sales.reject_merged_quote_customer() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF crm.customer_is_merged(NEW."agencyId", NEW."customerId") THEN
          RAISE EXCEPTION 'A merged Customer is read-only'
            USING ERRCODE = '55000', CONSTRAINT = 'customer_already_merged';
        END IF;
        RETURN NEW;
      END
      $$;
    CREATE FUNCTION sales.reject_merged_lead_customer() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF crm.customer_is_merged(NEW."agencyId", NEW."customerId")
           OR crm.customer_is_merged(NEW."agencyId", NEW."qualifiedCustomerId") THEN
          RAISE EXCEPTION 'A merged Customer is read-only'
            USING ERRCODE = '55000', CONSTRAINT = 'customer_already_merged';
        END IF;
        RETURN NEW;
      END
      $$;
    CREATE TRIGGER quote_customer_merged_guard_trigger BEFORE INSERT OR UPDATE OF "customerId" ON sales.quote
      FOR EACH ROW EXECUTE FUNCTION sales.reject_merged_quote_customer();
    CREATE TRIGGER lead_customer_merged_guard_trigger BEFORE INSERT OR UPDATE OF "customerId", "qualifiedCustomerId" ON sales.lead
      FOR EACH ROW EXECUTE FUNCTION sales.reject_merged_lead_customer();

    REVOKE ALL ON FUNCTION crm.customer_is_merged(uuid, uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION crm.reject_merged_customer_update() FROM PUBLIC;
    REVOKE ALL ON FUNCTION crm.reject_merged_customer_link_write() FROM PUBLIC;
    REVOKE ALL ON FUNCTION sales.reject_merged_quote_customer() FROM PUBLIC;
    REVOKE ALL ON FUNCTION sales.reject_merged_lead_customer() FROM PUBLIC;
  `);

  // 5. Possible-duplicate lookup skips merged Customers. Redefined here because the archive column is added in this
  //    migration and SQL functions are validated when created; the body otherwise matches 0009.
  pgm.sql(String.raw`
    CREATE OR REPLACE FUNCTION job_runtime.find_intake_candidates(p_agency_id uuid, p_email text, p_phone text)
      RETURNS TABLE ("customerId" uuid, "personId" uuid, surname text, email text, phone text,
                     "isPrimaryContact" boolean, "customerCreatedAt" timestamp with time zone)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT customer.id, person.id, person."familyName", person.email, person.phone,
               (link.role = 'PRIMARY_CONTACT' AND link."isPrimary"), customer."createdAt"
          FROM crm.person AS person
          JOIN crm.customer_person AS link
            ON link."personId" = person.id AND link."agencyId" = person."agencyId"
          JOIN crm.customer AS customer
            ON customer.id = link."customerId" AND customer."agencyId" = link."agencyId"
         WHERE person."agencyId" = p_agency_id
           AND customer."mergedIntoCustomerId" IS NULL
           AND (p_email IS NOT NULL OR p_phone IS NOT NULL)
           AND (
             (p_email IS NOT NULL AND lower(btrim(person.email)) = p_email)
             OR (p_phone IS NOT NULL AND person.phone IS NOT NULL
                 AND right(regexp_replace(person.phone, '[^0-9]', '', 'g'), 6)
                     = right(regexp_replace(p_phone, '[^0-9]', '', 'g'), 6))
           )
      $$;
  `);
};

exports.down = () => {
  throw new Error(
    "0010_customer_merge is forward-only: restore a backup or roll forward with a new migration",
  );
};
