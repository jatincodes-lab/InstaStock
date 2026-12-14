CREATE TABLE stockroom.plan_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES stockroom.tenants(id),
  initiated_by uuid NOT NULL REFERENCES stockroom.users(id),
  plan_key text NOT NULL CHECK (plan_key IN ('starter','business')),
  message text NOT NULL DEFAULT '',
  amount integer NOT NULL CHECK (amount >= 100),
  currency text NOT NULL CHECK (currency = 'INR'),
  razorpay_order_id text NOT NULL UNIQUE,
  razorpay_payment_id text UNIQUE,
  upgrade_request_id uuid UNIQUE REFERENCES stockroom.upgrade_requests(id),
  status text NOT NULL DEFAULT 'created' CHECK (status IN ('created','paid')),
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  CHECK ((status = 'created' AND razorpay_payment_id IS NULL AND upgrade_request_id IS NULL AND paid_at IS NULL)
      OR (status = 'paid' AND razorpay_payment_id IS NOT NULL AND upgrade_request_id IS NOT NULL AND paid_at IS NOT NULL))
);
CREATE INDEX plan_payments_tenant_created_idx ON stockroom.plan_payments(tenant_id,created_at DESC);
