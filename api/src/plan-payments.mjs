export const PLAN_RANK = { free: 0, starter: 1, business: 2 };

export function razorpayCredentials(env) {
  const keyId = env.RAZORPAY_KEY_ID;
  const secret = env.RAZORPAY_KEY_SECRET;
  if (!secret || !/^rzp_(test|live)_/.test(keyId || "")) return null;
  return { keyId, secret, authorization: `Basic ${Buffer.from(`${keyId}:${secret}`).toString("base64")}` };
}

async function providerJson(credentials, path) {
  let response;
  try {
    response = await fetch(`https://api.razorpay.com/v1/${path}`, {
      headers: { Authorization: credentials.authorization }, signal: AbortSignal.timeout(5000),
    });
  } catch { return null; }
  if (!response.ok) return null;
  return response.json().catch(() => null);
}

function paymentMatches(payment, record) {
  return payment?.order_id === record.razorpay_order_id &&
    payment.amount === record.amount && payment.currency === record.currency;
}

async function getPayment(credentials, record, paymentId) {
  if (paymentId) return providerJson(credentials, `payments/${encodeURIComponent(paymentId)}`);
  if (record.razorpay_payment_id) return providerJson(credentials, `payments/${encodeURIComponent(record.razorpay_payment_id)}`);
  const result = await providerJson(credentials, `orders/${encodeURIComponent(record.razorpay_order_id)}/payments?count=100`);
  if (!Array.isArray(result?.items)) return result ? undefined : null;
  const candidates = result.items.filter((payment) => paymentMatches(payment, record));
  return candidates.find((payment) => payment.status === "captured" && payment.amount_refunded === 0)
    || candidates.find((payment) => payment.status === "refunded" || payment.amount_refunded > 0)
    || candidates[0];
}

async function applyCapturedPayment(pool, record, paymentId) {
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
    if (current.status === "refunded") {
      await client.query("COMMIT");
      return current.razorpay_payment_id === paymentId ? "refunded" : "mismatch";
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

async function applyRefund(pool, record, paymentId, amountRefunded) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [tenant] } = await client.query("SELECT plan_key,status FROM stockroom.tenants WHERE id=$1 FOR UPDATE", [record.tenant_id]);
    const { rows: [current] } = await client.query("SELECT status,razorpay_payment_id,previous_plan_key,previous_plan_payment_id FROM stockroom.plan_payments WHERE id=$1 FOR UPDATE", [record.id]);
    if (!tenant || !current || tenant.status !== "active") {
      await client.query("ROLLBACK");
      return "unavailable";
    }
    if (current.status === "refunded") {
      await client.query("COMMIT");
      return current.razorpay_payment_id === paymentId ? "refunded" : "mismatch";
    }
    if (current.razorpay_payment_id && current.razorpay_payment_id !== paymentId) {
      await client.query("ROLLBACK");
      return "mismatch";
    }
    let restorePlan = current.previous_plan_key;
    let previousPaymentId = current.previous_plan_payment_id;
    for (let depth = 0; previousPaymentId && depth < 3; depth++) {
      const { rows: [previous] } = await client.query(
        "SELECT status,plan_key,previous_plan_key,previous_plan_payment_id FROM stockroom.plan_payments WHERE id=$1 FOR UPDATE", [previousPaymentId]
      );
      if (!previous) break;
      restorePlan = previous.status === "paid" ? previous.plan_key : previous.previous_plan_key || "free";
      if (previous.status === "paid") break;
      previousPaymentId = previous.previous_plan_payment_id;
    }
    let restored = false;
    if (current.status === "paid" && restorePlan && tenant.plan_key === record.plan_key) {
      await client.query("UPDATE stockroom.tenants SET plan_key=$2,updated_at=now() WHERE id=$1", [record.tenant_id, restorePlan]);
      restored = true;
    }
    await client.query(
      "UPDATE stockroom.plan_payments SET status='refunded',razorpay_payment_id=$2,paid_at=COALESCE(paid_at,now()),refunded_at=now() WHERE id=$1",
      [record.id, paymentId]
    );
    await client.query(
      `INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,summary)
       VALUES ($1,$2,'subscription.upgrade_payment_refunded','tenant',$1,$3::jsonb)`,
      [record.tenant_id, record.initiated_by, JSON.stringify({ plan: record.plan_key, previousPlan: restorePlan, orderId: record.razorpay_order_id, paymentId, amountRefunded, restored })]
    );
    await client.query("COMMIT");
    return "refunded";
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function confirmPlanPayment(pool, credentials, record, paymentId) {
  if (record.status === "refunded") return record.razorpay_payment_id === paymentId ? "refunded" : "mismatch";
  if (record.status === "paid" && record.razorpay_payment_id !== paymentId) return "mismatch";
  const payment = await getPayment(credentials, record, paymentId);
  if (payment === null) return "unavailable";
  if (!payment) return "pending";
  if (typeof payment.id !== "string" || !/^pay_[a-z0-9]+$/i.test(payment.id) || paymentId && payment.id !== paymentId || !paymentMatches(payment, record)) return "mismatch";
  if (payment.amount_refunded > 0 || payment.status === "refunded") return applyRefund(pool, record, payment.id, payment.amount_refunded || 0);
  if (payment.status !== "captured" || payment.amount_refunded !== 0) return "pending";
  return applyCapturedPayment(pool, record, payment.id);
}

export async function reconcilePlanPayment(pool, credentials, record) {
  if (record.status === "refunded") return "refunded";
  const payment = await getPayment(credentials, record);
  if (payment === null) return "unavailable";
  if (!payment) return "pending";
  if (typeof payment.id !== "string" || !/^pay_[a-z0-9]+$/i.test(payment.id) || !paymentMatches(payment, record)) return "mismatch";
  if (payment.amount_refunded > 0 || payment.status === "refunded") return applyRefund(pool, record, payment.id, payment.amount_refunded || 0);
  if (payment.status !== "captured" || payment.amount_refunded !== 0) return "pending";
  return applyCapturedPayment(pool, record, payment.id);
}
