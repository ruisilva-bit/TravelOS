-- TravelOS exchange schema: the Supabase side of the intake pipeline (see the intake pipeline design,
-- section 1 and the coordinator decisions). Supabase is the internet gateway. The CT200 server never
-- exposes itself and reaches these tables only through the dedicated travelos_sync login role.
--
-- Run once on a new Supabase project as the postgres owner. It also runs on the disposable PostgreSQL
-- used by tests/supabase. No passwords live in this file: the owner sets the travelos_sync password
-- after this runs (see supabase/README.md). Unapplied anywhere yet, so this file may still be edited.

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

-- The CT200 login gets at most 5 connections and no CREATE right on the public schema.
ALTER ROLE travelos_sync CONNECTION LIMIT 5;
REVOKE CREATE ON SCHEMA public FROM travelos_sync;
GRANT USAGE ON SCHEMA public TO service_role, travelos_sync;

-- Published definitions of the configurable forms (written by the CT200).
CREATE TABLE form_definitions (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z0-9-]{1,80}$'),
  version integer NOT NULL CHECK (version >= 1),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  published_at timestamptz NOT NULL DEFAULT now()
);

-- Website form submissions, kept only until the CT200 collects them. ip_hash is HMAC(IP key, secret salt).
CREATE TABLE form_submissions (
  id uuid PRIMARY KEY,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9-]{1,80}$'),
  version integer NOT NULL CHECK (version >= 1),
  answers jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'object'),
  ip_hash text NOT NULL CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Rate-limit ledger: one row per accepted submission. It is not removed by the CT200 collection, so the
