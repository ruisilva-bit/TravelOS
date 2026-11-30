// Pipeline (Pedidos e etapas): configurable stages per Agency, automation targets per event, lost
// reasons, lead stage placement with protected compare-and-swap moves, and insert-only stage history.
//
// Every Agency gets the default stages, automation targets and lost reasons: existing Agencies are
// seeded here and new Agencies are seeded by an AFTER INSERT trigger on organization.agency. Existing
// leads are backfilled from their legacy state; the legacy `state` column stays for qualification rules.
//
// Stage changes on a lead go through sales.move_lead_stage, which sets a transaction-local flag that the
// lead transition trigger requires. A lead that left OPEN may still change stage, but not its contact,
// customer or qualification data.
//
// Applied migrations are never edited: this file is only ever applied once, after 0005.
exports.up = (pgm) => {
  // Fail closed unless this runs as the migrator login with the owner role assumed (the runner does
  // both), and unless the agency profile head from 0005 is present.
  pgm.sql(String.raw`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '120s';

    DO $migration_context$
    BEGIN
      IF current_user <> 'travelos_owner' OR session_user <> 'travelos_migrator' THEN
        RAISE EXCEPTION 'Unexpected migration object-creation context';
      END IF;
      IF to_regclass('travelos_meta.schema_migrations') IS NULL
        OR to_regclass('organization.agency') IS NULL
        OR to_regclass('sales.lead') IS NULL
        OR to_regclass('sales.quote') IS NULL
        OR to_regproc('sales.reject_lead_history_mutation') IS NULL
        OR to_regproc('organization.update_agency_profile') IS NULL THEN
        RAISE EXCEPTION '0006 applies only to a database at the 0005 head';
      END IF;
    END
    $migration_context$;
  `);

  // 1. Tables. Stage and reason rows are append-only in identity but editable through the protected
  //    functions below; positions are unique per Agency and checked at commit so reorders can swap.
  pgm.sql(String.raw`
    CREATE TABLE sales.pipeline_stage (
      id uuid NOT NULL,
      "agencyId" uuid NOT NULL,
      name text NOT NULL,
      color character(7) NOT NULL,
      position integer NOT NULL,
      type text NOT NULL,
      archived boolean DEFAULT false NOT NULL,
      "lockVersion" bigint DEFAULT 1 NOT NULL,
      CONSTRAINT pipeline_stage_pkey PRIMARY KEY (id),
      CONSTRAINT pipeline_stage_agency_id_key UNIQUE (id, "agencyId"),
      CONSTRAINT pipeline_stage_position_key UNIQUE ("agencyId", position) DEFERRABLE INITIALLY DEFERRED,
      CONSTRAINT pipeline_stage_agency_fk FOREIGN KEY ("agencyId") REFERENCES organization.agency(id) ON DELETE CASCADE,
      CONSTRAINT pipeline_stage_name_shape CHECK (length(btrim(name)) BETWEEN 1 AND 60),
      CONSTRAINT pipeline_stage_color_shape CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
      CONSTRAINT pipeline_stage_position_positive CHECK (position >= 1),
      CONSTRAINT pipeline_stage_type_domain CHECK (type IN ('NOVO', 'EM_TRABALHO', 'A_ESPERA_CLIENTE', 'GANHO', 'PERDIDO', 'EM_OPERACAO', 'CONCLUIDO')),
      CONSTRAINT pipeline_stage_lock_version_positive CHECK ("lockVersion" >= 1)
    );

    CREATE TABLE sales.lost_reason (
      id uuid NOT NULL,
      "agencyId" uuid NOT NULL,
      label text NOT NULL,
      position integer NOT NULL,
      archived boolean DEFAULT false NOT NULL,
      "lockVersion" bigint DEFAULT 1 NOT NULL,
      CONSTRAINT lost_reason_pkey PRIMARY KEY (id),
      CONSTRAINT lost_reason_agency_id_key UNIQUE (id, "agencyId"),
      CONSTRAINT lost_reason_position_key UNIQUE ("agencyId", position) DEFERRABLE INITIALLY DEFERRED,
      CONSTRAINT lost_reason_agency_fk FOREIGN KEY ("agencyId") REFERENCES organization.agency(id) ON DELETE CASCADE,
      CONSTRAINT lost_reason_label_shape CHECK (length(btrim(label)) BETWEEN 1 AND 80),
      CONSTRAINT lost_reason_position_positive CHECK (position >= 1),
      CONSTRAINT lost_reason_lock_version_positive CHECK ("lockVersion" >= 1)
    );

    CREATE TABLE sales.pipeline_automation (
      "agencyId" uuid NOT NULL,
      event text NOT NULL,
      "stageId" uuid NOT NULL,
      CONSTRAINT pipeline_automation_pkey PRIMARY KEY ("agencyId", event),
      CONSTRAINT pipeline_automation_agency_fk FOREIGN KEY ("agencyId") REFERENCES organization.agency(id) ON DELETE CASCADE,
      CONSTRAINT pipeline_automation_stage_fk FOREIGN KEY ("stageId", "agencyId") REFERENCES sales.pipeline_stage(id, "agencyId") ON DELETE CASCADE,
      CONSTRAINT pipeline_automation_event_domain CHECK (event IN ('REQUEST_IMPORTED', 'QUOTE_CREATED', 'QUOTE_SENT', 'CUSTOMER_REQUESTED_CHANGES', 'CUSTOMER_ACCEPTED', 'QUOTE_EXPIRED', 'MARKED_LOST', 'READY_FOR_BOOKING', 'RESERVATIONS_CONFIRMED', 'TRIP_DOCS_PUBLISHED', 'TRIP_STARTED', 'TRIP_ENDED'))
    );

    CREATE TABLE sales.lead_stage_event (
      id uuid NOT NULL,
      "agencyId" uuid NOT NULL,
      "leadId" uuid NOT NULL,
      "fromStageId" uuid NULL,
      "toStageId" uuid NOT NULL,
      actor text NOT NULL,
      "staffPrincipalId" text NULL,
      reason text NULL,
      at timestamp with time zone DEFAULT date_trunc('milliseconds'::text, clock_timestamp()) NOT NULL,
      CONSTRAINT lead_stage_event_pkey PRIMARY KEY (id),
      CONSTRAINT lead_stage_event_lead_agency_fk FOREIGN KEY ("leadId", "agencyId") REFERENCES sales.lead(id, "agencyId") ON DELETE RESTRICT,
      CONSTRAINT lead_stage_event_from_stage_fk FOREIGN KEY ("fromStageId", "agencyId") REFERENCES sales.pipeline_stage(id, "agencyId") ON DELETE RESTRICT,
      CONSTRAINT lead_stage_event_to_stage_fk FOREIGN KEY ("toStageId", "agencyId") REFERENCES sales.pipeline_stage(id, "agencyId") ON DELETE RESTRICT,
      CONSTRAINT lead_stage_event_actor_domain CHECK (actor IN ('AUTOMATIC', 'CUSTOMER_LINK', 'STAFF')),
      CONSTRAINT lead_stage_event_staff_iff_actor CHECK ((actor = 'STAFF') = ("staffPrincipalId" IS NOT NULL)),
      CONSTRAINT lead_stage_event_stage_changes CHECK ("fromStageId" IS DISTINCT FROM "toStageId"),
      CONSTRAINT lead_stage_event_reason_shape CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500)
    );
    CREATE INDEX lead_stage_event_lead_idx ON sales.lead_stage_event ("agencyId", "leadId", at);
    COMMENT ON TABLE sales.lead_stage_event IS 'Append-only history of Lead stage moves. Written only by sales.move_lead_stage.';

    CREATE TRIGGER lead_stage_event_immutable_trigger BEFORE UPDATE OR DELETE ON sales.lead_stage_event FOR EACH ROW EXECUTE FUNCTION sales.reject_lead_history_mutation();
    CREATE TRIGGER lead_stage_event_no_truncate_trigger BEFORE TRUNCATE ON sales.lead_stage_event FOR EACH STATEMENT EXECUTE FUNCTION sales.reject_lead_history_mutation();
  `);

  // 2. Seeding. One function holds the default set; it is idempotent per Agency. Names, order, types
  //    and automation targets come from spec section 5. TRIP_DOCS_PUBLISHED has no natural stage and
  //    therefore has no automation row.
  pgm.sql(String.raw`
    CREATE FUNCTION sales.seed_default_pipeline(p_agency_id uuid) RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM sales.pipeline_stage AS stage WHERE stage."agencyId" = p_agency_id) THEN
          RETURN;
        END IF;

        INSERT INTO sales.pipeline_stage (id, "agencyId", name, color, position, type) VALUES
          (uuidv7(), p_agency_id, 'Novo pedido', '#2563eb', 1, 'NOVO'),
          (uuidv7(), p_agency_id, 'Em orçamentação', '#d97706', 2, 'EM_TRABALHO'),
          (uuidv7(), p_agency_id, 'Proposta enviada', '#7c3aed', 3, 'A_ESPERA_CLIENTE'),
          (uuidv7(), p_agency_id, 'A reformular', '#d97706', 4, 'EM_TRABALHO'),
          (uuidv7(), p_agency_id, 'Aceite', '#16a34a', 5, 'GANHO'),
          (uuidv7(), p_agency_id, 'Sem resposta', '#dc2626', 6, 'PERDIDO'),
          (uuidv7(), p_agency_id, 'Não quer', '#dc2626', 7, 'PERDIDO'),
          (uuidv7(), p_agency_id, 'Aguarda pagamento e documentos', '#0891b2', 8, 'EM_OPERACAO'),
          (uuidv7(), p_agency_id, 'Reservas em curso', '#0891b2', 9, 'EM_OPERACAO'),
          (uuidv7(), p_agency_id, 'Pronto a viajar', '#0891b2', 10, 'EM_OPERACAO'),
          (uuidv7(), p_agency_id, 'Em viagem', '#0891b2', 11, 'EM_OPERACAO'),
          (uuidv7(), p_agency_id, 'Concluída', '#4b5563', 12, 'CONCLUIDO');

        INSERT INTO sales.lost_reason (id, "agencyId", label, position) VALUES
          (uuidv7(), p_agency_id, 'Preço', 1),
          (uuidv7(), p_agency_id, 'Datas', 2),
          (uuidv7(), p_agency_id, 'Escolheu outra agência', 3),
          (uuidv7(), p_agency_id, 'Desistiu', 4),
          (uuidv7(), p_agency_id, 'Sem resposta', 5);

        INSERT INTO sales.pipeline_automation ("agencyId", event, "stageId")
        SELECT p_agency_id, mapping.event, stage.id
          FROM (VALUES
            ('REQUEST_IMPORTED', 'Novo pedido'),
            ('QUOTE_CREATED', 'Em orçamentação'),
            ('QUOTE_SENT', 'Proposta enviada'),
            ('CUSTOMER_REQUESTED_CHANGES', 'A reformular'),
            ('CUSTOMER_ACCEPTED', 'Aceite'),
            ('QUOTE_EXPIRED', 'Sem resposta'),
            ('MARKED_LOST', 'Não quer'),
            ('READY_FOR_BOOKING', 'Reservas em curso'),
            ('RESERVATIONS_CONFIRMED', 'Pronto a viajar'),
            ('TRIP_STARTED', 'Em viagem'),
            ('TRIP_ENDED', 'Concluída')
          ) AS mapping(event, stage_name)
          JOIN sales.pipeline_stage AS stage
            ON stage."agencyId" = p_agency_id AND stage.name = mapping.stage_name;
      END
      $$;
    REVOKE EXECUTE ON FUNCTION sales.seed_default_pipeline(uuid) FROM PUBLIC;

    CREATE FUNCTION sales.seed_pipeline_for_new_agency() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        PERFORM sales.seed_default_pipeline(NEW.id);
        RETURN NULL;
      END
      $$;
    CREATE TRIGGER agency_seed_pipeline_trigger AFTER INSERT ON organization.agency FOR EACH ROW EXECUTE FUNCTION sales.seed_pipeline_for_new_agency();

    SELECT sales.seed_default_pipeline(agency.id) FROM organization.agency AS agency;
  `);

  // 3. Leads: stage columns, same-Agency foreign keys, and the rule that a new lead starts in the
  //    Agency's first NOVO stage. The insert trigger keeps the existing createLead path working.
  pgm.sql(String.raw`
    ALTER TABLE sales.lead
      ADD COLUMN "stageId" uuid NULL,
      ADD COLUMN "stageChangedAt" timestamp with time zone DEFAULT date_trunc('milliseconds'::text, clock_timestamp()) NOT NULL,
      ADD COLUMN "lostReasonId" uuid NULL,
      ADD COLUMN tags text[] DEFAULT '{}'::text[] NOT NULL,
      ADD COLUMN "depositReceivedAt" timestamp with time zone NULL,
      ADD COLUMN "intakeChannel" text DEFAULT 'STAFF'::text NOT NULL,
      ADD COLUMN "formAnswers" jsonb NULL,
      ADD CONSTRAINT lead_stage_agency_fk FOREIGN KEY ("stageId", "agencyId") REFERENCES sales.pipeline_stage(id, "agencyId") ON DELETE RESTRICT,
      ADD CONSTRAINT lead_lost_reason_agency_fk FOREIGN KEY ("lostReasonId", "agencyId") REFERENCES sales.lost_reason(id, "agencyId") ON DELETE RESTRICT,
      ADD CONSTRAINT lead_tags_domain CHECK (tags <@ ARRAY['REVIEW', 'POSSIBLE_DUPLICATE', 'FOLLOW_UP_DUE']::text[]),
      ADD CONSTRAINT lead_intake_channel_domain CHECK ("intakeChannel" IN ('STAFF', 'WEBSITE')),
      ADD CONSTRAINT lead_form_answers_object CHECK ("formAnswers" IS NULL OR jsonb_typeof("formAnswers") = 'object');
    CREATE INDEX lead_agency_stage_idx ON sales.lead ("agencyId", "stageId");

    CREATE FUNCTION sales.assign_default_lead_stage() RETURNS trigger
      LANGUAGE plpgsql
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_stage_id uuid;
      BEGIN
        IF NEW."stageId" IS NULL THEN
          SELECT stage.id INTO v_stage_id
            FROM sales.pipeline_stage AS stage
           WHERE stage."agencyId" = NEW."agencyId" AND stage.type = 'NOVO' AND NOT stage.archived
           ORDER BY stage.position
           LIMIT 1;
          IF v_stage_id IS NULL THEN
            -- An unknown Agency gets the same foreign key error the lead_agency FK would raise.
            IF NOT EXISTS (SELECT 1 FROM organization.agency AS agency WHERE agency.id = NEW."agencyId") THEN
              RAISE EXCEPTION 'Lead Agency does not exist'
                USING ERRCODE = '23503', CONSTRAINT = 'lead_agency_fk';
            END IF;
            RAISE EXCEPTION 'Agency has no NOVO pipeline stage'
              USING ERRCODE = '55000', CONSTRAINT = 'lead_default_stage_missing';
          END IF;
          NEW."stageId" := v_stage_id;
        END IF;
        RETURN NEW;
      END
      $$;
    CREATE TRIGGER lead_default_stage_trigger BEFORE INSERT ON sales.lead FOR EACH ROW EXECUTE FUNCTION sales.assign_default_lead_stage();
  `);

  // 4. Lead transition trigger: a stage change is allowed only with the move flag that
  //    sales.move_lead_stage sets. A lead that left OPEN is frozen except for its stage and tags.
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
             NEW."qualifiedCustomerId" IS DISTINCT FROM OLD."qualifiedCustomerId" OR
             NEW."customerId" IS DISTINCT FROM OLD."customerId" OR
             NEW."disqualificationReason" IS DISTINCT FROM OLD."disqualificationReason" OR
             NEW."closedAt" IS DISTINCT FROM OLD."closedAt" OR
             NEW."intakeChannel" IS DISTINCT FROM OLD."intakeChannel" OR
             NEW."formAnswers" IS DISTINCT FROM OLD."formAnswers") THEN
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

  // 5. Backfill legacy leads. The transition trigger is disabled for this one statement and re-enabled
  //    in the same transaction, as 0004 does; no history rows are written for the backfill.
  pgm.sql(String.raw`
    ALTER TABLE sales.lead DISABLE TRIGGER lead_transition_trigger;
    UPDATE sales.lead AS lead
       SET "stageId" = stage.id
      FROM sales.pipeline_stage AS stage
     WHERE stage."agencyId" = lead."agencyId"
       AND stage.name = CASE
         WHEN EXISTS (SELECT 1 FROM sales.quote AS quote WHERE quote."leadId" = lead.id AND quote.state = 'ACCEPTED') THEN 'Aceite'
         WHEN lead.state = 'OPEN' THEN 'Novo pedido'
         WHEN lead.state = 'QUALIFIED' THEN 'Em orçamentação'
         ELSE 'Não quer'
       END;
    ALTER TABLE sales.lead ENABLE TRIGGER lead_transition_trigger;
    ALTER TABLE sales.lead ALTER COLUMN "stageId" SET NOT NULL;
    COMMENT ON COLUMN sales.lead."stageId" IS 'Current pipeline stage of this Lead (Pedido). Changed only by sales.move_lead_stage.';
  `);

  // 6. Protected compare-and-swap functions. Outcomes are text values the application maps to errors.
  pgm.sql(String.raw`
    CREATE FUNCTION sales.move_lead_stage(
      p_agency_id uuid, p_lead_id uuid, p_expected_lock_version bigint, p_to_stage_id uuid,
      p_actor text, p_staff_principal_id text, p_reason text
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_stage_id uuid;
        v_lock_version bigint;
      BEGIN
        IF p_agency_id IS NULL OR p_lead_id IS NULL OR p_expected_lock_version IS NULL OR
           p_expected_lock_version < 1 OR p_to_stage_id IS NULL OR p_actor IS NULL OR
           p_actor NOT IN ('AUTOMATIC', 'CUSTOMER_LINK', 'STAFF') OR
           (p_actor = 'STAFF') <> (p_staff_principal_id IS NOT NULL) THEN
          RAISE EXCEPTION 'Pipeline move inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'lead_stage_move_input';
        END IF;

        SELECT lead."stageId", lead."lockVersion" INTO v_stage_id, v_lock_version
          FROM sales.lead AS lead
         WHERE lead."agencyId" = p_agency_id AND lead.id = p_lead_id
           FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM sales.pipeline_stage AS stage
           WHERE stage.id = p_to_stage_id AND stage."agencyId" = p_agency_id AND NOT stage.archived
        ) THEN
          RETURN 'INVALID_STAGE';
        END IF;
        IF v_lock_version <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        IF v_stage_id = p_to_stage_id THEN
          RETURN 'UNCHANGED';
        END IF;

        PERFORM set_config('travelos.lead_stage_move', 'on', true);
        UPDATE sales.lead AS lead
           SET "stageId" = p_to_stage_id,
               "stageChangedAt" = date_trunc('milliseconds'::text, clock_timestamp()),
               "updatedAt" = date_trunc('milliseconds'::text, clock_timestamp()),
               "lockVersion" = lead."lockVersion" + 1
         WHERE lead."agencyId" = p_agency_id AND lead.id = p_lead_id;
        PERFORM set_config('travelos.lead_stage_move', 'off', true);

        INSERT INTO sales.lead_stage_event
          (id, "agencyId", "leadId", "fromStageId", "toStageId", actor, "staffPrincipalId", reason)
        VALUES
          (uuidv7(), p_agency_id, p_lead_id, v_stage_id, p_to_stage_id, p_actor, p_staff_principal_id, p_reason);
        RETURN 'MOVED';
      END
      $$;

    CREATE FUNCTION sales.upsert_pipeline_stage(
      p_agency_id uuid, p_stage_id uuid, p_expected_lock_version bigint,
      p_name text, p_color text, p_position integer, p_type text
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_old_type text;
        v_old_archived boolean;
        v_lock_version bigint;
      BEGIN
        IF p_agency_id IS NULL OR p_stage_id IS NULL OR p_name IS NULL OR
           length(btrim(p_name)) NOT BETWEEN 1 AND 60 OR p_color IS NULL OR
           p_color !~ '^#[0-9a-fA-F]{6}$' OR p_position IS NULL OR p_position < 1 OR
           p_type IS NULL OR p_type NOT IN ('NOVO', 'EM_TRABALHO', 'A_ESPERA_CLIENTE', 'GANHO', 'PERDIDO', 'EM_OPERACAO', 'CONCLUIDO') THEN
          RAISE EXCEPTION 'Pipeline stage inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'pipeline_stage_upsert_input';
        END IF;

        IF p_expected_lock_version IS NULL THEN
          INSERT INTO sales.pipeline_stage (id, "agencyId", name, color, position, type)
          VALUES (p_stage_id, p_agency_id, p_name, p_color, p_position, p_type);
          RETURN 'CREATED';
        END IF;

        SELECT stage.type, stage.archived, stage."lockVersion"
          INTO v_old_type, v_old_archived, v_lock_version
          FROM sales.pipeline_stage AS stage
         WHERE stage.id = p_stage_id AND stage."agencyId" = p_agency_id
           FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF v_lock_version <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        -- Changing the type must not leave the Agency without an active stage of the old type.
        IF p_type <> v_old_type AND NOT v_old_archived AND (
             SELECT count(*) FROM sales.pipeline_stage AS stage
              WHERE stage."agencyId" = p_agency_id AND stage.type = v_old_type AND NOT stage.archived
           ) = 1 THEN
          RETURN 'LAST_OF_TYPE';
        END IF;

        UPDATE sales.pipeline_stage AS stage
           SET name = p_name,
               color = p_color,
               position = p_position,
               type = p_type,
               "lockVersion" = stage."lockVersion" + 1
         WHERE stage.id = p_stage_id AND stage."agencyId" = p_agency_id;
        RETURN 'UPDATED';
      END
      $$;

    CREATE FUNCTION sales.archive_pipeline_stage(p_agency_id uuid, p_stage_id uuid) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM sales.pipeline_stage AS stage WHERE stage.id = p_stage_id AND stage."agencyId" = p_agency_id) THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF EXISTS (SELECT 1 FROM sales.lead AS lead WHERE lead."stageId" = p_stage_id AND lead."agencyId" = p_agency_id) THEN
          RETURN 'IN_USE';
        END IF;
        IF EXISTS (SELECT 1 FROM sales.pipeline_automation AS automation WHERE automation."stageId" = p_stage_id AND automation."agencyId" = p_agency_id) THEN
          RETURN 'AUTOMATION_TARGET';
        END IF;
        -- The last active stage of a type cannot be archived: every type keeps at least one.
        IF EXISTS (
             SELECT 1 FROM sales.pipeline_stage AS stage
              WHERE stage.id = p_stage_id AND stage."agencyId" = p_agency_id AND NOT stage.archived
                AND (SELECT count(*) FROM sales.pipeline_stage AS other
                      WHERE other."agencyId" = p_agency_id AND other.type = stage.type AND NOT other.archived) = 1
           ) THEN
          RETURN 'LAST_OF_TYPE';
        END IF;
        UPDATE sales.pipeline_stage AS stage
           SET archived = true, "lockVersion" = stage."lockVersion" + 1
         WHERE stage.id = p_stage_id AND stage."agencyId" = p_agency_id;
        RETURN 'ARCHIVED';
      END
      $$;

    CREATE FUNCTION sales.set_pipeline_automation(p_agency_id uuid, p_event text, p_stage_id uuid) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF p_agency_id IS NULL OR p_event IS NULL OR p_event NOT IN (
             'REQUEST_IMPORTED', 'QUOTE_CREATED', 'QUOTE_SENT', 'CUSTOMER_REQUESTED_CHANGES', 'CUSTOMER_ACCEPTED',
             'QUOTE_EXPIRED', 'MARKED_LOST', 'READY_FOR_BOOKING', 'RESERVATIONS_CONFIRMED', 'TRIP_DOCS_PUBLISHED',
             'TRIP_STARTED', 'TRIP_ENDED') THEN
          RETURN 'INVALID_EVENT';
        END IF;
        IF p_stage_id IS NULL THEN
          DELETE FROM sales.pipeline_automation AS automation
           WHERE automation."agencyId" = p_agency_id AND automation.event = p_event;
          RETURN 'CLEARED';
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM sales.pipeline_stage AS stage
           WHERE stage.id = p_stage_id AND stage."agencyId" = p_agency_id AND NOT stage.archived
        ) THEN
          RETURN 'INVALID_STAGE';
        END IF;
        INSERT INTO sales.pipeline_automation ("agencyId", event, "stageId")
        VALUES (p_agency_id, p_event, p_stage_id)
        ON CONFLICT ("agencyId", event) DO UPDATE SET "stageId" = EXCLUDED."stageId";
        RETURN 'SET';
      END
      $$;
  `);

  // 7. Privileges. Admin runtime reads the pipeline tables and changes them only through the protected
  //    functions above. The worker has no privilege on these tables.
  pgm.sql(String.raw`
    GRANT SELECT ON TABLE sales.pipeline_stage, sales.pipeline_automation, sales.lost_reason, sales.lead_stage_event TO travelos_admin_runtime;
    REVOKE EXECUTE ON FUNCTION sales.move_lead_stage(uuid, uuid, bigint, uuid, text, text, text) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION sales.upsert_pipeline_stage(uuid, uuid, bigint, text, text, integer, text) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION sales.archive_pipeline_stage(uuid, uuid) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION sales.set_pipeline_automation(uuid, text, uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION sales.move_lead_stage(uuid, uuid, bigint, uuid, text, text, text) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.upsert_pipeline_stage(uuid, uuid, bigint, text, text, integer, text) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.archive_pipeline_stage(uuid, uuid) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.set_pipeline_automation(uuid, text, uuid) TO travelos_admin_runtime;
  `);
};

exports.down = () => {
  throw new Error(
    "0006_pipeline is forward-only: restore a backup or roll forward with a new migration",
  );
};
