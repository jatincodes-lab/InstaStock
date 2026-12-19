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

export async function inspectOpenCheckout(credentials, record) {
  const result = await providerJson(credentials, `orders/${encodeURIComponent(record.razorpay_order_id)}/payments?count=100`);
  if (!Array.isArray(result?.items) || result.items.length >= 100) return "unavailable";
  if (result.items.some((payment) => !paymentMatches(payment, record))) return "unavailable";
  if (result.items.some((payment) => payment.status === "captured" || payment.status === "refunded" || payment.amount_refunded > 0)) return "reconcile";
  return result.items.every((payment) => payment.status === "failed") ? "replaceable" : "pending";
}

async function getPayment(credentials, record, paymentId) {
  if (paymentId) return providerJson(credentials, `payments/${encodeURIComponent(paymentId)}`);
  if (record.razorpay_payment_id) return providerJson(credentials, `payments/${encodeURIComponent(record.razorpay_payment_id)}`);
  const result = await providerJson(credentials, `orders/${encodeURIComponent(record.razorpay_order_id)}/payments?count=100`);
  if (!Array.isArray(result?.items)) return null;
  const candidates = result.items.filter((payment) => paymentMatches(payment, record));
  return candidates.find((payment) => payment.status === "captured" && payment.amount_refunded === 0)
    || candidates.find((payment) => payment.status === "refunded" || payment.amount_refunded > 0)
    || candidates.find((payment) => payment.status === "authorized" || payment.status === "created")
    || candidates[0];
}

async function applyCapturedPayment(pool, record, paymentId, partialRefund = false, notify) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [tenant] } = await client.query("SELECT plan_key,status FROM stockroom.tenants WHERE id=$1 FOR UPDATE", [record.tenant_id]);
    const { rows: [current] } = await client.query("SELECT status,razorpay_payment_id,monthly,superseded_at,period_end,quoted_period_start FROM stockroom.plan_payments WHERE id=$1 FOR UPDATE", [record.id]);
    if (!tenant || !current || tenant.status !== "active") {
      await client.query("ROLLBACK");
      return "unavailable";
    }
    if (current.status === "paid") {
      await client.query("COMMIT");
      if (current.razorpay_payment_id !== paymentId) return "mismatch";
      return current.superseded_at || (current.monthly && !current.period_end) ? "review" : "verified";
    }
    if (current.status === "refunded") {
      await client.query("COMMIT");
      return current.razorpay_payment_id === paymentId ? "refunded" : "mismatch";
    }
    let review = Boolean(current.superseded_at) || partialRefund;
    let upgraded = !current.monthly && !review && PLAN_RANK[record.plan_key] > PLAN_RANK[tenant.plan_key];
    if (current.monthly && !review) {
      const { rows: [billing] } = await client.query(
        `SELECT b.*, t.timezone FROM stockroom.tenants t CROSS JOIN LATERAL stockroom.billing_details(t) b WHERE t.id=$1`, [record.tenant_id]
      );
      const renewing = billing.renewal_end && billing.paid_through;
      review = billing.renewal_queued || (!renewing && PLAN_RANK[record.plan_key] <= PLAN_RANK[billing.plan_key])
        || Boolean(current.quoted_period_start && (!renewing || +new Date(billing.paid_through) !== +new Date(current.quoted_period_start)));
      if (!review) {
        await client.query(
          `UPDATE stockroom.plan_payments SET period_start=dates.starts_at,
            period_end=stockroom.billing_month_end(dates.starts_at, anchor.day, $4),
            billing_anchor=anchor.day
            FROM (SELECT coalesce($2::timestamptz,date_trunc('milliseconds',statement_timestamp())) AS starts_at) dates
            CROSS JOIN LATERAL (SELECT coalesce($3::integer,extract(day FROM dates.starts_at AT TIME ZONE $4)::integer) AS day) anchor
            WHERE id=$1`, [record.id, renewing ? billing.paid_through : null, renewing ? billing.billing_anchor : null, billing.timezone]
        );
        upgraded = (!renewing || +new Date(billing.paid_through) <= Date.now()) && PLAN_RANK[record.plan_key] > PLAN_RANK[billing.plan_key];
      }
    }
    if (upgraded && !current.monthly) await client.query("UPDATE stockroom.tenants SET plan_key=$2,updated_at=now() WHERE id=$1", [record.tenant_id, record.plan_key]);
    const { rows: [paid] } = await client.query("UPDATE stockroom.plan_payments SET status='paid',razorpay_payment_id=$2,paid_at=statement_timestamp() WHERE id=$1 RETURNING paid_at,period_start,period_end", [record.id, paymentId]);
    await client.query(
      `INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,summary)
       VALUES ($1,$2,$4,'tenant',$1,$3::jsonb)`,
      [record.tenant_id, record.initiated_by, JSON.stringify({ fromPlan: tenant.plan_key, toPlan: record.plan_key, orderId: record.razorpay_order_id, paymentId, upgraded }),
        review ? "subscription.payment_refund_review_required" : "subscription.upgrade_payment_verified"]
    );
    if (!review && notify) {
      const scheduledChange = Boolean(current.monthly && paid.period_start && new Date(paid.period_start) > new Date(paid.paid_at)
        && record.plan_key !== record.previous_plan_key);
      await notify(client, {
        kind: "paid", record, paymentId, paidAt: paid.paid_at,
        periodStart: paid.period_start, periodEnd: paid.period_end, scheduledChange,
      });
    }
    await client.query("COMMIT");
    return review ? "review" : "verified";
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
    const { rows: [current] } = await client.query("SELECT status,razorpay_payment_id,previous_plan_key,previous_plan_payment_id,monthly,superseded_at,period_end FROM stockroom.plan_payments WHERE id=$1 FOR UPDATE", [record.id]);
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
    const legacyGrant = !current.monthly && !current.superseded_at;
    let restorePlan = legacyGrant ? current.previous_plan_key : null;
    let previousPaymentId = legacyGrant ? current.previous_plan_payment_id : null;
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
    if (current.monthly && current.period_end) {
      await client.query(
        `UPDATE stockroom.plan_payments p
            SET period_start=dates.starts_at,
                period_end=stockroom.billing_month_end(dates.starts_at, extract(day FROM dates.starts_at AT TIME ZONE t.timezone)::integer, t.timezone),
                billing_anchor=extract(day FROM dates.starts_at AT TIME ZONE t.timezone)
           FROM stockroom.tenants t, (SELECT date_trunc('milliseconds',statement_timestamp()) AS starts_at) dates
          WHERE t.id=p.tenant_id AND p.tenant_id=$1 AND p.status='paid'
            AND p.paid_at > coalesce(t.billing_reset_at, '-infinity'::timestamptz)
            AND p.period_start=$2 AND p.period_start > statement_timestamp()`,
        [record.tenant_id, current.period_end]
      );
    }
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

