import { createHmac, timingSafeEqual } from "node:crypto";
import { confirmPlanPayment, razorpayCredentials } from "./plan-payments.mjs";

export async function handleRazorpayWebhook(pool, req, res, env = process.env) {
  if (req.method !== "POST") return false;
  const url = new URL(req.url, "http://stockroom.local");
  if (url.pathname !== "/api/v1/razorpay/webhook") return false;
  const secret = env.RAZORPAY_WEBHOOK_SECRET;
  const credentials = razorpayCredentials(env);
  if (!secret || !credentials) {
    res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "payments_unavailable" }));
    return true;
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) {
      res.writeHead(413, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify({ error: "payload_too_large" })); return true;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  const signature = req.headers["x-razorpay-signature"];
  if (typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify({ error: "invalid_signature" })); return true;
  }
  const expected = createHmac("sha256", secret).update(raw).digest();
  const supplied = Buffer.from(signature, "hex");
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify({ error: "invalid_signature" })); return true;
  }

  let event;
  try { event = JSON.parse(raw.toString("utf8")); } catch {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify({ error: "invalid_payload" })); return true;
  }
  if (event?.event !== "payment.captured") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify({ received: true })); return true;
  }
  const paymentId = event.payload?.payment?.entity?.id;
  const orderId = event.payload?.payment?.entity?.order_id;
  if (typeof paymentId !== "string" || !/^pay_[a-z0-9]+$/i.test(paymentId) ||
      typeof orderId !== "string" || !/^order_[a-z0-9]+$/i.test(orderId)) {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify({ error: "invalid_payload" })); return true;
  }

  try {
    const { rows: [stored] } = await pool.query("SELECT id,tenant_id,initiated_by,plan_key,amount,currency,status,razorpay_order_id,razorpay_payment_id FROM stockroom.plan_payments WHERE razorpay_order_id=$1", [orderId]);
    const result = stored && await confirmPlanPayment(pool, credentials, stored, paymentId);
    if (result === "unavailable" || result === "pending") throw new Error("payment_status_unconfirmed");
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify({ received: true }));
  } catch {
    res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify({ error: "payment_reconciliation_failed" }));
  }
  return true;
}
