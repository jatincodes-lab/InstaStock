export const PLAN_RANK = { free: 0, starter: 1, business: 2 };

export function razorpayCredentials(env) {
  const keyId = env.RAZORPAY_KEY_ID;
  const secret = env.RAZORPAY_KEY_SECRET;
  if (!secret || !/^rzp_(test|live)_/.test(keyId || "")) return null;
  const production = env.VERCEL_ENV ? env.VERCEL_ENV === "production" : env.NODE_ENV === "production";
  // Test payments must never activate an upgrade on the public production site.
  if (production && !keyId.startsWith("rzp_live_")) return null;
  return { keyId, secret, authorization: `Basic ${Buffer.from(`${keyId}:${secret}`).toString("base64")}` };
}

export async function confirmPlanPayment(pool, credentials, record, paymentId) {
  if (record.status === "paid") return record.razorpay_payment_id === paymentId ? "verified" : "mismatch";
  let payment;
  try {
    const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
      headers: { Authorization: credentials.authorization }, signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return "unavailable";
    payment = await response.json();
  } catch { return "unavailable"; }
  if (payment?.id !== paymentId || payment.order_id !== record.razorpay_order_id ||
      payment.amount !== record.amount || payment.currency !== record.currency) return "mismatch";
  if (payment.amount_refunded > 0 || payment.status === "refunded") return "mismatch";
  if (payment.status !== "captured" || payment.amount_refunded !== 0) return "pending";

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [tenant] } = await client.query("SELECT plan_key,status FROM stockroom.tenants WHERE id=$1 FOR UPDATE", [record.tenant_id]);
    const { rows: [current] } = await client.query("SELECT status,razorpay_payment_id FROM stockroom.plan_payments WHERE id=$1 FOR UPDATE", [record.id]);
    if (!tenant || !current || tenant.status !== "active") {
      await client.query("ROLLBACK");
      return "unavailable";
    }
    if (current.status === "paid") {
      await client.query("COMMIT");
      return current.razorpay_payment_id === paymentId ? "verified" : "mismatch";
    }
    const upgraded = PLAN_RANK[record.plan_key] > PLAN_RANK[tenant.plan_key];
    if (upgraded) await client.query("UPDATE stockroom.tenants SET plan_key=$2,updated_at=now() WHERE id=$1", [record.tenant_id, record.plan_key]);
    await client.query("UPDATE stockroom.plan_payments SET status='paid',razorpay_payment_id=$2,paid_at=now() WHERE id=$1", [record.id, paymentId]);
    await client.query(
      `INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,summary)
       VALUES ($1,$2,'subscription.upgrade_payment_verified','tenant',$1,$3::jsonb)`,
      [record.tenant_id, record.initiated_by, JSON.stringify({ fromPlan: tenant.plan_key, toPlan: record.plan_key, orderId: record.razorpay_order_id, paymentId, upgraded })]
    );
    await client.query("COMMIT");
    return "verified";
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
