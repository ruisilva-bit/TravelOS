// Post-acceptance flows, backend part (Task 10a). Adds only what the flows need:
//   * agency payment details: IBAN and free-text payment instructions, written through the existing
//     protected profile compare-and-swap (the function is replaced because its argument list grows);
//   * a protected reservation confirmation compare-and-swap: a supplier reference is stored with CONFIRMED,
//     and CONFIRMED goes back to PROVISIONAL (the "pending" state). The admin runtime has no UPDATE on
//     trip_ops.reservation, so the change goes only through this function.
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
        OR to_regproc('organization.update_agency_profile') IS NULL
        OR to_regclass('trip_ops.reservation') IS NULL THEN
        RAISE EXCEPTION '0012 applies only to a database at the 0011 head';
      END IF;
    END
    $migration_context$;
  `);

  pgm.sql(String.raw`
    ALTER TABLE organization.agency
      ADD COLUMN iban text NULL,
      ADD COLUMN "paymentInstructions" text NULL,
      ADD CONSTRAINT agency_iban_shape CHECK (iban IS NULL OR (length(iban) BETWEEN 15 AND 34 AND iban ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]+$')),
      ADD CONSTRAINT agency_payment_instructions_shape CHECK ("paymentInstructions" IS NULL OR length(btrim("paymentInstructions")) BETWEEN 1 AND 1000);
    COMMENT ON COLUMN organization.agency.iban IS 'Bank account customers pay the deposit to (compact, uppercase; checksum validated by the application).';
    COMMENT ON COLUMN organization.agency."paymentInstructions" IS 'Free-text payment instructions printed in ready-to-send messages.';
  `);

  // The old four-argument-text signature is replaced: drop it, then create the extended one.
  pgm.sql(String.raw`
    DROP FUNCTION organization.update_agency_profile(uuid, integer, text, text, text, text);

    CREATE FUNCTION organization.update_agency_profile(
      p_agency_id uuid, p_expected_lock_version integer,
      p_display_name text, p_email text, p_phone text, p_website text,
      p_iban text, p_payment_instructions text
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF p_agency_id IS NULL OR p_expected_lock_version IS NULL OR p_expected_lock_version < 1 OR
           p_display_name IS NULL OR length(btrim(p_display_name)) = 0 OR length(p_display_name) > 120 THEN
          RAISE EXCEPTION 'Agency profile update inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'agency_profile_update_input';
        END IF;
        UPDATE "organization"."agency" AS agency
           SET "displayName" = p_display_name,
               "email" = p_email,
               "phone" = p_phone,
               "website" = p_website,
               "iban" = p_iban,
               "paymentInstructions" = p_payment_instructions,
               "lockVersion" = agency."lockVersion" + 1
         WHERE agency."id" = p_agency_id
           AND agency."lockVersion" = p_expected_lock_version;
        IF FOUND THEN
          RETURN 'UPDATED';
        END IF;
        IF EXISTS (SELECT 1 FROM "organization"."agency" AS agency WHERE agency."id" = p_agency_id) THEN
          RETURN 'STALE';
        END IF;
        RETURN 'NOT_FOUND';
      END
      $$;

    GRANT EXECUTE ON FUNCTION organization.update_agency_profile(uuid, integer, text, text, text, text, text, text) TO travelos_admin_runtime;
  `);

  // Reservation confirmation. Outcomes: 'UPDATED', 'STALE', 'NOT_FOUND' or 'INVALID_STATE'.
  // Confirm: PROVISIONAL or HELD -> CONFIRMED with a supplier reference.
  // Unconfirm: CONFIRMED -> PROVISIONAL (the reference is kept).
  pgm.sql(String.raw`
    CREATE FUNCTION trip_ops.cas_set_reservation_confirmation(
      p_agency_id uuid, p_trip_id uuid, p_reservation_id uuid, p_expected_lock_version bigint,
      p_confirm boolean, p_supplier_reference text
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        current_state text;
        current_lock bigint;
      BEGIN
        IF p_agency_id IS NULL OR p_trip_id IS NULL OR p_reservation_id IS NULL OR
           p_expected_lock_version IS NULL OR p_expected_lock_version < 0 OR p_confirm IS NULL OR
           (p_confirm AND (p_supplier_reference IS NULL OR length(btrim(p_supplier_reference)) NOT BETWEEN 1 AND 60)) THEN
          RAISE EXCEPTION 'Reservation confirmation inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'reservation_confirmation_input';
        END IF;

        SELECT reservation.state, reservation."lockVersion"
          INTO current_state, current_lock
          FROM "trip_ops"."reservation" AS reservation
         WHERE reservation."agencyId" = p_agency_id
           AND reservation."tripId" = p_trip_id
           AND reservation.id = p_reservation_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF current_lock <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        IF p_confirm AND current_state NOT IN ('PROVISIONAL', 'HELD') THEN
          RETURN 'INVALID_STATE';
        END IF;
        IF NOT p_confirm AND current_state <> 'CONFIRMED' THEN
          RETURN 'INVALID_STATE';
        END IF;

        UPDATE "trip_ops"."reservation" AS reservation
           SET state = CASE WHEN p_confirm THEN 'CONFIRMED' ELSE 'PROVISIONAL' END,
               "supplierReference" = CASE WHEN p_confirm THEN btrim(p_supplier_reference) ELSE reservation."supplierReference" END,
               "lockVersion" = reservation."lockVersion" + 1,
               "updatedAt" = CURRENT_TIMESTAMP
         WHERE reservation."agencyId" = p_agency_id
           AND reservation."tripId" = p_trip_id
           AND reservation.id = p_reservation_id;
        RETURN 'UPDATED';
      END
      $$;

    GRANT EXECUTE ON FUNCTION trip_ops.cas_set_reservation_confirmation(uuid, uuid, uuid, bigint, boolean, text) TO travelos_admin_runtime;
  `);
};

exports.down = () => {
  throw new Error(
    "0012_post_acceptance is forward-only: restore a backup or roll forward with a new migration",
  );
};
