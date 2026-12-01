// Website request import (Task 6). The worker imports submissions through narrow job_runtime functions only:
// it gets no table privilege. Matching and role mapping stay in TypeScript (backend-core intake module); the
// database reads candidates and writes one import per transaction.
//
// Adds the request fields a Lead needs for its role mapping (destination, origin, travel dates, counts and an
// indicative budget in minor units), and the customer duplicate links that a later merge reads.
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
      IF to_regclass('sales.request_form_version') IS NULL OR to_regclass('sales.lead') IS NULL
        OR to_regproc('sales.publish_request_form') IS NULL
        OR to_regproc('job_runtime.move_lead_stage_for_job') IS NULL THEN
        RAISE EXCEPTION '0009 applies only to a database at the 0008 head';
      END IF;
    END
    $migration_context$;
  `);

  // 1. Lead request fields. All nullable: a staff-made lead has none of them.
  pgm.sql(String.raw`
    ALTER TABLE sales.lead
      ADD COLUMN destination text NULL,
      ADD COLUMN "originText" text NULL,
      ADD COLUMN "travelStartDate" date NULL,
      ADD COLUMN "travelEndDate" date NULL,
      ADD COLUMN "adultCount" integer NULL,
      ADD COLUMN "childCount" integer NULL,
      ADD COLUMN "indicativeBudgetMinor" bigint NULL,
      ADD COLUMN "indicativeBudgetCurrency" text NULL,
      ADD CONSTRAINT lead_destination_shape CHECK (destination IS NULL OR length(btrim(destination)) BETWEEN 1 AND 300),
      ADD CONSTRAINT lead_origin_text_shape CHECK ("originText" IS NULL OR length(btrim("originText")) BETWEEN 1 AND 300),
      ADD CONSTRAINT lead_travel_dates_shape CHECK (
        ("travelStartDate" IS NULL) = ("travelEndDate" IS NULL)
        AND ("travelEndDate" IS NULL OR "travelEndDate" >= "travelStartDate")
      ),
      ADD CONSTRAINT lead_adult_count_range CHECK ("adultCount" IS NULL OR "adultCount" BETWEEN 0 AND 1000000),
      ADD CONSTRAINT lead_child_count_range CHECK ("childCount" IS NULL OR "childCount" BETWEEN 0 AND 1000000),
      ADD CONSTRAINT lead_indicative_budget_shape CHECK (
        ("indicativeBudgetMinor" IS NULL) = ("indicativeBudgetCurrency" IS NULL)
        AND ("indicativeBudgetMinor" IS NULL OR "indicativeBudgetMinor" >= 0)
        AND ("indicativeBudgetCurrency" IS NULL OR "indicativeBudgetCurrency" ~ '^[A-Z]{3}$')
      );
    COMMENT ON COLUMN sales.lead.destination IS 'Destination text from the website request form (role DESTINATION).';
    COMMENT ON COLUMN sales.lead."indicativeBudgetMinor" IS 'Indicative budget in minor units of indicativeBudgetCurrency (website role BUDGET, whole euros x 100).';
  `);

  // 2. Possible duplicates. A new customer created while a shared email or phone matched other customers
  //    links to them here. Rows are written only by job_runtime.import_request; Task 7 merge reads them.
  pgm.sql(String.raw`
    CREATE TABLE crm.customer_duplicate_candidate (
      "agencyId" uuid NOT NULL,
      "customerId" uuid NOT NULL,
      "candidateCustomerId" uuid NOT NULL,
      "createdAt" timestamp with time zone DEFAULT date_trunc('milliseconds'::text, clock_timestamp()) NOT NULL,
      CONSTRAINT customer_duplicate_candidate_pkey PRIMARY KEY ("customerId", "candidateCustomerId"),
      CONSTRAINT customer_duplicate_candidate_customer_fk FOREIGN KEY ("customerId", "agencyId")
        REFERENCES crm.customer(id, "agencyId") ON DELETE RESTRICT,
      CONSTRAINT customer_duplicate_candidate_candidate_fk FOREIGN KEY ("candidateCustomerId", "agencyId")
        REFERENCES crm.customer(id, "agencyId") ON DELETE RESTRICT,
      CONSTRAINT customer_duplicate_candidate_not_self CHECK ("customerId" <> "candidateCustomerId")
    );
    COMMENT ON TABLE crm.customer_duplicate_candidate IS 'Customers that a newly imported customer may duplicate (shared email or phone, different surname). Written only by job_runtime.import_request.';
    REVOKE ALL ON TABLE crm.customer_duplicate_candidate FROM PUBLIC;
  `);

  // 3. Worker-scoped reads and the import. Each function is SECURITY DEFINER with a pinned search_path and
  //    does one narrow thing. The agency of a submission comes from its form, never from the caller.
  pgm.sql(String.raw`
    CREATE FUNCTION job_runtime.read_request_form_version(p_form_id uuid, p_version integer)
      RETURNS TABLE ("agencyId" uuid, definition jsonb)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT version."agencyId", version.definition
          FROM sales.request_form_version AS version
         WHERE version."formId" = p_form_id AND version.version = p_version
      $$;

    -- People whose email is the same, or whose phone shares the last six digits with the normalized phone.
    -- This is only a superset for the candidate search: matchCustomer (TypeScript) applies the exact rule.
    CREATE FUNCTION job_runtime.find_intake_candidates(p_agency_id uuid, p_email text, p_phone text)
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
           AND (p_email IS NOT NULL OR p_phone IS NOT NULL)
           AND (
             (p_email IS NOT NULL AND lower(btrim(person.email)) = p_email)
             OR (p_phone IS NOT NULL AND person.phone IS NOT NULL
                 AND right(regexp_replace(person.phone, '[^0-9]', '', 'g'), 6)
                     = right(regexp_replace(p_phone, '[^0-9]', '', 'g'), 6))
           )
      $$;

    CREATE FUNCTION job_runtime.import_request(
      p_form_id uuid, p_agency_id uuid, p_remote_submission_id text,
      p_link_customer_id uuid, p_duplicate_customer_ids uuid[],
      p_display_name text, p_given_name text, p_family_name text, p_email text, p_phone text,
      p_tags text[], p_form_answers jsonb,
      p_destination text, p_origin_text text, p_travel_start date, p_travel_end date,
      p_adult_count integer, p_child_count integer, p_budget_minor bigint, p_budget_currency text
    ) RETURNS TABLE ("leadId" uuid, created boolean)
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_existing uuid;
        v_customer uuid;
        v_person uuid;
        v_lead uuid;
      BEGIN
        IF p_form_id IS NULL OR p_agency_id IS NULL OR p_remote_submission_id IS NULL
          OR length(p_remote_submission_id) NOT BETWEEN 1 AND 200
          OR p_display_name IS NULL OR length(btrim(p_display_name)) NOT BETWEEN 1 AND 300
          OR p_given_name IS NULL OR length(btrim(p_given_name)) NOT BETWEEN 1 AND 200
          OR p_family_name IS NULL OR length(btrim(p_family_name)) NOT BETWEEN 1 AND 200
          OR p_tags IS NULL OR NOT (p_tags <@ ARRAY['REVIEW', 'POSSIBLE_DUPLICATE']::text[])
          OR p_form_answers IS NULL OR jsonb_typeof(p_form_answers) <> 'object' THEN
          RAISE EXCEPTION 'Intake import inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'intake_import_input';
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM sales.request_form AS form WHERE form.id = p_form_id AND form."agencyId" = p_agency_id
        ) THEN
          RAISE EXCEPTION 'Request form does not belong to this Agency'
            USING ERRCODE = '22023', CONSTRAINT = 'intake_import_form';
        END IF;

        -- Serializes two deliveries of the same submission, so the second one sees the first lead.
        PERFORM pg_advisory_xact_lock(hashtextextended(p_agency_id::text || ':' || p_remote_submission_id, 0));
        SELECT lead.id INTO v_existing
          FROM sales.lead AS lead
         WHERE lead."agencyId" = p_agency_id AND lead."remoteSubmissionId" = p_remote_submission_id;
        IF v_existing IS NOT NULL THEN
          RETURN QUERY SELECT v_existing, false;
          RETURN;
        END IF;

        IF p_link_customer_id IS NOT NULL THEN
          IF NOT EXISTS (
            SELECT 1 FROM crm.customer AS customer
             WHERE customer.id = p_link_customer_id AND customer."agencyId" = p_agency_id
          ) THEN
            RAISE EXCEPTION 'Linked customer does not belong to this Agency'
              USING ERRCODE = '22023', CONSTRAINT = 'intake_import_link_customer';
          END IF;
          v_customer := p_link_customer_id;
        ELSE
          v_customer := uuidv7();
          v_person := uuidv7();
          INSERT INTO crm.person (id, "agencyId", "givenName", "familyName", email, phone)
          VALUES (v_person, p_agency_id, btrim(p_given_name), btrim(p_family_name), p_email, p_phone);
          INSERT INTO crm.customer (id, "agencyId", "displayName")
          VALUES (v_customer, p_agency_id, btrim(p_display_name));
          INSERT INTO crm.customer_person ("agencyId", "customerId", "personId", role, "isPrimary")
          VALUES (p_agency_id, v_customer, v_person, 'PRIMARY_CONTACT', true);
          IF p_duplicate_customer_ids IS NOT NULL THEN
            INSERT INTO crm.customer_duplicate_candidate ("agencyId", "customerId", "candidateCustomerId")
            SELECT DISTINCT p_agency_id, v_customer, candidate
              FROM unnest(p_duplicate_customer_ids) AS candidate
             WHERE candidate <> v_customer;
          END IF;
        END IF;

        v_lead := uuidv7();
        INSERT INTO sales.lead (
          id, "agencyId", source, "contactGivenName", "contactFamilyName", "contactEmail", "contactPhone",
          state, "lockVersion", "customerId", "intakeChannel", "formAnswers", tags, "remoteSubmissionId",
          destination, "originText", "travelStartDate", "travelEndDate", "adultCount", "childCount",
          "indicativeBudgetMinor", "indicativeBudgetCurrency"
        ) VALUES (
          v_lead, p_agency_id, 'WEBSITE', btrim(p_given_name), btrim(p_family_name), p_email, p_phone,
          'OPEN', 1, v_customer, 'WEBSITE', p_form_answers, p_tags, p_remote_submission_id,
          p_destination, p_origin_text, p_travel_start, p_travel_end, p_adult_count, p_child_count,
          p_budget_minor, p_budget_currency
        );
        RETURN QUERY SELECT v_lead, true;
      END
      $$;

    REVOKE EXECUTE ON FUNCTION job_runtime.read_request_form_version(uuid, integer) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.find_intake_candidates(uuid, text, text) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.import_request(uuid, uuid, text, uuid, uuid[], text, text, text, text, text, text[], jsonb, text, text, date, date, integer, integer, bigint, text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION job_runtime.read_request_form_version(uuid, integer) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.find_intake_candidates(uuid, text, text) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.import_request(uuid, uuid, text, uuid, uuid[], text, text, text, text, text, text[], jsonb, text, text, date, date, integer, integer, bigint, text) TO travelos_worker_runtime;
    COMMENT ON FUNCTION job_runtime.import_request(uuid, uuid, text, uuid, uuid[], text, text, text, text, text, text[], jsonb, text, text, date, date, integer, integer, bigint, text) IS 'Worker-scoped website request import: one Lead, and a new customer when the matching decided so, in one transaction. Idempotent by the submission id.';
  `);

  // 4. Admin runtime reads the duplicate links (the merge in Task 7 uses them through its own functions).
  pgm.sql(String.raw`
    GRANT SELECT ON TABLE crm.customer_duplicate_candidate TO travelos_admin_runtime;
  `);
};

exports.down = () => {
  throw new Error(
    "0009_intake_import is forward-only: restore a backup or roll forward with a new migration",
  );
};
