import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { createHandler } from "../src/app.mjs";
import { hashToken } from "../src/security.mjs";

const tenantId = "11111111-1111-4111-8111-111111111111"; const customerId = "22222222-2222-4222-8222-222222222222";
const warehouseId = "33333333-3333-4333-8333-333333333333"; const productId = "44444444-4444-4444-8444-444444444444";
const orderId = "55555555-5555-4555-8555-555555555555"; const lineId = "66666666-6666-4666-8666-666666666666";
const documentId = "77777777-7777-4777-8777-777777777777"; const batchId = "88888888-8888-4888-8888-888888888888";
const orderKey = "99999999-9999-4999-8999-999999999999"; const dispatchKey = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const csrfToken = "c".repeat(43); const sessionToken = "s".repeat(43);
const initialLine = { id: lineId, product_id: productId, ordered_quantity: "10.000", unit_price: "45.0000", track_batches: false, allows_fraction: true, status: "active" };
const validOrder = { idempotencyKey: orderKey, customerId, warehouseId, orderedOn: "2026-11-30", lines: [{ productId, quantity: "10", unitPrice: "45" }] };
const validDispatch = { idempotencyKey: dispatchKey, businessDate: "2026-11-30", lines: [{ salesOrderLineId: lineId, quantity: "4" }] };
const collection = `/api/v1/tenants/${tenantId}/sales`; const orderPath = `${collection}/${orderId}`;
const dispatchPath = `${orderPath}/dispatches`; const statusPath = `${orderPath}/status`;
const clone = (value) => structuredClone(value);
function orderRow(order = {}) { return { id: order.id || orderId, order_number: order.order_number || "SO-000001", customer_id: order.customer_id || customerId, warehouse_id: order.warehouse_id || warehouseId, ordered_on: order.ordered_on || "2026-11-30", status: order.status || "draft", idempotency_key: order.idempotency_key ?? null, created_at: "2026-11-30T10:00:00.000Z" }; }
function salesPool({ permissions = ["sales.read", "sales.create", "sales.confirm", "dispatches.post", "stock.read"], role = "tenant_owner", scopeAllowed = true, customerActive = true,
  products = [{ id: productId, track_batches: false, allows_fraction: true, status: "active" }], order = null, lines = null, balances = null, reservations = [], batches = [], valuations = null, failAudit = false, failStock = false } = {}) {
  const state = { order: order ? orderRow(order) : null, lines: clone(lines || (order ? [{ ...initialLine, track_batches: products[0]?.track_batches ?? false, allows_fraction: products[0]?.allows_fraction ?? true }] : [])), balances: clone(balances || [{ product_id: productId, batch_id: null, quantity: "20.000" }]), reservations: clone(reservations), batches: clone(batches), valuations: clone(valuations || [{ product_id: productId, quantity: "20.000", value: "100.0000", cost: "5.0000" }]), dispatches: [], statements: [], audits: [], committed: false, rolledBack: false, sequence: 1, lineSequence: 0 };
  return {
    state,
    async query(sql) {
      state.statements.push({ sql });
      if (sql.includes("FROM stockroom.sessions s JOIN stockroom.users")) return { rows: [{ session_id: "session-1", user_id: "user-1", csrf_token_hash: hashToken(csrfToken), expires_at: new Date(Date.now() + 60000), idle_expires_at: new Date(Date.now() + 60000), last_seen_at: new Date(), email: "user@example.com", email_normalized: "user@example.com", user_status: "active" }] };
      assert.fail(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      const pending = { order: clone(state.order), lines: clone(state.lines), balances: clone(state.balances), reservations: clone(state.reservations), batches: clone(state.batches), valuations: clone(state.valuations), dispatches: clone(state.dispatches), audits: [], sequence: state.sequence, lineSequence: state.lineSequence };
      return {
        async query(sql, params = []) {
          state.statements.push({ sql, params });
          if (sql === "BEGIN") return { rows: [], rowCount: 0 };
          if (sql === "COMMIT") { Object.assign(state, pending, { audits: [...state.audits, ...pending.audits], committed: true }); return { rows: [], rowCount: 0 }; }
          if (sql === "ROLLBACK") { state.rolledBack = true; return { rows: [], rowCount: 0 }; }
          if (sql.includes("AS used FROM stockroom.tenants")) return { rows: [{ plan_key: "business", used: 0 }], rowCount: 1 };
          if (sql.includes("SELECT m.id AS membership_id, m.role_id, r.key AS role")) return { rows: [{ membership_id: "membership-1", role }] };
          if (sql.includes("SELECT p.key FROM stockroom.role_permissions")) return { rows: permissions.map((key) => ({ key })) };
          if (sql.includes("FROM stockroom.warehouses w JOIN stockroom.branches")) return { rows: [{ id: warehouseId, branch_id: "branch-1", status: "active", branch_status: "active" }] };
          if (sql.includes("SELECT EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes")) return { rows: [{ allowed: scopeAllowed }] };
          if (sql.includes("SELECT id,status,warehouse_id,customer_id,discount_percent::text,discount_source FROM stockroom.sales_orders")) return { rows: pending.order?.id === params[1] ? [{ ...pending.order, discount_percent: "0.00", discount_source: "default" }] : [] };
          if (sql.includes("SELECT count(*)::int AS total FROM stockroom.sales_orders so")) return { rows: [{ total: pending.order ? 1 : 0 }] };
          if (sql.includes("FROM stockroom.sales_orders so") && sql.includes("GROUP BY so.id,c.id,w.id")) return { rows: pending.order ? [{ id: pending.order.id, order_number: pending.order.order_number, status: pending.order.status, customer_id: customerId, customer_name: "Customer One", warehouse_id: warehouseId, warehouse_name: "Main warehouse", ordered_on: pending.order.ordered_on, line_count: pending.lines.length }] : [] };
          if (sql.includes("SELECT warehouse_id FROM stockroom.sales_orders")) return { rows: pending.order?.id === params[1] ? [{ warehouse_id: pending.order.warehouse_id }] : [] };
          if (sql.includes("SELECT pg_advisory_xact_lock")) return { rows: [] };
          if (sql.includes("SELECT id,customer_id,warehouse_id,ordered_on::text FROM stockroom.sales_orders")) return { rows: pending.order?.idempotency_key === params[1] ? [{ ...pending.order, ordered_on: pending.order.ordered_on }] : [] };
          if (sql.includes("SELECT product_id,ordered_quantity::text,unit_price::text,selected_batch_id FROM stockroom.sales_order_lines")) return { rows: pending.lines.map(({ product_id, ordered_quantity, unit_price, selected_batch_id = null }) => ({ product_id, ordered_quantity, unit_price, selected_batch_id })) };
          if (sql.includes("FROM stockroom.contacts c JOIN stockroom.contact_roles")) return { rows: customerActive ? [{ id: customerId }] : [] };
          if (sql.includes("SELECT p.id,u.allows_fraction FROM stockroom.products")) return { rows: products.filter((p) => p.status !== "archived").map((p) => ({ id: p.id || productId, allows_fraction: p.allows_fraction })) };
          if (sql.includes("INSERT INTO stockroom.document_number_sequences")) { const sales = sql.includes("'sales_order'"); const n = pending.sequence++; return { rows: [{ prefix: sales ? "SO-" : "DSP-", allocated: String(n) }] }; }
          if (sql.includes("INSERT INTO stockroom.sales_orders")) { pending.order = orderRow({ order_number: params[1], customer_id: params[2], warehouse_id: params[3], ordered_on: params[4], idempotency_key: params[6] }); pending.lines = []; return { rows: [{ id: orderId }] }; }
          if (sql.includes("INSERT INTO stockroom.sales_order_lines")) { pending.lines.push({ ...initialLine, id: lineId, product_id: params[3], ordered_quantity: params[4], unit_price: params[5] }); return { rows: [], rowCount: 1 }; }
          if (sql.startsWith("UPDATE stockroom.sales_orders SET customer_id=")) { Object.assign(pending.order, { customer_id: params[2], warehouse_id: params[3], ordered_on: params[4] }); return { rows: [], rowCount: 1 }; }
          if (sql.startsWith("DELETE FROM stockroom.sales_order_lines")) { pending.lines = []; return { rows: [], rowCount: 1 }; }
          if (sql.includes("SELECT so.id,so.order_number,so.status,so.ordered_on::text,so.created_at")) return { rows: pending.order ? [{ ...pending.order, customer_name: "Customer One", warehouse_name: "Main warehouse" }] : [] };
          if (sql.includes("SELECT sol.id,sol.product_id,p.sku,p.name AS product_name")) return { rows: pending.lines.map((line) => {
            const dispatched = pending.dispatches.flatMap((d) => d.lines).filter((item) => item.sales_order_line_id === line.id).reduce((sum, item) => sum + Number(item.quantity), 0);
            const reserved = pending.reservations.filter((r) => r.sales_order_line_id === line.id && r.status === "active").reduce((sum, r) => sum + Number(r.quantity), 0);
            return { ...line, sku: "SKU-1", product_name: "Rice", unit: "Kg", dispatched_quantity: dispatched.toFixed(3), reserved_quantity: reserved.toFixed(3) };
          }) };
          if (sql.includes("SELECT d.id,d.document_number,d.business_date::text,d.posted_at")) return { rows: pending.dispatches.map((d) => ({ id: d.id, document_number: d.document_number, business_date: d.business_date, posted_at: new Date("2026-11-30T10:00:00Z"), line_count: d.lines.length, total_quantity: d.lines.reduce((sum, line) => sum + Number(line.quantity), 0).toFixed(3) })) };
          if (sql.includes("SELECT id,status,warehouse_id FROM stockroom.sales_orders")) return { rows: pending.order?.id === params[1] ? [{ ...pending.order }] : [] };
          if (sql.includes("SELECT id,status,customer_id,warehouse_id FROM stockroom.sales_orders")) return { rows: pending.order?.id === params[1] ? [{ ...pending.order }] : [] };
          if (sql.includes("SELECT sol.id,sol.product_id,sol.ordered_quantity::text,p.track_batches,u.allows_fraction,p.status")) return { rows: pending.lines.map((line) => ({ ...line, status: "active" })) };
          if (sql.includes("SELECT b.product_batch_id,pb.batch_number,pb.expires_on::text,b.quantity_on_hand::text")) {
            const rows = pending.batches.filter((batch) => batch.product_id === params[2] && batch.status === "active" && (!batch.expires_on || batch.expires_on >= "2026-11-30"))
              .sort((a, b) => (a.expires_on || "9999-99-99").localeCompare(b.expires_on || "9999-99-99"))
              .map((batch) => ({ product_batch_id: batch.id, batch_number: batch.batch_number, expires_on: batch.expires_on, quantity_on_hand: batch.quantity, reserved_quantity: pending.reservations.filter((r) => r.product_batch_id === batch.id && r.status === "active").reduce((sum, r) => sum + Number(r.quantity), 0).toFixed(3) }));
            return { rows };
          }
          if (sql.includes("SELECT b.product_batch_id,b.quantity_on_hand::text")) { const balance = pending.balances.find((b) => b.product_id === params[2] && b.batch_id === null); const reserved = pending.reservations.filter((r) => r.product_id === params[2] && r.product_batch_id === null && r.status === "active").reduce((sum, r) => sum + Number(r.quantity), 0); return { rows: balance ? [{ product_batch_id: null, quantity_on_hand: balance.quantity, reserved_quantity: reserved.toFixed(3) }] : [] }; }
          if (sql.includes("INSERT INTO stockroom.stock_reservations")) { pending.reservations.push({ id: `reservation-${pending.reservations.length + 1}`, tenant_id: params[0], sales_order_line_id: params[1], warehouse_id: params[2], product_id: params[3], product_batch_id: params[4], quantity: params[5], status: sql.includes("'fulfilled'") ? "fulfilled" : "active" }); return { rows: [], rowCount: 1 }; }
          if (sql.includes("UPDATE stockroom.stock_reservations SET status='cancelled'")) { pending.reservations.forEach((r) => { if (r.status === "active") r.status = "cancelled"; }); return { rows: [], rowCount: 1 }; }
          if (sql.startsWith("UPDATE stockroom.sales_orders SET status=")) { pending.order.status = params[2]; return { rows: [], rowCount: 1 }; }
          if (sql.includes("SELECT d.id,d.document_number,d.document_type,d.status,d.warehouse_id,d.contact_id,d.business_date::text,x.sales_order_id")) {
            const dispatch = pending.dispatches.find((d) => d.idempotency_key === params[1]); return { rows: dispatch ? [{ id: dispatch.id, document_number: dispatch.document_number, document_type: "dispatch", status: "posted", warehouse_id: warehouseId, contact_id: customerId, business_date: dispatch.business_date, sales_order_id: orderId }] : [] };
          }
          if (sql.includes("SELECT dl.sales_order_line_id,sum(l.quantity)::text AS quantity")) { const d = pending.dispatches.find((item) => item.id === params[1]); return { rows: d?.lines.map((line) => ({ sales_order_line_id: line.sales_order_line_id, quantity: line.quantity })) || [] }; }
          if (sql.includes("SELECT $1::date<=current_date AS valid")) return { rows: [{ valid: params[0] <= "2026-11-30" }] };
          if (sql.includes("SELECT sol.id,sol.product_id,sol.ordered_quantity::text,p.track_batches,u.allows_fraction")) return { rows: pending.lines.map((line) => ({ ...line, dispatched_quantity: pending.dispatches.flatMap((d) => d.lines).filter((item) => item.sales_order_line_id === line.id).reduce((sum, item) => sum + Number(item.quantity), 0).toFixed(3) })) };
          if (sql.includes("SELECT sr.id,sr.quantity::text,sr.product_batch_id,b.quantity_on_hand::text,pb.batch_number")) return { rows: pending.reservations.filter((r) => r.status === "active" && r.sales_order_line_id === params[1]).filter((r) => { const batch = pending.batches.find((x) => x.id === r.product_batch_id); return batch && (!batch.expires_on || batch.expires_on >= params[2]); }).sort((a,b) => (pending.batches.find((x) => x.id === a.product_batch_id)?.expires_on || "9999").localeCompare(pending.batches.find((x) => x.id === b.product_batch_id)?.expires_on || "9999")).map((r) => { const b = pending.balances.find((x) => x.product_id === r.product_id && x.batch_id === r.product_batch_id); const batch = pending.batches.find((x) => x.id === r.product_batch_id); return { id: r.id, quantity: r.quantity, product_batch_id: r.product_batch_id, quantity_on_hand: b?.quantity, batch_number: batch?.batch_number, expires_on: batch?.expires_on }; }) };
          if (sql.includes("SELECT sr.id,sr.quantity::text,sr.product_batch_id,b.quantity_on_hand::text,NULL::text AS batch_number")) return { rows: pending.reservations.filter((r) => r.status === "active" && r.sales_order_line_id === params[1]).map((r) => ({ id: r.id, quantity: r.quantity, product_batch_id: null, quantity_on_hand: pending.balances.find((b) => b.product_id === r.product_id && b.batch_id === null)?.quantity, batch_number: null, expires_on: null })) };
          if (sql.includes("SELECT product_id,quantity_on_hand::text,inventory_value::text,average_unit_cost::text")) return { rows: pending.valuations.filter((v) => params[2].includes(v.product_id)).map((v) => ({ product_id: v.product_id, quantity_on_hand: v.quantity, inventory_value: v.value, average_unit_cost: v.cost })) };
          if (sql.includes("INSERT INTO stockroom.stock_documents") && sql.includes("'dispatch'")) { if (failStock) throw new Error("stock write failed"); const doc = { id: documentId, document_number: params[1], business_date: params[2], idempotency_key: params[5], lines: [] }; pending.dispatches.push(doc); return { rows: [{ id: doc.id }] }; }
          if (sql.includes("INSERT INTO stockroom.dispatches")) return { rows: [], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.stock_document_lines")) { const d = pending.dispatches.at(-1); const line = { id: `stock-line-${++pending.lineSequence}`, sales_order_line_id: params[7], product_id: params[3], product_batch_id: params[4], quantity: params[5], unit_cost: params[6] }; d.lines.push(line); return { rows: [{ id: line.id }] }; }
          if (sql.includes("INSERT INTO stockroom.dispatch_lines")) return { rows: [], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.stock_movements")) return { rows: [], rowCount: 1 };
          if (sql.includes("UPDATE stockroom.stock_balances SET quantity_on_hand=quantity_on_hand-$5::numeric")) { if (failStock) throw new Error("stock write failed"); const b = pending.balances.find((item) => item.product_id === params[2] && item.batch_id === params[3]); if (!b || Number(b.quantity) < Number(params[4])) return { rows: [], rowCount: 0 }; b.quantity = (Number(b.quantity) - Number(params[4])).toFixed(3); return { rows: [], rowCount: 1 }; }
          if (sql.includes("UPDATE stockroom.stock_valuations SET")) { const v = pending.valuations.find((item) => item.product_id === params[2]); Object.assign(v, { quantity: params[3], value: params[4] }); return { rows: [], rowCount: 1 }; }
          if (sql.includes("UPDATE stockroom.stock_reservations SET status='fulfilled'")) { const r = pending.reservations.find((item) => item.id === params[1]); if (r) r.status = "fulfilled"; return { rows: [], rowCount: 1 }; }
          if (sql.includes("UPDATE stockroom.stock_reservations SET quantity=$3")) { const r = pending.reservations.find((item) => item.id === params[1]); if (r) r.quantity = params[2]; return { rows: [], rowCount: 1 }; }
          if (sql.includes("SELECT sol.id,sol.ordered_quantity::text,COALESCE(sum(l.quantity) FILTER")) return { rows: pending.lines.map((line) => ({ id: line.id, ordered_quantity: line.ordered_quantity, dispatched_quantity: pending.dispatches.flatMap((d) => d.lines).filter((item) => item.sales_order_line_id === line.id).reduce((sum, item) => sum + Number(item.quantity), 0).toFixed(3) })) };
          if (sql.includes("INSERT INTO stockroom.audit_events")) { if (failAudit) throw new Error("audit write failed"); pending.audits.push({ action: params[2] }); return { rows: [], rowCount: 1 }; }
          assert.fail(`Unexpected transaction query: ${sql}`);
        }, release() {},
      };
    },
  };
}

async function call(pool, method, path, body, csrf = true) {
  const handler = await createHandler(pool, { auth: { env: { AUTH_RATE_LIMIT_SECRET: "test-only-secret-that-is-at-least-32-bytes" }, dummyHash: "test" } });
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]); req.method = method; req.url = path;
  req.headers = { cookie: `stockroom_session=${sessionToken}; stockroom_csrf=${csrfToken}`, origin: "http://localhost:5173", "content-type": "application/json", ...(csrf ? { "x-csrf-token": csrfToken } : {}) }; req.socket = { remoteAddress: "127.0.0.1" };
  const res = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers); }, end(text) { this.body = text; } };
  await handler(req, res); return res;
}
const bodyOf = (response) => JSON.parse(response.body);

