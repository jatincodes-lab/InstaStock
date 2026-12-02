SET LOCAL search_path TO stockroom, public;

CREATE TABLE stockroom.product_import_batches (
  tenant_id uuid NOT NULL REFERENCES stockroom.tenants(id),
  idempotency_key uuid NOT NULL,
  payload_hash bytea NOT NULL CHECK (octet_length(payload_hash) = 32),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, idempotency_key)
);

CREATE INDEX sales_invoices_tenant_status_date_idx
  ON stockroom.sales_invoices (tenant_id, status, issued_on, dispatch_document_id);
