// Gateway follow-ups from the final review. Everything here changes objects of applied migrations, so it is new:
//   * the sync state keeps a short, sanitized error class of the last failed run ("lastErrorDetail": TLS_ERROR,
//     AUTH_FAILED, HOST_UNREACHABLE, ...), written by a separate function after the run is recorded and cleared
//     by the next record_gateway_sync_run; the status read returns it;
//   * traveller data the website sent but the rules refused (INVALID) stays on the website as a pull dead letter
//     (the TypeScript side keeps the remote row); this migration adds the per-Lead count of such refusals
//     (integration.lead_rejected_traveller_data) and makes "try again" forget the refusal so the event is
//     applied once more instead of being answered as a duplicate;
//   * a trip's published documentation page is pushed again when the trip's title, dates or its customer-facing
//     itinerary lines change (before, only files and links queued a push).
// Applied migrations are never edited.

exports.up = (pgm) => {
  pgm.sql(String.raw`
    ALTER TABLE job_runtime.gateway_sync_state
      ADD COLUMN "lastErrorDetail" text NULL CHECK ("lastErrorDetail" ~ '^[A-Z_]{3,30}$');

    CREATE OR REPLACE FUNCTION job_runtime.record_gateway_sync_run(p_at timestamptz, p_outcome text, p_error_kind text)
      RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_previous text;
      BEGIN
        IF p_outcome NOT IN ('SUCCEEDED', 'FAILED', 'PARTIAL') THEN
          RAISE EXCEPTION 'Unknown gateway sync outcome';
        END IF;
        SELECT state."lastErrorKind" INTO v_previous FROM job_runtime.gateway_sync_state AS state WHERE state.id = 1;
        UPDATE job_runtime.gateway_sync_state
           SET "lastRunAt" = p_at,
               "lastSuccessAt" = CASE WHEN p_outcome <> 'FAILED' THEN p_at ELSE "lastSuccessAt" END,
               "lastErrorKind" = CASE WHEN p_outcome <> 'FAILED' THEN NULL ELSE p_error_kind END,
               "lastErrorDetail" = NULL
         WHERE id = 1;
        IF p_outcome <> 'FAILED' AND v_previous = 'REMOTE_UNAVAILABLE' THEN
          UPDATE job_runtime.gateway_push
             SET state = 'PENDING', attempts = 0, version = version + 1, "nextAttemptAt" = 'epoch',
                 "leaseUntil" = NULL, "lastErrorKind" = NULL, "updatedAt" = now()
           WHERE state = 'DEAD' AND "lastErrorKind" = 'REMOTE_UNAVAILABLE';
        END IF;
      END
      $$;

    -- Called right after a FAILED run is recorded: a class such as TLS_ERROR, never driver text.
    CREATE FUNCTION job_runtime.record_gateway_sync_error_detail(p_detail text)
      RETURNS void
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        UPDATE job_runtime.gateway_sync_state AS state
           SET "lastErrorDetail" = p_detail
         WHERE state.id = 1 AND state."lastErrorKind" IS NOT NULL AND p_detail ~ '^[A-Z_]{3,30}$'
      $$;

    DROP FUNCTION integration.read_gateway_sync_state();
    CREATE FUNCTION integration.read_gateway_sync_state()
      RETURNS TABLE ("lastRunAt" timestamptz, "lastSuccessAt" timestamptz, "lastErrorKind" text,
                     "pendingPush" integer, "deadLetterCount" integer, "oldestDeadLetterAgeSeconds" bigint,
                     "pendingUploads" integer, "oldestUploadAgeSeconds" bigint, "lastErrorDetail" text)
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
               (SELECT extract(epoch FROM (clock_timestamp() - state."oldestUploadAt"))::bigint),
               state."lastErrorDetail"
          FROM job_runtime.gateway_sync_state AS state
         WHERE state.id = 1
      $$;

    -- Same as 0011, plus: a refused TRAVELLER_DATA event is forgotten, so the retry applies it again (its row is
    -- still on the website) instead of finding it in the log and answering DUPLICATE.
    CREATE OR REPLACE FUNCTION integration.retry_gateway_dead_letters()
      RETURNS TABLE (pushes integer, pulls integer, conversions integer)
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_pushes integer;
        v_pulls integer;
        v_conversions integer;
      BEGIN
        UPDATE job_runtime.gateway_push
           SET state = 'PENDING', attempts = 0, version = version + 1, "nextAttemptAt" = 'epoch',
               "leaseUntil" = NULL, "lastErrorKind" = NULL, "updatedAt" = now()
         WHERE state = 'DEAD';
        GET DIAGNOSTICS v_pushes = ROW_COUNT;
        DELETE FROM job_runtime.gateway_event_log AS log
         WHERE log.kind = 'TRAVELLER_DATA' AND log.outcome = 'INVALID'
           AND log."remoteId"::text IN (
                 SELECT letter.ref FROM job_runtime.gateway_dead_letter AS letter
                  WHERE letter.kind = 'EVENT' AND letter."errorKind" = 'TRAVELLER_DATA_INVALID');
        DELETE FROM job_runtime.gateway_dead_letter;
        GET DIAGNOSTICS v_pulls = ROW_COUNT;
        DELETE FROM job_runtime.gateway_pull_failure;
        UPDATE job_runtime.gateway_conversion
           SET "gaveUp" = false, attempts = 0, failures = 0, "nextAttemptAt" = 'epoch'
         WHERE "gaveUp";
        GET DIAGNOSTICS v_conversions = ROW_COUNT;
        RETURN QUERY SELECT v_pushes, v_pulls, v_conversions;
      END
      $$;

    -- How many times the customer sent traveller data that could not be accepted, for this Lead's links, since
    -- the last time data was accepted. Counts only; callable from the admin runtime.
    CREATE FUNCTION integration.lead_rejected_traveller_data(p_agency_id uuid, p_lead_id uuid)
      RETURNS integer
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        WITH links AS (
          SELECT link."tokenHash"
            FROM sales.quote_share_link AS link
            JOIN sales.quote AS quote ON quote.id = link."quoteId" AND quote."agencyId" = link."agencyId"
           WHERE quote."agencyId" = p_agency_id AND quote."leadId" = p_lead_id
        ),
        last_applied AS (
          SELECT max(log."processedAt") AS at
            FROM job_runtime.gateway_event_log AS log
           WHERE log.kind = 'TRAVELLER_DATA' AND log.outcome = 'TRAVELLER_DATA_APPLIED'
             AND log."tokenHash" IN (SELECT "tokenHash" FROM links)
        )
        SELECT count(*)::integer
          FROM job_runtime.gateway_event_log AS log
         WHERE log.kind = 'TRAVELLER_DATA' AND log.outcome = 'INVALID'
           AND log."tokenHash" IN (SELECT "tokenHash" FROM links)
           AND log."processedAt" > COALESCE((SELECT at FROM last_applied), '-infinity'::timestamptz)
      $$;

    -- Trip documentation: the title, the dates and the customer-facing itinerary lines are part of the page.
    CREATE FUNCTION job_runtime.enqueue_gateway_trip_docs_summary_push() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM trip_ops.trip_docs_link AS link WHERE link."agencyId" = NEW."agencyId" AND link."tripId" = NEW.id
        ) THEN
          PERFORM job_runtime.enqueue_gateway_push('TRIP_DOCS', NEW."agencyId", NEW.id);
        END IF;
        RETURN NULL;
      END
      $$;
    REVOKE EXECUTE ON FUNCTION job_runtime.enqueue_gateway_trip_docs_summary_push() FROM PUBLIC;
    CREATE TRIGGER gateway_push_trip_docs_trip_trigger AFTER UPDATE OF title, "startDate", "endDate" ON trip_ops.trip
      FOR EACH ROW
      WHEN (OLD.title IS DISTINCT FROM NEW.title OR OLD."startDate" IS DISTINCT FROM NEW."startDate"
            OR OLD."endDate" IS DISTINCT FROM NEW."endDate")
      EXECUTE FUNCTION job_runtime.enqueue_gateway_trip_docs_summary_push();
    -- The itinerary lines reuse the 0013 function (it reads agencyId and tripId from the row and queues only
    -- for trips that have a published link).
    CREATE TRIGGER gateway_push_trip_docs_item_trigger
      AFTER INSERT OR DELETE OR UPDATE OF "customerTitle", "customerDescription", "sortOrder", state ON trip_ops.itinerary_item
      FOR EACH ROW EXECUTE FUNCTION job_runtime.enqueue_gateway_trip_docs_push();

    REVOKE EXECUTE ON FUNCTION job_runtime.record_gateway_sync_error_detail(text) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION integration.read_gateway_sync_state() FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION integration.lead_rejected_traveller_data(uuid, uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION job_runtime.record_gateway_sync_error_detail(text) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION integration.read_gateway_sync_state() TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION integration.lead_rejected_traveller_data(uuid, uuid) TO travelos_admin_runtime;
  `);
};

exports.down = () => {
  throw new Error(
    "0016_gateway_followups is forward-only: restore a backup or roll forward with a new migration",
  );
};
