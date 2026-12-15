import assert from "node:assert/strict";
import { test } from "node:test";
import { plansForEmail } from "../src/auth.mjs";
import { confirmPlanPayment, razorpayCredentials, reconcilePlanPayment } from "../src/plan-payments.mjs";

test("live test price override is limited to the configured account and Business plan", () => {
  const email = "the.bondandbeyond.co@gmail.com";
  const plans = plansForEmail(email, { RAZORPAY_LIVE_TEST_EMAIL: email });
  assert.equal(plans.find((plan) => plan.key === "business").monthlyPrice, 1);
  assert.equal(plans.find((plan) => plan.key === "starter").monthlyPrice, 499);
  assert.equal(plansForEmail("another@example.com", { RAZORPAY_LIVE_TEST_EMAIL: email }).find((plan) => plan.key === "business").monthlyPrice, 1499);
  assert.equal(plansForEmail(email, {}).find((plan) => plan.key === "business").monthlyPrice, 1499);
});

test("only a matching captured payment can activate a plan, once", async (t) => {
  const credentials = razorpayCredentials({ RAZORPAY_KEY_ID: "rzp_test_example", RAZORPAY_KEY_SECRET: "example" });
  const record = {
    id: "record", tenant_id: "workspace", initiated_by: "owner", plan_key: "starter",
    amount: 49900, currency: "INR", status: "created", razorpay_order_id: "order_example",
  };
  const payment = { id: "pay_example", order_id: record.razorpay_order_id, amount: record.amount, currency: "INR", status: "authorized", amount_refunded: 0 };
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => payment }));
  let plan = "free";
  let status = "created";
  let storedPaymentId = null;
  let upgrades = 0;
  const pool = { connect: async () => ({
    async query(sql, values) {
      if (sql.startsWith("SELECT plan_key")) return { rows: [{ plan_key: plan, status: "active" }] };
      if (sql.startsWith("SELECT status")) return { rows: [{ status, razorpay_payment_id: storedPaymentId, previous_plan_key: "free" }] };
      if (sql.startsWith("UPDATE stockroom.tenants")) { plan = values[1]; upgrades++; }
      if (sql.startsWith("UPDATE stockroom.plan_payments SET status='paid'")) { status = "paid"; storedPaymentId = values[1]; }
      if (sql.startsWith("UPDATE stockroom.plan_payments SET status='refunded'")) { status = "refunded"; storedPaymentId = values[1]; }
    },
    release() {},
  }) };
  const confirm = () => confirmPlanPayment(pool, credentials, record, payment.id);
  assert.equal(await confirm(), "pending");
  payment.status = "captured";
  payment.amount_refunded = 1;
  assert.equal(await confirm(), "refunded");
  assert.equal(upgrades, 0);
  status = "created";
  storedPaymentId = null;
  payment.amount_refunded = 0;
  assert.equal(await confirm(), "verified");
  assert.equal(await confirm(), "verified");
  assert.equal(plan, "starter");
  assert.equal(upgrades, 1);
});

test("test credentials can be used when explicitly configured for production testing", () => {
  assert.equal(Boolean(razorpayCredentials({
    VERCEL_ENV: "production",
    RAZORPAY_KEY_ID: "rzp_test_example",
    RAZORPAY_KEY_SECRET: "example",
  })), true);
});

test("reconciliation recovers a captured payment by querying the saved Razorpay order", async (t) => {
  const credentials = razorpayCredentials({ RAZORPAY_KEY_ID: "rzp_test_example", RAZORPAY_KEY_SECRET: "example" });
  const record = {
    id: "record", tenant_id: "workspace", initiated_by: "owner", plan_key: "starter",
    amount: 49900, currency: "INR", status: "created", razorpay_order_id: "order_example",
  };
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.match(String(url), /\/orders\/order_example\/payments\?count=100$/);
    return { ok: true, json: async () => ({ items: [
      { id: "pay_failed", order_id: record.razorpay_order_id, amount: record.amount, currency: "INR", status: "failed", amount_refunded: 0 },
      { id: "pay_captured", order_id: record.razorpay_order_id, amount: record.amount, currency: "INR", status: "captured", amount_refunded: 0 },
    ] }) };
  });
  let plan = "free";
  let status = "created";
  let storedPaymentId = null;
  const pool = { connect: async () => ({
    async query(sql, values) {
      if (sql.startsWith("SELECT plan_key")) return { rows: [{ plan_key: plan, status: "active" }] };
      if (sql.startsWith("SELECT status")) return { rows: [{ status, razorpay_payment_id: storedPaymentId }] };
      if (sql.startsWith("UPDATE stockroom.tenants")) plan = values[1];
      if (sql.startsWith("UPDATE stockroom.plan_payments SET status='paid'")) { status = "paid"; storedPaymentId = values[1]; }
    },
    release() {},
  }) };

  assert.equal(await reconcilePlanPayment(pool, credentials, record), "verified");
  assert.equal(plan, "starter");
  assert.equal(storedPaymentId, "pay_captured");
});
