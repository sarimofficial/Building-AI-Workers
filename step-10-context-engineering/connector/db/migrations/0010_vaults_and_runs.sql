-- 0010: whose vault is whose, and which session belongs to whom.
--
-- The portal (../../portal) asks this server for both, with the signed-in person's own token, so the
-- company and the person are never a value that a browser sent. Rows hold IDs only: the credentials
-- are in the host's vaults, and what a session did is in the session.
--
-- These are the first rows that belong to one PERSON in a company, not to the company. So their
-- policy asks for both settings that forTenant makes from the verified token: app.tenant_id and
-- app.user_id. A colleague in the same company sees none of them, not even an admin.

CREATE TABLE public.vaults (
  org_id     text        NOT NULL,
  user_id    text        NOT NULL,
  vault_id   text        NOT NULL UNIQUE CHECK (vault_id ~ '^vlt_[0-9a-f]{32}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- One vault for a person in a company, and a vault is never two people's.
  PRIMARY KEY (org_id, user_id),
  UNIQUE (org_id, user_id, vault_id)
);

CREATE TABLE public.runs (
  org_id              text        NOT NULL,
  user_id             text        NOT NULL,
  run_id              uuid        NOT NULL DEFAULT gen_random_uuid(),
  vault_id            text        NOT NULL,
  product_id          text        NOT NULL,  -- which portal started it
  agent_id            text        NOT NULL,
  agent_version       integer     NOT NULL CHECK (agent_version > 0),
  environment_id      text        NOT NULL,
  environment_version integer     NOT NULL CHECK (environment_version > 0),
  batch               smallint    NOT NULL CHECK (batch > 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  -- One of the two, once: the session that started, or why none did.
  session_id          text        UNIQUE CHECK (session_id ~ '^sess_[0-9a-f]{32}$'),
  failure             text        CHECK (btrim(failure) <> ''),
  CHECK (session_id IS NULL OR failure IS NULL),
  PRIMARY KEY (org_id, user_id, run_id),
  -- A run can only name the vault of its own person in its own company.
  FOREIGN KEY (org_id, user_id, vault_id) REFERENCES public.vaults (org_id, user_id, vault_id)
);
CREATE INDEX runs_newest ON public.runs (org_id, user_id, created_at DESC);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.vaults', 'public.runs'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY own_rows ON %s FOR ALL TO PUBLIC
         USING (org_id = current_setting(''app.tenant_id'', true) AND user_id = current_setting(''app.user_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true) AND user_id = current_setting(''app.user_id'', true))',
      t
    );
    EXECUTE format('GRANT SELECT, INSERT ON %s TO stockroom_writer', t);
    EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, stockroom_reader, stockroom_writer, stockroom_app, CURRENT_USER', t);
  END LOOP;
END
$$;
-- Only how the start went is written later. Nothing else of a run changes, and no run is deleted.
GRANT UPDATE (session_id, failure) ON public.runs TO stockroom_writer;
