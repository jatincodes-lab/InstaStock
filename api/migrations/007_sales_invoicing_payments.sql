SET LOCAL search_path TO stockroom, public;

ALTER TABLE stockroom.contact_addresses
  ADD COLUMN state_code char(2) CHECK (state_code IS NULL OR state_code ~ '^[0-9]{2}$');

CREATE TABLE stockroom.sales_invoice_settings (
  tenant_id uuid PRIMARY KEY REFERENCES stockroom.tenants(id) ON DELETE CASCADE,
  legal_name text NOT NULL CHECK (length(btrim(legal_name)) BETWEEN 1 AND 150),
  address text NOT NULL CHECK (length(btrim(address)) BETWEEN 1 AND 500),
  city text NOT NULL CHECK (length(btrim(city)) BETWEEN 1 AND 100),
  state text NOT NULL CHECK (length(btrim(state)) BETWEEN 1 AND 100),
  postal_code text NOT NULL CHECK (length(btrim(postal_code)) BETWEEN 1 AND 20),
  state_code char(2) NOT NULL CHECK (state_code ~ '^[0-9]{2}$'),
  email text,
  phone text,
  gstin text,
  tax_regime text NOT NULL DEFAULT 'regular' CHECK (tax_regime IN ('regular', 'composition', 'unregistered')),
  invoice_prefix text NOT NULL DEFAULT 'INV' CHECK (invoice_prefix ~ '^[A-Z0-9]{1,3}$'),
  footer_note text CHECK (footer_note IS NULL OR length(footer_note) <= 240),
  updated_by uuid REFERENCES stockroom.users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((tax_regime = 'unregistered' AND gstin IS NULL) OR
         (tax_regime IN ('regular', 'composition') AND gstin IS NOT NULL AND gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'))
);

CREATE TABLE stockroom.sales_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES stockroom.tenants(id),
  invoice_number text NOT NULL CHECK (length(invoice_number) <= 16),
  financial_year text NOT NULL CHECK (financial_year ~ '^[0-9]{2}-[0-9]{2}$'),
  invoice_type text NOT NULL CHECK (invoice_type IN ('tax_invoice', 'bill_of_supply', 'invoice')),
  status text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'voided')),
  sales_order_id uuid NOT NULL,
  dispatch_document_id uuid NOT NULL,
  issued_on date NOT NULL,
  due_on date,
  seller_name text NOT NULL,
  seller_address text NOT NULL,
  seller_city text NOT NULL,
  seller_state text NOT NULL,
  seller_postal_code text NOT NULL,
  seller_state_code char(2) NOT NULL,
  seller_email text,
  seller_phone text,
  seller_gstin text,
  seller_tax_regime text NOT NULL CHECK (seller_tax_regime IN ('regular', 'composition', 'unregistered')),
  footer_note text,
  customer_name text NOT NULL,
  customer_email text,
  customer_phone text,
  customer_gstin text,
  customer_address text,
  customer_city text,
  customer_state text,
  customer_postal_code text,
  customer_state_code char(2),
  place_of_supply_state_code char(2),
  subtotal numeric(18,2) NOT NULL CHECK (subtotal >= 0),
  discount_total numeric(18,2) NOT NULL CHECK (discount_total >= 0),
  discount_percent numeric(5,2) NOT NULL CHECK (discount_percent BETWEEN 0 AND 100),
  discount_source text NOT NULL CHECK (discount_source IN ('customer', 'workspace', 'none')),
  taxable_total numeric(18,2) NOT NULL CHECK (taxable_total >= 0),
  cgst_total numeric(18,2) NOT NULL CHECK (cgst_total >= 0),
  sgst_total numeric(18,2) NOT NULL CHECK (sgst_total >= 0),
  igst_total numeric(18,2) NOT NULL CHECK (igst_total >= 0),
  cess_total numeric(18,2) NOT NULL CHECK (cess_total >= 0),
  total numeric(18,2) NOT NULL CHECK (total >= 0),
  idempotency_key uuid NOT NULL,
  created_by uuid NOT NULL REFERENCES stockroom.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by uuid REFERENCES stockroom.users(id),
  void_reason text,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, invoice_number),
  UNIQUE (tenant_id, dispatch_document_id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, sales_order_id) REFERENCES stockroom.sales_orders(tenant_id, id),
  FOREIGN KEY (tenant_id, dispatch_document_id) REFERENCES stockroom.stock_documents(tenant_id, id),
  CHECK (due_on IS NULL OR due_on >= issued_on),
  CHECK ((status = 'voided' AND voided_at IS NOT NULL AND voided_by IS NOT NULL AND void_reason IS NOT NULL) OR
         (status = 'issued' AND voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL))
);

