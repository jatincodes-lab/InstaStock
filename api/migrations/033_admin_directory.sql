CREATE INDEX tenants_directory_idx ON stockroom.tenants(created_at DESC,id);
CREATE INDEX admin_events_workspace_idx ON stockroom.platform_admin_events(tenant_id,occurred_at DESC);
CREATE INDEX invitations_directory_idx ON stockroom.invitations(created_at DESC,id);
CREATE INDEX audit_events_workspace_time_idx ON stockroom.audit_events(tenant_id,occurred_at DESC);
ALTER TABLE stockroom.tenants ADD COLUMN archived_from text CHECK (archived_from IS NULL OR archived_from IN ('active','suspended') AND status='closed');
