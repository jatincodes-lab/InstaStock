SET LOCAL search_path TO stockroom, public;

CREATE TABLE product_warehouse_settings(
  tenant_id uuid NOT NULL,
  product_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  reorder_point numeric(18,3) NOT NULL CHECK(reorder_point>=0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,product_id,warehouse_id),
  FOREIGN KEY(tenant_id,product_id) REFERENCES products(tenant_id,id),
  FOREIGN KEY(tenant_id,warehouse_id) REFERENCES warehouses(tenant_id,id)
);
CREATE INDEX product_warehouse_settings_location_reorder_idx ON product_warehouse_settings(tenant_id,warehouse_id,reorder_point,product_id);
