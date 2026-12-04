ALTER TABLE stockroom.units
  ADD COLUMN tenant_id uuid REFERENCES stockroom.tenants(id);

CREATE UNIQUE INDEX units_tenant_name_uq
  ON stockroom.units (tenant_id, lower(btrim(name)))
  WHERE tenant_id IS NOT NULL;

CREATE INDEX units_tenant_idx
  ON stockroom.units (tenant_id)
  WHERE tenant_id IS NOT NULL;
