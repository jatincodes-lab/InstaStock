import assert from "node:assert/strict";
import { test } from "node:test";
import { plansForEmail } from "../src/auth.mjs";
import { confirmPlanPayment, inspectOpenCheckout, razorpayCredentials, reconcilePlanPayment } from "../src/plan-payments.mjs";

test("only empty or failed provider checkouts can be replaced", async (t) => {
  const record = { razorpay_order_id: "order_example", amount: 149900, currency: "INR" };
  let items = [];
  let ok = true;
  t.mock.method(globalThis, "fetch", async () => ({ ok, json: async () => ({ items }) }));
  const inspect = () => inspectOpenCheckout({}, record);
  assert.equal(await inspect(), "replaceable");
  const payment = { order_id: record.razorpay_order_id, amount: 149900, currency: "INR", amount_refunded: 0 };
  items = [{ ...payment, status: "failed" }];
  assert.equal(await inspect(), "replaceable");
  items = [{ ...payment, status: "authorized" }];
  assert.equal(await inspect(), "pending");
  items = [{ ...payment, status: "captured" }];
  assert.equal(await inspect(), "reconcile");
  items = [{ ...payment, amount: 100, status: "failed" }];
  assert.equal(await inspect(), "unavailable");
  ok = false;
  assert.equal(await inspect(), "unavailable");
});

test("monthly renewals extend the paid period once and late captures only request review", async (t) => {
  const record = { id: "record", tenant_id: "workspace", plan_key: "business", razorpay_order_id: "order_example", amount: 100, currency: "INR", status: "created" };
  const payment = { id: "pay_example", order_id: record.razorpay_order_id, amount: 100, currency: "INR", status: "captured", amount_refunded: 0 };
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => payment }));
  const paidThrough = new Date("2027-02-28T09:00:00Z");
  let current = { status: "created", monthly: true };
  const starts = [];
  const actions = [];
  const pool = { connect: async () => ({
    async query(sql, values) {
      if (sql.startsWith("SELECT plan_key")) return { rows: [{ plan_key: "free", status: "active" }] };
      if (sql.startsWith("SELECT status")) return { rows: [current] };
      if (sql.includes("billing_details")) return { rows: [{ plan_key: "business", paid_through: paidThrough, renewal_end: new Date("2027-03-31T09:00:00Z"), renewal_queued: false, billing_anchor: 31, timezone: "Asia/Kolkata" }] };
      if (sql.startsWith("UPDATE stockroom.plan_payments SET period_start")) {
        starts.push(values[1]);
        current.period_start = values[1];
        current.period_end = new Date("2027-03-31T09:00:00Z");
      }
      if (sql.startsWith("UPDATE stockroom.plan_payments SET status='paid'")) {
        current.status = "paid";
        current.razorpay_payment_id = values[1];
        return { rows: [{ paid_at: new Date("2027-02-20T09:00:00Z"), period_start: current.period_start, period_end: current.period_end }] };
      }
      if (sql.includes("INSERT INTO stockroom.audit_events")) actions.push(values[3]);
      assert.ok(!sql.startsWith("UPDATE stockroom.tenants"));
    },
    release() {},
  }) };
  const confirm = () => confirmPlanPayment(pool, {}, record, payment.id);
  assert.equal(await confirm(), "verified");
  assert.equal(await confirm(), "verified");
  assert.deepEqual(starts, [paidThrough]);
  current = { status: "created", monthly: true, superseded_at: paidThrough };
  assert.equal(await confirm(), "review");
  assert.equal(await confirm(), "review");
  assert.deepEqual(starts, [paidThrough]);
  assert.deepEqual(actions, ["subscription.upgrade_payment_verified", "subscription.payment_refund_review_required"]);
});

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
      if (sql.startsWith("UPDATE stockroom.plan_payments SET status='paid'")) {
        status = "paid"; storedPaymentId = values[1];
        return { rows: [{ paid_at: new Date(), period_start: null, period_end: null }] };
      }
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
      if (sql.startsWith("UPDATE stockroom.plan_payments SET status='paid'")) {
        status = "paid"; storedPaymentId = values[1];
        return { rows: [{ paid_at: new Date(), period_start: null, period_end: null }] };
      }
    },
    release() {},
  }) };

  assert.equal(await reconcilePlanPayment(pool, credentials, record), "verified");
  assert.equal(plan, "starter");
  assert.equal(storedPaymentId, "pay_captured");
});
