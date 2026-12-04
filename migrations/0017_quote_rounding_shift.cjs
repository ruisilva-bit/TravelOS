// Quote sheet follow-ups:
//   * sales.quote."roundingUnit": the PVP rounding the person chose (cent, euro or ten euros) is remembered
//     per quote instead of being a screen-only choice. Changed with the CAS function sales.set_quote_rounding;
//   * sales.shift_quote_dates: moves the dates of every line and the quote's own dates by the same number of
//     days in ONE transaction (DRAFT only, optimistic lock), so changing the trip start can carry the lines.
// Applied migrations are never edited.

exports.up = (pgm) => {
  pgm.sql(String.raw`
    ALTER TABLE sales.quote
      ADD COLUMN "roundingUnit" text DEFAULT 'EURO' NOT NULL,
      ADD CONSTRAINT quote_rounding_unit_domain CHECK ("roundingUnit" IN ('CENT', 'EURO', 'TEN_EUROS'));

    CREATE FUNCTION sales.set_quote_rounding(
      p_agency_id uuid, p_quote_id uuid, p_expected_lock_version bigint, p_rounding text
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        quote_state text;
        quote_version bigint;
      BEGIN
        IF p_agency_id IS NULL OR p_quote_id IS NULL OR p_expected_lock_version IS NULL OR
           p_expected_lock_version < 0 OR p_rounding IS NULL OR p_rounding NOT IN ('CENT', 'EURO', 'TEN_EUROS') THEN
          RAISE EXCEPTION 'Quote rounding inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_quote_rounding_input';
        END IF;
        SELECT quote."state", quote."lockVersion" INTO quote_state, quote_version
          FROM "sales"."quote" AS quote
         WHERE quote."agencyId" = p_agency_id AND quote."id" = p_quote_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF quote_version <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        IF quote_state <> 'DRAFT' THEN
          RETURN 'NOT_DRAFT';
        END IF;
        UPDATE "sales"."quote" AS quote
           SET "roundingUnit" = p_rounding,
               "lockVersion" = quote."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE quote."agencyId" = p_agency_id AND quote."id" = p_quote_id;
        RETURN 'UPDATED';
      END
      $$;

    CREATE FUNCTION sales.shift_quote_dates(
      p_agency_id uuid, p_quote_id uuid, p_expected_lock_version bigint, p_days integer
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        quote_state text;
        quote_version bigint;
      BEGIN
        IF p_agency_id IS NULL OR p_quote_id IS NULL OR p_expected_lock_version IS NULL OR
           p_expected_lock_version < 0 OR p_days IS NULL OR p_days = 0 OR p_days < -3650 OR p_days > 3650 THEN
          RAISE EXCEPTION 'Quote date shift inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_quote_shift_input';
        END IF;
        SELECT quote."state", quote."lockVersion" INTO quote_state, quote_version
          FROM "sales"."quote" AS quote
         WHERE quote."agencyId" = p_agency_id AND quote."id" = p_quote_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF quote_version <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        IF quote_state <> 'DRAFT' THEN
          RETURN 'NOT_DRAFT';
        END IF;
        UPDATE "sales"."quote_line" AS line
           SET "startDate" = line."startDate" + p_days,
               "endDate" = line."endDate" + p_days,
               "lockVersion" = line."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE line."agencyId" = p_agency_id AND line."quoteId" = p_quote_id
           AND (line."startDate" IS NOT NULL OR line."endDate" IS NOT NULL);
        UPDATE "sales"."quote" AS quote
           SET "startDate" = quote."startDate" + p_days,
               "endDate" = quote."endDate" + p_days,
               "lockVersion" = quote."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE quote."agencyId" = p_agency_id AND quote."id" = p_quote_id;
        RETURN 'UPDATED';
      END
      $$;

    GRANT EXECUTE ON FUNCTION sales.set_quote_rounding(uuid, uuid, bigint, text) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.shift_quote_dates(uuid, uuid, bigint, integer) TO travelos_admin_runtime;
  `);
};

exports.down = () => {
  throw new Error(
    "0017_quote_rounding_shift is forward-only: restore a backup or roll forward with a new migration",
  );
};
