-- TravelOS exchange schema: the Supabase side of the intake pipeline (see the intake pipeline design,
-- section 1 and the coordinator decisions). Supabase is the internet gateway. The CT200 server never
-- exposes itself and reaches these tables only through the dedicated travelos_sync login role.
--
-- Run once on a new Supabase project as the postgres owner. It also runs on the disposable PostgreSQL
-- used by tests/supabase. No passwords live in this file: the owner sets the travelos_sync password
-- after this runs (see supabase/README.md). Applied migrations are never edited; add 0002_... instead.

-- Roles. anon, authenticated and service_role already exist on Supabase; travelos_sync is ours.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'travelos_sync') THEN
    CREATE ROLE travelos_sync NOLOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO service_role, travelos_sync;

-- Published definitions of the configurable forms (written by the CT200).
CREATE TABLE form_definitions (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z0-9-]{1,80}$'),
  version integer NOT NULL CHECK (version >= 1),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  published_at timestamptz NOT NULL DEFAULT now()
);

-- Website form submissions, kept only until the CT200 collects them. ip_hash is HMAC(IP, secret salt).
CREATE TABLE form_submissions (
  id uuid PRIMARY KEY,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9-]{1,80}$'),
  version integer NOT NULL CHECK (version >= 1),
  answers jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'object'),
  ip_hash text NOT NULL CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX form_submissions_ip_hash_created_at ON form_submissions (ip_hash, created_at);

-- Public proposal and trip-document pages. Only the SHA-256 of the link token is stored.
CREATE TABLE public_documents (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  kind text NOT NULL CHECK (kind IN ('QUOTE', 'TRIP_DOCS')),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  latest boolean NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  accepted_at timestamptz
);

-- Client actions from the public page. Kept until the CT200 collects them.
CREATE TABLE public_events (
  id uuid PRIMARY KEY,
  token_hash bytea NOT NULL CHECK (octet_length(token_hash) = 32),
  kind text NOT NULL CHECK (kind IN ('ACCEPT', 'REQUEST_CHANGES', 'TRAVELLER_DATA')),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 65536),
  clicked_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX public_events_token_hash ON public_events (token_hash);

-- Traveller documents uploaded by the client, kept until the CT200 collects them (purged after 30 days).
CREATE TABLE upload_blobs (
  id uuid PRIMARY KEY,
  token_hash bytea NOT NULL CHECK (octet_length(token_hash) = 32),
  traveller_index integer NOT NULL CHECK (traveller_index BETWEEN 0 AND 19),
  filename text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 255),
  mime text NOT NULL CHECK (mime IN ('application/pdf', 'image/jpeg', 'image/png', 'image/heic')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 10485760),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX upload_blobs_token_hash ON upload_blobs (token_hash);

-- Files the agency publishes for a link (trip documents), removed when the link expires or is revoked.
CREATE TABLE published_files (
  id uuid PRIMARY KEY,
  token_hash bytea NOT NULL CHECK (octet_length(token_hash) = 32),
  filename text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 255),
  mime text NOT NULL CHECK (mime IN ('application/pdf', 'image/jpeg', 'image/png', 'image/heic')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 10485760)
);
CREATE INDEX published_files_token_hash ON published_files (token_hash);

ALTER TABLE form_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE form_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE upload_blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE published_files ENABLE ROW LEVEL SECURITY;

-- anon and authenticated get nothing: the website and the public pages reach the tables only through
-- Edge Functions. Revoke explicitly, because Supabase default privileges grant full rights on new tables.
REVOKE ALL ON form_definitions, form_submissions, public_documents, public_events, upload_blobs, published_files
  FROM PUBLIC, anon, authenticated;

-- service_role is used only inside the Edge Functions (its secret stays in Supabase secrets).
GRANT SELECT, INSERT, UPDATE, DELETE ON form_definitions, form_submissions, public_documents, public_events,
  upload_blobs, published_files TO service_role;

-- travelos_sync (CT200): collects submissions, events and uploads, then deletes them; publishes definitions,
-- documents and files. SELECT on the push tables is needed because UPDATE and DELETE filter on a column.
GRANT SELECT, DELETE ON form_submissions, public_events, upload_blobs TO travelos_sync;
GRANT SELECT, INSERT, UPDATE, DELETE ON form_definitions, public_documents, published_files TO travelos_sync;

-- RLS policies for travelos_sync, one per allowed command (grants alone are not enough with RLS on).
CREATE POLICY travelos_sync_select ON form_submissions FOR SELECT TO travelos_sync USING (true);
CREATE POLICY travelos_sync_delete ON form_submissions FOR DELETE TO travelos_sync USING (true);
CREATE POLICY travelos_sync_select ON public_events FOR SELECT TO travelos_sync USING (true);
CREATE POLICY travelos_sync_delete ON public_events FOR DELETE TO travelos_sync USING (true);
CREATE POLICY travelos_sync_select ON upload_blobs FOR SELECT TO travelos_sync USING (true);
CREATE POLICY travelos_sync_delete ON upload_blobs FOR DELETE TO travelos_sync USING (true);
CREATE POLICY travelos_sync_select ON form_definitions FOR SELECT TO travelos_sync USING (true);
CREATE POLICY travelos_sync_insert ON form_definitions FOR INSERT TO travelos_sync WITH CHECK (true);
CREATE POLICY travelos_sync_update ON form_definitions FOR UPDATE TO travelos_sync USING (true) WITH CHECK (true);
CREATE POLICY travelos_sync_delete ON form_definitions FOR DELETE TO travelos_sync USING (true);
CREATE POLICY travelos_sync_select ON public_documents FOR SELECT TO travelos_sync USING (true);
CREATE POLICY travelos_sync_insert ON public_documents FOR INSERT TO travelos_sync WITH CHECK (true);
CREATE POLICY travelos_sync_update ON public_documents FOR UPDATE TO travelos_sync USING (true) WITH CHECK (true);
CREATE POLICY travelos_sync_delete ON public_documents FOR DELETE TO travelos_sync USING (true);
CREATE POLICY travelos_sync_select ON published_files FOR SELECT TO travelos_sync USING (true);
CREATE POLICY travelos_sync_insert ON published_files FOR INSERT TO travelos_sync WITH CHECK (true);
CREATE POLICY travelos_sync_update ON published_files FOR UPDATE TO travelos_sync USING (true) WITH CHECK (true);
CREATE POLICY travelos_sync_delete ON published_files FOR DELETE TO travelos_sync USING (true);

-- Purge of uncollected rows older than 30 days. Called by the CT200 sync (Task 9) and tested in tests/supabase.
CREATE OR REPLACE FUNCTION purge_stale_exchange(p_now timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cutoff timestamptz := p_now - interval '30 days';
  v_uploads integer;
  v_submissions integer;
  v_events integer;
BEGIN
  DELETE FROM upload_blobs WHERE created_at < v_cutoff;
  GET DIAGNOSTICS v_uploads = ROW_COUNT;
  DELETE FROM form_submissions WHERE created_at < v_cutoff;
  GET DIAGNOSTICS v_submissions = ROW_COUNT;
  DELETE FROM public_events WHERE created_at < v_cutoff;
  GET DIAGNOSTICS v_events = ROW_COUNT;
  RETURN jsonb_build_object(
    'upload_blobs', v_uploads,
    'form_submissions', v_submissions,
    'public_events', v_events
  );
END;
$$;

REVOKE ALL ON FUNCTION purge_stale_exchange(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION purge_stale_exchange(timestamptz) TO travelos_sync;
