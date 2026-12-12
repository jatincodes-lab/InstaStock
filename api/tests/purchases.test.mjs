import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { createHandler } from "../src/app.mjs";
import { hashToken } from "../src/security.mjs";

const tenantId = "11111111-1111-4111-8111-111111111111";
const supplierId = "22222222-2222-4222-8222-222222222222";
const warehouseId = "33333333-3333-4333-8333-333333333333";
const productId = "44444444-4444-4444-8444-444444444444";
const orderId = "55555555-5555-4555-8555-555555555555";
const lineId = "66666666-6666-4666-8666-666666666666";
const receiptId = "77777777-7777-4777-8777-777777777777";
const sessionToken = "s".repeat(43); const csrfToken = "c".repeat(43);
const orderKey = "88888888-8888-4888-8888-888888888888";
const receiptKey = "99999999-9999-4999-8999-999999999999";
const initialLine = { id: lineId, product_id: productId, sku: "SKU-1", product_name: "Rice", unit: "Kg", track_batches: false, allows_fraction: true, status: "active", ordered_quantity: "10.000", received_quantity: "0.000", unit_cost_estimate: "5.0000" };
const validOrder = { idempotencyKey: orderKey, supplierId, warehouseId, orderedOn: "2026-11-30", expectedOn: "2026-12-05", lines: [{ productId, quantity: "10", unitCostEstimate: "5" }] };
const validReceipt = { idempotencyKey: receiptKey, businessDate: "2026-11-30", supplierReference: "INV-1", lines: [{ purchaseOrderLineId: lineId, quantity: "6", unitCost: "4.5" }] };

function clone(value) { return structuredClone(value); }
function orderRow(order = {}) {
  return { id: order.id || orderId, order_number: order.order_number || "PO-000001", status: order.status || "draft", supplier_id: order.supplier_id || supplierId, warehouse_id: order.warehouse_id || warehouseId, ordered_on: order.ordered_on || "2026-11-30", expected_on: order.expected_on ?? "2026-12-05", created_at: order.created_at || "2026-11-30T10:00:00.000Z", idempotency_key: order.idempotency_key ?? null };
}

