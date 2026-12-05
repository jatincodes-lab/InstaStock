CREATE TABLE stockroom.contact_import_batches (
  tenant_id uuid NOT NULL REFERENCES stockroom.tenants(id) ON DELETE CASCADE,
  idempotency_key uuid NOT NULL,
  payload_hash text NOT NULL,
  imported_count integer NOT NULL CHECK (imported_count BETWEEN 1 AND 250),
  PRIMARY KEY (tenant_id, idempotency_key)
);
