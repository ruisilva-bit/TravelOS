// Gateway sync worker (Task 9). The CT200 worker pulls website submissions from Supabase and imports them
// through the existing job_runtime import (0009). This migration adds only what the sync needs locally:
//   * the form lookup by slug (the website knows forms by slug, the lead import needs the form id);
//   * one singleton row with the last sync run, for the status endpoint and the Definições screen.
// No table privilege is granted to the worker or to the admin runtime: both use narrow functions only.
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
      IF to_regclass('sales.request_form') IS NULL
        OR to_regproc('job_runtime.import_request') IS NULL THEN
        RAISE EXCEPTION '0011 applies only to a database at the 0010 head';
      END IF;
    END
    $migration_context$;
  `);

  // 1. Singleton state of the gateway sync. Only the job functions below write it.
  pgm.sql(String.raw`
    CREATE TABLE job_runtime.gateway_sync_state (
      id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      "lastRunAt" timestamptz NULL,
      "lastSuccessAt" timestamptz NULL,
      "lastErrorKind" text NULL CHECK ("lastErrorKind" IN ('REMOTE_UNAVAILABLE', 'LOCAL_UNAVAILABLE')),
      "deadLetterCount" integer NOT NULL DEFAULT 0 CHECK ("deadLetterCount" >= 0)
    );
    INSERT INTO job_runtime.gateway_sync_state (id) VALUES (1);
    REVOKE ALL ON TABLE job_runtime.gateway_sync_state FROM PUBLIC;
  `);

  // 2. Worker and admin functions. SECURITY DEFINER with a pinned search_path; each does one narrow thing.
  pgm.sql(String.raw`
    -- The form a website submission belongs to. Slugs are unique per agency; a single agency is TravelOS's
    -- model, so a slug that matches two forms is refused (NULL) rather than guessed.
    CREATE FUNCTION job_runtime.find_request_form_id_by_slug(p_slug text)
      RETURNS uuid
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT CASE WHEN count(*) = 1 THEN (array_agg(form.id))[1] END
          FROM sales.request_form AS form
         WHERE form.slug = p_slug
      $$;

    CREATE FUNCTION job_runtime.record_gateway_sync_run(
      p_at timestamptz, p_outcome text, p_error_kind text, p_dead_letter_count integer
    )
      RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF p_outcome NOT IN ('SUCCEEDED', 'FAILED') THEN
          RAISE EXCEPTION 'Unknown gateway sync outcome';
        END IF;
        UPDATE job_runtime.gateway_sync_state
           SET "lastRunAt" = p_at,
               "lastSuccessAt" = CASE WHEN p_outcome = 'SUCCEEDED' THEN p_at ELSE "lastSuccessAt" END,
               "lastErrorKind" = CASE WHEN p_outcome = 'SUCCEEDED' THEN NULL ELSE p_error_kind END,
               "deadLetterCount" = p_dead_letter_count
         WHERE id = 1;
      END
      $$;

    CREATE FUNCTION integration.read_gateway_sync_state()
      RETURNS TABLE ("lastRunAt" timestamptz, "lastSuccessAt" timestamptz, "lastErrorKind" text,
                     "deadLetterCount" integer)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT state."lastRunAt", state."lastSuccessAt", state."lastErrorKind", state."deadLetterCount"
          FROM job_runtime.gateway_sync_state AS state
         WHERE state.id = 1
      $$;

    REVOKE EXECUTE ON FUNCTION job_runtime.find_request_form_id_by_slug(text) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.record_gateway_sync_run(timestamptz, text, text, integer) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION integration.read_gateway_sync_state() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION job_runtime.find_request_form_id_by_slug(text) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.record_gateway_sync_run(timestamptz, text, text, integer) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION integration.read_gateway_sync_state() TO travelos_admin_runtime;
    COMMENT ON FUNCTION job_runtime.find_request_form_id_by_slug(text) IS 'Worker-scoped lookup of the request form id for a website slug. NULL when no form or more than one form has it.';
  `);
};

exports.down = () => {
  throw new Error(
    "0011_gateway_sync is forward-only: restore a backup or roll forward with a new migration",
  );
};