function purchasePool({
  permissions = ["purchases.read", "purchases.create", "purchases.confirm", "receipts.post", "purchases.cost.manage"],
  role = "tenant_owner", scopeAllowed = true, supplierActive = true, products = [initialLine], order = null, lines = null,
  receipts = [], balances = [], valuations = [], failAudit = false, failStock = false,
} = {}) {
  const state = { order: order ? orderRow(order) : null, lines: clone(lines || (order ? [{ ...initialLine, track_batches: products[0]?.track_batches || false, allows_fraction: products[0]?.allows_fraction ?? true }] : [])), receipts: clone(receipts), balances: clone(balances), valuations: clone(valuations), audits: [], committed: false, rolledBack: false, statements: [], sequence: 1, lineSequence: 0 };
  const pool = {
    state,
    async query(sql) {
      state.statements.push({ sql });
      if (sql.includes("FROM stockroom.sessions s JOIN stockroom.users")) return { rows: [{ session_id: "session-1", user_id: "user-1", csrf_token_hash: hashToken(csrfToken), expires_at: new Date(Date.now() + 60000), idle_expires_at: new Date(Date.now() + 60000), last_seen_at: new Date(), email: "owner@example.com", email_normalized: "owner@example.com", user_status: "active" }], rowCount: 1 };
      assert.fail(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      const pending = { order: clone(state.order), lines: clone(state.lines), receipts: clone(state.receipts), balances: clone(state.balances), valuations: clone(state.valuations), audits: [], sequence: state.sequence, lineSequence: state.lineSequence };
      return {
        async query(sql, params = []) {
          state.statements.push({ sql, params });
          if (sql === "BEGIN") return { rows: [], rowCount: 0 };
          if (sql === "COMMIT") { Object.assign(state, pending, { audits: [...state.audits, ...pending.audits], committed: true }); return { rows: [], rowCount: 0 }; }
          if (sql === "ROLLBACK") { state.rolledBack = true; return { rows: [], rowCount: 0 }; }
          if (sql.includes("SELECT pg_advisory_xact_lock")) return { rows: [], rowCount: 1 };
          if (sql.includes("SELECT m.id AS membership_id, m.role_id, r.key AS role")) return { rows: [{ membership_id: "membership-1", role }], rowCount: 1 };
          if (sql.includes("SELECT p.key FROM stockroom.role_permissions")) return { rows: permissions.map((key) => ({ key })), rowCount: permissions.length };
          if (sql.includes("FROM stockroom.warehouses w JOIN stockroom.branches")) return { rows: [{ id: warehouseId, branch_id: "branch-1", status: "active", branch_status: "active" }], rowCount: 1 };
          if (sql.includes("SELECT EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes")) return { rows: [{ allowed: scopeAllowed }], rowCount: 1 };
          if (sql.includes("SELECT count(*)::int AS total FROM stockroom.purchase_orders po")) return { rows: [{ total: pending.order ? 1 : 0 }], rowCount: 1 };
          if (sql.includes("FROM stockroom.purchase_orders po") && sql.includes("GROUP BY po.id,c.id,w.id")) {
            return { rows: pending.order ? [{ id: pending.order.id, order_number: pending.order.order_number, status: pending.order.status, ordered_on: pending.order.ordered_on, expected_on: pending.order.expected_on, supplier_id: supplierId, supplier_name: "Supplier One", warehouse_id: warehouseId, warehouse_name: "Main warehouse", line_count: pending.lines.length }] : [], rowCount: pending.order ? 1 : 0 };
          }
          if (sql.includes("FROM stockroom.membership_branch_scopes bs")) return { rows: [{ allowed: scopeAllowed }], rowCount: 1 };
          if (sql.includes("FROM stockroom.contacts c JOIN stockroom.contact_roles")) return { rows: supplierActive ? [{ id: supplierId }] : [], rowCount: supplierActive ? 1 : 0 };
          if (sql.includes("FROM stockroom.purchase_orders WHERE tenant_id=$1 AND idempotency_key=$2")) return { rows: pending.order?.idempotency_key === params[1] ? [pending.order] : [], rowCount: pending.order?.idempotency_key === params[1] ? 1 : 0 };
          if (sql.includes("FROM stockroom.purchase_order_lines WHERE tenant_id=$1 AND purchase_order_id=$2")) return { rows: pending.order?.id === params[1] ? pending.lines.map(({ product_id, ordered_quantity, unit_cost_estimate }) => ({ product_id, ordered_quantity, unit_cost_estimate })) : [], rowCount: pending.lines.length };
          if (sql.includes("INSERT INTO stockroom.document_number_sequences")) {
            const prefix = sql.includes("'purchase_order'") ? "PO-" : "PR-"; const allocated = pending.sequence++;
            return { rows: [{ prefix, allocated: String(allocated) }], rowCount: 1 };
          }
          if (sql.includes("INSERT INTO stockroom.purchase_orders")) {
            pending.order = orderRow({ id: orderId, order_number: params[1], supplier_id: params[2], warehouse_id: params[3], status: "draft", ordered_on: params[4], expected_on: params[5], idempotency_key: params[7] });
            pending.lines = []; return { rows: [{ id: orderId }], rowCount: 1 };
          }
          if (sql.includes("INSERT INTO stockroom.purchase_order_lines")) {
            pending.lines.push({ ...initialLine, id: lineId, product_id: params[3], ordered_quantity: params[4], unit_cost_estimate: params[5] });
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes("SELECT po.id,po.order_number,po.status,po.ordered_on::text,po.expected_on::text,po.created_at") && !sql.includes("line_count")) {
            if (!pending.order || pending.order.id !== params[1]) return { rows: [], rowCount: 0 };
            return { rows: [{ ...pending.order, supplier_name: "Supplier One", warehouse_name: "Main warehouse" }], rowCount: 1 };
          }
          if (sql.includes("SELECT pol.id,pol.product_id,p.sku,p.name AS product_name")) {
            if (!pending.order || pending.order.id !== params[1]) return { rows: [], rowCount: 0 };
            return { rows: pending.lines.map((line) => {
              const received = pending.receipts.flatMap((receipt) => receipt.lines).filter((receiptLine) => receiptLine.purchaseOrderLineId === line.id).reduce((sum, receiptLine) => sum + Number(receiptLine.quantity), 0);
              const ordered = Number(line.ordered_quantity);
              return { ...line, unit: "Kg", sku: "SKU-1", name: undefined, product_name: "Rice", received_quantity: received.toFixed(3), remaining_quantity: Math.max(0, ordered - received).toFixed(3) };
            }), rowCount: pending.lines.length };
          }
          if (sql.includes("SELECT id,status,supplier_id,warehouse_id FROM stockroom.purchase_orders")) return { rows: pending.order?.id === params[1] ? [pending.order] : [], rowCount: pending.order?.id === params[1] ? 1 : 0 };
          if (sql.includes("SELECT id,status,warehouse_id FROM stockroom.purchase_orders")) return { rows: pending.order?.id === params[1] ? [pending.order] : [], rowCount: pending.order?.id === params[1] ? 1 : 0 };
          if (sql.includes("SELECT p.id,u.allows_fraction FROM stockroom.products p")) {
            const ids = params[1]; return { rows: products.filter((product) => ids.includes(product.product_id || product.id)).map((product) => ({ id: product.product_id || product.id, allows_fraction: product.allows_fraction })), rowCount: ids.length };
          }
          if (sql.includes("SELECT pol.product_id,pol.ordered_quantity::text,u.allows_fraction,p.status")) return { rows: pending.lines.map((line) => ({ product_id: line.product_id, ordered_quantity: line.ordered_quantity, allows_fraction: true, status: "active" })), rowCount: pending.lines.length };
          if (sql.includes("SELECT pol.id,pol.product_id,pol.ordered_quantity::text,pol.unit_cost_estimate::text,p.track_batches")) {
            return { rows: pending.lines.map((line) => {
              const received = pending.receipts.flatMap((receipt) => receipt.lines).filter((receiptLine) => receiptLine.purchaseOrderLineId === line.id).reduce((sum, receiptLine) => sum + Number(receiptLine.quantity), 0);
              return { ...line, track_batches: line.track_batches || false, allows_fraction: line.allows_fraction ?? true, product_status: "active", received_quantity: received.toFixed(3) };
            }), rowCount: pending.lines.length };
          }
          if (sql.includes("SELECT d.id,d.document_number,d.status,d.document_type,d.business_date::text,r.purchase_order_id")) {
            const prior = pending.receipts.find((receipt) => receipt.idempotencyKey === params[1]);
            return { rows: prior ? [{ id: prior.id, document_number: prior.documentNumber, status: "posted", document_type: "purchase_receipt", business_date: prior.businessDate, purchase_order_id: prior.purchaseOrderId, supplier_reference: prior.supplierReference, warehouse_id: warehouseId, contact_id: supplierId }] : [], rowCount: prior ? 1 : 0 };
          }
          if (sql.includes("SELECT prl.purchase_order_line_id,l.quantity::text,l.acquisition_unit_cost::text")) {
            const prior = pending.receipts.find((receipt) => receipt.id === params[1]);
            return { rows: prior ? prior.lines.map((line) => ({ purchase_order_line_id: line.purchaseOrderLineId, quantity: line.quantity, acquisition_unit_cost: line.unitCost, mrp: line.mrp, batch_number: line.batchNumber, manufactured_on: line.manufacturedAt, expires_on: line.expiresAt })) : [], rowCount: prior?.lines.length || 0 };
          }
          if (sql.includes("SELECT product_id,quantity_on_hand::text,inventory_value::text,average_unit_cost::text FROM stockroom.stock_valuations")) {
            return { rows: pending.valuations.filter((row) => params[2].includes(row.product_id)), rowCount: pending.valuations.length };
          }
          if (sql.includes("SELECT product_id,COALESCE(sum(quantity_on_hand),0)::text AS quantity FROM stockroom.stock_balances")) {
            return { rows: pending.balances.filter((row) => params[2].includes(row.product_id)).map((row) => ({ product_id: row.product_id, quantity: row.quantity })), rowCount: pending.balances.length };
          }
          if (sql.includes("INSERT INTO stockroom.product_batches")) return { rows: [{ id: "batch-1", status: "active", manufactured_on: params[3], expires_on: params[4], mrp: params[5] }], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.stock_documents")) {
            if (failStock) throw new Error("stock write failed");
            const doc = { id: receiptId, documentNumber: params[1], idempotencyKey: params[5], businessDate: params[2], purchaseOrderId: params[0], supplierReference: null, lines: [] };
            pending.receipts.push(doc); return { rows: [{ id: receiptId }], rowCount: 1 };
          }
          if (sql.includes("INSERT INTO stockroom.purchase_receipts")) {
            const doc = pending.receipts.find((receipt) => receipt.id === params[0]);
            doc.purchaseOrderId = params[2]; doc.supplierReference = params[4]; return { rows: [], rowCount: 1 };
          }
          if (sql.includes("INSERT INTO stockroom.stock_document_lines")) {
            const id = `stock-line-${++pending.lineSequence}`;
            const doc = pending.receipts.find((receipt) => receipt.id === params[1]);
            doc.lines.push({ id, purchaseOrderLineId: params[8], quantity: params[5], unitCost: params[6], mrp: params[7], batchNumber: null, manufacturedAt: null, expiresAt: null });
            return { rows: [{ id }], rowCount: 1 };
          }
          if (sql.includes("INSERT INTO stockroom.purchase_receipt_lines")) return { rows: [], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.stock_movements")) return { rows: [], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.stock_balances")) {
            if (failStock) throw new Error("stock write failed");
            const existing = pending.balances.find((row) => row.product_id === params[2]);
            const quantity = params.length === 4 ? params[3] : params[4];
            if (existing) existing.quantity = (Number(existing.quantity) + Number(quantity)).toFixed(3);
            else pending.balances.push({ product_id: params[2], quantity: Number(quantity).toFixed(3) });
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes("INSERT INTO stockroom.stock_valuations")) {
            const [t, warehouse, id, quantity, value] = params;
            let existing = pending.valuations.find((row) => row.product_id === id);
            if (existing) {
              const totalQty = Number(existing.quantity_on_hand) + Number(quantity); const totalValue = Number(existing.inventory_value) + Number(value);
              Object.assign(existing, { quantity_on_hand: totalQty.toFixed(3), inventory_value: totalValue.toFixed(4), average_unit_cost: (totalValue / totalQty).toFixed(4) });
            } else pending.valuations.push({ product_id: id, quantity_on_hand: quantity, inventory_value: value, average_unit_cost: (Number(value) / Number(quantity)).toFixed(4) });
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes("SELECT pol.id,pol.ordered_quantity::text,COALESCE(sum(sdl.quantity) FILTER")) {
            return { rows: pending.lines.map((line) => ({ id: line.id, ordered_quantity: line.ordered_quantity, received_quantity: pending.receipts.flatMap((receipt) => receipt.lines).filter((receiptLine) => receiptLine.purchaseOrderLineId === line.id).reduce((sum, receiptLine) => sum + Number(receiptLine.quantity), 0).toFixed(3) })), rowCount: pending.lines.length };
          }
          if (sql.startsWith("UPDATE stockroom.purchase_orders SET status=")) { pending.order.status = params[2]; return { rows: [], rowCount: 1 }; }
          if (sql.startsWith("UPDATE stockroom.purchase_orders SET supplier_id=")) { Object.assign(pending.order, { supplier_id: params[2], warehouse_id: params[3], ordered_on: params[4], expected_on: params[5] }); return { rows: [], rowCount: 1 }; }
          if (sql.startsWith("DELETE FROM stockroom.purchase_order_lines")) { pending.lines = []; return { rows: [], rowCount: 1 }; }
          if (sql.includes("INSERT INTO stockroom.audit_events")) {
            if (failAudit) throw new Error("audit write failed"); pending.audits.push({ action: params[2] }); return { rows: [], rowCount: 1 };
          }
          assert.fail(`Unexpected client query: ${sql}`);
        },
        release() {},
      };
    },
  };
  return pool;
}

