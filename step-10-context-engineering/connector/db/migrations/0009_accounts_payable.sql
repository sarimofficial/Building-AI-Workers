-- 0009: accounts payable. What a company ordered, what arrived, and what its suppliers billed.
--
-- The shape is the design call in ../../NOTES.md (22 December 2026):
-- - Credits have their own table, and each names the invoice it reduces. A supplier's credit paper
--   first arrives among the open invoices; a credits row exists only after a person approves it.
-- - A receipt keeps what arrived and what was short that day. Whether an ORDER is short is worked
--   out from the order and all its receipts, because the rest may come in a later delivery.
-- - The same number from the same supplier in the same year is refused here. The same goods under a
--   new number are saved, and the worker catches them.
--
-- Every table has org_id first in its keys and forced row-level security, as in 0007, so rows only
-- ever link within one company. The Worker may only read these tables.

CREATE TABLE public.suppliers (
  org_id      text NOT NULL,
  supplier_id text NOT NULL CHECK (btrim(supplier_id) <> ''),  -- the company's own code, such as S-104
  name        text NOT NULL CHECK (btrim(name) <> ''),
  PRIMARY KEY (org_id, supplier_id)
);

CREATE TABLE public.purchase_orders (
  org_id      text NOT NULL,
  po_number   text NOT NULL CHECK (btrim(po_number) <> ''),
  supplier_id text NOT NULL,
  order_date  date NOT NULL,
  PRIMARY KEY (org_id, po_number),
  FOREIGN KEY (org_id, supplier_id) REFERENCES public.suppliers (org_id, supplier_id)
);

CREATE TABLE public.purchase_order_lines (
  org_id      text          NOT NULL,
  po_number   text          NOT NULL,
  sku         text          NOT NULL CHECK (btrim(sku) <> ''),
  line_no     smallint      NOT NULL CHECK (line_no > 0),
  description text          NOT NULL,
  quantity    integer       NOT NULL CHECK (quantity > 0),
  unit_price  numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, po_number, sku),
  UNIQUE (org_id, po_number, line_no),
  FOREIGN KEY (org_id, po_number) REFERENCES public.purchase_orders (org_id, po_number)
);

CREATE TABLE public.goods_receipts (
  org_id         text NOT NULL,
  receipt_number text NOT NULL CHECK (btrim(receipt_number) <> ''),
  po_number      text NOT NULL,
  received_date  date NOT NULL,
  PRIMARY KEY (org_id, receipt_number),
  -- Lets each receipt line prove that its item was on this receipt's own order.
  UNIQUE (org_id, receipt_number, po_number),
  FOREIGN KEY (org_id, po_number) REFERENCES public.purchase_orders (org_id, po_number)
);

CREATE TABLE public.goods_receipt_lines (
  org_id            text    NOT NULL,
  receipt_number    text    NOT NULL,
  po_number         text    NOT NULL,
  sku               text    NOT NULL,
  quantity_received integer NOT NULL CHECK (quantity_received >= 0),
  -- Still missing when THIS delivery was counted. A later delivery doesn't change it.
  quantity_short    integer NOT NULL DEFAULT 0 CHECK (quantity_short >= 0),
  PRIMARY KEY (org_id, receipt_number, sku),
  FOREIGN KEY (org_id, receipt_number, po_number) REFERENCES public.goods_receipts (org_id, receipt_number, po_number),
  FOREIGN KEY (org_id, po_number, sku) REFERENCES public.purchase_order_lines (org_id, po_number, sku)
);
CREATE INDEX goods_receipts_by_order ON public.goods_receipts (org_id, po_number, received_date);

