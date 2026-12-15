ALTER TABLE stockroom.plan_payments
  ADD COLUMN previous_plan_key text CHECK (previous_plan_key IN ('free','starter','business')),
  ADD COLUMN previous_plan_payment_id uuid REFERENCES stockroom.plan_payments(id),
  ADD COLUMN refunded_at timestamptz;

UPDATE stockroom.plan_payments p
   SET previous_plan_key = a.summary->>'fromPlan'
  FROM stockroom.audit_events a
 WHERE p.status = 'paid'
   AND p.previous_plan_key IS NULL
   AND a.action = 'subscription.upgrade_payment_verified'
   AND a.summary->>'orderId' = p.razorpay_order_id
   AND a.summary->>'fromPlan' IN ('free','starter','business');

UPDATE stockroom.plan_payments p
   SET previous_plan_key = t.plan_key
  FROM stockroom.tenants t
 WHERE p.tenant_id = t.id
   AND p.status = 'created'
   AND p.previous_plan_key IS NULL;

UPDATE stockroom.plan_payments p
   SET previous_plan_payment_id = (
     SELECT prior.id
       FROM stockroom.plan_payments prior
      WHERE prior.tenant_id = p.tenant_id
        AND prior.plan_key = p.previous_plan_key
        AND prior.status = 'paid'
        AND prior.created_at < p.created_at
      ORDER BY prior.created_at DESC
      LIMIT 1
   )
 WHERE p.status IN ('created','paid')
   AND p.previous_plan_key IS NOT NULL
   AND p.previous_plan_payment_id IS NULL;

ALTER TABLE stockroom.plan_payments
  DROP CONSTRAINT IF EXISTS plan_payments_status_check,
  DROP CONSTRAINT plan_payments_status_fields_check,
  ADD CONSTRAINT plan_payments_status_fields_check
    CHECK ((status = 'created' AND razorpay_payment_id IS NULL AND upgrade_request_id IS NULL AND paid_at IS NULL AND refunded_at IS NULL)
        OR (status = 'paid' AND razorpay_payment_id IS NOT NULL AND paid_at IS NOT NULL AND refunded_at IS NULL)
        OR (status = 'refunded' AND razorpay_payment_id IS NOT NULL AND paid_at IS NOT NULL AND refunded_at IS NOT NULL));