async function call(pool, method, path, body, { csrf = true } = {}) {
  const handler = await createHandler(pool, { auth: { env: { AUTH_RATE_LIMIT_SECRET: "test-only-secret-that-is-at-least-32-bytes" }, dummyHash: "test-hash" } });
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method; req.url = path;
  req.headers = { cookie: `stockroom_session=${sessionToken}; stockroom_csrf=${csrfToken}`, origin: "http://localhost:5173", "content-type": "application/json", ...(csrf ? { "x-csrf-token": csrfToken } : {}) };
  req.socket = { remoteAddress: "127.0.0.1" };
  const res = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers); }, end(text) { this.body = text; } };
  await handler(req, res); return res;
}
const collection = `/api/v1/tenants/${tenantId}/purchases`;
const orderPath = `${collection}/${orderId}`;
const receiptPath = `${orderPath}/receipts`;
const bodyOf = (response) => JSON.parse(response.body);

test("purchase list is filtered, paginated, and uses assigned warehouse scopes", async () => {
  const pool = purchasePool({ role: "branch_manager", permissions: ["purchases.read"], order: { status: "confirmed" } });
  const response = await call(pool, "GET", `${collection}?status=confirmed&limit=20&offset=5`);
  assert.equal(response.status, 200);
  const body = bodyOf(response);
  assert.equal(body.orders[0].orderNumber, "PO-000001"); assert.equal(body.limit, 20); assert.equal(body.offset, 5);
  const query = pool.state.statements.find(({ sql }) => sql.includes("line_count"));
  assert.match(query.sql, /membership_branch_scopes/); assert.match(query.sql, /membership_warehouse_scopes/);
  const open = await call(pool, "GET", `${collection}?status=open`);
  assert.equal(open.status, 200);
  const openQueries = pool.state.statements.filter(({ sql, params }) => sql.includes("FROM stockroom.purchase_orders po") && params?.[1] === "open");
  assert.equal(openQueries.length, 2);
  for (const { sql } of openQueries) assert.match(sql, /status IN \('confirmed','partially_received'\)/);
  for (const q of ["?status=other", "?limit=101", "?offset=-1", "?extra=1", "?status=all&status=draft"]) assert.equal((await call(pool, "GET", `${collection}${q}`)).status, 400);
  assert.equal((await call(purchasePool({ permissions: [] }), "GET", collection)).status, 404);
});

