// Pipeline jobs: worker-scoped access for the pipeline engine, and lost-reason administration. The worker role has no privilege on the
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
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        -- The worker may only move a card to a stage the automation rules name: an event target, or the
        -- first operational stage (where an accepted trip waits). Anything else is refused.
        IF NOT EXISTS (
             SELECT 1 FROM sales.pipeline_automation AS automation
              WHERE automation."agencyId" = p_agency_id AND automation."stageId" = p_to_stage_id
           )
           AND p_to_stage_id IS DISTINCT FROM (
             SELECT stage.id FROM sales.pipeline_stage AS stage
              WHERE stage."agencyId" = p_agency_id AND stage.type = 'EM_OPERACAO' AND NOT stage.archived
              ORDER BY stage.position LIMIT 1
           ) THEN
          RETURN 'INVALID_STAGE';
        END IF;
        RETURN sales.move_lead_stage(p_agency_id, p_lead_id, p_expected_lock_version, p_to_stage_id,
                                     'AUTOMATIC', NULL, p_reason);
      END
      $$;

    -- Every trip that has started by p_today (a catch-up after an outage is included). Leads already
    -- CONCLUIDO or PERDIDO are left out, and so is a card that is already operational at or past the
    -- TRIP_STARTED target while its trip is still running. The engine still decides each move; this only
    -- bounds the scan.
    CREATE FUNCTION job_runtime.list_trip_date_leads(p_today date)
      RETURNS TABLE ("agencyId" uuid, "leadId" uuid, "startDate" date, "endDate" date)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT DISTINCT quote."agencyId", quote."leadId", trip."startDate", trip."endDate"
          FROM sales.quote AS quote
          JOIN trip_ops.trip AS trip
            ON trip.id = quote."convertedTripId" AND trip."agencyId" = quote."agencyId"
          JOIN sales.lead AS lead
            ON lead.id = quote."leadId" AND lead."agencyId" = quote."agencyId"
          JOIN sales.pipeline_stage AS stage
            ON stage.id = lead."stageId" AND stage."agencyId" = lead."agencyId"
         WHERE quote."convertedTripId" IS NOT NULL
           AND trip."startDate" <= p_today
           AND stage.type NOT IN ('CONCLUIDO', 'PERDIDO')
           AND NOT (
             stage.type = 'EM_OPERACAO' AND trip."endDate" >= p_today
             AND stage.position >= COALESCE((
               SELECT target.position FROM sales.pipeline_automation AS automation
                 JOIN sales.pipeline_stage AS target
                   ON target.id = automation."stageId" AND target."agencyId" = automation."agencyId"
                WHERE automation."agencyId" = lead."agencyId" AND automation.event = 'TRIP_STARTED'
                  AND NOT target.archived
             ), 2147483647)
           )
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

  // Lost reasons: compare-and-swap upsert and archive, like the stage functions in 0006.
  pgm.sql(String.raw`
    CREATE FUNCTION sales.upsert_lost_reason(
      p_agency_id uuid, p_reason_id uuid, p_expected_lock_version bigint, p_label text, p_position integer
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF p_agency_id IS NULL OR p_reason_id IS NULL OR p_label IS NULL OR
           length(btrim(p_label)) NOT BETWEEN 1 AND 80 OR p_position IS NULL OR p_position < 1 THEN
          RAISE EXCEPTION 'Lost reason inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'lost_reason_upsert_input';
        END IF;

        IF p_expected_lock_version IS NULL THEN
          INSERT INTO sales.lost_reason (id, "agencyId", label, position)
          VALUES (p_reason_id, p_agency_id, btrim(p_label), p_position);
          RETURN 'CREATED';
        END IF;

        UPDATE sales.lost_reason AS reason
           SET label = btrim(p_label),
               position = p_position,
               "lockVersion" = reason."lockVersion" + 1
         WHERE reason.id = p_reason_id AND reason."agencyId" = p_agency_id
           AND reason."lockVersion" = p_expected_lock_version;
        IF FOUND THEN
          RETURN 'UPDATED';
        END IF;
        IF EXISTS (SELECT 1 FROM sales.lost_reason AS reason WHERE reason.id = p_reason_id AND reason."agencyId" = p_agency_id) THEN
          RETURN 'STALE';
        END IF;
        RETURN 'NOT_FOUND';
      END
      $$;

    CREATE FUNCTION sales.archive_lost_reason(p_agency_id uuid, p_reason_id uuid) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        UPDATE sales.lost_reason AS reason
           SET archived = true, "lockVersion" = reason."lockVersion" + 1
         WHERE reason.id = p_reason_id AND reason."agencyId" = p_agency_id;
        IF FOUND THEN
          RETURN 'ARCHIVED';
        END IF;
        RETURN 'NOT_FOUND';
      END
      $$;

    REVOKE EXECUTE ON FUNCTION sales.upsert_lost_reason(uuid, uuid, bigint, text, integer) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION sales.archive_lost_reason(uuid, uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION sales.upsert_lost_reason(uuid, uuid, bigint, text, integer) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.archive_lost_reason(uuid, uuid) TO travelos_admin_runtime;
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
  addQuoteDatesGuard(pgm);
};

// Quote send needs the trip's dates. The application refuses a send without them (DATES_REQUIRED);
// this guard keeps the database honest for any other path into SENT. set_quote_state is redefined with
// the same signature and grants: the only change is the SENT check, returned as an outcome so the
// caller's transaction rolls back cleanly.
const addQuoteDatesGuard = (pgm) => {
  pgm.sql(String.raw`
    CREATE OR REPLACE FUNCTION sales.set_quote_state(
      p_agency_id uuid, p_quote_id uuid, p_expected_lock_version bigint,
      p_from_states text[], p_to_state text
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        quote_state text;
        quote_version bigint;
        quote_start date;
        quote_end date;
      BEGIN
        IF p_agency_id IS NULL OR p_quote_id IS NULL OR p_expected_lock_version IS NULL OR p_expected_lock_version < 0 OR
           p_from_states IS NULL OR cardinality(p_from_states) = 0 OR p_to_state IS NULL OR
           NOT (p_from_states <@ ARRAY['DRAFT', 'SENT', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'ARCHIVED']::text[]) OR
           NOT (p_to_state = ANY (ARRAY['DRAFT', 'SENT', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'ARCHIVED']::text[])) THEN
          RAISE EXCEPTION 'Quote state inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_quote_state_input';
        END IF;
        SELECT quote."state", quote."lockVersion", quote."startDate", quote."endDate"
          INTO quote_state, quote_version, quote_start, quote_end
          FROM "sales"."quote" AS quote
         WHERE quote."agencyId" = p_agency_id AND quote."id" = p_quote_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF quote_version <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        IF NOT (quote_state = ANY (p_from_states)) THEN
          RETURN 'INVALID_STATE';
        END IF;
        IF p_to_state = 'SENT' AND (quote_start IS NULL OR quote_end IS NULL) THEN
          RETURN 'DATES_REQUIRED';
        END IF;
        UPDATE "sales"."quote" AS quote
           SET "state" = p_to_state,
               "lockVersion" = quote."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE quote."agencyId" = p_agency_id AND quote."id" = p_quote_id;
        RETURN 'UPDATED';
      END
      $$;
  `);
};

exports.down = () => {
  throw new Error(
    "0007_pipeline_jobs is forward-only: restore a backup or roll forward with a new migration",
  );
};
