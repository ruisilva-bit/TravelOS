// Customer links of an accepted quote keep working for the next steps (payment, traveller data).
//   * the share-link guard allows one change after acceptance: a later expiresAt on an unrevoked link of an
//     ACCEPTED quote. Everything else stays append-only (only revocation, as before);
//   * an AFTER trigger on the quote state extends every unrevoked, still-active link of that quote to
//     GREATEST(expiresAt, now() + 90 days, trip end date + 30 days). A link that was already expired or revoked
//     before the acceptance is not revived;
//   * quote_share_link_expiry_check becomes: expiresAt after createdAt and at most 1100 days after it (an
//     extended link may outlive the old 366-day bound). Every extension and floor is capped to that bound;
//   * the gateway push trigger on links also fires on expiresAt, so the website gets the new expiry.
// Applied migrations are never edited.

exports.up = (pgm) => {
  pgm.sql(String.raw`
    CREATE OR REPLACE FUNCTION sales.guard_quote_share_link_mutation() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog', 'pg_temp'
      AS $$
      BEGIN
        IF TG_OP = 'UPDATE'
           AND OLD."revokedAt" IS NULL AND NEW."revokedAt" IS NOT NULL
           AND (pg_catalog.to_jsonb(NEW) - 'revokedAt') = (pg_catalog.to_jsonb(OLD) - 'revokedAt') THEN
          RETURN NEW;
        END IF;
        IF TG_OP = 'UPDATE'
           AND OLD."revokedAt" IS NULL AND NEW."revokedAt" IS NULL
           AND OLD."expiresAt" > pg_catalog.now()
           AND NEW."expiresAt" > OLD."expiresAt"
           AND NEW."expiresAt" <= NEW."createdAt" + interval '1100 days'
           AND (pg_catalog.to_jsonb(NEW) - 'expiresAt') = (pg_catalog.to_jsonb(OLD) - 'expiresAt')
           AND EXISTS (
             SELECT 1 FROM sales.quote AS quote
              WHERE quote."id" = NEW."quoteId" AND quote."agencyId" = NEW."agencyId" AND quote."state" = 'ACCEPTED'
           ) THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'Quote share links are append-only; only revocation, or extension after acceptance, is permitted'
          USING ERRCODE = '55000', CONSTRAINT = 'quote_share_link_immutable';
      END
      $$;

    CREATE FUNCTION sales.extend_quote_links_on_acceptance() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        UPDATE sales.quote_share_link AS link
           SET "expiresAt" = GREATEST(link."expiresAt", LEAST(
                 GREATEST(now() + make_interval(days => 90), ((NEW."endDate" + 30)::timestamp AT TIME ZONE 'UTC')),
                 link."createdAt" + interval '1100 days'))
         WHERE link."quoteId" = NEW."id" AND link."agencyId" = NEW."agencyId"
           AND link."revokedAt" IS NULL AND link."expiresAt" > now()
           AND link."expiresAt" < LEAST(
                 GREATEST(now() + make_interval(days => 90), ((NEW."endDate" + 30)::timestamp AT TIME ZONE 'UTC')),
                 link."createdAt" + interval '1100 days');
        RETURN NULL;
      END
      $$;

    REVOKE EXECUTE ON FUNCTION sales.extend_quote_links_on_acceptance() FROM PUBLIC;

    CREATE TRIGGER quote_extend_links_on_acceptance_trigger AFTER UPDATE OF "state" ON sales.quote
      FOR EACH ROW
      WHEN (NEW."state" = 'ACCEPTED' AND OLD."state" IS DISTINCT FROM NEW."state")
      EXECUTE FUNCTION sales.extend_quote_links_on_acceptance();

    ALTER TABLE sales.quote_share_link DROP CONSTRAINT quote_share_link_expiry_check;
    ALTER TABLE sales.quote_share_link ADD CONSTRAINT quote_share_link_expiry_check
      CHECK ("expiresAt" > "createdAt" AND "expiresAt" <= "createdAt" + interval '1100 days');

    DROP TRIGGER gateway_push_quote_link_trigger ON sales.quote_share_link;
    CREATE TRIGGER gateway_push_quote_link_trigger AFTER INSERT OR UPDATE OF "revokedAt", "expiresAt" ON sales.quote_share_link
      FOR EACH ROW EXECUTE FUNCTION job_runtime.enqueue_gateway_quote_push();
  `);
};

exports.down = () => {
  throw new Error(
    "0015_quote_link_acceptance is forward-only: restore a backup or roll forward with a new migration",
  );
};