test("purchase order create validates scoped supplier, location, products, cost permission and CSRF", async (t) => {
  const pool = purchasePool();
  const response = await call(pool, "POST", collection, validOrder);
  assert.equal(response.status, 201); assert.equal(bodyOf(response).order.status, "draft");
  assert.equal(bodyOf(response).order.orderNumber, "PO-000001"); assert.equal(pool.state.committed, true);
  assert.equal(pool.state.lines.length, 1); assert.equal(pool.state.audits[0].action, "purchase.created");
  const replay = await call(pool, "POST", collection, validOrder);
  assert.equal(replay.status, 200); assert.equal(pool.state.sequence, 2);
  await t.test("same key with different payload conflicts", async () => {
    const mismatch = await call(pool, "POST", collection, { ...validOrder, lines: [{ productId, quantity: "9" }] });
    assert.equal(mismatch.status, 409);
  });
  await t.test("CSRF and permission are mandatory", async () => {
    assert.equal((await call(purchasePool(), "POST", collection, validOrder, { csrf: false })).status, 403);
    assert.equal((await call(purchasePool({ permissions: ["purchases.read"] }), "POST", collection, validOrder)).status, 404);
  });
  await t.test("invalid dates, duplicate products, and bad costs are rejected", async () => {
    for (const value of [
      { ...validOrder, expectedOn: "2026-01-01" },
      { ...validOrder, lines: [validOrder.lines[0], validOrder.lines[0]] },
      { ...validOrder, lines: [{ productId, quantity: "0" }] },
      { ...validOrder, lines: [{ productId, quantity: "1", unitCostEstimate: "-1" }] },
    ]) assert.equal((await call(purchasePool(), "POST", collection, value)).status, 400);
  });
  await t.test("whole-unit products reject fractional ordered quantity", async () => {
    const whole = { ...initialLine, allows_fraction: false };
    assert.equal((await call(purchasePool({ products: [whole] }), "POST", collection, { ...validOrder, lines: [{ productId, quantity: "1.5" }] })).status, 400);
  });
  await t.test("supplier role and cost permission are enforced", async () => {
    assert.equal((await call(purchasePool({ supplierActive: false }), "POST", collection, validOrder)).status, 404);
    assert.equal((await call(purchasePool({ permissions: ["purchases.create"] }), "POST", collection, validOrder)).status, 404);
  });
});

