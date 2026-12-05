SET LOCAL search_path TO stockroom, public;

INSERT INTO permissions(key,description) VALUES
  ('customer_returns.post','Post customer returns'),
  ('supplier_returns.post','Post supplier returns'),
  ('customer_returns.reverse','Reverse customer returns'),
  ('supplier_returns.reverse','Reverse supplier returns')
ON CONFLICT(key) DO NOTHING;

INSERT INTO role_permissions
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.key IN ('tenant_owner','administrator')
  AND p.key IN ('customer_returns.post','supplier_returns.post','customer_returns.reverse','supplier_returns.reverse')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.key IN ('supplier_returns.post')
WHERE r.key='purchasing_staff' ON CONFLICT DO NOTHING;
INSERT INTO role_permissions
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.key IN ('customer_returns.post')
WHERE r.key='sales_staff' ON CONFLICT DO NOTHING;
INSERT INTO role_permissions
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.key IN ('customer_returns.post','supplier_returns.post','customer_returns.reverse','supplier_returns.reverse')
WHERE r.key='branch_manager' ON CONFLICT DO NOTHING;

ALTER TABLE stockroom.stock_documents DROP CONSTRAINT stock_documents_document_type_check;
ALTER TABLE stockroom.stock_documents ADD CONSTRAINT stock_documents_document_type_check
  CHECK(document_type IN('opening_stock','adjustment','purchase_receipt','dispatch','transfer','count_adjustment','supplier_return','customer_return','return_reversal'));

CREATE TABLE stockroom.stock_condition_balances(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  product_id uuid NOT NULL,
  product_batch_id uuid,
  disposition text NOT NULL CHECK(disposition IN('quarantine','damaged')),
  quantity_on_hand numeric(18,3) NOT NULL DEFAULT 0 CHECK(quantity_on_hand>=0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,warehouse_id) REFERENCES stockroom.warehouses(tenant_id,id),
  FOREIGN KEY(tenant_id,product_id) REFERENCES stockroom.products(tenant_id,id),
  FOREIGN KEY(tenant_id,product_batch_id) REFERENCES stockroom.product_batches(tenant_id,id)
);
CREATE UNIQUE INDEX stock_condition_balances_unbatched_uq
  ON stockroom.stock_condition_balances(tenant_id,warehouse_id,product_id,disposition) WHERE product_batch_id IS NULL;
CREATE UNIQUE INDEX stock_condition_balances_batched_uq
  ON stockroom.stock_condition_balances(tenant_id,warehouse_id,product_id,product_batch_id,disposition) WHERE product_batch_id IS NOT NULL;

CREATE TABLE stockroom.return_reversals(
  tenant_id uuid NOT NULL,
  return_document_id uuid NOT NULL,
  reversal_document_id uuid NOT NULL,
  reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,return_document_id),
  UNIQUE(tenant_id,reversal_document_id),
  FOREIGN KEY(tenant_id,return_document_id) REFERENCES stockroom.returns(tenant_id,stock_document_id),
  FOREIGN KEY(tenant_id,reversal_document_id) REFERENCES stockroom.stock_documents(tenant_id,id)
);

CREATE INDEX returns_original_document_idx ON stockroom.returns(tenant_id,original_document_id,return_kind);
CREATE INDEX return_lines_original_line_idx ON stockroom.return_lines(tenant_id,original_document_line_id);
CREATE UNIQUE INDEX stock_movements_single_reversal_uq
  ON stockroom.stock_movements(tenant_id,reverses_movement_id) WHERE reverses_movement_id IS NOT NULL;
