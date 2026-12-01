// Gateway sync worker (Task 9). The CT200 worker pulls website submissions from Supabase and imports them
// through the existing job_runtime import (0009). This migration adds only what the sync needs locally:
//   * the form lookup by slug (the website knows forms by slug, the lead import needs the form id);
//   * the last sync run, the push queue (filled by triggers in the same transaction as the change), dead
//     letters and the event log that makes a re-import a no-op;
//   * website events: accept with the click time as the decision time, and the customer's change comments.
// No table privilege is granted to the worker; the admin runtime may only read the customer comments.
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

  // 1. Tables. No table privilege goes to the worker or the admin runtime for the job tables: they are
  //    reached only through the functions below.
  pgm.sql(String.raw`
    -- Singleton: the last sync run, for the status endpoint.
    CREATE TABLE job_runtime.gateway_sync_state (
      id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      "lastRunAt" timestamptz NULL,
      "lastSuccessAt" timestamptz NULL,
      "lastErrorKind" text NULL CHECK ("lastErrorKind" IN ('REMOTE_UNAVAILABLE', 'REMOTE_REJECTED', 'LOCAL_UNAVAILABLE'))
    );
    INSERT INTO job_runtime.gateway_sync_state (id) VALUES (1);

    -- Push queue: one row per thing that must be published (a quote's links or a form), coalesced. The
    -- snapshot is built when the row is processed, so the row carries no content. Written by triggers in the
    -- same transaction as the change. A row that failed 48 times stays as DEAD with its error kind.
    CREATE TABLE job_runtime.gateway_push (
      id uuid PRIMARY KEY DEFAULT uuidv7(),
      kind text NOT NULL CHECK (kind IN ('QUOTE', 'FORM')),
      "agencyId" uuid NOT NULL,
      "subjectId" uuid NOT NULL,
      state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'DEAD')),
      attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      version bigint NOT NULL DEFAULT 1,
      "nextAttemptAt" timestamptz NOT NULL DEFAULT 'epoch',
      "leaseUntil" timestamptz NULL,
      "lastErrorKind" text NULL CHECK ("lastErrorKind" ~ '^[A-Z_]{3,40}$'),
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "updatedAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT gateway_push_subject_key UNIQUE (kind, "subjectId")
    );
    CREATE INDEX gateway_push_due_idx ON job_runtime.gateway_push ("nextAttemptAt") WHERE state = 'PENDING';

    -- Pulled rows that can never be imported. Only the remote id and an error kind: no payload, no PII.
    CREATE TABLE job_runtime.gateway_dead_letter (
      kind text NOT NULL CHECK (kind IN ('SUBMISSION', 'EVENT')),
      ref text NOT NULL CHECK (length(ref) BETWEEN 1 AND 64),
      "errorKind" text NOT NULL CHECK ("errorKind" ~ '^[A-Z_]{3,40}$'),
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (kind, ref)
    );

    -- Every public event the sync has handled, including refusals. It makes a re-import after a crash
    -- between the local commit and the remote delete a no-op.
    CREATE TABLE job_runtime.gateway_event_log (
      "remoteId" uuid PRIMARY KEY,
      kind text NOT NULL CHECK (kind IN ('ACCEPT', 'REQUEST_CHANGES')),
      outcome text NOT NULL CHECK (outcome ~ '^[A-Z_]{3,40}$'),
      "processedAt" timestamptz NOT NULL DEFAULT now()
    );

    -- Local failures per pulled remote row. After 10 the row is dead-lettered (and skipped), so one bad row
    -- cannot starve the batch. Remote ids only.
    CREATE TABLE job_runtime.gateway_pull_failure (
      kind text NOT NULL CHECK (kind IN ('SUBMISSION', 'EVENT')),
      ref text NOT NULL CHECK (length(ref) BETWEEN 1 AND 64),
      attempts integer NOT NULL DEFAULT 1 CHECK (attempts >= 1),
      "updatedAt" timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (kind, ref)
    );

    -- Quotes accepted through the website that still need their trip. The admin API sweeps this list: it is
    -- the process that holds the grants to create trips. After 5 failures the quote is given up (the staff
    -- convert button still works) and counted in the status.
    CREATE TABLE job_runtime.gateway_conversion (
      "quoteId" uuid PRIMARY KEY,
      "agencyId" uuid NOT NULL,
      -- attempts: every try, with backoff. failures: only the non-transient ones; these decide the give-up.
      attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
      "nextAttemptAt" timestamptz NOT NULL DEFAULT 'epoch',
      "gaveUp" boolean NOT NULL DEFAULT false,
      "createdAt" timestamptz NOT NULL DEFAULT now()
    );

    -- What a customer wrote when asking for changes on a proposal.
    CREATE TABLE sales.lead_customer_comment (
      id uuid PRIMARY KEY DEFAULT uuidv7(),
      "agencyId" uuid NOT NULL,
      "leadId" uuid NOT NULL,
      "quoteId" uuid NOT NULL,
      body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
      "clickedAt" timestamptz NOT NULL,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT lead_customer_comment_lead_fk FOREIGN KEY ("leadId", "agencyId") REFERENCES sales.lead(id, "agencyId") ON DELETE RESTRICT,
      CONSTRAINT lead_customer_comment_quote_fk FOREIGN KEY ("quoteId", "agencyId") REFERENCES sales.quote(id, "agencyId") ON DELETE RESTRICT
    );
    CREATE INDEX lead_customer_comment_lead_idx ON sales.lead_customer_comment ("agencyId", "leadId", "createdAt");

    REVOKE ALL ON TABLE job_runtime.gateway_sync_state, job_runtime.gateway_push,
      job_runtime.gateway_dead_letter, job_runtime.gateway_event_log, job_runtime.gateway_pull_failure,
      job_runtime.gateway_conversion, sales.lead_customer_comment FROM PUBLIC;
    GRANT SELECT ON TABLE sales.lead_customer_comment TO travelos_admin_runtime;
  `);

  // 2. Push queue writers: triggers in the same transaction as the change, so a rolled-back change leaves
  //    nothing queued and a committed one is never missed. Not executable by any runtime role.
  pgm.sql(String.raw`
    CREATE FUNCTION job_runtime.enqueue_gateway_push(p_kind text, p_agency_id uuid, p_subject_id uuid)
      RETURNS void
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        INSERT INTO job_runtime.gateway_push AS push (kind, "agencyId", "subjectId")
        VALUES (p_kind, p_agency_id, p_subject_id)
        ON CONFLICT (kind, "subjectId") DO UPDATE
          SET state = 'PENDING', attempts = 0, version = push.version + 1, "nextAttemptAt" = 'epoch',
              "leaseUntil" = NULL, "lastErrorKind" = NULL, "updatedAt" = now()
      $$;

    CREATE FUNCTION job_runtime.enqueue_gateway_quote_push() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF TG_TABLE_NAME = 'quote' THEN
          -- A new quote is a draft and has nothing to publish. Any state change may add or remove a page.
          IF TG_OP = 'UPDATE' AND OLD."state" IS DISTINCT FROM NEW."state" THEN
            PERFORM job_runtime.enqueue_gateway_push('QUOTE', NEW."agencyId", NEW."id");
          END IF;
        ELSE
          PERFORM job_runtime.enqueue_gateway_push('QUOTE', NEW."agencyId", NEW."quoteId");
        END IF;
        RETURN NULL;
      END
      $$;

    CREATE FUNCTION job_runtime.enqueue_gateway_form_push() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF OLD."latestVersion" IS DISTINCT FROM NEW."latestVersion"
           OR OLD."isAccepting" IS DISTINCT FROM NEW."isAccepting" THEN
          PERFORM job_runtime.enqueue_gateway_push('FORM', NEW."agencyId", NEW."id");
        END IF;
        RETURN NULL;
      END
      $$;

    CREATE TRIGGER gateway_push_quote_trigger AFTER UPDATE OF "state" ON sales.quote
      FOR EACH ROW EXECUTE FUNCTION job_runtime.enqueue_gateway_quote_push();
    CREATE TRIGGER gateway_push_quote_version_trigger AFTER INSERT ON sales.quote_version
      FOR EACH ROW EXECUTE FUNCTION job_runtime.enqueue_gateway_quote_push();
    CREATE TRIGGER gateway_push_quote_link_trigger AFTER INSERT OR UPDATE OF "revokedAt" ON sales.quote_share_link
      FOR EACH ROW EXECUTE FUNCTION job_runtime.enqueue_gateway_quote_push();
    CREATE TRIGGER gateway_push_form_trigger AFTER UPDATE OF "latestVersion", "isAccepting" ON sales.request_form
      FOR EACH ROW EXECUTE FUNCTION job_runtime.enqueue_gateway_form_push();
  `);

  // 3. Worker and admin functions. SECURITY DEFINER with a pinned search_path; each does one narrow thing.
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

    -- PARTIAL: the run hit its time cap but made progress; it counts as a success. After a run that failed because
    -- the website was unreachable, the first success puts back the pushes that gave up on that (REMOTE_UNAVAILABLE).
    -- Pushes the website rejected (REMOTE_REJECTED) are never put back here: they would only fail again.
    CREATE FUNCTION job_runtime.record_gateway_sync_run(p_at timestamptz, p_outcome text, p_error_kind text)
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
               "lastErrorKind" = CASE WHEN p_outcome <> 'FAILED' THEN NULL ELSE p_error_kind END
         WHERE id = 1;
        IF p_outcome <> 'FAILED' AND v_previous = 'REMOTE_UNAVAILABLE' THEN
          UPDATE job_runtime.gateway_push
             SET state = 'PENDING', attempts = 0, version = version + 1, "nextAttemptAt" = 'epoch',
                 "leaseUntil" = NULL, "lastErrorKind" = NULL, "updatedAt" = now()
           WHERE state = 'DEAD' AND "lastErrorKind" = 'REMOTE_UNAVAILABLE';
        END IF;
      END
      $$;

    CREATE FUNCTION job_runtime.record_gateway_pull_failure(p_kind text, p_ref text, p_max_attempts integer)
      RETURNS boolean
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_attempts integer;
      BEGIN
        INSERT INTO job_runtime.gateway_pull_failure AS failure (kind, ref)
        VALUES (p_kind, p_ref)
        ON CONFLICT (kind, ref) DO UPDATE SET attempts = failure.attempts + 1, "updatedAt" = now()
        RETURNING failure.attempts INTO v_attempts;
        IF v_attempts >= p_max_attempts THEN
          INSERT INTO job_runtime.gateway_dead_letter (kind, ref, "errorKind")
          VALUES (p_kind, p_ref, 'LOCAL_FAILURES')
          ON CONFLICT (kind, ref) DO NOTHING;
          RETURN true;
        END IF;
        RETURN false;
      END
      $$;

    -- Trip creation after a website accept: the admin API sweeps these.
    CREATE FUNCTION integration.list_gateway_conversions(p_limit integer)
      RETURNS TABLE ("agencyId" uuid, "quoteId" uuid)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT conversion."agencyId", conversion."quoteId"
          FROM job_runtime.gateway_conversion AS conversion
          JOIN sales.quote AS quote ON quote.id = conversion."quoteId" AND quote."agencyId" = conversion."agencyId"
         WHERE NOT conversion."gaveUp" AND conversion."nextAttemptAt" <= clock_timestamp()
           AND quote.state = 'ACCEPTED' AND quote."convertedTripId" IS NULL
         ORDER BY conversion."createdAt"
         LIMIT p_limit
      $$;

    CREATE FUNCTION integration.complete_gateway_conversion(p_quote_id uuid)
      RETURNS void
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        DELETE FROM job_runtime.gateway_conversion AS conversion WHERE conversion."quoteId" = p_quote_id
      $$;

    -- A failed try waits 1 minute, doubling up to 1 hour. Only a non-transient failure (p_transient false) counts
    -- toward the give-up; a deadlock or a dropped connection does not.
    CREATE FUNCTION integration.fail_gateway_conversion(p_quote_id uuid, p_max_failures integer, p_transient boolean)
      RETURNS boolean
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        UPDATE job_runtime.gateway_conversion AS conversion
           SET attempts = conversion.attempts + 1,
               failures = conversion.failures + CASE WHEN p_transient THEN 0 ELSE 1 END,
               "gaveUp" = conversion.failures + CASE WHEN p_transient THEN 0 ELSE 1 END >= p_max_failures,
               "nextAttemptAt" = clock_timestamp()
                 + pg_catalog.make_interval(secs => least(3600, 60 * power(2, least(conversion.attempts, 6)))::integer)
         WHERE conversion."quoteId" = p_quote_id
        RETURNING conversion."gaveUp"
      $$;

    -- The owner's "try the dead letters again": puts every dead push back in the queue, forgets the pull dead
    -- letters and their failure counters (the rows are still remote and are fetched again) and lets the quotes
    -- that were given up on be converted again.
    CREATE FUNCTION integration.retry_gateway_dead_letters()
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

    -- Status for the admin API: the last run, the queue depth and the dead letters (pull and push).
    CREATE FUNCTION integration.read_gateway_sync_state()
      RETURNS TABLE ("lastRunAt" timestamptz, "lastSuccessAt" timestamptz, "lastErrorKind" text,
                     "pendingPush" integer, "deadLetterCount" integer, "oldestDeadLetterAgeSeconds" bigint)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        WITH dead AS (
          SELECT push."updatedAt" AS since FROM job_runtime.gateway_push AS push WHERE push.state = 'DEAD'
          UNION ALL
          SELECT letter."createdAt" FROM job_runtime.gateway_dead_letter AS letter
          UNION ALL
          -- A given-up conversion no longer counts once its trip exists (the staff button was used).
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
               (SELECT extract(epoch FROM (clock_timestamp() - min(dead.since)))::bigint FROM dead)
          FROM job_runtime.gateway_sync_state AS state
         WHERE state.id = 1
      $$;

    CREATE FUNCTION job_runtime.record_gateway_dead_letter(p_kind text, p_ref text, p_error_kind text)
      RETURNS void
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        INSERT INTO job_runtime.gateway_dead_letter (kind, ref, "errorKind")
        VALUES (p_kind, p_ref, p_error_kind)
        ON CONFLICT (kind, ref) DO NOTHING
      $$;

    CREATE FUNCTION job_runtime.list_gateway_dead_letter_refs(p_kind text)
      RETURNS SETOF text
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT letter.ref FROM job_runtime.gateway_dead_letter AS letter WHERE letter.kind = p_kind
      $$;

    -- Queue: claim due rows under a lease, then complete or fail them. A row that changed again while it
    -- was being published (version moved on) is kept for another round instead of deleted.
    CREATE FUNCTION job_runtime.claim_gateway_push(p_now timestamptz, p_limit integer, p_lease_seconds integer)
      RETURNS TABLE ("pushId" uuid, "pushKind" text, "subjectId" uuid, "attempts" integer, "version" bigint)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        UPDATE job_runtime.gateway_push AS push
           SET "leaseUntil" = p_now + pg_catalog.make_interval(secs => p_lease_seconds)
         WHERE push.id IN (
                 SELECT due.id FROM job_runtime.gateway_push AS due
                  WHERE due.state = 'PENDING' AND due."nextAttemptAt" <= p_now
                    AND (due."leaseUntil" IS NULL OR due."leaseUntil" <= p_now)
                  ORDER BY due."nextAttemptAt", due.id
                  LIMIT p_limit
                  FOR UPDATE SKIP LOCKED)
        RETURNING push.id, push.kind, push."subjectId", push.attempts, push.version
      $$;

    CREATE FUNCTION job_runtime.complete_gateway_push(p_id uuid, p_version bigint)
      RETURNS void
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        WITH gone AS (
          DELETE FROM job_runtime.gateway_push AS push
           WHERE push.id = p_id AND push.version = p_version
          RETURNING push.id)
        UPDATE job_runtime.gateway_push AS push
           SET "leaseUntil" = NULL, "nextAttemptAt" = 'epoch'
         WHERE push.id = p_id AND NOT EXISTS (SELECT 1 FROM gone)
      $$;

    CREATE FUNCTION job_runtime.fail_gateway_push(
      p_id uuid, p_version bigint, p_now timestamptz, p_error_kind text, p_delay_seconds integer,
      p_max_attempts integer, p_permanent boolean
    )
      RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_row job_runtime.gateway_push%ROWTYPE;
        v_attempts integer;
      BEGIN
        SELECT * INTO v_row FROM job_runtime.gateway_push AS push WHERE push.id = p_id FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'GONE';
        END IF;
        IF v_row.version <> p_version THEN
          -- The subject changed again after this attempt began: start over with the new content.
          UPDATE job_runtime.gateway_push SET "leaseUntil" = NULL, "nextAttemptAt" = 'epoch' WHERE id = p_id;
          RETURN 'SUPERSEDED';
        END IF;
        v_attempts := v_row.attempts + 1;
        IF p_permanent OR v_attempts >= p_max_attempts THEN
          UPDATE job_runtime.gateway_push
             SET state = 'DEAD', attempts = v_attempts, "lastErrorKind" = p_error_kind,
                 "leaseUntil" = NULL, "updatedAt" = now()
           WHERE id = p_id;
          RETURN 'DEAD';
        END IF;
        UPDATE job_runtime.gateway_push
           SET attempts = v_attempts, "lastErrorKind" = p_error_kind, "leaseUntil" = NULL,
               "nextAttemptAt" = p_now + pg_catalog.make_interval(secs => p_delay_seconds), "updatedAt" = now()
         WHERE id = p_id;
        RETURN 'RETRY';
      END
      $$;

    -- Content of a form push: the latest published definition and whether the form is open.
    CREATE FUNCTION job_runtime.read_gateway_form_push(p_form_id uuid)
      RETURNS TABLE (slug text, "latestVersion" integer, "isAccepting" boolean, definition jsonb)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT form.slug, form."latestVersion", form."isAccepting", version.definition
          FROM sales.request_form AS form
          LEFT JOIN sales.request_form_version AS version
            ON version."formId" = form.id AND version."agencyId" = form."agencyId" AND version.version = form."latestVersion"
         WHERE form.id = p_form_id
      $$;

    -- Content of a quote push: one row per share link with the frozen customer snapshot and its state.
    -- canonicalPayload is the allowlisted proposal built when the version was sent; nothing else of the quote
    -- (net, supplier, internal notes) is read here.
    CREATE FUNCTION job_runtime.read_gateway_quote_push(p_quote_id uuid)
      RETURNS TABLE ("tokenHash" bytea, payload jsonb, "quoteState" text, "linkExpiresAt" timestamptz,
                     "revokedAt" timestamptz, "isLatest" boolean, "acceptedAt" timestamptz)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT link."tokenHash", version."canonicalPayload", quote."state", link."expiresAt", link."revokedAt",
               NOT EXISTS (
                 SELECT 1 FROM sales.quote_version AS newer
                  WHERE newer."quoteId" = version."quoteId" AND newer."versionNumber" > version."versionNumber"
               ),
               acceptance."acceptedAt"
          FROM sales.quote_share_link AS link
          JOIN sales.quote_version AS version
            ON version.id = link."versionId" AND version."agencyId" = link."agencyId"
          JOIN sales.quote AS quote
            ON quote.id = link."quoteId" AND quote."agencyId" = link."agencyId"
          LEFT JOIN sales.quote_acceptance AS acceptance ON acceptance."versionId" = version.id
         WHERE link."quoteId" = p_quote_id
      $$;

    -- Moves a card for a customer action. Like move_lead_stage_for_job it only moves to an automation
    -- target, but it records the customer link as the actor.
    CREATE FUNCTION job_runtime.move_lead_stage_for_customer_link(
      p_agency_id uuid, p_lead_id uuid, p_expected_lock_version bigint, p_to_stage_id uuid, p_reason text
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM sales.pipeline_automation AS automation
           WHERE automation."agencyId" = p_agency_id AND automation."stageId" = p_to_stage_id
        ) THEN
          RETURN 'INVALID_STAGE';
        END IF;
        RETURN sales.move_lead_stage(p_agency_id, p_lead_id, p_expected_lock_version, p_to_stage_id,
                                     'CUSTOMER_LINK', NULL, p_reason);
      END
      $$;

    -- A client action collected from the website, applied with the CLICK time as the decision time and the
    -- same rules as sales.accept_quote_share: latest version only, once, link not revoked or expired and quote
    -- valid at the click. Every handled event is logged, refusals included, so a retry changes nothing.
    -- A quote that the expiry sweep closed after the click still accepts, because the click was in time.
    CREATE FUNCTION job_runtime.apply_gateway_event(
      p_event_id uuid, p_kind text, p_token_hash bytea, p_payload jsonb, p_clicked_at timestamptz
    )
      RETURNS TABLE (outcome text, "agencyId" uuid, "leadId" uuid, "quoteId" uuid, "comment" text)
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        v_agency uuid;
        v_quote uuid;
        v_lead uuid;
        v_version uuid;
        v_version_number integer;
        v_state text;
        v_valid_until date;
        v_link_expires timestamptz;
        v_revoked timestamptz;
        v_outcome text;
        v_body text;
        v_day date := (p_clicked_at AT TIME ZONE 'UTC')::date;
      BEGIN
        IF p_event_id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('ACCEPT', 'REQUEST_CHANGES')
           OR p_token_hash IS NULL OR octet_length(p_token_hash) <> 32 OR p_clicked_at IS NULL THEN
          RAISE EXCEPTION 'Gateway event inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'gateway_event_input';
        END IF;
        IF EXISTS (SELECT 1 FROM job_runtime.gateway_event_log AS log WHERE log."remoteId" = p_event_id) THEN
          RETURN QUERY SELECT 'DUPLICATE'::text, NULL::uuid, NULL::uuid, NULL::uuid, NULL::text;
          RETURN;
        END IF;

        SELECT link."agencyId", link."quoteId", quote."leadId", version.id, version."versionNumber",
               quote."state", quote."validUntil", link."expiresAt", link."revokedAt"
          INTO v_agency, v_quote, v_lead, v_version, v_version_number, v_state, v_valid_until,
               v_link_expires, v_revoked
          FROM sales.quote_share_link AS link
          JOIN sales.quote_version AS version
            ON version.id = link."versionId" AND version."agencyId" = link."agencyId"
          JOIN sales.quote AS quote
            ON quote.id = link."quoteId" AND quote."agencyId" = link."agencyId"
         WHERE link."tokenHash" = p_token_hash
           FOR UPDATE OF quote;

        IF NOT FOUND OR v_revoked IS NOT NULL OR v_link_expires <= p_clicked_at THEN
          v_outcome := 'UNAVAILABLE';
        ELSIF EXISTS (
          SELECT 1 FROM sales.quote_version AS newer
           WHERE newer."quoteId" = v_quote AND newer."versionNumber" > v_version_number
        ) THEN
          v_outcome := 'SUPERSEDED';
        ELSIF EXISTS (SELECT 1 FROM sales.quote_acceptance AS acceptance WHERE acceptance."versionId" = v_version) THEN
          v_outcome := 'ALREADY_ACCEPTED';
        ELSIF v_valid_until < v_day OR v_state NOT IN ('SENT', 'EXPIRED')
              OR (p_kind = 'REQUEST_CHANGES' AND v_state <> 'SENT') THEN
          v_outcome := 'UNAVAILABLE';
        ELSIF p_kind = 'ACCEPT' THEN
          INSERT INTO sales.quote_acceptance ("versionId", "agencyId", "acceptedAt", "acceptedName")
          VALUES (v_version, v_agency, date_trunc('milliseconds', p_clicked_at), 'Cliente (ligação)');
          UPDATE sales.quote AS quote
             SET "state" = 'ACCEPTED',
                 "lockVersion" = quote."lockVersion" + 1,
                 "updatedAt" = date_trunc('milliseconds', clock_timestamp())
           WHERE quote.id = v_quote AND quote."agencyId" = v_agency;
          INSERT INTO job_runtime.gateway_conversion ("quoteId", "agencyId")
          VALUES (v_quote, v_agency)
          ON CONFLICT ON CONSTRAINT gateway_conversion_pkey DO NOTHING;
          v_outcome := 'ACCEPTED';
        ELSE
          v_body := btrim(p_payload ->> 'text');
          IF v_body IS NULL OR length(v_body) NOT BETWEEN 1 AND 2000 THEN
            v_outcome := 'INVALID';
          ELSE
            INSERT INTO sales.lead_customer_comment ("agencyId", "leadId", "quoteId", body, "clickedAt")
            VALUES (v_agency, v_lead, v_quote, v_body, p_clicked_at);
            v_outcome := 'CHANGES_RECORDED';
          END IF;
        END IF;

        INSERT INTO job_runtime.gateway_event_log ("remoteId", kind, outcome)
        VALUES (p_event_id, p_kind, v_outcome);
        RETURN QUERY SELECT v_outcome, v_agency, v_lead, v_quote, v_body;
      END
      $$;

    REVOKE EXECUTE ON FUNCTION job_runtime.enqueue_gateway_push(text, uuid, uuid) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.enqueue_gateway_quote_push() FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.enqueue_gateway_form_push() FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.find_request_form_id_by_slug(text) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.record_gateway_sync_run(timestamptz, text, text) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.record_gateway_pull_failure(text, text, integer) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION integration.list_gateway_conversions(integer) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION integration.complete_gateway_conversion(uuid) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION integration.fail_gateway_conversion(uuid, integer, boolean) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION integration.retry_gateway_dead_letters() FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION integration.read_gateway_sync_state() FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.record_gateway_dead_letter(text, text, text) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.list_gateway_dead_letter_refs(text) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.claim_gateway_push(timestamptz, integer, integer) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.complete_gateway_push(uuid, bigint) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.fail_gateway_push(uuid, bigint, timestamptz, text, integer, integer, boolean) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.read_gateway_form_push(uuid) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.read_gateway_quote_push(uuid) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.move_lead_stage_for_customer_link(uuid, uuid, bigint, uuid, text) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.apply_gateway_event(uuid, text, bytea, jsonb, timestamptz) FROM PUBLIC;

    GRANT EXECUTE ON FUNCTION job_runtime.find_request_form_id_by_slug(text) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.record_gateway_sync_run(timestamptz, text, text) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.record_gateway_pull_failure(text, text, integer) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION integration.list_gateway_conversions(integer) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION integration.complete_gateway_conversion(uuid) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION integration.fail_gateway_conversion(uuid, integer, boolean) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION integration.retry_gateway_dead_letters() TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION integration.read_gateway_sync_state() TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.record_gateway_dead_letter(text, text, text) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.list_gateway_dead_letter_refs(text) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.claim_gateway_push(timestamptz, integer, integer) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.complete_gateway_push(uuid, bigint) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.fail_gateway_push(uuid, bigint, timestamptz, text, integer, integer, boolean) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.read_gateway_form_push(uuid) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.read_gateway_quote_push(uuid) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.move_lead_stage_for_customer_link(uuid, uuid, bigint, uuid, text) TO travelos_worker_runtime;
    GRANT EXECUTE ON FUNCTION job_runtime.apply_gateway_event(uuid, text, bytea, jsonb, timestamptz) TO travelos_worker_runtime;

    COMMENT ON FUNCTION job_runtime.find_request_form_id_by_slug(text) IS 'Worker-scoped lookup of the request form id for a website slug. NULL when no form or more than one form has it.';
    COMMENT ON FUNCTION job_runtime.apply_gateway_event(uuid, text, bytea, jsonb, timestamptz) IS 'Worker-scoped application of a website ACCEPT or REQUEST_CHANGES event with the click time as the decision time. Idempotent by remote event id.';
  `);
};

exports.down = () => {
  throw new Error(
    "0011_gateway_sync is forward-only: restore a backup or roll forward with a new migration",
  );
};