test("drafts can be edited atomically but confirmed orders cannot be edited", async () => {
  const pool = purchasePool({ order: { status: "draft" } });
  const update = { supplierId, warehouseId, orderedOn: "2026-11-30", expectedOn: null, lines: [{ productId, quantity: "8" }] };
  const response = await call(pool, "PATCH", orderPath, update);
  assert.equal(response.status, 200); assert.equal(pool.state.order.status, "draft");
  assert.equal((await call(purchasePool({ order: { status: "confirmed" } }), "PATCH", orderPath, update)).status, 409);
  const failed = purchasePool({ order: { status: "draft" }, failAudit: true });
  assert.equal((await call(failed, "PATCH", orderPath, update)).status, 503);
  assert.equal(failed.state.rolledBack, true); assert.equal(failed.state.order.ordered_on, "2026-11-30");
});

test("order transitions enforce supplier, product, warehouse, and status rules", async () => {
  const path = `${orderPath}/status`;
  const pool = purchasePool({ order: { status: "draft" } });
  assert.equal((await call(pool, "PATCH", path, { status: "confirmed" })).status, 200);
  assert.equal(pool.state.order.status, "confirmed");
  assert.equal((await call(purchasePool({ order: { status: "draft" }, supplierActive: false }), "PATCH", path, { status: "confirmed" })).status, 409);
  assert.equal((await call(purchasePool({ order: { status: "draft" } }), "PATCH", path, { status: "closed" })).status, 409);
  const partial = purchasePool({ order: { status: "partially_received" } });
  assert.equal((await call(partial, "PATCH", path, { status: "closed" })).status, 200);
  assert.equal(partial.state.order.status, "closed");
});

