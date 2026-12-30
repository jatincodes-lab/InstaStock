const reports = {
  Invitations: `SELECT t.name AS workspace,i.email,r.key AS role,
    CASE WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN accepted_at IS NOT NULL THEN 'accepted' WHEN expires_at<=now() THEN 'expired' ELSE 'pending' END AS status,
    expires_at FROM stockroom.invitations i JOIN stockroom.tenants t ON t.id=i.tenant_id JOIN stockroom.roles r ON r.id=i.role_id ORDER BY i.created_at DESC,i.id`,
  Subscriptions: `SELECT t.name AS workspace,b.plan_key,b.billing_state,b.paid_through,b.renewal_queued FROM stockroom.tenants t CROSS JOIN LATERAL stockroom.billing_details(t) b ORDER BY b.paid_through NULLS LAST,t.id`,
  "Admin Users": `SELECT u.email,a.status,a.created_at FROM stockroom.platform_admins a JOIN stockroom.users u ON u.id=a.user_id ORDER BY a.created_at DESC,a.user_id`,
  Security: `SELECT e.occurred_at,u.email,e.action FROM stockroom.security_events e LEFT JOIN stockroom.users u ON u.id=e.user_id ORDER BY e.occurred_at DESC,e.id`,
  "Background Jobs": `SELECT created_at,'Email' AS job,attempts,CASE WHEN delivered_at IS NOT NULL THEN 'delivered' WHEN failed_at IS NOT NULL THEN 'failed' WHEN locked_until>now() THEN 'running' ELSE 'queued' END AS status,last_error_code FROM stockroom.email_outbox ORDER BY created_at DESC,id`,
  "Activity Logs": `SELECT e.occurred_at,t.name AS workspace,e.action,e.entity_type FROM stockroom.audit_events e JOIN stockroom.tenants t ON t.id=e.tenant_id ORDER BY e.occurred_at DESC,e.id`,
  Analytics: `SELECT to_char(day,'YYYY-MM-DD') AS day,count(t.id)::int AS registrations FROM generate_series(current_date-29,current_date,interval '1 day') day LEFT JOIN stockroom.tenants t ON t.created_at>=day AND t.created_at<day+interval '1 day' GROUP BY day ORDER BY day DESC`,
};

export async function adminReport(client, name, offset, id) {
  if (!id) {
    if (!Object.hasOwn(reports,name)) return null;
    return (await client.query(reports[name] + " LIMIT 26 OFFSET $1",[offset])).rows;
  }
  const tabs = {
    Members: "SELECT u.email,r.key AS role,m.status FROM stockroom.memberships m JOIN stockroom.users u ON u.id=m.user_id JOIN stockroom.roles r ON r.id=m.role_id WHERE m.tenant_id=$1 ORDER BY u.email,m.id",
    Subscription: "SELECT b.plan_key,b.billing_state,b.paid_through,b.renewal_queued FROM stockroom.tenants t CROSS JOIN LATERAL stockroom.billing_details(t) b WHERE t.id=$1",
    Billing: "SELECT created_at,plan_key,status,amount/100.0 AS amount,currency FROM stockroom.plan_payments WHERE tenant_id=$1 ORDER BY created_at DESC,id",
    Activity: "SELECT e.occurred_at,u.email,e.action,e.details FROM stockroom.platform_admin_events e LEFT JOIN stockroom.users u ON u.id=e.admin_user_id WHERE e.tenant_id=$1 ORDER BY e.occurred_at DESC,e.id",
    Security: "SELECT r.key AS role,count(*)::int AS active_members FROM stockroom.memberships m JOIN stockroom.roles r ON r.id=m.role_id WHERE m.tenant_id=$1 AND m.status='active' GROUP BY r.key ORDER BY r.key",
    Settings: "SELECT name,slug,currency_code,timezone FROM stockroom.tenants WHERE id=$1",
  };
  if (!Object.hasOwn(tabs,name)) return null;
  return (await client.query(tabs[name]+" LIMIT 26 OFFSET $2",[id,offset])).rows;
}