test("sales listing is paginated, filters open orders, and hides prices from dispatch-only roles", async () => {
  const pool = salesPool({ order: { status: "confirmed" }, role: "warehouse_operator", permissions: ["sales.read", "dispatches.post"] });
  const response = await call(pool, "GET", `${collection}?status=open&limit=10&offset=2`);
  assert.equal(response.status, 200); assert.equal(bodyOf(response).canDispatch, true); assert.equal(bodyOf(response).canReadPrices, false);
  assert.match(pool.state.statements.find(({ sql }) => sql.includes("GROUP BY so.id,c.id,w.id")).sql, /partially_dispatched/);
  for (const query of ["?status=bad", "?limit=101", "?offset=-1", "?other=1", "?status=all&status=open"]) assert.equal((await call(salesPool(), "GET", `${collection}${query}`)).status, 400);
  assert.equal((await call(salesPool({ permissions: [] }), "GET", collection)).status, 404);
});

test("sales order create validates customer, scope, products, quantity and idempotent retries", async () => {
  const pool = salesPool(); const created = await call(pool, "POST", collection, validOrder);
  assert.equal(created.status, 201, created.body); assert.equal(bodyOf(created).order.orderNumber, "SO-000001"); assert.equal(pool.state.lines.length, 1);
  const replay = await call(pool, "POST", collection, validOrder); assert.equal(replay.status, 200); assert.equal(bodyOf(replay).replay, true);
  assert.equal((await call(pool, "POST", collection, { ...validOrder, lines: [{ productId, quantity: "9", unitPrice: "45" }] })).status, 409);
  assert.equal((await call(salesPool({ role: "sales_staff", scopeAllowed: false }), "POST", collection, validOrder)).status, 404);
  assert.equal((await call(salesPool({ customerActive: false }), "POST", collection, validOrder)).status, 404);
  assert.equal((await call(salesPool({ permissions: ["sales.read"] }), "POST", collection, validOrder)).status, 404);
  assert.equal((await call(salesPool(), "POST", collection, validOrder, false)).status, 403);
  for (const invalid of [
    { ...validOrder, orderedOn: "2026-02-30" }, { ...validOrder, lines: [] }, { ...validOrder, lines: [{ productId, quantity: "0" }] },
    { ...validOrder, lines: [{ productId, quantity: "1e3" }] }, { ...validOrder, lines: [validOrder.lines[0], validOrder.lines[0]] },
    { ...validOrder, lines: [{ productId, quantity: "1", unitPrice: "-2" }] },
  ]) assert.equal((await call(salesPool(), "POST", collection, invalid)).status, 400);
  const whole = await call(salesPool({ products: [{ id: productId, track_batches: false, allows_fraction: false, status: "active" }] }), "POST", collection, { ...validOrder, lines: [{ productId, quantity: "1.5" }] });
  assert.equal(whole.status, 400);
});

