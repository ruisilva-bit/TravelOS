// Quote reuse: the agency catalog (sales.catalog_item) and quote templates (sales.quote_template).
//   * sales.catalog_item: private library of services with usual NET / recommended / PVP prices, flight or
//     accommodation details (same field names as quote lines) and a use counter. Writes go only through
//     SECURITY DEFINER compare-and-swap functions (create, update, archive) and the use counter through
//     sales.record_catalog_item_use; the admin runtime has SELECT only;
//   * sales.quote_template: a reusable quote payload with line dates stored as day offsets from the trip start
//     and no customer data. Created by direct INSERT (admin runtime column grants), archived by a function;
//   * sales.quote.roundingUnit becomes insertable so a duplicated quote keeps the rounding the person chose.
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
      IF to_regclass('sales.quote') IS NULL OR to_regclass('finance.currency_registry') IS NULL
        OR to_regclass('sales.quote_line') IS NULL OR to_regclass('sales.lead') IS NULL THEN
        RAISE EXCEPTION '0018 applies only to a database at the 0017 head';
      END IF;
    END
    $migration_context$;
  `);

  pgm.sql(String.raw`
    CREATE TABLE sales.catalog_item (
      id uuid NOT NULL,
      "agencyId" uuid NOT NULL,
      category text NOT NULL,
      service text NOT NULL,
      "supplierName" text NULL,
      description text NULL,
      "netSupplierMinor" bigint NULL,
      "recommendedMinor" bigint NULL,
      "pvpMinor" bigint NULL,
      currency character(3) DEFAULT 'EUR' NOT NULL,
      details jsonb NULL,
      "imageUrl" text NULL,
      archived boolean DEFAULT false NOT NULL,
      "useCount" integer DEFAULT 0 NOT NULL,
      "lastUsedAt" timestamp with time zone NULL,
      "createdAt" timestamp with time zone DEFAULT date_trunc('milliseconds'::text, clock_timestamp()) NOT NULL,
      "updatedAt" timestamp with time zone DEFAULT date_trunc('milliseconds'::text, clock_timestamp()) NOT NULL,
      "lockVersion" bigint DEFAULT 0 NOT NULL,
      CONSTRAINT catalog_item_pkey PRIMARY KEY (id),
      CONSTRAINT catalog_item_agency_fk FOREIGN KEY ("agencyId") REFERENCES organization.agency(id) ON DELETE RESTRICT,
      CONSTRAINT catalog_item_currency_fk FOREIGN KEY (currency) REFERENCES finance.currency_registry("currencyCode"),
      CONSTRAINT catalog_item_category_domain CHECK (category IN ('FLIGHT', 'ACCOMMODATION', 'TRANSFER', 'ACTIVITY', 'INSURANCE', 'CAR', 'OTHER')),
      CONSTRAINT catalog_item_service_shape CHECK (length(btrim(service)) BETWEEN 1 AND 200),
      CONSTRAINT catalog_item_supplier_shape CHECK ("supplierName" IS NULL OR length("supplierName") <= 200),
      CONSTRAINT catalog_item_description_shape CHECK (description IS NULL OR length(description) <= 2000),
      CONSTRAINT catalog_item_net_check CHECK ("netSupplierMinor" IS NULL OR "netSupplierMinor" >= 0),
      CONSTRAINT catalog_item_recommended_check CHECK ("recommendedMinor" IS NULL OR "recommendedMinor" >= 0),
      CONSTRAINT catalog_item_pvp_check CHECK ("pvpMinor" IS NULL OR "pvpMinor" >= 0),
      CONSTRAINT catalog_item_details_shape CHECK (
        details IS NULL OR (jsonb_typeof(details) = 'object' AND pg_column_size(details) <= 4096)
      ),
      CONSTRAINT catalog_item_details_scope CHECK (
        details IS NULL OR category = 'FLIGHT' OR NOT (details ?| ARRAY['fromIata', 'toIata', 'departTime', 'arriveTime', 'carrier', 'flightNumber', 'baggage'])
      ),
      CONSTRAINT catalog_item_details_scope_accommodation CHECK (
        details IS NULL OR category = 'ACCOMMODATION' OR NOT (details ?| ARRAY['roomType', 'boardBasis', 'location'])
      ),
      CONSTRAINT catalog_item_image_shape CHECK ("imageUrl" IS NULL OR ("imageUrl" LIKE 'https://%' AND length("imageUrl") <= 1000)),
      CONSTRAINT catalog_item_use_count_check CHECK ("useCount" >= 0),
      CONSTRAINT catalog_item_lock_version_check CHECK ("lockVersion" >= 0),
      CONSTRAINT catalog_item_updated_not_before_created CHECK ("updatedAt" >= "createdAt")
    );

    CREATE INDEX catalog_item_agency_rank_idx ON sales.catalog_item ("agencyId", archived, "useCount" DESC, "lastUsedAt" DESC NULLS LAST);
  `);

  pgm.sql(String.raw`
    CREATE TABLE sales.quote_template (
      id uuid NOT NULL,
      "agencyId" uuid NOT NULL,
      name text NOT NULL,
      payload jsonb NOT NULL,
      "createdAt" timestamp with time zone DEFAULT date_trunc('milliseconds'::text, clock_timestamp()) NOT NULL,
      archived boolean DEFAULT false NOT NULL,
      CONSTRAINT quote_template_pkey PRIMARY KEY (id),
      CONSTRAINT quote_template_agency_fk FOREIGN KEY ("agencyId") REFERENCES organization.agency(id) ON DELETE RESTRICT,
      CONSTRAINT quote_template_name_shape CHECK (length(btrim(name)) BETWEEN 1 AND 120),
      CONSTRAINT quote_template_payload_shape CHECK (
        jsonb_typeof(payload) = 'object' AND pg_column_size(payload) <= 262144
      )
    );

    CREATE INDEX quote_template_agency_idx ON sales.quote_template ("agencyId", archived, "createdAt" DESC);
  `);

  pgm.sql(String.raw`
    CREATE FUNCTION sales.create_catalog_item(
      p_agency_id uuid, p_item_id uuid, p_category text, p_service text, p_supplier_name text,
      p_description text, p_net_minor bigint, p_recommended_minor bigint, p_pvp_minor bigint,
      p_currency text, p_details jsonb, p_image_url text
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      BEGIN
        IF p_agency_id IS NULL OR p_item_id IS NULL OR p_category IS NULL OR p_service IS NULL OR p_currency IS NULL THEN
          RAISE EXCEPTION 'Catalog item inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_catalog_item_input';
        END IF;
        INSERT INTO "sales"."catalog_item" ("id", "agencyId", category, service, "supplierName", description,
          "netSupplierMinor", "recommendedMinor", "pvpMinor", currency, details, "imageUrl")
        VALUES (p_item_id, p_agency_id, p_category, p_service, p_supplier_name, p_description,
          p_net_minor, p_recommended_minor, p_pvp_minor, p_currency, p_details, p_image_url);
        RETURN 'CREATED';
      END
      $$;

    CREATE FUNCTION sales.update_catalog_item(
      p_agency_id uuid, p_item_id uuid, p_expected_lock_version bigint, p_category text, p_service text,
      p_supplier_name text, p_description text, p_net_minor bigint, p_recommended_minor bigint,
      p_pvp_minor bigint, p_currency text, p_details jsonb, p_image_url text
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        item_archived boolean;
        item_version bigint;
      BEGIN
        IF p_agency_id IS NULL OR p_item_id IS NULL OR p_expected_lock_version IS NULL OR
           p_expected_lock_version < 0 OR p_category IS NULL OR p_service IS NULL OR p_currency IS NULL THEN
          RAISE EXCEPTION 'Catalog item inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_catalog_item_input';
        END IF;
        SELECT item.archived, item."lockVersion" INTO item_archived, item_version
          FROM "sales"."catalog_item" AS item
         WHERE item."agencyId" = p_agency_id AND item."id" = p_item_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF item_version <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        IF item_archived THEN
          RETURN 'ARCHIVED';
        END IF;
        UPDATE "sales"."catalog_item" AS item
           SET category = p_category, service = p_service, "supplierName" = p_supplier_name,
               description = p_description, "netSupplierMinor" = p_net_minor,
               "recommendedMinor" = p_recommended_minor, "pvpMinor" = p_pvp_minor, currency = p_currency,
               details = p_details, "imageUrl" = p_image_url,
               "lockVersion" = item."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE item."agencyId" = p_agency_id AND item."id" = p_item_id;
        RETURN 'UPDATED';
      END
      $$;

    CREATE FUNCTION sales.archive_catalog_item(p_agency_id uuid, p_item_id uuid, p_expected_lock_version bigint)
      RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        item_archived boolean;
        item_version bigint;
      BEGIN
        IF p_agency_id IS NULL OR p_item_id IS NULL OR p_expected_lock_version IS NULL OR p_expected_lock_version < 0 THEN
          RAISE EXCEPTION 'Catalog item inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_catalog_item_input';
        END IF;
        SELECT item.archived, item."lockVersion" INTO item_archived, item_version
          FROM "sales"."catalog_item" AS item
         WHERE item."agencyId" = p_agency_id AND item."id" = p_item_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF item_version <> p_expected_lock_version THEN
          RETURN 'STALE';
        END IF;
        IF item_archived THEN
          RETURN 'ARCHIVED';
        END IF;
        UPDATE "sales"."catalog_item" AS item
           SET archived = true,
               "lockVersion" = item."lockVersion" + 1,
               "updatedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE item."agencyId" = p_agency_id AND item."id" = p_item_id;
        RETURN 'UPDATED';
      END
      $$;

    CREATE FUNCTION sales.record_catalog_item_use(p_agency_id uuid, p_item_id uuid) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        updated_count integer;
      BEGIN
        IF p_agency_id IS NULL OR p_item_id IS NULL THEN
          RAISE EXCEPTION 'Catalog item inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_catalog_item_input';
        END IF;
        UPDATE "sales"."catalog_item" AS item
           SET "useCount" = item."useCount" + 1,
               "lastUsedAt" = date_trunc('milliseconds', clock_timestamp())
         WHERE item."agencyId" = p_agency_id AND item."id" = p_item_id AND NOT item.archived;
        GET DIAGNOSTICS updated_count = ROW_COUNT;
        IF updated_count = 0 THEN
          RETURN 'NOT_FOUND';
        END IF;
        RETURN 'UPDATED';
      END
      $$;

    CREATE FUNCTION sales.archive_quote_template(p_agency_id uuid, p_template_id uuid) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
      DECLARE
        template_archived boolean;
      BEGIN
        IF p_agency_id IS NULL OR p_template_id IS NULL THEN
          RAISE EXCEPTION 'Quote template inputs are invalid'
            USING ERRCODE = '22023', CONSTRAINT = 'sales_quote_template_input';
        END IF;
        SELECT template.archived INTO template_archived
          FROM "sales"."quote_template" AS template
         WHERE template."agencyId" = p_agency_id AND template."id" = p_template_id
         FOR UPDATE;
        IF NOT FOUND THEN
          RETURN 'NOT_FOUND';
        END IF;
        IF template_archived THEN
          RETURN 'ARCHIVED';
        END IF;
        UPDATE "sales"."quote_template" AS template
           SET archived = true
         WHERE template."agencyId" = p_agency_id AND template."id" = p_template_id;
        RETURN 'UPDATED';
      END
      $$;

    GRANT SELECT ON TABLE sales.catalog_item TO travelos_admin_runtime;
    GRANT SELECT ON TABLE sales.quote_template TO travelos_admin_runtime;
    GRANT INSERT ("id", "agencyId", name, payload) ON TABLE sales.quote_template TO travelos_admin_runtime;
    GRANT INSERT ("roundingUnit") ON TABLE sales.quote TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.create_catalog_item(uuid, uuid, text, text, text, text, bigint, bigint, bigint, text, jsonb, text) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.update_catalog_item(uuid, uuid, bigint, text, text, text, text, bigint, bigint, bigint, text, jsonb, text) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.archive_catalog_item(uuid, uuid, bigint) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.record_catalog_item_use(uuid, uuid) TO travelos_admin_runtime;
    GRANT EXECUTE ON FUNCTION sales.archive_quote_template(uuid, uuid) TO travelos_admin_runtime;

    COMMENT ON TABLE sales.catalog_item IS 'Agency service library (catalogo). Internal: supplier and NET/recommended/PVP prices are INTERNAL_ONLY. Written only by the CAS functions.';
    COMMENT ON TABLE sales.quote_template IS 'Reusable quote payload: lines carry day offsets from the trip start, no customer data, no dates. Archived, never deleted.';
  `);
};

exports.down = () => {
  throw new Error(
    "0018_quote_catalog_templates is forward-only: restore a backup or roll forward with a new migration",
  );
};
