// Catalog images: pictures attached to a catalog item, reused automatically when the item is put in a quote.
//   * sales.catalog_image: metadata plus the IV/tag of the encrypted file (encrypted-file-store, sub-folder
//     catalog-images). At most 12 per item. The credits (attribution) have the same shape and check as
//     sales.quote_image. Archiving an item keeps its pictures.
//   * Written only by the SECURITY DEFINER CAS functions below; the admin runtime has SELECT only.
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
      IF to_regclass('sales.catalog_item') IS NULL OR to_regclass('sales.quote_image') IS NULL
        OR to_regprocedure('sales.set_quote_image_attribution(uuid,uuid,uuid,jsonb)') IS NULL THEN
        RAISE EXCEPTION '0021 applies only to a database at the 0020 head';
      END IF;
    END
    $migration_context$;
  `);

  pgm.sql(String.raw`
    ALTER TABLE sales.catalog_item
      ADD CONSTRAINT catalog_item_id_agency_unique UNIQUE (id, "agencyId");

    CREATE TABLE sales.catalog_image (
      id uuid NOT NULL,
      "agencyId" uuid NOT NULL,
      "catalogItemId" uuid NOT NULL,
      "storagePath" text NOT NULL,
      mime text NOT NULL,
      "sizeBytes" integer NOT NULL,
      width integer NULL,
      height integer NULL,
      sha256 text NOT NULL,
      "encryptionIv" bytea NOT NULL,
      "authTag" bytea NOT NULL,
      caption text NULL,
      attribution jsonb NULL,
      position integer NOT NULL,
      "createdAt" timestamp with time zone DEFAULT date_trunc('milliseconds'::text, clock_timestamp()) NOT NULL,
      "updatedAt" timestamp with time zone DEFAULT date_trunc('milliseconds'::text, clock_timestamp()) NOT NULL,
      "lockVersion" bigint DEFAULT 0 NOT NULL,
      CONSTRAINT catalog_image_pkey PRIMARY KEY (id),
      CONSTRAINT catalog_image_agency_fk FOREIGN KEY ("agencyId") REFERENCES organization.agency(id) ON DELETE RESTRICT,
      CONSTRAINT catalog_image_item_agency_fk FOREIGN KEY ("catalogItemId", "agencyId") REFERENCES sales.catalog_item(id, "agencyId") ON DELETE RESTRICT,
      CONSTRAINT catalog_image_storage_path_shape CHECK ("storagePath" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$'),
      CONSTRAINT catalog_image_mime_domain CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
      CONSTRAINT catalog_image_size_check CHECK ("sizeBytes" BETWEEN 1 AND 10485760),
      CONSTRAINT catalog_image_dimensions_check CHECK ((width IS NULL OR width BETWEEN 1 AND 100000) AND (height IS NULL OR height BETWEEN 1 AND 100000)),
      CONSTRAINT catalog_image_sha256_shape CHECK (sha256 ~ '^[0-9a-f]{64}$'),
      CONSTRAINT catalog_image_iv_shape CHECK (octet_length("encryptionIv") = 12),
      CONSTRAINT catalog_image_tag_shape CHECK (octet_length("authTag") = 16),
      CONSTRAINT catalog_image_caption_shape CHECK (caption IS NULL OR length(caption) <= 200),
      CONSTRAINT catalog_image_attribution_shape CHECK (
        attribution IS NULL OR (jsonb_typeof(attribution) = 'object' AND octet_length(attribution::text) <= 2000)
      ),
      CONSTRAINT catalog_image_position_check CHECK (position >= 0),
      CONSTRAINT catalog_image_lock_version_check CHECK ("lockVersion" >= 0)
    );

    CREATE INDEX catalog_image_item_position_idx ON sales.catalog_image ("agencyId", "catalogItemId", position);
  `);

  pgm.sql(String.raw`
    CREATE FUNCTION sales.insert_catalog_image(
      p_agency_id uuid, p_item_id uuid, p_image_id uuid, p_storage_path text, p_mime text,
      p_size_bytes integer, p_width integer, p_height integer, p_sha256 text,
      p_encryption_iv bytea, p_auth_tag bytea, p_caption text, p_attribution jsonb
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        image_count integer;
        next_position integer;
      BEGIN
        IF p_agency_id IS NULL OR p_item_id IS NULL OR p_image_id IS NULL OR p_storage_path IS NULL OR
           p_mime IS NULL OR p_size_bytes IS NULL OR p_sha256 IS NULL OR p_encryption_iv IS NULL OR p_auth_tag IS NULL OR
           (p_attribution IS NOT NULL AND jsonb_typeof(p_attribution) <> 'object') THEN
          RAISE EXCEPTION 'Catalog image inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_catalog_image_input';
        END IF;
        PERFORM 1 FROM "sales"."catalog_item" AS item
         WHERE item."agencyId" = p_agency_id AND item."id" = p_item_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        SELECT count(*)::integer, COALESCE(max(image."position") + 1, 0)
          INTO image_count, next_position
          FROM "sales"."catalog_image" AS image
         WHERE image."agencyId" = p_agency_id AND image."catalogItemId" = p_item_id;
        IF image_count >= 12 THEN
          RETURN 'TOO_MANY';
        END IF;
        INSERT INTO "sales"."catalog_image" ("id", "agencyId", "catalogItemId", "storagePath", mime, "sizeBytes",
          width, height, sha256, "encryptionIv", "authTag", caption, attribution, position)
        VALUES (p_image_id, p_agency_id, p_item_id, p_storage_path, p_mime, p_size_bytes, p_width, p_height,
          p_sha256, p_encryption_iv, p_auth_tag, p_caption, p_attribution, next_position);
        RETURN 'CREATED';
      END
      $$;

    CREATE FUNCTION sales.update_catalog_image(
      p_agency_id uuid, p_item_id uuid, p_image_id uuid, p_expected_lock_version bigint,
      p_caption text, p_position integer
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        image_version bigint;
      BEGIN
        IF p_agency_id IS NULL OR p_item_id IS NULL OR p_image_id IS NULL OR p_expected_lock_version IS NULL OR
           p_expected_lock_version < 0 OR p_position IS NULL OR p_position < 0 THEN
          RAISE EXCEPTION 'Catalog image inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_catalog_image_input';
        END IF;
        PERFORM 1 FROM "sales"."catalog_item" AS item
         WHERE item."agencyId" = p_agency_id AND item."id" = p_item_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        SELECT image."lockVersion" INTO image_version
          FROM "sales"."catalog_image" AS image
         WHERE image."agencyId" = p_agency_id AND image."catalogItemId" = p_item_id AND image."id" = p_image_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF image_version <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        UPDATE "sales"."catalog_image" AS image
           SET caption = p_caption, position = p_position, "lockVersion" = image."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE image."agencyId" = p_agency_id AND image."catalogItemId" = p_item_id AND image."id" = p_image_id;
        RETURN 'UPDATED';
      END
      $$;

    CREATE FUNCTION sales.delete_catalog_image(
      p_agency_id uuid, p_item_id uuid, p_image_id uuid, p_expected_lock_version bigint
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        image_version bigint;
      BEGIN
        IF p_agency_id IS NULL OR p_item_id IS NULL OR p_image_id IS NULL OR p_expected_lock_version IS NULL OR
           p_expected_lock_version < 0 THEN
          RAISE EXCEPTION 'Catalog image inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_catalog_image_input';
        END IF;
        PERFORM 1 FROM "sales"."catalog_item" AS item
         WHERE item."agencyId" = p_agency_id AND item."id" = p_item_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        SELECT image."lockVersion" INTO image_version
          FROM "sales"."catalog_image" AS image
         WHERE image."agencyId" = p_agency_id AND image."catalogItemId" = p_item_id AND image."id" = p_image_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF image_version <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        DELETE FROM "sales"."catalog_image" AS image
         WHERE image."agencyId" = p_agency_id AND image."catalogItemId" = p_item_id AND image."id" = p_image_id;
        RETURN 'DELETED';
      END
      $$;

    REVOKE EXECUTE ON FUNCTION sales.insert_catalog_image(uuid, uuid, uuid, text, text, integer, integer, integer, text, bytea, bytea, text, jsonb) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION sales.update_catalog_image(uuid, uuid, uuid, bigint, text, integer) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION sales.delete_catalog_image(uuid, uuid, uuid, bigint) FROM PUBLIC;
    GRANT SELECT ON TABLE sales.catalog_image TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.insert_catalog_image(uuid, uuid, uuid, text, text, integer, integer, integer, text, bytea, bytea, text, jsonb) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.update_catalog_image(uuid, uuid, uuid, bigint, text, integer) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.delete_catalog_image(uuid, uuid, uuid, bigint) TO travelos_admin_runtime;

    COMMENT ON TABLE sales.catalog_image IS 'Catalog item pictures (at most 12 per item). Encrypted files on disk; written only by the CAS functions.';
  `);
};

exports.down = () => {
  throw new Error(
    "0021_catalog_images is forward-only: restore a backup or roll forward with a new migration",
  );
};