test("draft edits are atomic and confirmed orders cannot be changed", async () => {
  const pool = salesPool({ order: { status: "draft" } });
  const edit = { customerId, warehouseId, orderedOn: "2026-11-30", lines: [{ productId, quantity: "8", unitPrice: "40" }] };
  const response = await call(pool, "PATCH", orderPath, edit); assert.equal(response.status, 200, response.body); assert.equal(pool.state.lines[0].ordered_quantity, "8");
  assert.equal((await call(salesPool({ order: { status: "confirmed" } }), "PATCH", orderPath, edit)).status, 409);
});

test("confirmation reserves FEFO batch stock atomically and rejects shortages", async () => {
  const earlyId = batchId; const lateId = "88888888-8888-4888-9999-888888888888";
  const pool = salesPool({ order: { status: "draft" }, products: [{ id: productId, track_batches: true, allows_fraction: false, status: "active" }],
    lines: [{ ...initialLine, track_batches: true, allows_fraction: false, ordered_quantity: "7.000" }],
    balances: [{ product_id: productId, batch_id: lateId, quantity: "5.000" }, { product_id: productId, batch_id: earlyId, quantity: "4.000" }],
    batches: [{ id: lateId, product_id: productId, quantity: "5.000", batch_number: "LATE", expires_on: "2027-01-01", status: "active" }, { id: earlyId, product_id: productId, quantity: "4.000", batch_number: "EARLY", expires_on: "2026-12-10", status: "active" }] });
  const response = await call(pool, "PATCH", statusPath, { status: "confirmed" });
  assert.equal(response.status, 200, response.body); assert.equal(bodyOf(response).order.status, "confirmed");
  assert.deepEqual(pool.state.reservations.map(({ product_batch_id, quantity }) => [product_batch_id, quantity]), [[earlyId, "4.000"], [lateId, "3.000"]]);
  const shortage = salesPool({ order: { status: "draft" }, balances: [{ product_id: productId, batch_id: null, quantity: "3.000" }] });
  const denied = await call(shortage, "PATCH", statusPath, { status: "confirmed" }); assert.equal(denied.status, 409); assert.equal(bodyOf(denied).error, "insufficient_stock");
  assert.equal(shortage.state.rolledBack, true); assert.equal(shortage.state.order.status, "draft"); assert.equal(shortage.state.reservations.length, 0);
});

