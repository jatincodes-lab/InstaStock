CREATE TABLE stockroom.notification_reads (
  tenant_id uuid NOT NULL REFERENCES stockroom.tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES stockroom.users(id) ON DELETE CASCADE,
  notification_key text NOT NULL CHECK (notification_key IN (
    'plan:branches','plan:warehouses','plan:activeProducts','plan:monthlyInvoices','plan:teamMembers',
    'stock:low','sales:dispatch','sales:unpaid'
  )),
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,user_id,notification_key)
);
