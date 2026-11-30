ALTER TABLE stockroom.sales_orders ADD COLUMN idempotency_key text;
CREATE UNIQUE INDEX sales_orders_tenant_idempotency_uq
  ON stockroom.sales_orders(tenant_id,idempotency_key) WHERE idempotency_key IS NOT NULL;

INSERT INTO stockroom.role_permissions(role_id,permission_id)
SELECT r.id,p.id
  FROM stockroom.roles r CROSS JOIN stockroom.permissions p
 WHERE r.key='warehouse_operator' AND p.key='sales.read'
ON CONFLICT DO NOTHING;
