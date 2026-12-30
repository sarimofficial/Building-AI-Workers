-- 0012: the worker's accepted result, kept with its run.
--
-- When the program's check of a run has passed, the result it passed on is written down as JSON: one entry for each bill,
-- with its decision, its reason, the order and receipt lines behind it, and its amounts. Later steps count on these.
--
-- So this table holds amounts of bills from now on. It stays behind the same lock: the policy own_rows of 0010 lets only
-- the run's own person, in their own company, see or write the row. Nothing here opens it further, and no address of this
-- server gives a result back yet.
--
-- The form is checked by ../../shared/triage-result.ts before it gets here. The database only makes sure that it is one
-- JSON object, and that it belongs to a run that passed: a result that was not accepted is not kept.
ALTER TABLE public.runs
  ADD COLUMN result jsonb CHECK (jsonb_typeof(result) = 'object'),
  -- A run that isn't checked yet has no status, and "= 'passed'" would let that through.
  ADD CHECK (result IS NULL OR status IS NOT DISTINCT FROM 'passed');

GRANT UPDATE (result) ON public.runs TO stockroom_writer;
