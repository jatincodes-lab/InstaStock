ALTER TABLE stockroom.plan_payments
  ADD COLUMN billing_anchor smallint CHECK (billing_anchor BETWEEN 1 AND 31),
  ADD COLUMN quoted_period_start timestamptz;

ALTER TABLE stockroom.notification_reads
  DROP CONSTRAINT notification_reads_notification_key_check,
  ADD CONSTRAINT notification_reads_notification_key_check CHECK (notification_key IN (
    'plan:branches','plan:warehouses','plan:activeProducts','plan:monthlyInvoices','plan:teamMembers',
    'plan:renewal0','plan:renewal5','plan:renewal9','stock:low','sales:dispatch','sales:unpaid'
  ));

CREATE FUNCTION stockroom.billing_month_end(starts_at timestamptz, anchor_day integer, zone text)
RETURNS timestamptz LANGUAGE sql STABLE STRICT AS $$
  WITH dates AS (
    SELECT starts_at AT TIME ZONE zone AS local_start,
           date_trunc('month', starts_at AT TIME ZONE zone) + interval '1 month' AS next_month
  )
  SELECT (next_month::date
    + (least(anchor_day, extract(day FROM next_month + interval '1 month' - interval '1 day')::integer) - 1)
    + local_start::time) AT TIME ZONE zone
  FROM dates;
$$;

-- Retain the earliest known billing day across consecutive existing payments.
WITH RECURSIVE periods AS (
  SELECT id, tenant_id, plan_key, period_start, period_end, period_start AS anchor_start
  FROM stockroom.plan_payments WHERE period_start IS NOT NULL
  UNION ALL
  SELECT c.id, c.tenant_id, c.plan_key, p.period_start, c.period_end, p.period_start
  FROM periods c JOIN stockroom.plan_payments p
    ON p.tenant_id=c.tenant_id AND p.plan_key=c.plan_key AND p.period_end=c.period_start
), anchors AS (
  SELECT id,min(anchor_start) AS anchor_start FROM periods GROUP BY id
)
UPDATE stockroom.plan_payments p
SET billing_anchor=extract(day FROM a.anchor_start AT TIME ZONE t.timezone)
FROM anchors a, stockroom.tenants t WHERE p.id=a.id AND t.id=p.tenant_id;

CREATE FUNCTION stockroom.billing_details(t stockroom.tenants)
RETURNS TABLE (plan_key text, paid_through timestamptz, renewal_queued boolean,
  grace_ends_at timestamptz, billing_state text, last_paid_plan text, billing_anchor smallint,
  renewal_end timestamptz, next_plan text)
LANGUAGE sql STABLE AS $$
  WITH eligible AS (
    SELECT p.* FROM stockroom.plan_payments p
    WHERE p.tenant_id=(t).id AND p.status='paid'
      AND p.paid_at > coalesce((t).billing_reset_at, '-infinity'::timestamptz)
      AND p.period_start <= statement_timestamp()
      AND ((t).plan_key='free' OR ((t).plan_key='starter' AND p.plan_key='business'))
  ), current_period AS (
    SELECT p.*, p.period_end + interval '240 hours' AS grace_end
    FROM eligible p WHERE p.period_end + interval '240 hours' > statement_timestamp()
    ORDER BY (p.period_end > statement_timestamp()) DESC, (p.plan_key='business') DESC, p.period_end DESC
    LIMIT 1
  ), previous_period AS (
    SELECT p.plan_key,p.period_end FROM eligible p
    ORDER BY p.period_end DESC LIMIT 1
  )
  SELECT coalesce(a.plan_key,(t).plan_key), coalesce(CASE WHEN n.plan_key=a.plan_key THEN n.period_end END,a.period_end,l.period_end),
         n.period_end IS NOT NULL, coalesce(a.grace_end,l.period_end + interval '240 hours'),
         CASE WHEN a.period_end > statement_timestamp() THEN 'active'
              WHEN a.id IS NOT NULL THEN 'grace'
              WHEN l.period_end IS NOT NULL THEN 'expired'
              ELSE 'base' END,
         coalesce(a.plan_key,l.plan_key), a.billing_anchor,
         stockroom.billing_month_end(a.period_end, coalesce(a.billing_anchor, extract(day FROM a.period_end AT TIME ZONE (t).timezone)::smallint), (t).timezone),
         n.plan_key
  FROM (SELECT 1) seed
  LEFT JOIN current_period a ON true
  LEFT JOIN previous_period l ON true
  LEFT JOIN LATERAL (
    SELECT p.plan_key,p.period_end FROM stockroom.plan_payments p
    WHERE p.tenant_id=(t).id AND p.status='paid'
      AND p.period_start=a.period_end
      AND p.paid_at > coalesce((t).billing_reset_at, '-infinity'::timestamptz)
    ORDER BY p.paid_at DESC LIMIT 1
  ) n ON true;
$$;

CREATE OR REPLACE FUNCTION stockroom.current_billing(t stockroom.tenants)
RETURNS TABLE (plan_key text, paid_through timestamptz, renewal_queued boolean)
LANGUAGE sql STABLE AS $$
  SELECT b.plan_key,b.paid_through,b.renewal_queued FROM stockroom.billing_details(t) b;
$$;
