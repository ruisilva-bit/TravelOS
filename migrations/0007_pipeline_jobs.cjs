// Pipeline jobs: worker-scoped access for the pipeline engine. The worker role has no privilege on the
// sales or trip_ops schemas. Each function below is SECURITY DEFINER, takes explicit identifiers, and
// does exactly one narrow thing. Stage decisions stay in TypeScript (decideMove); the database only
// reads positions and performs the protected move through sales.move_lead_stage.
//
// job_runtime.expire_quotes changes its return type (it now returns the expired quote's Agency and
// Lead), so it is dropped and created again. Applied migrations are never edited.
exports.up = (pgm) => {
  pgm.sql(String.raw`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '120s';

    DO $migration_context$
    BEGIN
      IF current_user <> 'travelos_owner' OR session_user <> 'travelos_migrator' THEN
        RAISE EXCEPTION 'Unexpected migration object-creation context';
      END IF;
      IF to_regproc('sales.move_lead_stage') IS NULL OR to_regproc('job_runtime.expire_quotes') IS NULL
        OR to_regclass('trip_ops.trip') IS NULL THEN
        RAISE EXCEPTION '0007 applies only to a database at the 0006 head';
      END IF;
    END
    $migration_context$;
  `);

  // 0006 seeded stage and lost reason ids with gen_random_uuid(), which are UUIDv4. TravelOS identifiers
  // are canonical UUIDv7, so the seeded rows are re-keyed here. Every referencing row is updated in the
  // same transaction; the foreign keys and the two guards that would refuse those updates are lifted
  // for that window and restored. The seed function then issues UUIDv7 for new Agencies.
  pgm.sql(String.raw`
    CREATE TEMP TABLE pipeline_rekey ON COMMIT DROP AS
      SELECT stage.id AS "oldId", stage."agencyId", uuidv7() AS "newId"
        FROM sales.pipeline_stage AS stage
       WHERE stage.id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4';
    CREATE TEMP TABLE lost_reason_rekey ON COMMIT DROP AS
      SELECT reason.id AS "oldId", reason."agencyId", uuidv7() AS "newId"
        FROM sales.lost_reason AS reason
       WHERE reason.id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4';

    ALTER TABLE sales.lead DISABLE TRIGGER lead_transition_trigger;
    ALTER TABLE sales.lead_stage_event DISABLE TRIGGER lead_stage_event_immutable_trigger;
    ALTER TABLE sales.lead DROP CONSTRAINT lead_stage_agency_fk, DROP CONSTRAINT lead_lost_reason_agency_fk;
    ALTER TABLE sales.pipeline_automation DROP CONSTRAINT pipeline_automation_stage_fk;
    ALTER TABLE sales.lead_stage_event DROP CONSTRAINT lead_stage_event_from_stage_fk,
      DROP CONSTRAINT lead_stage_event_to_stage_fk;

    UPDATE sales.pipeline_stage AS stage SET id = rekey."newId"
      FROM pipeline_rekey AS rekey WHERE stage.id = rekey."oldId";
    UPDATE sales.pipeline_automation AS automation SET "stageId" = rekey."newId"
      FROM pipeline_rekey AS rekey
     WHERE automation."stageId" = rekey."oldId" AND automation."agencyId" = rekey."agencyId";
    UPDATE sales.lead AS lead SET "stageId" = rekey."newId"
      FROM pipeline_rekey AS rekey
     WHERE lead."stageId" = rekey."oldId" AND lead."agencyId" = rekey."agencyId";
    UPDATE sales.lead_stage_event AS event SET "fromStageId" = rekey."newId"
      FROM pipeline_rekey AS rekey
     WHERE event."fromStageId" = rekey."oldId" AND event."agencyId" = rekey."agencyId";
    UPDATE sales.lead_stage_event AS event SET "toStageId" = rekey."newId"
      FROM pipeline_rekey AS rekey
     WHERE event."toStageId" = rekey."oldId" AND event."agencyId" = rekey."agencyId";

    UPDATE sales.lost_reason AS reason SET id = rekey."newId"
      FROM lost_reason_rekey AS rekey WHERE reason.id = rekey."oldId";
    UPDATE sales.lead AS lead SET "lostReasonId" = rekey."newId"
      FROM lost_reason_rekey AS rekey
     WHERE lead."lostReasonId" = rekey."oldId" AND lead."agencyId" = rekey."agencyId";

    ALTER TABLE sales.pipeline_automation ADD CONSTRAINT pipeline_automation_stage_fk
      FOREIGN KEY ("stageId", "agencyId") REFERENCES sales.pipeline_stage(id, "agencyId") ON DELETE CASCADE;
    ALTER TABLE sales.lead ADD CONSTRAINT lead_stage_agency_fk
      FOREIGN KEY ("stageId", "agencyId") REFERENCES sales.pipeline_stage(id, "agencyId") ON DELETE RESTRICT,
      ADD CONSTRAINT lead_lost_reason_agency_fk
      FOREIGN KEY ("lostReasonId", "agencyId") REFERENCES sales.lost_reason(id, "agencyId") ON DELETE RESTRICT;
    ALTER TABLE sales.lead_stage_event ADD CONSTRAINT lead_stage_event_from_stage_fk
      FOREIGN KEY ("fromStageId", "agencyId") REFERENCES sales.pipeline_stage(id, "agencyId") ON DELETE RESTRICT,
      ADD CONSTRAINT lead_stage_event_to_stage_fk
      FOREIGN KEY ("toStageId", "agencyId") REFERENCES sales.pipeline_stage(id, "agencyId") ON DELETE RESTRICT;

    ALTER TABLE sales.lead_stage_event ENABLE TRIGGER lead_stage_event_immutable_trigger;
    ALTER TABLE sales.lead ENABLE TRIGGER lead_transition_trigger;
  `);

  pgm.sql(String.raw`
    CREATE OR REPLACE FUNCTION sales.seed_default_pipeline(p_agency_id uuid) RETURNS void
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
  `);

  pgm.sql(String.raw`
    DROP FUNCTION job_runtime.expire_quotes(timestamp with time zone);

    CREATE FUNCTION job_runtime.expire_quotes(p_now timestamp with time zone) RETURNS TABLE ("agencyId" uuid, "leadId" uuid)
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF p_now IS NULL THEN
          RAISE EXCEPTION 'Quote expiry time is required'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_quote_expire_input';
        END IF;
        RETURN QUERY
          WITH expired AS (
            UPDATE "sales"."quote" AS quote
               SET "state" = 'EXPIRED',
                   "lockVersion" = quote."lockVersion" + 1,
                   "updatedAt" = date_trunc('milliseconds', clock_timestamp())
             WHERE quote."state" = 'SENT'
               AND quote."validUntil" < (p_now AT TIME ZONE 'UTC')::date
            RETURNING quote."agencyId", quote."leadId"
          )
          SELECT expired."agencyId", expired."leadId" FROM expired;
      END
      $$;
  `);

  pgm.sql(String.raw`
    CREATE FUNCTION job_runtime.read_lead_pipeline(p_agency_id uuid, p_lead_id uuid)
      RETURNS TABLE ("stageId" uuid, "position" integer, "type" text, "lockVersion" bigint, "depositReceivedAt" timestamp with time zone)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT stage.id, stage.position, stage.type, lead."lockVersion", lead."depositReceivedAt"
          FROM sales.lead AS lead
          JOIN sales.pipeline_stage AS stage
            ON stage.id = lead."stageId" AND stage."agencyId" = lead."agencyId"
         WHERE lead."agencyId" = p_agency_id AND lead.id = p_lead_id
      $$;

    CREATE FUNCTION job_runtime.read_automation_target(p_agency_id uuid, p_event text)
      RETURNS TABLE ("stageId" uuid, "position" integer, "type" text)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT stage.id, stage.position, stage.type
          FROM sales.pipeline_automation AS automation
          JOIN sales.pipeline_stage AS stage
            ON stage.id = automation."stageId" AND stage."agencyId" = automation."agencyId"
         WHERE automation."agencyId" = p_agency_id AND automation.event = p_event AND NOT stage.archived
      $$;

    CREATE FUNCTION job_runtime.read_first_operational_stage(p_agency_id uuid)
      RETURNS TABLE ("stageId" uuid, "position" integer, "type" text)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT stage.id, stage.position, stage.type
          FROM sales.pipeline_stage AS stage
         WHERE stage."agencyId" = p_agency_id AND stage.type = 'EM_OPERACAO' AND NOT stage.archived
         ORDER BY stage.position
         LIMIT 1
      $$;

    CREATE FUNCTION job_runtime.move_lead_stage_for_job(
      p_agency_id uuid, p_lead_id uuid, p_expected_lock_version bigint, p_to_stage_id uuid, p_reason text
    ) RETURNS text
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT sales.move_lead_stage(p_agency_id, p_lead_id, p_expected_lock_version, p_to_stage_id,
                                     'AUTOMATIC', NULL, p_reason)
      $$;

    CREATE FUNCTION job_runtime.list_trip_date_leads(p_today date)
      RETURNS TABLE ("agencyId" uuid, "leadId" uuid, "startDate" date, "endDate" date)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT DISTINCT quote."agencyId", quote."leadId", trip."startDate", trip."endDate"
          FROM sales.quote AS quote
          JOIN trip_ops.trip AS trip
            ON trip.id = quote."convertedTripId" AND trip."agencyId" = quote."agencyId"
         WHERE quote."convertedTripId" IS NOT NULL
           AND (trip."startDate" = p_today OR trip."endDate" < p_today)
      $$;

    CREATE FUNCTION job_runtime.list_follow_up_candidates(p_today date)
      RETURNS TABLE ("agencyId" uuid, "leadId" uuid, "lockVersion" bigint)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT lead."agencyId", lead.id, lead."lockVersion"
          FROM sales.lead AS lead
          JOIN sales.pipeline_stage AS stage
            ON stage.id = lead."stageId" AND stage."agencyId" = lead."agencyId"
         WHERE stage.type = 'A_ESPERA_CLIENTE'
           AND NOT ('FOLLOW_UP_DUE' = ANY (lead.tags))
           AND EXISTS (
             SELECT 1
               FROM sales.quote AS quote
              WHERE quote."leadId" = lead.id AND quote."agencyId" = lead."agencyId" AND quote.state = 'SENT'
                AND ((SELECT max(version."sentAt") FROM sales.quote_version AS version
                       WHERE version."quoteId" = quote.id AND version."agencyId" = quote."agencyId")
                     AT TIME ZONE 'UTC')::date <= p_today - 3
           )
      $$;

    CREATE FUNCTION job_runtime.add_follow_up_due_tag(p_agency_id uuid, p_lead_id uuid, p_expected_lock_version bigint)
      RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        UPDATE sales.lead AS lead
           SET tags = array_append(lead.tags, 'FOLLOW_UP_DUE'),
               "lockVersion" = lead."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE lead."agencyId" = p_agency_id AND lead.id = p_lead_id
           AND lead."lockVersion" = p_expected_lock_version
           AND NOT ('FOLLOW_UP_DUE' = ANY (lead.tags));
        IF FOUND THEN
          RETURN 'TAGGED';
        END IF;
        RETURN 'STALE';
      END
      $$;
  `);

  pgm.sql(String.raw`
    REVOKE EXECUTE ON FUNCTION job_runtime.expire_quotes(timestamp with time zone) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.read_lead_pipeline(uuid, uuid) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.read_automation_target(uuid, text) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.read_first_operational_stage(uuid) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.move_lead_stage_for_job(uuid, uuid, bigint, uuid, text) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.list_trip_date_leads(date) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.list_follow_up_candidates(date) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.add_follow_up_due_tag(uuid, uuid, bigint) FROM PUBLIC;

    GRANT EXECUTE ON FUNCTION job_runtime.expire_quotes(timestamp with time zone) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.read_lead_pipeline(uuid, uuid) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.read_automation_target(uuid, text) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.read_first_operational_stage(uuid) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.move_lead_stage_for_job(uuid, uuid, bigint, uuid, text) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.list_trip_date_leads(date) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.list_follow_up_candidates(date) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.add_follow_up_due_tag(uuid, uuid, bigint) TO travelos_worker_runtime;

    COMMENT ON FUNCTION job_runtime.expire_quotes(timestamp with time zone) IS 'Worker-scoped SENT to EXPIRED sweep; returns the Agency and Lead of each quote it expired, so the pipeline hook runs in the same transaction.';
    COMMENT ON FUNCTION job_runtime.move_lead_stage_for_job(uuid, uuid, bigint, uuid, text) IS 'Worker-scoped AUTOMATIC stage move through sales.move_lead_stage; the decision is made by the pipeline engine.';
  `);
};

exports.down = () => {
  throw new Error(
    "0007_pipeline_jobs is forward-only: restore a backup or roll forward with a new migration",
  );
};
