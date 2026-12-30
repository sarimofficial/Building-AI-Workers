-- 0011: work that starts with nobody there, and what the outer loop found.
--
-- An event is one reason to start the worker: a morning, or a supplier's bill that is new or has changed.
-- What makes two events the same, and for how long that is remembered, are design calls (../../NOTES.md,
-- 24 December 2026): the hash of the bill as it is in this database, for 30 days.
--
-- Rows hold IDs, hashes and states. Nothing from a bill can be read back from a hash.

CREATE TABLE public.inbox_events (
  org_id     text        NOT NULL,
  event_id   uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id    text        NOT NULL,  -- the clerk whose permission the run uses
  request_id uuid        NOT NULL,  -- travels with the event, so one search finds all of its log lines
  kind       text        NOT NULL CHECK (kind IN ('morning', 'invoice')),
  local_day  date,                  -- morning: the day in the company's own time zone
  invoice_id integer,               -- invoice: which bill, and what it looked like
  bill_hash  text        CHECK (bill_hash ~ '^[0-9a-f]{64}$'),
  -- recorded: not on the queue yet. queued: a run is on its way or at work. held: the bill changed, and the clerk is asked first.
  -- declined: the clerk said they will look at it themselves. replaced: the bill changed once more.
  state      text        NOT NULL CHECK (state IN ('recorded', 'queued', 'held', 'declined', 'replaced', 'passed', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, event_id),
  CHECK ((kind = 'morning') = (local_day IS NOT NULL)),
  CHECK ((kind = 'invoice') = (invoice_id IS NOT NULL AND bill_hash IS NOT NULL)),
  FOREIGN KEY (org_id, invoice_id) REFERENCES public.supplier_invoices (org_id, invoice_id)
);
-- One morning, one event: however often the timer asks.
CREATE UNIQUE INDEX inbox_events_one_morning ON public.inbox_events (org_id, local_day) WHERE kind = 'morning';
CREATE INDEX inbox_events_held ON public.inbox_events (org_id, user_id) WHERE state = 'held';

-- What was last seen of each bill. The row is also the lock: two copies of one webhook wait for each other here.
CREATE TABLE public.bill_marks (
  org_id       text        NOT NULL,
  invoice_id   integer     NOT NULL,
  decided_hash text        CHECK (decided_hash ~ '^[0-9a-f]{64}$'),  -- the bill in the last run that passed its check
  event_id     uuid,                                                 -- the newest event about this bill
  seen_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, invoice_id),
  FOREIGN KEY (org_id, invoice_id) REFERENCES public.supplier_invoices (org_id, invoice_id),
  FOREIGN KEY (org_id, event_id) REFERENCES public.inbox_events (org_id, event_id) ON DELETE SET NULL (event_id)
);

ALTER TABLE public.runs
  ADD COLUMN trigger       text        NOT NULL DEFAULT 'person' CHECK (trigger IN ('person', 'morning', 'invoice')),
  -- Not a foreign key: a run is kept for good, and its event for 30 days.
  ADD COLUMN event_id      uuid,
  -- From the page with the start button. Pressing it twice gives the same run.
  ADD COLUMN start_key     uuid,
  -- [[invoice_id, hash], ...]: what the open bills looked like when the run began. No hash: the run leaves that bill to a person.
  ADD COLUMN snapshot      jsonb       NOT NULL DEFAULT '[]',
  -- The outer loop: one entry for each look, with what was wrong.
  ADD COLUMN checks        jsonb       NOT NULL DEFAULT '[]',
  ADD COLUMN status        text        CHECK (status IN ('passed', 'failed')),
  ADD COLUMN status_reason text        CHECK (btrim(status_reason) <> ''),
  ADD COLUMN checked_at    timestamptz,
  ADD CHECK ((trigger = 'person') = (event_id IS NULL)),
  ADD CHECK ((status IS NULL) = (checked_at IS NULL));
-- One event starts one run (and one more for each further group of bills), even when the queue delivers it twice.
CREATE UNIQUE INDEX runs_one_per_event ON public.runs (org_id, event_id, batch) WHERE event_id IS NOT NULL;
CREATE UNIQUE INDEX runs_one_per_start ON public.runs (org_id, user_id, start_key) WHERE start_key IS NOT NULL;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.inbox_events', 'public.bill_marks'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY company_rows ON %s FOR ALL TO PUBLIC
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
    -- DELETE is for the 30 days. No other table lets the Worker delete.
    EXECUTE format('GRANT SELECT, INSERT, DELETE ON %s TO stockroom_writer', t);
    EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, stockroom_reader, stockroom_writer, stockroom_app, CURRENT_USER', t);
  END LOOP;
END
$$;
GRANT UPDATE (state) ON public.inbox_events TO stockroom_writer;
GRANT UPDATE (decided_hash, event_id, seen_at) ON public.bill_marks TO stockroom_writer;
GRANT UPDATE (checks, status, status_reason, checked_at) ON public.runs TO stockroom_writer;
