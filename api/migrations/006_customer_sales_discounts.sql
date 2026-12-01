SET LOCAL search_path TO stockroom, public;

ALTER TABLE stockroom.contacts
  ADD COLUMN customer_discount_percent numeric(5,2),
  ADD CONSTRAINT contacts_customer_discount_percent_range
    CHECK (customer_discount_percent IS NULL OR customer_discount_percent BETWEEN 0 AND 100);

CREATE TABLE stockroom.sales_discount_settings (
  tenant_id uuid PRIMARY KEY REFERENCES stockroom.tenants(id) ON DELETE CASCADE,
  default_discount_percent numeric(5,2) NOT NULL DEFAULT 0
    CHECK (default_discount_percent BETWEEN 0 AND 100),
  updated_by uuid REFERENCES stockroom.users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE stockroom.sales_orders
  ADD COLUMN discount_percent numeric(5,2) NOT NULL DEFAULT 0
    CHECK (discount_percent BETWEEN 0 AND 100),
  ADD COLUMN discount_source text NOT NULL DEFAULT 'none'
    CHECK (discount_source IN ('customer', 'workspace', 'none'));

ALTER TABLE stockroom.sales_order_lines
  ADD COLUMN discount_amount numeric(18,4)
    CHECK (discount_amount IS NULL OR discount_amount >= 0);
