ALTER TABLE stockroom.plan_payments
  DROP CONSTRAINT plan_payments_check,
  ADD CONSTRAINT plan_payments_status_fields_check
    CHECK ((status = 'created' AND razorpay_payment_id IS NULL AND upgrade_request_id IS NULL AND paid_at IS NULL)
        OR (status = 'paid' AND razorpay_payment_id IS NOT NULL AND paid_at IS NOT NULL));