test("confirmation checks state and permissions; cancellation releases reservations", async () => {
  assert.equal((await call(salesPool({ order: { status: "closed" } }), "PATCH", statusPath, { status: "confirmed" })).status, 409);
  assert.equal((await call(salesPool({ order: { status: "draft" }, permissions: ["sales.read"] }), "PATCH", statusPath, { status: "confirmed" })).status, 404);
  const pool = salesPool({ order: { status: "confirmed" }, reservations: [{ id: "reservation-1", sales_order_line_id: lineId, product_id: productId, product_batch_id: null, quantity: "10.000", status: "active" }] });
  const response = await call(pool, "PATCH", statusPath, { status: "cancelled" }); assert.equal(response.status, 200, response.body); assert.equal(pool.state.reservations[0].status, "cancelled");
  assert.equal((await call(pool, "PATCH", statusPath, { status: "closed" })).status, 409);
});

test("closing a partially dispatched order releases only its remaining active reservation", async () => {
  const pool = salesPool({ order: { status: "partially_dispatched" }, reservations: [
    { id: "fulfilled-reservation", sales_order_line_id: lineId, product_id: productId, product_batch_id: null, quantity: "4.000", status: "fulfilled" },
    { id: "remaining-reservation", sales_order_line_id: lineId, product_id: productId, product_batch_id: null, quantity: "6.000", status: "active" },
  ] });
  const response = await call(pool, "PATCH", statusPath, { status: "closed" });
  assert.equal(response.status, 200, response.body);
  assert.equal(pool.state.order.status, "closed");
  assert.deepEqual(pool.state.reservations.map(({ status }) => status), ["fulfilled", "cancelled"]);
});

