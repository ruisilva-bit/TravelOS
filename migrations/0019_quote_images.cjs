// Quote images and the proposal title:
//   * sales.quote."proposalTitle": the title the customer sees on the proposal (optional; the internal title
//     stays internal). Changed with the header CAS function sales.update_quote, which is dropped and recreated with one more parameter;
//   * sales.quote_image: pictures attached to a quote. Stored encrypted on disk (encrypted-file-store), the row
//     holds the metadata and the IV/tag. purpose REFERENCE (internal, never leaves the agency) is the default;
//     PROPOSAL images may appear in a frozen proposal snapshot. At most 60 per quote, one cover at most.
//     Written only by the SECURITY DEFINER CAS functions below; the admin runtime has SELECT only.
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
      IF to_regclass('sales.quote') IS NULL OR to_regclass('sales.quote_line') IS NULL
        OR to_regclass('sales.quote_share_link') IS NULL OR to_regclass('sales.quote_version') IS NULL
        OR to_regprocedure('sales.update_quote(uuid,uuid,bigint,text,text,date,date,integer,integer,date,bigint,integer,integer,integer,integer,text,text,text,text[])') IS NULL THEN
        RAISE EXCEPTION '0019 applies only to a database at the 0018 head';
      END IF;
    END
    $migration_context$;
  `);

  pgm.sql(String.raw`
    ALTER TABLE sales.quote
      ADD COLUMN "proposalTitle" text NULL,
      ADD CONSTRAINT quote_proposal_title_shape CHECK ("proposalTitle" IS NULL OR length("proposalTitle") <= 200);

    ALTER TABLE sales.quote_line
      ADD CONSTRAINT quote_line_id_quote_unique UNIQUE (id, "quoteId");

    CREATE TABLE sales.quote_image (
      id uuid NOT NULL,
      "agencyId" uuid NOT NULL,
      "quoteId" uuid NOT NULL,
      "storagePath" text NOT NULL,
      mime text NOT NULL,
      "sizeBytes" integer NOT NULL,
      width integer NULL,
      height integer NULL,
      sha256 text NOT NULL,
      "encryptionIv" bytea NOT NULL,
      "authTag" bytea NOT NULL,
      purpose text NOT NULL DEFAULT 'REFERENCE',
      "lineId" uuid NULL,
      "isCover" boolean NOT NULL DEFAULT false,
      caption text NULL,
      position integer NOT NULL,
      "createdAt" timestamp with time zone DEFAULT date_trunc('milliseconds'::text, clock_timestamp()) NOT NULL,
      "updatedAt" timestamp with time zone DEFAULT date_trunc('milliseconds'::text, clock_timestamp()) NOT NULL,
      "lockVersion" bigint DEFAULT 0 NOT NULL,
      CONSTRAINT quote_image_pkey PRIMARY KEY (id),
      CONSTRAINT quote_image_agency_fk FOREIGN KEY ("agencyId") REFERENCES organization.agency(id) ON DELETE RESTRICT,
      CONSTRAINT quote_image_quote_agency_fk FOREIGN KEY ("quoteId", "agencyId") REFERENCES sales.quote(id, "agencyId") ON DELETE RESTRICT,
      CONSTRAINT quote_image_line_fk FOREIGN KEY ("lineId", "quoteId") REFERENCES sales.quote_line(id, "quoteId") ON DELETE SET NULL ("lineId"),
      CONSTRAINT quote_image_storage_path_shape CHECK ("storagePath" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$'),
      CONSTRAINT quote_image_mime_domain CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
      CONSTRAINT quote_image_size_check CHECK ("sizeBytes" BETWEEN 1 AND 10485760),
      CONSTRAINT quote_image_dimensions_check CHECK ((width IS NULL OR width BETWEEN 1 AND 100000) AND (height IS NULL OR height BETWEEN 1 AND 100000)),
      CONSTRAINT quote_image_sha256_shape CHECK (sha256 ~ '^[0-9a-f]{64}$'),
      CONSTRAINT quote_image_iv_shape CHECK (octet_length("encryptionIv") = 12),
      CONSTRAINT quote_image_tag_shape CHECK (octet_length("authTag") = 16),
      CONSTRAINT quote_image_purpose_domain CHECK (purpose IN ('REFERENCE', 'PROPOSAL')),
      CONSTRAINT quote_image_cover_scope CHECK (NOT "isCover" OR purpose = 'PROPOSAL'),
      CONSTRAINT quote_image_caption_shape CHECK (caption IS NULL OR length(caption) <= 200),
      CONSTRAINT quote_image_position_check CHECK (position >= 0),
      CONSTRAINT quote_image_lock_version_check CHECK ("lockVersion" >= 0)
    );

    CREATE INDEX quote_image_quote_position_idx ON sales.quote_image ("agencyId", "quoteId", position);
    CREATE UNIQUE INDEX quote_image_one_cover_idx ON sales.quote_image ("quoteId") WHERE "isCover";
  `);

  pgm.sql(String.raw`
    CREATE FUNCTION sales.insert_quote_image(
      p_agency_id uuid, p_quote_id uuid, p_image_id uuid, p_storage_path text, p_mime text,
      p_size_bytes integer, p_width integer, p_height integer, p_sha256 text,
      p_encryption_iv bytea, p_auth_tag bytea
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        image_count integer;
        next_position integer;
      BEGIN
        IF p_agency_id IS NULL OR p_quote_id IS NULL OR p_image_id IS NULL OR p_storage_path IS NULL OR
           p_mime IS NULL OR p_size_bytes IS NULL OR p_sha256 IS NULL OR p_encryption_iv IS NULL OR p_auth_tag IS NULL THEN
          RAISE EXCEPTION 'Quote image inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_quote_image_input';
        END IF;
        PERFORM 1 FROM "sales"."quote" AS quote
         WHERE quote."agencyId" = p_agency_id AND quote."id" = p_quote_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        SELECT count(*)::integer, COALESCE(max(image."position") + 1, 0)
          INTO image_count, next_position
          FROM "sales"."quote_image" AS image
         WHERE image."agencyId" = p_agency_id AND image."quoteId" = p_quote_id;
        IF image_count >= 60 THEN
          RETURN 'TOO_MANY';
        END IF;
        INSERT INTO "sales"."quote_image" ("id", "agencyId", "quoteId", "storagePath", mime, "sizeBytes", width,
          height, sha256, "encryptionIv", "authTag", position)
        VALUES (p_image_id, p_agency_id, p_quote_id, p_storage_path, p_mime, p_size_bytes, p_width, p_height,
          p_sha256, p_encryption_iv, p_auth_tag, next_position);
        RETURN 'CREATED';
      END
      $$;

    CREATE FUNCTION sales.update_quote_image(
      p_agency_id uuid, p_quote_id uuid, p_image_id uuid, p_expected_lock_version bigint,
      p_purpose text, p_line_id uuid, p_is_cover boolean, p_caption text, p_position integer
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        image_version bigint;
      BEGIN
        IF p_agency_id IS NULL OR p_quote_id IS NULL OR p_image_id IS NULL OR p_expected_lock_version IS NULL OR
           p_expected_lock_version < 0 OR p_purpose IS NULL OR p_is_cover IS NULL OR p_position IS NULL OR
           p_position < 0 OR p_purpose NOT IN ('REFERENCE', 'PROPOSAL') THEN
          RAISE EXCEPTION 'Quote image inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_quote_image_input';
        END IF;
        PERFORM 1 FROM "sales"."quote" AS quote
         WHERE quote."agencyId" = p_agency_id AND quote."id" = p_quote_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        SELECT image."lockVersion" INTO image_version
          FROM "sales"."quote_image" AS image
         WHERE image."agencyId" = p_agency_id AND image."quoteId" = p_quote_id AND image."id" = p_image_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF image_version <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        IF p_is_cover AND p_purpose <> 'PROPOSAL' THEN
          RETURN 'INVALID';
        END IF;
        IF p_line_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM "sales"."quote_line" AS line
           WHERE line."agencyId" = p_agency_id AND line."quoteId" = p_quote_id AND line."id" = p_line_id
        ) THEN
          RETURN 'LINE_NOT_FOUND';
        END IF;
        IF p_is_cover THEN
          UPDATE "sales"."quote_image" AS image
             SET "isCover" = false, "lockVersion" = image."lockVersion" + 1
           WHERE image."agencyId" = p_agency_id AND image."quoteId" = p_quote_id AND image."id" <> p_image_id
             AND image."isCover";
        END IF;
        UPDATE "sales"."quote_image" AS image
           SET purpose = p_purpose, "lineId" = p_line_id, "isCover" = p_is_cover, caption = p_caption,
               position = p_position, "lockVersion" = image."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE image."agencyId" = p_agency_id AND image."quoteId" = p_quote_id AND image."id" = p_image_id;
        RETURN 'UPDATED';
      END
      $$;

    CREATE FUNCTION sales.delete_quote_image(
      p_agency_id uuid, p_quote_id uuid, p_image_id uuid, p_expected_lock_version bigint
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        image_version bigint;
      BEGIN
        IF p_agency_id IS NULL OR p_quote_id IS NULL OR p_image_id IS NULL OR p_expected_lock_version IS NULL OR
           p_expected_lock_version < 0 THEN
          RAISE EXCEPTION 'Quote image inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_quote_image_input';
        END IF;
        PERFORM 1 FROM "sales"."quote" AS quote
         WHERE quote."agencyId" = p_agency_id AND quote."id" = p_quote_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        SELECT image."lockVersion" INTO image_version
          FROM "sales"."quote_image" AS image
         WHERE image."agencyId" = p_agency_id AND image."quoteId" = p_quote_id AND image."id" = p_image_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF image_version <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        DELETE FROM "sales"."quote_image" AS image
         WHERE image."agencyId" = p_agency_id AND image."quoteId" = p_quote_id AND image."id" = p_image_id;
        RETURN 'DELETED';
      END
      $$;

    CREATE FUNCTION sales.read_quote_share_image(p_token_hash bytea, p_image_id uuid)
      RETURNS TABLE("storagePath" text, mime text, "sizeBytes" integer, sha256 text,
        "encryptionIv" bytea, "authTag" bytea)
      LANGUAGE sql STABLE SECURITY DEFINER
      SET search_path TO 'pg_catalog', 'pg_temp'
      AS $$
        SELECT image."storagePath", image.mime, image."sizeBytes", image.sha256, image."encryptionIv", image."authTag"
          FROM "sales"."quote_share_link" AS link
          JOIN "sales"."quote_version" AS version
            ON version."id" = link."versionId" AND version."agencyId" = link."agencyId"
          JOIN "sales"."quote_image" AS image
            ON image."quoteId" = link."quoteId" AND image."agencyId" = link."agencyId" AND image."id" = p_image_id
         WHERE link."tokenHash" = p_token_hash
           AND link."revokedAt" IS NULL
           AND link."expiresAt" > pg_catalog.clock_timestamp()
           AND image.purpose = 'PROPOSAL'
           AND EXISTS (
             SELECT 1 FROM jsonb_path_query(version."canonicalPayload", '$.**.imageId') AS reference
              WHERE reference = to_jsonb(p_image_id::text)
           )
    $$;

    DROP FUNCTION sales.update_quote(uuid, uuid, bigint, text, text, date, date, integer, integer, date, bigint, integer, integer, integer, integer, text, text, text, text[]);

    CREATE FUNCTION sales.update_quote(
      p_agency_id uuid, p_quote_id uuid, p_expected_lock_version bigint,
      p_title text, p_destination text, p_start_date date, p_end_date date,
      p_adults integer, p_children integer, p_valid_until date,
      p_pvp_override_minor bigint, p_target_margin_bp integer, p_agency_net_share_bp integer,
      p_deposit_bp integer, p_balance_due_days integer, p_hero_image_url text, p_intro text,
      p_internal_notes text, p_excluded_items text[], p_proposal_title text
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        quote_state text;
        quote_version bigint;
      BEGIN
        IF p_agency_id IS NULL OR p_quote_id IS NULL OR p_expected_lock_version IS NULL OR p_expected_lock_version < 0 OR
           p_title IS NULL OR p_excluded_items IS NULL THEN
          RAISE EXCEPTION 'Quote update inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_quote_update_input';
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
           SET "title" = p_title,
               "destination" = p_destination,
               "startDate" = p_start_date,
               "endDate" = p_end_date,
               "adults" = p_adults,
               "children" = p_children,
               "validUntil" = p_valid_until,
               "pvpOverrideMinor" = p_pvp_override_minor,
               "targetMarginBp" = p_target_margin_bp,
               "agencyNetShareBp" = p_agency_net_share_bp,
               "depositBp" = p_deposit_bp,
               "balanceDueDays" = p_balance_due_days,
               "heroImageUrl" = p_hero_image_url,
               "intro" = p_intro,
               "internalNotes" = p_internal_notes,
               "excludedItems" = p_excluded_items,
               "proposalTitle" = p_proposal_title,
               "lockVersion" = quote."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE quote."agencyId" = p_agency_id AND quote."id" = p_quote_id;
        RETURN 'UPDATED';
      END
      $$;

    -- Gateway: a change of a PROPOSAL picture (purpose, caption, line, cover) or its removal re-pushes the quote,
    -- so the website's copy of the pictures follows. REFERENCE pictures never queue anything. Not executable by any role.
    CREATE FUNCTION job_runtime.enqueue_gateway_quote_image_push() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          IF OLD.purpose = 'PROPOSAL' THEN
            PERFORM job_runtime.enqueue_gateway_push('QUOTE', OLD."agencyId", OLD."quoteId");
          END IF;
        ELSIF OLD.purpose = 'PROPOSAL' OR NEW.purpose = 'PROPOSAL' THEN
          PERFORM job_runtime.enqueue_gateway_push('QUOTE', NEW."agencyId", NEW."quoteId");
        END IF;
        RETURN NULL;
      END
      $$;

    CREATE TRIGGER gateway_push_quote_image_update_trigger AFTER UPDATE ON sales.quote_image
      FOR EACH ROW EXECUTE FUNCTION job_runtime.enqueue_gateway_quote_image_push();
    CREATE TRIGGER gateway_push_quote_image_delete_trigger AFTER DELETE ON sales.quote_image
      FOR EACH ROW EXECUTE FUNCTION job_runtime.enqueue_gateway_quote_image_push();

    -- Gateway: the pictures to publish, per share link. Only LIVE links (not revoked, not expired, quote not closed)
    -- and only PROPOSAL pictures that the link's own frozen snapshot names (same rule as read_quote_share_image);
    -- REFERENCE pictures are never returned. A revoked link therefore never needs a file to be deleted.
    CREATE FUNCTION job_runtime.read_gateway_quote_push_images(p_quote_id uuid)
      RETURNS TABLE ("tokenHash" bytea, "imageId" uuid, mime text, "sizeBytes" integer, "storagePath" text,
                     "encryptionIv" bytea, "authTag" bytea, sha256 text)
      LANGUAGE sql STABLE SECURITY DEFINER
      SET search_path TO 'pg_catalog', 'pg_temp'
      AS $$
        SELECT link."tokenHash", image.id, image.mime, image."sizeBytes", image."storagePath",
               image."encryptionIv", image."authTag", image.sha256
          FROM sales.quote_share_link AS link
          JOIN sales.quote_version AS version
            ON version.id = link."versionId" AND version."agencyId" = link."agencyId"
          JOIN sales.quote AS quote
            ON quote.id = link."quoteId" AND quote."agencyId" = link."agencyId"
          JOIN sales.quote_image AS image
            ON image."quoteId" = link."quoteId" AND image."agencyId" = link."agencyId"
         WHERE link."quoteId" = p_quote_id
           AND link."revokedAt" IS NULL
           AND link."expiresAt" > pg_catalog.clock_timestamp()
           AND quote."state" NOT IN ('DECLINED', 'ARCHIVED', 'EXPIRED')
           AND image.purpose = 'PROPOSAL'
           AND EXISTS (
             SELECT 1 FROM jsonb_path_query(version."canonicalPayload", '$.**.imageId') AS reference
              WHERE reference = to_jsonb(image.id::text)
           )
         ORDER BY link."tokenHash", image."position", image.id
      $$;

    REVOKE EXECUTE ON FUNCTION job_runtime.enqueue_gateway_quote_image_push() FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION job_runtime.read_gateway_quote_push_images(uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION job_runtime.read_gateway_quote_push_images(uuid) TO travelos_worker_runtime;

    GRANT SELECT ("proposalTitle"), INSERT ("proposalTitle") ON TABLE sales.quote TO travelos_admin_runtime;
    GRANT SELECT ON TABLE sales.quote_image TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.insert_quote_image(uuid, uuid, uuid, text, text, integer, integer, integer, text, bytea, bytea) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.update_quote_image(uuid, uuid, uuid, bigint, text, uuid, boolean, text, integer) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.delete_quote_image(uuid, uuid, uuid, bigint) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.read_quote_share_image(bytea, uuid) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.update_quote(uuid, uuid, bigint, text, text, date, date, integer, integer, date, bigint, integer, integer, integer, integer, text, text, text, text[], text) TO travelos_admin_runtime;

    COMMENT ON TABLE sales.quote_image IS 'Quote pictures. Encrypted files on disk; purpose REFERENCE never leaves the agency, PROPOSAL may be in a frozen snapshot. Written only by the CAS functions.';
  `);
};

exports.down = () => {
  throw new Error(
    "0019_quote_images is forward-only: restore a backup or roll forward with a new migration",
  );
};
