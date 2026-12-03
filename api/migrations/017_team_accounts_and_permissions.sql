SET LOCAL search_path TO stockroom, public;

ALTER TABLE stockroom.users
  ADD COLUMN display_name text,
  ADD COLUMN mobile text,
  ADD COLUMN must_change_password boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT users_display_name_length CHECK (display_name IS NULL OR length(btrim(display_name)) BETWEEN 1 AND 150),
  ADD CONSTRAINT users_mobile_format CHECK (mobile IS NULL OR mobile ~ '^\+?[0-9][0-9 ().-]{5,24}$');

CREATE TABLE stockroom.tenant_role_permission_sets (
  tenant_id uuid NOT NULL REFERENCES stockroom.tenants(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES stockroom.roles(id) ON DELETE CASCADE,
  updated_by uuid REFERENCES stockroom.users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, role_id)
);

CREATE TABLE stockroom.tenant_role_permissions (
  tenant_id uuid NOT NULL,
  role_id uuid NOT NULL,
  permission_id uuid NOT NULL REFERENCES stockroom.permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (tenant_id, role_id, permission_id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES stockroom.tenant_role_permission_sets(tenant_id, role_id) ON DELETE CASCADE
);
