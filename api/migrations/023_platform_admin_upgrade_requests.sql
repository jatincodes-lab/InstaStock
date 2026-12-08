ALTER TABLE stockroom.tenants
  ADD COLUMN plan_key text NOT NULL DEFAULT 'free'
    CHECK (plan_key IN ('free','starter','business'));

CREATE TABLE stockroom.platform_admins (
  user_id uuid PRIMARY KEY REFERENCES stockroom.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stockroom.upgrade_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES stockroom.tenants(id),
  requested_by uuid NOT NULL REFERENCES stockroom.users(id),
  current_plan_key text NOT NULL CHECK (current_plan_key IN ('free','starter','business')),
  requested_plan_key text NOT NULL CHECK (requested_plan_key IN ('starter','business')),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','offer_sent','upgraded','closed')),
  message text NOT NULL DEFAULT '',
  admin_notes text NOT NULL DEFAULT '',
  assigned_to uuid REFERENCES stockroom.platform_admins(user_id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (current_plan_key <> requested_plan_key)
);
CREATE UNIQUE INDEX upgrade_requests_one_open_per_tenant_idx
  ON stockroom.upgrade_requests(tenant_id)
  WHERE status IN ('new','contacted','offer_sent');
CREATE INDEX upgrade_requests_status_time_idx ON stockroom.upgrade_requests(status,created_at DESC,id DESC);

CREATE TABLE stockroom.platform_admin_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid REFERENCES stockroom.users(id) ON DELETE SET NULL,
  tenant_id uuid REFERENCES stockroom.tenants(id) ON DELETE SET NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_admin_events_time_idx ON stockroom.platform_admin_events(occurred_at DESC,id DESC);
