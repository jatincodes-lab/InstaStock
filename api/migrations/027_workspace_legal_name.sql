UPDATE stockroom.tenants AS tenant
SET name = settings.legal_name, updated_at = now()
FROM stockroom.sales_invoice_settings AS settings
WHERE settings.tenant_id = tenant.id
  AND tenant.name IS DISTINCT FROM settings.legal_name;