test("dispatch posts partial quantities, consumes reservations, adjusts stock and is idempotent", async () => {
  const pool = salesPool({ order: { status: "confirmed" }, reservations: [{ id: "reservation-1", sales_order_line_id: lineId, product_id: productId, product_batch_id: null, quantity: "10.000", status: "active" }] });
  const response = await call(pool, "POST", dispatchPath, validDispatch); assert.equal(response.status, 201, response.body);
  assert.equal(pool.state.order.status, "partially_dispatched"); assert.equal(pool.state.balances[0].quantity, "16.000"); assert.equal(pool.state.reservations[0].quantity, "6.000");
  assert.equal(pool.state.valuations[0].quantity, "16.000"); assert.equal(pool.state.valuations[0].value, "80.0000");
  assert.equal(pool.state.dispatches[0].lines[0].quantity, "4.000");
  const movement = pool.state.statements.find(({ sql }) => sql.includes("INSERT INTO stockroom.stock_movements"));
  assert.equal(movement.params[5], "-4.000"); assert.equal(movement.params[7], "-20.0000");
  const replay = await call(pool, "POST", dispatchPath, validDispatch); assert.equal(replay.status, 200); assert.equal(bodyOf(replay).replay, true);
  assert.equal((await call(pool, "POST", dispatchPath, { ...validDispatch, lines: [{ salesOrderLineId: lineId, quantity: "3" }] })).status, 409);
  const over = salesPool({ order: { status: "confirmed" }, reservations: [{ id: "reservation-1", sales_order_line_id: lineId, product_id: productId, product_batch_id: null, quantity: "10.000", status: "active" }] });
  assert.equal((await call(over, "POST", dispatchPath, { ...validDispatch, lines: [{ salesOrderLineId: lineId, quantity: "11" }] })).status, 409);
});

