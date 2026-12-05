SET LOCAL search_path TO stockroom, public;

INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.key IN ('tenant_owner','administrator')
  AND p.key IN ('customer_returns.post','supplier_returns.post','customer_returns.reverse','supplier_returns.reverse')
ON CONFLICT DO NOTHING;