async function recordPaymentFailure(pool, record, notify) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [tenant] } = await client.query("SELECT status FROM stockroom.tenants WHERE id=$1 FOR UPDATE", [record.tenant_id]);
    const { rows: [current] } = await client.query(
      "SELECT status,superseded_at FROM stockroom.plan_payments WHERE id=$1 FOR UPDATE", [record.id]
    );
    if (!tenant || tenant.status !== "active") {
      await client.query("COMMIT");
      return "unavailable";
    }
    if (!current || current.status !== "created" || current.superseded_at) {
      await client.query("COMMIT");
      return current?.status === "paid" ? "verified" : current?.status === "refunded" ? "refunded" : "failed";
    }
    if (notify) await notify(client, { kind: "failed", record });
    await client.query("COMMIT");
    return "failed";
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function confirmPlanPayment(pool, credentials, record, paymentId, notify) {
  if (record.status === "refunded") return record.razorpay_payment_id === paymentId ? "refunded" : "mismatch";
  if (record.status === "paid" && record.razorpay_payment_id !== paymentId) return "mismatch";
  const payment = await getPayment(credentials, record, paymentId);
  if (payment === null) return "unavailable";
  if (!payment) return "pending";
  if (typeof payment.id !== "string" || !/^pay_[a-z0-9]+$/i.test(payment.id) || paymentId && payment.id !== paymentId || !paymentMatches(payment, record)) return "mismatch";
  if (payment.status === "failed") return reconcilePlanPayment(pool, credentials, record, notify);
  return applyProviderStatus(pool, record, payment, notify);
}

export async function reconcilePlanPayment(pool, credentials, record, notify) {
  if (record.status === "refunded") return "refunded";
  const payment = await getPayment(credentials, record);
  if (payment === null) return "unavailable";
  if (!payment) return "pending";
  if (typeof payment.id !== "string" || !/^pay_[a-z0-9]+$/i.test(payment.id) || !paymentMatches(payment, record)) return "mismatch";
  if (payment.status === "failed") {
    const state = await inspectOpenCheckout(credentials, record);
    if (state === "unavailable") return "unavailable";
    if (state === "pending") return "checking";
    if (state === "replaceable") return recordPaymentFailure(pool, record, notify);
  }
  if (payment.status === "created" || payment.status === "authorized") return "checking";
  return applyProviderStatus(pool, record, payment, notify);
}

function applyProviderStatus(pool, record, payment, notify) {
  if (payment.status === "refunded" || payment.amount_refunded >= record.amount || (!record.monthly && payment.amount_refunded > 0)) {
    return applyRefund(pool, record, payment.id, payment.amount_refunded || 0);
  }
  // An existing monthly grant survives a partial refund. An unfulfilled partial capture needs review.
  if (record.monthly && payment.status === "captured" && payment.amount_refunded > 0) {
    return applyCapturedPayment(pool, record, payment.id, true, notify);
  }
  if (payment.status !== "captured" || payment.amount_refunded !== 0) return "pending";
  return applyCapturedPayment(pool, record, payment.id, false, notify);
}
