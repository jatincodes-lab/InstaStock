import { createHmac, timingSafeEqual } from "node:crypto";
import { confirmPlanPayment, razorpayCredentials, reconcilePlanPayment } from "./plan-payments.mjs";

const json = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
};

async function paymentOrderId(credentials, paymentId) {
  try {
    const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
      headers: { Authorization: credentials.authorization }, signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { unavailable: true };
    const payment = await response.json();
    return { unavailable: false, orderId: payment?.id === paymentId && typeof payment.order_id === "string" ? payment.order_id : null };
  } catch { return { unavailable: true }; }
}

export async function handleRazorpayWebhook(pool, req, res, env = process.env, notifyPlanPayment) {
  if (req.method !== "POST") return false;
  const url = new URL(req.url, "http://stockroom.local");
  if (url.pathname !== "/api/v1/razorpay/webhook") return false;
  const secret = env.RAZORPAY_WEBHOOK_SECRET;
  const credentials = razorpayCredentials(env);
  if (!secret || !credentials) { json(res, 503, { error: "payments_unavailable" }); return true; }

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) { json(res, 413, { error: "payload_too_large" }); return true; }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  const signature = req.headers["x-razorpay-signature"];
  if (typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) { json(res, 400, { error: "invalid_signature" }); return true; }
  const expected = createHmac("sha256", secret).update(raw).digest();
  const supplied = Buffer.from(signature, "hex");
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) { json(res, 400, { error: "invalid_signature" }); return true; }

  let event;
  try { event = JSON.parse(raw.toString("utf8")); } catch { json(res, 400, { error: "invalid_payload" }); return true; }
  const eventType = event?.event;
  const supported = ["payment.authorized", "payment.captured", "payment.failed", "order.paid", "refund.processed"];
  if (!supported.includes(eventType)) { json(res, 200, { received: true }); return true; }

  let paymentId = eventType === "refund.processed"
    ? event.payload?.refund?.entity?.payment_id
    : event.payload?.payment?.entity?.id;
  let orderId = eventType === "order.paid"
    ? event.payload?.order?.entity?.id
    : event.payload?.payment?.entity?.order_id;
  if (typeof paymentId === "string" && !/^pay_[a-z0-9]+$/i.test(paymentId)) { json(res, 400, { error: "invalid_payload" }); return true; }
  if (typeof orderId !== "string" && paymentId && eventType === "refund.processed") {
    const lookup = await paymentOrderId(credentials, paymentId);
    if (lookup.unavailable) { json(res, 503, { error: "payment_reconciliation_failed" }); return true; }
    orderId = lookup.orderId;
    if (!orderId) { json(res, 200, { received: true }); return true; }
  }
  if (typeof orderId !== "string" || !/^order_[a-z0-9]+$/i.test(orderId)) { json(res, 400, { error: "invalid_payload" }); return true; }
  if (eventType !== "order.paid" && !paymentId) { json(res, 400, { error: "invalid_payload" }); return true; }

  try {
    const { rows: [stored] } = await pool.query(
      `SELECT id,tenant_id,initiated_by,plan_key,previous_plan_key,previous_plan_payment_id,amount,currency,status,razorpay_order_id,razorpay_payment_id,monthly
         FROM stockroom.plan_payments WHERE razorpay_order_id=$1`, [orderId]
    );
    if (!stored) { json(res, 200, { received: true }); return true; }
    const result = paymentId
      ? await confirmPlanPayment(pool, credentials, stored, paymentId, notifyPlanPayment)
      : await reconcilePlanPayment(pool, credentials, stored, notifyPlanPayment);
    if (result === "unavailable" || (result === "pending" || result === "checking") && eventType !== "payment.authorized") throw new Error("payment_status_unconfirmed");
    json(res, 200, { received: true });
  } catch {
    json(res, 503, { error: "payment_reconciliation_failed" });
  }
  return true;
}