test("partial and full receipts update stock, valuation, order status, and audit atomically", async () => {
  const pool = purchasePool({ order: { status: "confirmed" } });
  const partial = await call(pool, "POST", receiptPath, validReceipt);
  assert.equal(partial.status, 201); assert.equal(pool.state.order.status, "partially_received");
  assert.equal(pool.state.receipts.length, 1); assert.equal(pool.state.balances[0].quantity, "6.000");
  assert.equal(pool.state.valuations[0].inventory_value, "27.0000");
  const replay = await call(pool, "POST", receiptPath, validReceipt);
  assert.equal(replay.status, 200); assert.equal(bodyOf(replay).receipt.replay, true); assert.equal(pool.state.receipts.length, 1);
  const final = await call(pool, "POST", receiptPath, { ...validReceipt, idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", supplierReference: "INV-2", lines: [{ purchaseOrderLineId: lineId, quantity: "4", unitCost: "6" }] });
  assert.equal(final.status, 201); assert.equal(pool.state.order.status, "closed");
  assert.equal(pool.state.balances[0].quantity, "10.000"); assert.equal(pool.state.valuations[0].average_unit_cost, "5.1000");
  assert.equal(pool.state.audits.filter((event) => event.action === "purchase.receipt_posted").length, 2);
});

test("receipt validation rejects over-receipt, invalid batches, precision, missing permission, and reused keys", async () => {
  const pool = purchasePool({ order: { status: "confirmed" } });
  const over = await call(pool, "POST", receiptPath, { ...validReceipt, lines: [{ purchaseOrderLineId: lineId, quantity: "11" }] });
  assert.equal(over.status, 409); assert.equal(pool.state.receipts.length, 0);
  assert.equal((await call(pool, "POST", receiptPath, { ...validReceipt, lines: [{ purchaseOrderLineId: lineId, quantity: "1.0001" }] })).status, 400);
  const tracked = { ...initialLine, track_batches: true };
  assert.equal((await call(purchasePool({ order: { status: "confirmed" }, products: [tracked] }), "POST", receiptPath, validReceipt)).status, 400);
  assert.equal((await call(purchasePool({ order: { status: "confirmed" }, permissions: ["receipts.post"] }), "POST", receiptPath, validReceipt)).status, 404);
  const first = await call(pool, "POST", receiptPath, validReceipt); assert.equal(first.status, 201);
  assert.equal((await call(pool, "POST", receiptPath, { ...validReceipt, lines: [{ purchaseOrderLineId: lineId, quantity: "5", unitCost: "4.5" }] })).status, 409);
});

test("receipt posting rolls back stock, order state, and receipt if a write or audit fails", async () => {
  const failedAudit = purchasePool({ order: { status: "confirmed" }, failAudit: true });
  assert.equal((await call(failedAudit, "POST", receiptPath, validReceipt)).status, 503);
  assert.equal(failedAudit.state.rolledBack, true); assert.equal(failedAudit.state.order.status, "confirmed"); assert.equal(failedAudit.state.receipts.length, 0);
  const failedStock = purchasePool({ order: { status: "confirmed" }, failStock: true });
  assert.equal((await call(failedStock, "POST", receiptPath, validReceipt)).status, 503);
  assert.equal(failedStock.state.rolledBack, true); assert.equal(failedStock.state.receipts.length, 0);
});