test("tracked dispatch splits quantity across reserved batches in expiry order", async () => {
  const laterId = "88888888-8888-4888-9999-888888888888";
  const pool = salesPool({ order: { status: "confirmed" }, products: [{ id: productId, track_batches: true, allows_fraction: false, status: "active" }], lines: [{ ...initialLine, track_batches: true, allows_fraction: false }],
    balances: [{ product_id: productId, batch_id: batchId, quantity: "4.000" }, { product_id: productId, batch_id: laterId, quantity: "6.000" }],
    batches: [{ id: laterId, product_id: productId, quantity: "6.000", batch_number: "LATER", expires_on: "2027-01-01", status: "active" }, { id: batchId, product_id: productId, quantity: "4.000", batch_number: "EARLY", expires_on: "2026-12-10", status: "active" }],
    reservations: [{ id: "early-reservation", sales_order_line_id: lineId, product_id: productId, product_batch_id: batchId, quantity: "4.000", status: "active" }, { id: "late-reservation", sales_order_line_id: lineId, product_id: productId, product_batch_id: laterId, quantity: "6.000", status: "active" }] });
  const response = await call(pool, "POST", dispatchPath, { ...validDispatch, lines: [{ salesOrderLineId: lineId, quantity: "7" }] });
  assert.equal(response.status, 201, response.body); assert.deepEqual(pool.state.dispatches[0].lines.map((line) => [line.product_batch_id, line.quantity]), [[batchId, "4.000"], [laterId, "3.000"]]);
  assert.equal(pool.state.balances[0].quantity, "0.000"); assert.equal(pool.state.balances[1].quantity, "3.000");
});

