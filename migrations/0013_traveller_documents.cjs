// Traveller data, encrypted documents and trip documentation (Task 10b). Adds only what these need:
//   * traveller data collected from the customer link: a per-Lead traveller list (index -> Person) and the
//     metadata of encrypted identity documents (crm.person_document). The file bytes never enter the database:
//     they live encrypted on disk (AES-256-GCM); the table keeps path, IV, auth tag and the plaintext SHA-256;
//   * narrow SECURITY DEFINER functions for the worker: apply a TRAVELLER_DATA event and record a collected
//     upload. The worker still has no table privilege;
//   * traveller data completeness per Lead (used by READY_FOR_BOOKING, from both runtimes);
//   * trip documentation: staff-uploaded vouchers (trip_ops.trip_document, encrypted the same way) and the
//     customer links that publish them (trip_ops.trip_docs_link; only the SHA-256 of the token is stored),
//     with push-queue triggers and worker read functions;
//   * gateway status: uploads still waiting on the website (count and oldest), and the new error kind.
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
      IF to_regclass('job_runtime.gateway_sync_state') IS NULL
        OR to_regprocedure('trip_ops.cas_set_reservation_confirmation(uuid, uuid, uuid, bigint, boolean, text)') IS NULL THEN
        RAISE EXCEPTION '0013 applies only to a database at the 0012 head';
      END IF;
    END
    $migration_context$;
  `);

  // 1. Existing gateway tables learn the new kinds. The CHECK names are the PostgreSQL defaults.
  pgm.sql(String.raw`
    ALTER TABLE job_runtime.gateway_push DROP CONSTRAINT gateway_push_kind_check;
    ALTER TABLE job_runtime.gateway_push ADD CONSTRAINT gateway_push_kind_check CHECK (kind IN ('QUOTE', 'FORM', 'TRIP_DOCS'));
    ALTER TABLE job_runtime.gateway_event_log DROP CONSTRAINT gateway_event_log_kind_check;
    ALTER TABLE job_runtime.gateway_event_log ADD CONSTRAINT gateway_event_log_kind_check CHECK (kind IN ('ACCEPT', 'REQUEST_CHANGES', 'TRAVELLER_DATA'));
    ALTER TABLE job_runtime.gateway_dead_letter DROP CONSTRAINT gateway_dead_letter_kind_check;
    ALTER TABLE job_runtime.gateway_dead_letter ADD CONSTRAINT gateway_dead_letter_kind_check CHECK (kind IN ('SUBMISSION', 'EVENT', 'BLOB'));
    ALTER TABLE job_runtime.gateway_pull_failure DROP CONSTRAINT gateway_pull_failure_kind_check;
    ALTER TABLE job_runtime.gateway_pull_failure ADD CONSTRAINT gateway_pull_failure_kind_check CHECK (kind IN ('SUBMISSION', 'EVENT', 'BLOB'));
    ALTER TABLE job_runtime.gateway_sync_state DROP CONSTRAINT "gateway_sync_state_lastErrorKind_check";
    ALTER TABLE job_runtime.gateway_sync_state ADD CONSTRAINT "gateway_sync_state_lastErrorKind_check"
      CHECK ("lastErrorKind" IN ('REMOTE_UNAVAILABLE', 'REMOTE_REJECTED', 'LOCAL_UNAVAILABLE', 'DOCUMENT_KEY_MISSING'));
    -- Which link a traveller event came from, so uploads of a link whose data was refused can be recognised.
    ALTER TABLE job_runtime.gateway_event_log ADD COLUMN "tokenHash" bytea NULL;
    ALTER TABLE job_runtime.gateway_sync_state
      ADD COLUMN "pendingUploads" integer NOT NULL DEFAULT 0 CHECK ("pendingUploads" >= 0),
      ADD COLUMN "oldestUploadAt" timestamptz NULL;
  `);

  // 2. Traveller data and identity documents.
  pgm.sql(String.raw`
    -- The travellers of a Lead, by the position they have in the customer's form. A new Person is created the
    -- first time an index is seen; later submissions update the same Person.
    CREATE TABLE sales.lead_traveller (
      "agencyId" uuid NOT NULL,
      "leadId" uuid NOT NULL,
      "travellerIndex" smallint NOT NULL CHECK ("travellerIndex" BETWEEN 0 AND 19),
      "personId" uuid NOT NULL,
      "documentType" text NULL CHECK ("documentType" IS NULL OR length(btrim("documentType")) BETWEEN 1 AND 40),
      "updatedAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT lead_traveller_pkey PRIMARY KEY ("agencyId", "leadId", "travellerIndex"),
      CONSTRAINT lead_traveller_person_unique UNIQUE ("agencyId", "leadId", "personId"),
      CONSTRAINT lead_traveller_lead_fk FOREIGN KEY ("leadId", "agencyId") REFERENCES sales.lead(id, "agencyId") ON DELETE RESTRICT,
      CONSTRAINT lead_traveller_person_fk FOREIGN KEY ("personId", "agencyId") REFERENCES crm.person(id, "agencyId") ON DELETE RESTRICT
    );
    COMMENT ON TABLE sales.lead_traveller IS 'Travellers of a Lead as entered on the customer link. Sensitive fields live on crm.person (redacted unless traveller.view_sensitive).';

    CREATE TABLE crm.person_document (
      id uuid PRIMARY KEY DEFAULT uuidv7(),
      "agencyId" uuid NOT NULL,
      "personId" uuid NOT NULL,
      "leadId" uuid NULL,
      kind text NOT NULL CHECK (kind IN ('IDENTITY')),
      filename text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 255),
      mime text NOT NULL CHECK (mime IN ('application/pdf', 'image/jpeg', 'image/png', 'image/heic')),
      "sizeBytes" integer NOT NULL CHECK ("sizeBytes" BETWEEN 1 AND 10485760),
      "storagePath" text NOT NULL CHECK ("storagePath" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]enc$'),
      "encryptionIv" bytea NOT NULL CHECK (octet_length("encryptionIv") = 12),
      "authTag" bytea NOT NULL CHECK (octet_length("authTag") = 16),
      sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
      "remoteBlobId" uuid NULL,
      "uploadedAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT person_document_remote_blob_key UNIQUE ("remoteBlobId"),
      CONSTRAINT person_document_storage_path_key UNIQUE ("storagePath"),
      CONSTRAINT person_document_person_fk FOREIGN KEY ("personId", "agencyId") REFERENCES crm.person(id, "agencyId") ON DELETE RESTRICT,
      CONSTRAINT person_document_lead_fk FOREIGN KEY ("leadId", "agencyId") REFERENCES sales.lead(id, "agencyId") ON DELETE RESTRICT
    );
    CREATE INDEX person_document_person_idx ON crm.person_document ("agencyId", "personId", "uploadedAt");
    CREATE INDEX person_document_lead_idx ON crm.person_document ("agencyId", "leadId", "uploadedAt");
    COMMENT ON TABLE crm.person_document IS 'SENSITIVE identity documents. Metadata only: the bytes are AES-256-GCM encrypted on disk. Read only with traveller.view_sensitive.';

    REVOKE ALL ON TABLE sales.lead_traveller, crm.person_document FROM PUBLIC;
    GRANT SELECT ON TABLE sales.lead_traveller, crm.person_document TO travelos_admin_runtime;
  `);

  // 3. Trip documentation.
  pgm.sql(String.raw`
    CREATE TABLE trip_ops.trip_document (
      id uuid PRIMARY KEY DEFAULT uuidv7(),
      "agencyId" uuid NOT NULL,
      "tripId" uuid NOT NULL,
      filename text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 255),
      mime text NOT NULL CHECK (mime IN ('application/pdf', 'image/jpeg', 'image/png')),
      "sizeBytes" integer NOT NULL CHECK ("sizeBytes" BETWEEN 1 AND 10485760),
      "storagePath" text NOT NULL CHECK ("storagePath" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]enc$'),
      "encryptionIv" bytea NOT NULL CHECK (octet_length("encryptionIv") = 12),
      "authTag" bytea NOT NULL CHECK (octet_length("authTag") = 16),
      sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
      "uploadedByStaffPrincipalId" text NOT NULL,
      "uploadedAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT trip_document_storage_path_key UNIQUE ("storagePath"),
      CONSTRAINT trip_document_trip_fk FOREIGN KEY ("tripId", "agencyId") REFERENCES trip_ops.trip(id, "agencyId") ON DELETE RESTRICT
    );
    CREATE INDEX trip_document_trip_idx ON trip_ops.trip_document ("agencyId", "tripId", "uploadedAt");

    -- Customer links to the published documents of a trip. Only the SHA-256 of the 32-byte token is stored
    -- (ADR-017), so a link can be shown once. Several active links per trip are allowed.
    CREATE TABLE trip_ops.trip_docs_link (
      id uuid PRIMARY KEY DEFAULT uuidv7(),
      "agencyId" uuid NOT NULL,
      "tripId" uuid NOT NULL,
      "tokenHash" bytea NOT NULL CHECK (octet_length("tokenHash") = 32),
      "createdByStaffPrincipalId" text NOT NULL,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "expiresAt" timestamptz NOT NULL,
      "revokedAt" timestamptz NULL,
      CONSTRAINT trip_docs_link_token_hash_key UNIQUE ("tokenHash"),
      CONSTRAINT trip_docs_link_expiry_check CHECK ("expiresAt" > "createdAt" AND "expiresAt" <= "createdAt" + interval '366 days'),
      CONSTRAINT trip_docs_link_trip_fk FOREIGN KEY ("tripId", "agencyId") REFERENCES trip_ops.trip(id, "agencyId") ON DELETE RESTRICT
    );
    CREATE INDEX trip_docs_link_trip_idx ON trip_ops.trip_docs_link ("agencyId", "tripId", "createdAt");

    REVOKE ALL ON TABLE trip_ops.trip_document, trip_ops.trip_docs_link FROM PUBLIC;
    GRANT SELECT, INSERT, DELETE ON TABLE trip_ops.trip_document TO travelos_admin_runtime;
    GRANT SELECT, INSERT ON TABLE trip_ops.trip_docs_link TO travelos_admin_runtime;
    GRANT UPDATE ("revokedAt") ON TABLE trip_ops.trip_docs_link TO travelos_admin_runtime;

    -- Any change to a trip's files or links queues one push for the trip (coalesced by the queue). A trip that
    -- never had a link has nothing on the website, so its files queue nothing.
    CREATE FUNCTION job_runtime.enqueue_gateway_trip_docs_push() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_agency uuid;
        v_trip uuid;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          v_agency := OLD."agencyId"; v_trip := OLD."tripId";
        ELSE
          v_agency := NEW."agencyId"; v_trip := NEW."tripId";
        END IF;
        IF TG_TABLE_NAME = 'trip_docs_link' OR EXISTS (
          SELECT 1 FROM trip_ops.trip_docs_link AS link WHERE link."agencyId" = v_agency AND link."tripId" = v_trip
        ) THEN
          PERFORM job_runtime.enqueue_gateway_push('TRIP_DOCS', v_agency, v_trip);
        END IF;
        RETURN NULL;
      END
      $$;
    REVOKE EXECUTE ON FUNCTION job_runtime.enqueue_gateway_trip_docs_push() FROM PUBLIC;
    CREATE TRIGGER gateway_push_trip_docs_link_trigger AFTER INSERT OR UPDATE OF "revokedAt" ON trip_ops.trip_docs_link
      FOR EACH ROW EXECUTE FUNCTION job_runtime.enqueue_gateway_trip_docs_push();
    CREATE TRIGGER gateway_push_trip_document_trigger AFTER INSERT OR DELETE ON trip_ops.trip_document
      FOR EACH ROW EXECUTE FUNCTION job_runtime.enqueue_gateway_trip_docs_push();
  `);

  // 4. Worker functions for traveller data, uploads and the trip documents push.
  pgm.sql(String.raw`
    -- Applies a TRAVELLER_DATA event from the customer link. The link must belong to an accepted proposal and be
    -- live at the click. Each traveller is created or updated through crm.update_person (the protected
    -- compare-and-swap) with the row locked, so the sensitive fields take the existing path. A traveller whose
    -- values cannot be stored (bad date, too long) makes the whole event INVALID; any other failure raises, the
    -- row stays on the website and the sync retries it.
    CREATE FUNCTION job_runtime.apply_traveller_data_event(
      p_event_id uuid, p_token_hash bytea, p_payload jsonb, p_clicked_at timestamptz
    )
      RETURNS TABLE (outcome text, "agencyId" uuid, "leadId" uuid)
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_agency uuid;
        v_lead uuid;
        v_customer uuid;
        v_version uuid;
        v_link_expires timestamptz;
        v_revoked timestamptz;
        v_outcome text;
        v_item jsonb;
        v_index integer;
        v_name text;
        v_given text;
        v_family text;
        v_birth date;
        v_nationality text;
        v_doc_type text;
        v_doc_number text;
        v_doc_expiry date;
        v_person uuid;
        v_lock bigint;
        v_email text;
        v_phone text;
        v_notes text;
        v_cut integer;
        v_result text;
      BEGIN
        IF p_event_id IS NULL OR p_token_hash IS NULL OR octet_length(p_token_hash) <> 32
           OR p_payload IS NULL OR p_clicked_at IS NULL THEN
          RAISE EXCEPTION 'Traveller data event inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'traveller_data_event_input';
        END IF;
        IF EXISTS (SELECT 1 FROM job_runtime.gateway_event_log AS log WHERE log."remoteId" = p_event_id) THEN
          RETURN QUERY SELECT 'DUPLICATE'::text, NULL::uuid, NULL::uuid;
          RETURN;
        END IF;

        SELECT link."agencyId", quote."leadId", COALESCE(lead."customerId", lead."qualifiedCustomerId"),
               link."versionId", link."expiresAt", link."revokedAt"
          INTO v_agency, v_lead, v_customer, v_version, v_link_expires, v_revoked
          FROM sales.quote_share_link AS link
          JOIN sales.quote AS quote ON quote.id = link."quoteId" AND quote."agencyId" = link."agencyId"
          JOIN sales.lead AS lead ON lead.id = quote."leadId" AND lead."agencyId" = quote."agencyId"
         WHERE link."tokenHash" = p_token_hash
           FOR UPDATE OF lead;

        IF NOT FOUND OR (v_revoked IS NOT NULL AND v_revoked <= p_clicked_at) OR v_link_expires <= p_clicked_at OR v_customer IS NULL
           OR NOT EXISTS (SELECT 1 FROM sales.quote_acceptance AS acceptance WHERE acceptance."versionId" = v_version) THEN
          v_outcome := 'UNAVAILABLE';
        ELSIF jsonb_typeof(p_payload -> 'travellers') <> 'array'
              OR jsonb_array_length(p_payload -> 'travellers') NOT BETWEEN 1 AND 20 THEN
          v_outcome := 'INVALID';
        ELSE
          v_outcome := 'TRAVELLER_DATA_APPLIED';
          BEGIN
            FOR v_item, v_index IN
              SELECT item.value, (item.ordinality - 1)::integer
                FROM jsonb_array_elements(p_payload -> 'travellers') WITH ORDINALITY AS item(value, ordinality)
            LOOP
              IF jsonb_typeof(v_item) <> 'object' THEN
                RAISE EXCEPTION 'Traveller is not an object' USING ERRCODE = '22023';
              END IF;
              v_given := btrim(v_item ->> 'givenNames');
              v_family := btrim(v_item ->> 'surname');
              IF v_given IS NULL OR v_family IS NULL THEN
                -- The website sends one name field: the last word is the surname.
                v_name := btrim(regexp_replace(COALESCE(v_item ->> 'name', ''), '\s+', ' ', 'g'));
                IF position(' ' IN v_name) = 0 THEN
                  v_given := v_name; v_family := v_name;
                ELSE
                  v_family := (regexp_match(v_name, '(\S+)$'))[1];
                  v_given := btrim(regexp_replace(v_name, '\s*\S+$', ''));
                END IF;
              END IF;
              IF length(v_given) NOT BETWEEN 1 AND 200 OR length(v_family) NOT BETWEEN 1 AND 200 THEN
                RAISE EXCEPTION 'Traveller name is invalid' USING ERRCODE = '22023';
              END IF;
              v_birth := (v_item ->> 'birthDate')::date;
              v_doc_expiry := (v_item ->> 'documentExpiry')::date;
              v_nationality := upper(btrim(v_item ->> 'nationality'));
              v_doc_type := btrim(v_item ->> 'documentType');
              v_doc_number := btrim(v_item ->> 'documentNumber');

              SELECT traveller."personId" INTO v_person
                FROM sales.lead_traveller AS traveller
               WHERE traveller."agencyId" = v_agency AND traveller."leadId" = v_lead AND traveller."travellerIndex" = v_index;
              IF v_person IS NULL AND v_index = 0 THEN
                -- The first traveller is usually the person who asked: reuse the primary contact when the
                -- name is the same, so the Customer does not get a duplicate Person.
                SELECT person.id INTO v_person
                  FROM crm.customer_person AS link
                  JOIN crm.person AS person ON person.id = link."personId" AND person."agencyId" = link."agencyId"
                 WHERE link."agencyId" = v_agency AND link."customerId" = v_customer AND link."isPrimary"
                   AND lower(btrim(person."givenName")) = lower(v_given)
                   AND lower(btrim(person."familyName")) = lower(v_family)
                 LIMIT 1;
              END IF;
              IF v_person IS NULL THEN
                v_person := uuidv7();
                INSERT INTO crm.person (id, "agencyId", "givenName", "familyName") VALUES (v_person, v_agency, v_given, v_family);
              END IF;
              INSERT INTO crm.customer_person ("agencyId", "customerId", "personId", role, "isPrimary")
              VALUES (v_agency, v_customer, v_person, 'TRAVELLER', false)
              ON CONFLICT ON CONSTRAINT customer_person_pkey DO NOTHING;

              SELECT person."lockVersion", person.email, person.phone, person.notes
                INTO v_lock, v_email, v_phone, v_notes
                FROM crm.person AS person
               WHERE person."agencyId" = v_agency AND person.id = v_person
                 FOR UPDATE;
              v_result := crm.update_person(v_agency, v_person, v_lock, v_given, v_family, v_email, v_phone,
                                            v_birth, v_nationality, v_notes, v_doc_number, v_doc_expiry);
              IF v_result <> 'UPDATED' THEN
                RAISE EXCEPTION 'Person update was not applied (%)', v_result;
              END IF;
              INSERT INTO sales.lead_traveller ("agencyId", "leadId", "travellerIndex", "personId", "documentType")
              VALUES (v_agency, v_lead, v_index, v_person, left(v_doc_type, 40))
              ON CONFLICT ON CONSTRAINT lead_traveller_pkey
              DO UPDATE SET "documentType" = EXCLUDED."documentType", "updatedAt" = now();
            END LOOP;
          EXCEPTION
            -- Only values that cannot be stored (class 22 data errors, a failed CHECK) make the event INVALID.
            WHEN SQLSTATE '22007' OR SQLSTATE '22008' OR SQLSTATE '22P02' OR SQLSTATE '22001'
              OR SQLSTATE '22023' OR SQLSTATE '23514' THEN
              v_outcome := 'INVALID';
          END;
        END IF;

        INSERT INTO job_runtime.gateway_event_log ("remoteId", kind, outcome, "tokenHash")
        VALUES (p_event_id, 'TRAVELLER_DATA', v_outcome, p_token_hash);
        RETURN QUERY SELECT v_outcome, v_agency, v_lead;
      END
      $$;

    -- Before the bytes of an upload are fetched: is it stored already, is its link known, is its traveller known.
    CREATE FUNCTION job_runtime.check_person_document_target(
      p_remote_blob_id uuid, p_token_hash bytea, p_traveller_index integer, p_created_at timestamptz
    )
      RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_agency uuid;
        v_lead uuid;
      BEGIN
        IF EXISTS (SELECT 1 FROM crm.person_document AS document WHERE document."remoteBlobId" = p_remote_blob_id) THEN
          RETURN 'RECORDED';
        END IF;
        SELECT link."agencyId", quote."leadId" INTO v_agency, v_lead
          FROM sales.quote_share_link AS link
          JOIN sales.quote AS quote ON quote.id = link."quoteId" AND quote."agencyId" = link."agencyId"
         WHERE link."tokenHash" = p_token_hash
           AND (link."revokedAt" IS NULL OR link."revokedAt" > p_created_at) AND link."expiresAt" > p_created_at
           AND EXISTS (SELECT 1 FROM sales.quote_acceptance AS acceptance WHERE acceptance."versionId" = link."versionId");
        IF NOT FOUND THEN
          RETURN 'UNKNOWN_LINK';
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM sales.lead_traveller AS traveller
           WHERE traveller."agencyId" = v_agency AND traveller."leadId" = v_lead
             AND traveller."travellerIndex" = p_traveller_index
        ) THEN
          -- The data of this link was refused or invalid and never applied: the upload will not find its traveller.
          IF EXISTS (SELECT 1 FROM job_runtime.gateway_event_log AS log
                      WHERE log."tokenHash" = p_token_hash AND log.kind = 'TRAVELLER_DATA'
                        AND log.outcome IN ('UNAVAILABLE', 'INVALID'))
             AND NOT EXISTS (SELECT 1 FROM job_runtime.gateway_event_log AS log
                              WHERE log."tokenHash" = p_token_hash AND log.kind = 'TRAVELLER_DATA'
                                AND log.outcome = 'TRAVELLER_DATA_APPLIED') THEN
            RETURN 'TRAVELLER_REFUSED';
          END IF;
          RETURN 'PERSON_PENDING';
        END IF;
        RETURN 'READY';
      END
      $$;

    -- Records one collected upload. The file is already encrypted on disk. PERSON_PENDING: the traveller data
    -- of this index has not been collected yet, so the upload stays on the website until it is.
    CREATE FUNCTION job_runtime.record_person_document(
      p_remote_blob_id uuid, p_token_hash bytea, p_traveller_index integer, p_filename text, p_mime text,
      p_size_bytes integer, p_storage_path text, p_iv bytea, p_auth_tag bytea, p_sha256 text, p_uploaded_at timestamptz
    )
      RETURNS TABLE (outcome text, "agencyId" uuid, "leadId" uuid)
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_agency uuid;
        v_lead uuid;
        v_person uuid;
      BEGIN
        IF EXISTS (SELECT 1 FROM crm.person_document AS document WHERE document."remoteBlobId" = p_remote_blob_id) THEN
          RETURN QUERY SELECT 'DUPLICATE'::text, NULL::uuid, NULL::uuid;
          RETURN;
        END IF;
        SELECT link."agencyId", quote."leadId" INTO v_agency, v_lead
          FROM sales.quote_share_link AS link
          JOIN sales.quote AS quote ON quote.id = link."quoteId" AND quote."agencyId" = link."agencyId"
         WHERE link."tokenHash" = p_token_hash
           AND (link."revokedAt" IS NULL OR link."revokedAt" > p_uploaded_at) AND link."expiresAt" > p_uploaded_at
           AND EXISTS (SELECT 1 FROM sales.quote_acceptance AS acceptance WHERE acceptance."versionId" = link."versionId");
        IF NOT FOUND THEN
          RETURN QUERY SELECT 'UNKNOWN_LINK'::text, NULL::uuid, NULL::uuid;
          RETURN;
        END IF;
        SELECT traveller."personId" INTO v_person
          FROM sales.lead_traveller AS traveller
         WHERE traveller."agencyId" = v_agency AND traveller."leadId" = v_lead AND traveller."travellerIndex" = p_traveller_index;
        IF v_person IS NULL THEN
          RETURN QUERY SELECT 'PERSON_PENDING'::text, v_agency, v_lead;
          RETURN;
        END IF;
        INSERT INTO crm.person_document (id, "agencyId", "personId", "leadId", kind, filename, mime, "sizeBytes",
                                         "storagePath", "encryptionIv", "authTag", sha256, "remoteBlobId", "uploadedAt")
        VALUES (p_remote_blob_id, v_agency, v_person, v_lead, 'IDENTITY', p_filename, p_mime, p_size_bytes,
                p_storage_path, p_iv, p_auth_tag, p_sha256, p_remote_blob_id, p_uploaded_at);
        RETURN QUERY SELECT 'STORED'::text, v_agency, v_lead;
      END
      $$;

    -- Traveller data is complete when every expected traveller (adults plus children of the accepted proposal;
    -- else of the Lead; else one) has name, birth date, nationality, document number and expiry, and at least
    -- one stored document. Callable from both runtimes: it returns only the verdict and the expected count.
    CREATE FUNCTION integration.lead_traveller_data_status(p_agency_id uuid, p_lead_id uuid)
      RETURNS TABLE (complete boolean, expected integer)
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_expected integer;
        v_complete integer;
        v_adults text;
        v_children text;
      BEGIN
        SELECT version."canonicalPayload" #>> '{quote,adults}', version."canonicalPayload" #>> '{quote,children}'
          INTO v_adults, v_children
          FROM sales.quote_acceptance AS acceptance
          JOIN sales.quote_version AS version ON version.id = acceptance."versionId" AND version."agencyId" = acceptance."agencyId"
          JOIN sales.quote AS quote ON quote.id = version."quoteId" AND quote."agencyId" = version."agencyId"
         WHERE acceptance."agencyId" = p_agency_id AND quote."leadId" = p_lead_id
         ORDER BY acceptance."acceptedAt" DESC
         LIMIT 1;
        IF v_adults ~ '^[0-9]{1,3}$' THEN
          v_expected := v_adults::integer + CASE WHEN v_children ~ '^[0-9]{1,3}$' THEN v_children::integer ELSE 0 END;
        ELSE
          SELECT lead."adultCount" + COALESCE(lead."childCount", 0) INTO v_expected
            FROM sales.lead AS lead WHERE lead."agencyId" = p_agency_id AND lead.id = p_lead_id;
        END IF;
        v_expected := GREATEST(COALESCE(v_expected, 1), 1);

        SELECT count(*)::integer INTO v_complete
          FROM sales.lead_traveller AS traveller
          JOIN crm.person AS person ON person.id = traveller."personId" AND person."agencyId" = traveller."agencyId"
         WHERE traveller."agencyId" = p_agency_id AND traveller."leadId" = p_lead_id
           AND person."birthDate" IS NOT NULL AND person.nationality IS NOT NULL
           AND person."passportNumber" IS NOT NULL AND person."passportExpiry" IS NOT NULL
           AND EXISTS (SELECT 1 FROM crm.person_document AS document
                        WHERE document."agencyId" = traveller."agencyId" AND document."personId" = traveller."personId");
        RETURN QUERY SELECT v_complete >= v_expected, v_expected;
      END
      $$;

    -- What the website shows for a trip's documents: one row per link (live, revoked or expired), then the
    -- customer-facing summary and the file list. Nothing internal is read here.
    CREATE FUNCTION job_runtime.read_gateway_trip_docs_links(p_trip_id uuid)
      RETURNS TABLE ("tokenHash" bytea, "expiresAt" timestamptz, "revokedAt" timestamptz)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT link."tokenHash", link."expiresAt", link."revokedAt"
          FROM trip_ops.trip_docs_link AS link WHERE link."tripId" = p_trip_id
      $$;

    CREATE FUNCTION job_runtime.read_gateway_trip_docs_summary(p_trip_id uuid)
      RETURNS TABLE (title text, "startDate" date, "endDate" date, items jsonb)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT trip.title, trip."startDate", trip."endDate",
               COALESCE((
                 SELECT jsonb_agg(jsonb_build_object('title', item."customerTitle", 'description', item."customerDescription")
                                  ORDER BY item."sortOrder", item.id)
                   FROM trip_ops.itinerary_item AS item
                  WHERE item."agencyId" = trip."agencyId" AND item."tripId" = trip.id AND item.state <> 'CANCELLED'
               ), '[]'::jsonb)
          FROM trip_ops.trip AS trip WHERE trip.id = p_trip_id
      $$;

    CREATE FUNCTION job_runtime.read_gateway_trip_docs_files(p_trip_id uuid)
      RETURNS TABLE ("documentId" uuid, filename text, mime text, "sizeBytes" integer, "storagePath" text,
                     "encryptionIv" bytea, "authTag" bytea, sha256 text)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT document.id, document.filename, document.mime, document."sizeBytes", document."storagePath",
               document."encryptionIv", document."authTag", document.sha256
          FROM trip_ops.trip_document AS document
         WHERE document."tripId" = p_trip_id
         ORDER BY document."uploadedAt", document.id
      $$;

    -- The reservations of a trip for the workspace. The caller checks reservation.view; the runtime role itself
    -- gets no wider table grants (the workspace role stays read-only on trips and itinerary).
    CREATE FUNCTION integration.read_trip_reservations(p_agency_id uuid, p_trip_id uuid)
      RETURNS TABLE (id uuid, state text, "supplierName" text, "supplierReference" text, "lockVersion" bigint)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT reservation.id, reservation.state, reservation."supplierName", reservation."supplierReference",
               reservation."lockVersion"
          FROM trip_ops.reservation AS reservation
         WHERE reservation."agencyId" = p_agency_id AND reservation."tripId" = p_trip_id
         ORDER BY reservation."createdAt", reservation.id
         LIMIT 501
      $$;

    -- Uploads still on the website after a run: the status warns before the 30-day purge.
    CREATE FUNCTION job_runtime.record_gateway_pending_uploads(p_count integer, p_oldest timestamptz)
      RETURNS void
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        UPDATE job_runtime.gateway_sync_state AS state
           SET "pendingUploads" = GREATEST(p_count, 0), "oldestUploadAt" = CASE WHEN p_count > 0 THEN p_oldest END
         WHERE state.id = 1
      $$;

    DROP FUNCTION integration.read_gateway_sync_state();
    CREATE FUNCTION integration.read_gateway_sync_state()
      RETURNS TABLE ("lastRunAt" timestamptz, "lastSuccessAt" timestamptz, "lastErrorKind" text,
                     "pendingPush" integer, "deadLetterCount" integer, "oldestDeadLetterAgeSeconds" bigint,
                     "pendingUploads" integer, "oldestUploadAgeSeconds" bigint)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        WITH dead AS (
          SELECT push."updatedAt" AS since FROM job_runtime.gateway_push AS push WHERE push.state = 'DEAD'
          UNION ALL
          SELECT letter."createdAt" FROM job_runtime.gateway_dead_letter AS letter
          UNION ALL
          SELECT conversion."createdAt"
            FROM job_runtime.gateway_conversion AS conversion
           WHERE conversion."gaveUp" AND NOT EXISTS (
                   SELECT 1 FROM sales.quote AS quote
                    WHERE quote.id = conversion."quoteId" AND quote."agencyId" = conversion."agencyId"
                      AND quote."convertedTripId" IS NOT NULL)
        )
        SELECT state."lastRunAt", state."lastSuccessAt", state."lastErrorKind",
               (SELECT count(*)::integer FROM job_runtime.gateway_push AS push WHERE push.state = 'PENDING'),
               (SELECT count(*)::integer FROM dead),
               (SELECT extract(epoch FROM (clock_timestamp() - min(dead.since)))::bigint FROM dead),
               state."pendingUploads",
               (SELECT extract(epoch FROM (clock_timestamp() - state."oldestUploadAt"))::bigint)
          FROM job_runtime.gateway_sync_state AS state
         WHERE state.id = 1
      $$;

    REVOKE EXECUTE ON FUNCTION job_runtime.apply_traveller_data_event(uuid, bytea, jsonb, timestamptz) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.check_person_document_target(uuid, bytea, integer, timestamptz) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.record_person_document(uuid, bytea, integer, text, text, integer, text, bytea, bytea, text, timestamptz) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION integration.lead_traveller_data_status(uuid, uuid) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.read_gateway_trip_docs_links(uuid) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.read_gateway_trip_docs_summary(uuid) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.read_gateway_trip_docs_files(uuid) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.record_gateway_pending_uploads(integer, timestamptz) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION integration.read_trip_reservations(uuid, uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION integration.read_trip_reservations(uuid, uuid) TO travelos_admin_runtime;
    REVOKE EXECUTE ON FUNCTION integration.read_gateway_sync_state() FROM PUBLIC;

    GRANT EXECUTE ON FUNCTION job_runtime.apply_traveller_data_event(uuid, bytea, jsonb, timestamptz) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.check_person_document_target(uuid, bytea, integer, timestamptz) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.record_person_document(uuid, bytea, integer, text, text, integer, text, bytea, bytea, text, timestamptz) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION integration.lead_traveller_data_status(uuid, uuid) TO travelos_worker_runtime, travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.read_gateway_trip_docs_links(uuid) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.read_gateway_trip_docs_summary(uuid) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.read_gateway_trip_docs_files(uuid) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.record_gateway_pending_uploads(integer, timestamptz) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION integration.read_gateway_sync_state() TO travelos_admin_runtime;
  `);
};

exports.down = () => {
  throw new Error(
    "0013_traveller_documents is forward-only: restore a backup or roll forward with a new migration",
  );
};
