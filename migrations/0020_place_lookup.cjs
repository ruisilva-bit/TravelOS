// Place lookups (hotel search and free photos): the credits of a picture imported from Wikimedia Commons.
//   * sales.quote_image."attribution": {author, licence, licenceUrl, sourceUrl} of an imported free picture, or
//     NULL for every other picture. Shown on the proposal ("Créditos das imagens") for PROPOSAL pictures only.
//     Written once, right after the picture is stored, by the narrow CAS function below (no lock version: the
//     credits are not edited by staff). The change of a PROPOSAL picture re-pushes the quote (0019 trigger).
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
      IF to_regclass('sales.quote_image') IS NULL
        OR to_regprocedure('sales.update_quote_image(uuid,uuid,uuid,bigint,text,uuid,boolean,text,integer)') IS NULL
        OR to_regprocedure('sales.read_quote_share_image(bytea,uuid)') IS NULL THEN
        RAISE EXCEPTION '0020 applies only to a database at the 0019 head';
      END IF;
    END
    $migration_context$;
  `);

  pgm.sql(String.raw`
    ALTER TABLE sales.quote_image
      ADD COLUMN attribution jsonb NULL,
      ADD CONSTRAINT quote_image_attribution_shape CHECK (
        attribution IS NULL OR (jsonb_typeof(attribution) = 'object' AND octet_length(attribution::text) <= 2000)
      );

    CREATE FUNCTION sales.set_quote_image_attribution(
      p_agency_id uuid, p_quote_id uuid, p_image_id uuid, p_attribution jsonb
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF p_agency_id IS NULL OR p_quote_id IS NULL OR p_image_id IS NULL OR p_attribution IS NULL OR
           jsonb_typeof(p_attribution) <> 'object' THEN
          RAISE EXCEPTION 'Quote image attribution inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_quote_image_attribution_input';
        END IF;
        PERFORM 1 FROM "sales"."quote" AS quote
         WHERE quote."agencyId" = p_agency_id AND quote."id" = p_quote_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        PERFORM 1 FROM "sales"."quote_image" AS image
         WHERE image."agencyId" = p_agency_id AND image."quoteId" = p_quote_id AND image."id" = p_image_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        UPDATE "sales"."quote_image" AS image
           SET attribution = p_attribution,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE image."agencyId" = p_agency_id AND image."quoteId" = p_quote_id AND image."id" = p_image_id;
        RETURN 'UPDATED';
      END
      $$;

    REVOKE EXECUTE ON FUNCTION sales.set_quote_image_attribution(uuid, uuid, uuid, jsonb) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION sales.set_quote_image_attribution(uuid, uuid, uuid, jsonb) TO travelos_admin_runtime;

    COMMENT ON COLUMN sales.quote_image.attribution IS 'Credits of a picture imported from Wikimedia Commons (author, licence, licence URL, source URL); NULL otherwise.';
  `);
};

exports.down = () => {
  throw new Error(
    "0020_place_lookup is forward-only: restore a backup or roll forward with a new migration",
  );
};
