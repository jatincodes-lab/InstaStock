INSERT INTO stockroom.permissions(key,description)
VALUES ('purchases.cost.manage','View and enter purchase costs')
ON CONFLICT (key) DO NOTHING;

INSERT INTO stockroom.role_permissions(role_id,permission_id)
SELECT r.id,p.id
  FROM stockroom.roles r CROSS JOIN stockroom.permissions p
 WHERE r.key IN ('tenant_owner','administrator','purchasing_staff')
   AND p.key='purchases.cost.manage'
ON CONFLICT DO NOTHING;

ALTER TABLE stockroom.purchase_orders ADD COLUMN idempotency_key text;
CREATE UNIQUE INDEX purchase_orders_tenant_idempotency_uq
  ON stockroom.purchase_orders(tenant_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