-- limit keeps working after submissions are collected. Purged after one day by purge_stale_exchange.
CREATE TABLE rate_events (
  ip_hash text NOT NULL CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  bucket text NOT NULL CHECK (bucket IN ('submit-form')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rate_events_lookup ON rate_events (ip_hash, bucket, created_at);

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

-- Files the agency publishes (trip documents and the PROPOSAL pictures of a quote snapshot, image/webp included). Each file is stored once, whatever number of links show it;
-- public_document_files says which links may download which file. A file nobody links to is removed.
CREATE TABLE published_files (
  id uuid PRIMARY KEY,
  filename text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 255),
  mime text NOT NULL CHECK (mime IN ('application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/webp')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 10485760)
);

CREATE TABLE public_document_files (
  token_hash bytea NOT NULL CHECK (octet_length(token_hash) = 32),
  file_id uuid NOT NULL REFERENCES published_files (id) ON DELETE CASCADE,
  PRIMARY KEY (token_hash, file_id)
);
CREATE INDEX public_document_files_file_id ON public_document_files (file_id);

ALTER TABLE form_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE form_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE upload_blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE published_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_document_files ENABLE ROW LEVEL SECURITY;

-- anon and authenticated get nothing. The website reaches the tables only through Edge Functions. Revoke
-- explicitly, because Supabase default privileges grant full rights on new tables.
REVOKE ALL ON form_definitions, form_submissions, rate_events, public_documents, public_events,
  upload_blobs, published_files, public_document_files FROM PUBLIC, anon, authenticated;
-- Supabase default privileges also give service_role ALL; it is granted only what each function needs below.
REVOKE ALL ON form_definitions, form_submissions, rate_events, public_documents, public_events,
  upload_blobs, published_files, public_document_files FROM service_role;

-- service_role (Edge Functions only; its key stays in Supabase secrets). Least privilege, per function:
--   form_definitions  SELECT  form-definition, submit-form (definition lookup)
--   form_submissions  INSERT  submit-form (stores accepted submissions; no read, no delete)
--   rate_events       SELECT, INSERT  submit-form (rate limit count and record)
--   public_documents  SELECT, UPDATE  page-data, public-action, upload, download; UPDATE only for ACCEPT
--   public_events     SELECT, INSERT  public-action (per-token cap count and insert)
--   upload_blobs      SELECT, INSERT  upload (per-token count, byte total and insert)
--   published_files   SELECT  download
--   public_document_files  SELECT  download (is this file linked to the token)
GRANT SELECT ON form_definitions TO service_role;
GRANT INSERT ON form_submissions TO service_role;
GRANT SELECT, INSERT ON rate_events TO service_role;
GRANT SELECT, UPDATE ON public_documents TO service_role;
GRANT SELECT, INSERT ON public_events TO service_role;
GRANT SELECT, INSERT ON upload_blobs TO service_role;
GRANT SELECT ON published_files, public_document_files TO service_role;

-- travelos_sync (CT200): collects submissions, events and uploads, then deletes them; publishes definitions,
-- documents and files. SELECT on the push tables is needed because UPDATE and DELETE filter on a column.
GRANT SELECT, DELETE ON form_submissions, public_events, upload_blobs TO travelos_sync;
GRANT SELECT, INSERT, UPDATE, DELETE ON form_definitions, public_documents, published_files, public_document_files TO travelos_sync;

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
CREATE POLICY travelos_sync_select ON public_document_files FOR SELECT TO travelos_sync USING (true);
CREATE POLICY travelos_sync_insert ON public_document_files FOR INSERT TO travelos_sync WITH CHECK (true);
CREATE POLICY travelos_sync_update ON public_document_files FOR UPDATE TO travelos_sync USING (true) WITH CHECK (true);
CREATE POLICY travelos_sync_delete ON public_document_files FOR DELETE TO travelos_sync USING (true);

-- Purge, run by the CT200 sync (Task 9). SECURITY DEFINER so that travelos_sync needs no table rights on the
-- rate ledger; only travelos_sync may execute it. It removes:
--   * the payload and published file links of every document whose link has expired (expires_at < now). The row
--     stays as a stub (kind, expires_at, accepted_at) so page-data still answers "expired on <date>" instead of
--     "not found"; files no link shows any more go with them. A revoked link is never a stub: it is deleted;
--   * uncollected uploads, submissions and events older than 30 days;
--   * documents whose link expired or was revoked more than 30 days ago, with their files, uploads and events
--     (backstop for a sync that stopped publishing);
--   * rate-limit rows older than one day.
CREATE OR REPLACE FUNCTION purge_stale_exchange(p_now timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cutoff timestamptz := p_now - interval '30 days';
  v_n integer;
  v_uploads integer := 0;
  v_submissions integer := 0;
  v_events integer := 0;
  v_documents integer := 0;
  v_files integer := 0;
  v_rate integer := 0;
  v_expired integer := 0;
BEGIN
  -- Expired pages become stubs: no payload and no files, but the expiry date is still answered.
  DELETE FROM public_document_files WHERE token_hash IN (
    SELECT token_hash FROM public_documents WHERE expires_at < p_now);
  UPDATE public_documents SET payload = '{}'::jsonb, latest = false
   WHERE expires_at < p_now AND (payload <> '{}'::jsonb OR latest);
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  -- Backstop first: children of stale documents, then the documents themselves.
  DELETE FROM upload_blobs WHERE token_hash IN (
    SELECT token_hash FROM public_documents WHERE expires_at < v_cutoff OR revoked_at < v_cutoff);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_uploads := v_uploads + v_n;
  DELETE FROM public_events WHERE token_hash IN (
    SELECT token_hash FROM public_documents WHERE expires_at < v_cutoff OR revoked_at < v_cutoff);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_events := v_events + v_n;
  DELETE FROM public_document_files WHERE token_hash IN (
    SELECT token_hash FROM public_documents WHERE expires_at < v_cutoff OR revoked_at < v_cutoff);
  DELETE FROM public_documents WHERE expires_at < v_cutoff OR revoked_at < v_cutoff;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_documents := v_documents + v_n;
  -- Files no link shows any more.
  DELETE FROM published_files AS file
   WHERE NOT EXISTS (SELECT 1 FROM public_document_files AS link WHERE link.file_id = file.id);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_files := v_files + v_n;

  -- Uncollected rows older than 30 days.
  DELETE FROM upload_blobs WHERE created_at < v_cutoff;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_uploads := v_uploads + v_n;
  DELETE FROM form_submissions WHERE created_at < v_cutoff;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_submissions := v_submissions + v_n;
  DELETE FROM public_events WHERE created_at < v_cutoff;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_events := v_events + v_n;

  -- Rate-limit ledger rows older than one day.
  DELETE FROM rate_events WHERE created_at < p_now - interval '1 day';
  GET DIAGNOSTICS v_rate = ROW_COUNT;

  RETURN jsonb_build_object(
    'upload_blobs', v_uploads,
    'form_submissions', v_submissions,
    'public_events', v_events,
    'public_documents', v_documents,
    'published_files', v_files,
    'expired_documents', v_expired,
    'rate_events', v_rate
  );
END;
$$;

-- service_role gets EXECUTE from Supabase default function privileges, so it is revoked explicitly too.
REVOKE ALL ON FUNCTION purge_stale_exchange(timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION purge_stale_exchange(timestamptz) TO travelos_sync;