CREATE INDEX sales_invoices_customer_date_idx ON stockroom.sales_invoices(tenant_id, customer_name, issued_on DESC, id DESC);
CREATE INDEX sales_invoices_order_idx ON stockroom.sales_invoices(tenant_id, sales_order_id, created_at DESC);

CREATE TABLE stockroom.sales_invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  line_number integer NOT NULL CHECK (line_number > 0),
  product_id uuid NOT NULL,
  sku text NOT NULL,
  description text NOT NULL,
  hsn_code text,
  unit text NOT NULL,
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  unit_price numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  subtotal numeric(18,2) NOT NULL CHECK (subtotal >= 0),
  discount_percent numeric(5,2) NOT NULL CHECK (discount_percent BETWEEN 0 AND 100),
  discount_amount numeric(18,2) NOT NULL CHECK (discount_amount >= 0),
  taxable_value numeric(18,2) NOT NULL CHECK (taxable_value >= 0),
  tax_treatment text NOT NULL CHECK (tax_treatment IN ('taxable', 'exempt', 'nil-rated', 'non-gst')),
  gst_rate numeric(5,2) NOT NULL CHECK (gst_rate BETWEEN 0 AND 100),
  cess_rate numeric(5,2) NOT NULL CHECK (cess_rate BETWEEN 0 AND 100),
  cgst_amount numeric(18,2) NOT NULL CHECK (cgst_amount >= 0),
  sgst_amount numeric(18,2) NOT NULL CHECK (sgst_amount >= 0),
  igst_amount numeric(18,2) NOT NULL CHECK (igst_amount >= 0),
  cess_amount numeric(18,2) NOT NULL CHECK (cess_amount >= 0),
  line_total numeric(18,2) NOT NULL CHECK (line_total >= 0),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, invoice_id, line_number),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES stockroom.sales_invoices(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES stockroom.products(tenant_id, id)
);

CREATE TABLE stockroom.sales_invoice_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  method text NOT NULL CHECK (method IN ('cash', 'bank_transfer', 'upi', 'card', 'cheque', 'other')),
  paid_on date NOT NULL,
  reference text CHECK (reference IS NULL OR length(reference) <= 120),
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  idempotency_key uuid NOT NULL,
  created_by uuid NOT NULL REFERENCES stockroom.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  reversed_at timestamptz,
  reversed_by uuid REFERENCES stockroom.users(id),
  reversal_reason text,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES stockroom.sales_invoices(tenant_id, id),
  CHECK ((status = 'reversed' AND reversed_at IS NOT NULL AND reversed_by IS NOT NULL AND reversal_reason IS NOT NULL) OR
         (status = 'posted' AND reversed_at IS NULL AND reversed_by IS NULL AND reversal_reason IS NULL))
);

CREATE INDEX sales_invoice_payments_invoice_idx ON stockroom.sales_invoice_payments(tenant_id, invoice_id, paid_on, id);

INSERT INTO stockroom.permissions(key, description) VALUES
  ('invoices.read', 'Read sales invoices and payment history'),
  ('invoices.issue', 'Issue sales invoices'),
  ('payments.record', 'Record and reverse invoice payments')
ON CONFLICT (key) DO NOTHING;

INSERT INTO stockroom.role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM stockroom.roles r CROSS JOIN stockroom.permissions p
WHERE r.key IN ('tenant_owner', 'administrator', 'branch_manager')
  AND p.key IN ('invoices.read', 'invoices.issue', 'payments.record')
ON CONFLICT DO NOTHING;

INSERT INTO stockroom.role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM stockroom.roles r CROSS JOIN stockroom.permissions p
WHERE r.key = 'sales_staff' AND p.key IN ('invoices.read', 'invoices.issue', 'payments.record')
ON CONFLICT DO NOTHING;