test("dispatch closes a fully shipped order; permissions, batch expiry and failed writes are safe", async () => {
  const full = salesPool({ order: { status: "confirmed" }, reservations: [{ id: "reservation-1", sales_order_line_id: lineId, product_id: productId, product_batch_id: null, quantity: "10.000", status: "active" }] });
  const response = await call(full, "POST", dispatchPath, { ...validDispatch, lines: [{ salesOrderLineId: lineId, quantity: "10" }] });
  assert.equal(response.status, 201, response.body); assert.equal(full.state.order.status, "closed"); assert.equal(full.state.reservations[0].status, "fulfilled");
  const future = salesPool({ order: { status: "confirmed" }, reservations: [{ id: "reservation-1", sales_order_line_id: lineId, product_id: productId, product_batch_id: null, quantity: "10.000", status: "active" }] });
  assert.equal((await call(future, "POST", dispatchPath, { ...validDispatch, businessDate: "2027-01-01" })).status, 400);
  const noPermission = salesPool({ order: { status: "confirmed" }, permissions: ["sales.read"], reservations: [{ id: "reservation-1", sales_order_line_id: lineId, product_id: productId, quantity: "10.000", status: "active" }] });
  assert.equal((await call(noPermission, "POST", dispatchPath, validDispatch)).status, 404);
  const expired = salesPool({ order: { status: "confirmed" }, products: [{ id: productId, track_batches: true, allows_fraction: true, status: "active" }],
    lines: [{ ...initialLine, track_batches: true }], balances: [{ product_id: productId, batch_id: batchId, quantity: "10.000" }],
    batches: [{ id: batchId, product_id: productId, quantity: "10.000", batch_number: "OLD", expires_on: "2026-11-01", status: "active" }],
    reservations: [{ id: "reservation-1", sales_order_line_id: lineId, product_id: productId, product_batch_id: batchId, quantity: "10.000", status: "active" }] });
  assert.equal((await call(expired, "POST", dispatchPath, validDispatch)).status, 409);
  const failed = salesPool({ order: { status: "confirmed" }, reservations: [{ id: "reservation-1", sales_order_line_id: lineId, product_id: productId, product_batch_id: null, quantity: "10.000", status: "active" }], failAudit: true });
  assert.equal((await call(failed, "POST", dispatchPath, validDispatch)).status, 503); assert.equal(failed.state.rolledBack, true); assert.equal(failed.state.balances[0].quantity, "20.000");
});