-- One row per paper a supplier sent, kept as the supplier wrote it. po_number has no foreign key on
-- purpose: a supplier can write a wrong order number, and the worker has to see that.
CREATE TABLE public.supplier_invoices (
  org_id         text          NOT NULL,
  invoice_id     integer       GENERATED ALWAYS AS IDENTITY,
  supplier_id    text          NOT NULL,
  invoice_number text          NOT NULL CHECK (btrim(invoice_number) <> ''),
  invoice_date   date          NOT NULL,
  invoice_year   smallint      GENERATED ALWAYS AS (extract(year FROM invoice_date)::smallint) STORED,
  po_number      text,
  total          numeric(14,2) NOT NULL,
  notes          text          NOT NULL DEFAULT '',
  -- open: nobody has decided yet. approved: we owe it. credit: a person said this paper is a credit,
  -- so its money is in supplier_credits. rejected: we don't owe it, for example a duplicate.
  status         text          NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'credit', 'rejected')),
  PRIMARY KEY (org_id, invoice_id),
  CONSTRAINT supplier_invoices_same_number_same_year UNIQUE (org_id, supplier_id, invoice_number, invoice_year),
  -- Lets a credit prove that its invoice came from the same supplier.
  UNIQUE (org_id, supplier_id, invoice_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES public.suppliers (org_id, supplier_id)
);
CREATE INDEX supplier_invoices_open ON public.supplier_invoices (org_id, invoice_date, invoice_id) WHERE status = 'open';

CREATE TABLE public.supplier_invoice_lines (
  org_id      text          NOT NULL,
  invoice_id  integer       NOT NULL,
  line_no     smallint      NOT NULL CHECK (line_no > 0),
  sku         text,         -- empty when the supplier wrote no item code
  description text          NOT NULL,
  quantity    integer       NOT NULL CHECK (quantity > 0),
  unit_price  numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, invoice_id, line_no),
  FOREIGN KEY (org_id, invoice_id) REFERENCES public.supplier_invoices (org_id, invoice_id)
);

CREATE TABLE public.supplier_credits (
  org_id           text          NOT NULL,
  credit_id        integer       GENERATED ALWAYS AS IDENTITY,
  supplier_id      text          NOT NULL,
  invoice_id       integer       NOT NULL,  -- the invoice this credit reduces
  paper_invoice_id integer       NOT NULL,  -- the supplier's credit paper, as it arrived
  amount           numeric(14,2) NOT NULL CHECK (amount > 0),
  approved_by      text          NOT NULL CHECK (btrim(approved_by) <> ''),
  approved_at      timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, credit_id),
  UNIQUE (org_id, paper_invoice_id),  -- one paper can never be credited twice
  CHECK (invoice_id <> paper_invoice_id),
  FOREIGN KEY (org_id, supplier_id, invoice_id)       REFERENCES public.supplier_invoices (org_id, supplier_id, invoice_id),
  FOREIGN KEY (org_id, supplier_id, paper_invoice_id) REFERENCES public.supplier_invoices (org_id, supplier_id, invoice_id)
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'public.suppliers', 'public.purchase_orders', 'public.purchase_order_lines', 'public.goods_receipts',
    'public.goods_receipt_lines', 'public.supplier_invoices', 'public.supplier_invoice_lines', 'public.supplier_credits'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY company_rows ON %s FOR ALL TO PUBLIC
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
    EXECUTE format('GRANT SELECT ON %s TO stockroom_reader', t);
    EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, stockroom_reader, stockroom_writer, stockroom_app, CURRENT_USER', t);
  END LOOP;
END
$$;

-- "What do we owe this supplier after credits?", answered in one place so nobody forgets the credits.
-- approved is money we owe for certain. to_check is what the open papers say, and it can be wrong: a
-- credit paper looks like an invoice until a person approves it, and a duplicate counts twice.
-- security_invoker: the policies above apply to whoever reads the view. Without it, the view would run
-- as its owner, who skips them, and show every company.
CREATE VIEW public.supplier_balances WITH (security_invoker = true) AS
SELECT s.org_id, s.supplier_id, s.name,
       coalesce(i.approved, 0) - coalesce(c.credited, 0) AS approved,
       coalesce(i.to_check, 0) AS to_check
FROM public.suppliers s
LEFT JOIN (
  SELECT org_id, supplier_id,
         sum(total) FILTER (WHERE status = 'approved') AS approved,
         sum(total) FILTER (WHERE status = 'open')     AS to_check
  FROM public.supplier_invoices GROUP BY org_id, supplier_id
) i ON i.org_id = s.org_id AND i.supplier_id = s.supplier_id
LEFT JOIN (
  SELECT org_id, supplier_id, sum(amount) AS credited
  FROM public.supplier_credits GROUP BY org_id, supplier_id
) c ON c.org_id = s.org_id AND c.supplier_id = s.supplier_id;
GRANT SELECT ON public.supplier_balances TO stockroom_reader;
