ALTER TABLE stockroom.tenants ADD COLUMN billing_reset_at timestamptz;

ALTER TABLE stockroom.plan_payments
  ADD COLUMN monthly boolean NOT NULL DEFAULT false,
  ADD COLUMN superseded_at timestamptz,
  ADD COLUMN period_start timestamptz,
  ADD COLUMN period_end timestamptz,
  ADD COLUMN razorpay_key_id text,
  ADD CHECK (
    (period_start IS NULL AND period_end IS NULL)
    OR (monthly AND period_start IS NOT NULL AND period_end IS NOT NULL AND period_end > period_start)
  );

CREATE INDEX plan_payments_monthly_access_idx
  ON stockroom.plan_payments (tenant_id, plan_key, period_start, period_end)
  WHERE status = 'paid' AND period_end IS NOT NULL;

CREATE UNIQUE INDEX plan_payments_one_open_monthly_idx
  ON stockroom.plan_payments (tenant_id)
  WHERE monthly AND status = 'created' AND superseded_at IS NULL;

-- Existing purchases and admin grants stay on the workspace's base plan.
CREATE FUNCTION stockroom.current_billing(t stockroom.tenants)
RETURNS TABLE (plan_key text, paid_through timestamptz, renewal_queued boolean)
LANGUAGE sql STABLE AS $$
  WITH active AS (
    SELECT p.plan_key, p.period_end
    FROM stockroom.plan_payments p
    WHERE p.tenant_id = (t).id AND p.status = 'paid'
      AND p.paid_at > coalesce((t).billing_reset_at, '-infinity'::timestamptz)
      AND p.period_start <= statement_timestamp() AND p.period_end > statement_timestamp()
      AND ((t).plan_key = 'free' OR ((t).plan_key = 'starter' AND p.plan_key = 'business'))
    ORDER BY (p.plan_key = 'business') DESC, p.period_end DESC
    LIMIT 1
  )
  SELECT coalesce(a.plan_key, (t).plan_key), coalesce(n.period_end, a.period_end), n.period_end IS NOT NULL
  FROM (SELECT 1) seed
  LEFT JOIN active a ON true
  LEFT JOIN LATERAL (
    SELECT max(p.period_end) AS period_end
    FROM stockroom.plan_payments p
    WHERE p.tenant_id = (t).id AND p.plan_key = a.plan_key AND p.status = 'paid'
      AND p.period_start = a.period_end
      AND p.paid_at > coalesce((t).billing_reset_at, '-infinity'::timestamptz)
  ) n ON true;
$$;
