import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { createHandler } from "../src/app.mjs";
import { hashToken } from "../src/security.mjs";

const tenantId = "11111111-1111-1111-1111-111111111111";
const warehouseId = "22222222-2222-2222-2222-222222222222";
const productId = "33333333-3333-3333-3333-333333333333";
const batchId = "66666666-6666-6666-6666-666666666666";
const lineId = "55555555-5555-5555-5555-555555555555";
const documentId = "44444444-4444-4444-4444-444444444444";
const csrfToken = "c".repeat(43);
const sessionToken = "s".repeat(43);
const key = "77777777-7777-4777-8777-777777777777";
const stockPath = `/api/v1/tenants/${tenantId}/warehouses/${warehouseId}/stock`;
const movementPath = `/api/v1/tenants/${tenantId}/warehouses/${warehouseId}/stock-movements`;
const adjustmentPath = `/api/v1/tenants/${tenantId}/warehouses/${warehouseId}/stock-adjustments`;
const validBody = { idempotencyKey: key, reason: "Physical count correction", entries: [{ productId, quantityDelta: "2.000" }] };

function poolFor({ permissions = ["stock.read", "adjustments.post", "reports.cost.read"], role = "tenant_owner", scopeAllowed = true,
  products = [{ id: productId, track_batches: false, allows_fraction: true }], batches = [], balance = null, valuation = null,
  stockRows = [], movementRows = [], prior = null, priorLines = [], failAt = null, session = true, reservedQuantity = "0.000" } = {}) {
  const statements = [];
  const pool = {
    statements,
    async query(sql) {
      statements.push({ sql });
      if (sql.includes("FROM stockroom.sessions s JOIN stockroom.users")) return { rows: session ? [{ session_id: "sid", user_id: "uid", csrf_token_hash: hashToken(csrfToken), expires_at: new Date(Date.now() + 60_000), idle_expires_at: new Date(Date.now() + 60_000), last_seen_at: new Date(), email: "owner@example.com", email_normalized: "owner@example.com", user_status: "active" }] : [] };
      assert.fail(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      return {
        async query(sql, params = []) {
          statements.push({ sql, params });
          if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [], rowCount: 0 };
          if (sql.includes("SELECT m.id AS membership_id, m.role_id, r.key AS role")) return { rows: [{ membership_id: "mid", role }] };
          if (sql.includes("SELECT p.key FROM stockroom.role_permissions")) return { rows: permissions.map((key) => ({ key })) };
          if (sql.includes("FROM stockroom.warehouses w JOIN stockroom.branches")) return { rows: [{ id: warehouseId, branch_id: "bid", status: "active", branch_status: "active" }] };
          if (sql.includes("SELECT EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes")) return { rows: [{ allowed: scopeAllowed }] };
          if (sql.includes("FROM stockroom.products p JOIN stockroom.units u") && sql.includes("p.track_batches") && sql.includes("ORDER BY p.name")) return { rows: stockRows };
          if (sql.includes("FROM stockroom.stock_movements m") && sql.includes("ORDER BY m.posted_at DESC")) return { rows: movementRows };
          if (sql.includes("SELECT pg_advisory_xact_lock")) return { rows: [] };
          if (sql.includes("SELECT id,document_number,document_type,status,warehouse_id,reason FROM stockroom.stock_documents")) return { rows: prior ? [prior] : [] };
          if (sql.includes("SELECT l.product_id,l.product_batch_id,m.quantity_delta::text")) return { rows: priorLines };
          if (sql.includes("SELECT p.id,p.track_batches,u.allows_fraction")) return { rows: products };
          if (sql.includes("SELECT id,product_id FROM stockroom.product_batches")) return { rows: batches };
          if (sql.includes("INSERT INTO stockroom.document_number_sequences") && sql.includes("'adjustment'")) return { rows: [{ prefix: "ADJ-", allocated: "3" }] };
          if (sql.includes("INSERT INTO stockroom.stock_documents") && sql.includes("'adjustment'")) return { rows: [{ id: documentId }] };
          if (sql.includes("SELECT quantity_on_hand::text FROM stockroom.stock_balances")) return { rows: balance ? [balance] : [] };
          if (sql.includes("SELECT COALESCE(sum(quantity),0)::text AS quantity FROM stockroom.stock_reservations")) return { rows: [{ quantity: reservedQuantity }] };
          if (sql.includes("SELECT quantity_on_hand::text,inventory_value::text,average_unit_cost::text FROM stockroom.stock_valuations")) return { rows: valuation ? [valuation] : [] };
          if (sql.includes("UPDATE stockroom.stock_valuations SET")) return { rows: [], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.stock_document_lines")) return { rows: [{ id: lineId }] };
          if (sql.includes("INSERT INTO stockroom.stock_movements")) return { rows: [], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.stock_balances")) return { rows: [], rowCount: 1 };
          if (sql.includes("UPDATE stockroom.stock_balances SET")) return { rows: [], rowCount: balance ? 1 : 0 };
          if (sql.includes("INSERT INTO stockroom.audit_events")) {
            if (failAt === "audit") throw new Error("audit write failed");
            return { rows: [], rowCount: 1 };
          }
          assert.fail(`Unexpected transaction query: ${sql}`);
        },
        release() {},
      };
    },
  };
  return pool;
}

async function call(pool, path, { method = "GET", body, origin = "http://localhost:5173", csrf = true } = {}) {
  const handler = await createHandler(pool, { auth: { env: { AUTH_RATE_LIMIT_SECRET: "test-only-secret-that-is-at-least-32-bytes" }, dummyHash: "test", hashPassword: async () => "test", verifyPassword: async () => false } });
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method; req.url = path;
  req.headers = { cookie: `stockroom_session=${sessionToken}${csrf ? `; stockroom_csrf=${csrfToken}` : ""}`, ...(method === "POST" ? { origin, "content-type": "application/json", ...(csrf ? { "x-csrf-token": csrfToken } : {}) } : {}) };
  req.socket = { remoteAddress: "127.0.0.1" };
  const res = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers); }, end(text) { this.body = text; } };
  await handler(req, res);
  return res;
}
const bodyOf = (response) => JSON.parse(response.body);

test("stock on hand returns active warehouse rows, includes zero balances, and hides cost without permission", async () => {
  const row = { product_id: productId, sku: "SKU-1", name: "Tape", product_status: "active", unit: "Piece", track_batches: false, quantity: "0.000", reserved_quantity: "0.000", available_quantity: "0.000", quarantine_quantity: "0.000", damaged_quantity: "0.000", batch_id: null, batch_number: null, batch_status: null, manufactured_on: null, expires_on: null, mrp: null, unit_cost: null };
  const pool = poolFor({ permissions: ["stock.read"], role: "warehouse_operator", stockRows: [row] });
  const response = await call(pool, stockPath);
  assert.equal(response.status, 200);
  assert.deepEqual(bodyOf(response), { rows: [{ productId, sku: "SKU-1", name: "Tape", unit: "Piece", trackBatches: false, productActive: true, quantity: 0, reservedQuantity: 0, availableQuantity: 0, quarantineQuantity: 0, damagedQuantity: 0 }], canReadCosts: false, canAdjust: false });
  assert.equal(pool.statements.some(({ sql }) => sql.includes("NULL::text AS unit_cost")), true);
});

test("stock reads reject absent session, missing permission, and out-of-scope warehouse", async () => {
  assert.equal((await call(poolFor({ session: false }), stockPath)).status, 401);
  assert.equal((await call(poolFor({ permissions: [] }), stockPath)).status, 404);
  assert.equal((await call(poolFor({ role: "warehouse_operator", scopeAllowed: false }), stockPath)).status, 404);
});

test("movement history is paginated and omits unit costs without cost permission", async () => {
  const now = new Date("2026-04-02T10:00:00.000Z");
  const row = { id: lineId, product_id: productId, sku: "SKU-1", name: "Tape", unit: "Piece", product_batch_id: null, batch_number: null, quantity_delta: "2.000", unit_cost: null, business_date: "2026-04-02", posted_at: now, cursor_timestamp: "2026-04-02T10:00:00.000000Z", document_number: "ADJ-000003", document_type: "adjustment", reason: "Count" };
  const response = await call(poolFor({ permissions: ["stock.read"], role: "warehouse_operator", movementRows: [row] }), `${movementPath}?limit=1`);
  assert.equal(response.status, 200);
  assert.equal(bodyOf(response).movements[0].quantityDelta, 2);
  assert.equal(bodyOf(response).movements[0].unitCost, undefined);
  assert.equal(bodyOf(response).nextCursor, null);
});

test("movement cursor is created from the last returned row and applied to the next request", async () => {
  const time = new Date("2026-04-02T10:00:00.000Z");
  const rows = [lineId, documentId].map((id) => ({ id, product_id: productId, sku: "SKU-1", name: "Tape", unit: "Piece", product_batch_id: null, batch_number: null, quantity_delta: "1", unit_cost: "2", business_date: "2026-04-02", posted_at: time, cursor_timestamp: "2026-04-02T10:00:00.123456Z", document_number: "OS-000001", document_type: "opening_stock", reason: null }));
  const pool = poolFor({ movementRows: rows });
  const response = await call(pool, `${movementPath}?limit=1`);
  assert.equal(response.status, 200);
  const cursor = bodyOf(response).nextCursor;
  assert.equal(typeof cursor, "string");
  assert.deepEqual(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")), { date: "2026-04-02T10:00:00.123456Z", id: lineId });
  await call(pool, `${movementPath}?limit=1&cursor=${encodeURIComponent(cursor)}`);
  assert.equal(pool.statements.some(({ params }) => params?.[2] === "2026-04-02T10:00:00.123456Z" && params?.[3] === lineId), true);
});

test("movement history validates limits, unknown query keys, and malformed cursors", async () => {
  assert.equal((await call(poolFor(), `${movementPath}?limit=101`)).status, 400);
  assert.equal((await call(poolFor(), `${movementPath}?other=x`)).status, 400);
  assert.equal((await call(poolFor(), `${movementPath}?cursor=bad`)).status, 400);
});

test("adjustments require CSRF, adjustment permission, and location scope", async () => {
  assert.equal((await call(poolFor(), adjustmentPath, { method: "POST", body: validBody, csrf: false })).status, 403);
  assert.equal((await call(poolFor(), adjustmentPath, { method: "POST", body: validBody, origin: "https://attacker.invalid" })).status, 403);
  assert.equal((await call(poolFor({ permissions: ["stock.read"] }), adjustmentPath, { method: "POST", body: validBody })).status, 404);
  assert.equal((await call(poolFor({ role: "warehouse_operator", scopeAllowed: false }), adjustmentPath, { method: "POST", body: validBody })).status, 404);
});

test("adjustments reject invalid reasons, deltas, duplicates, fractional whole units, and batch mismatch", async () => {
  const invalid = [
    { ...validBody, reason: "  " },
    { ...validBody, reason: "x".repeat(501) },
    { ...validBody, reason: "bad\u0000reason" },
    { ...validBody, entries: [{ productId, quantityDelta: "0" }] },
    { ...validBody, entries: [{ productId, quantityDelta: "1e2" }] },
    { ...validBody, entries: [{ productId, quantityDelta: "-1.0001" }] },
    { ...validBody, entries: [validBody.entries[0], validBody.entries[0]] },
  ];
  for (const body of invalid) assert.equal((await call(poolFor(), adjustmentPath, { method: "POST", body })).status, 400);
  const whole = await call(poolFor({ products: [{ id: productId, track_batches: false, allows_fraction: false }] }), adjustmentPath, { method: "POST", body: { ...validBody, entries: [{ productId, quantityDelta: "1.5" }] } });
  assert.equal(whole.status, 400);
  const missingBatch = await call(poolFor({ products: [{ id: productId, track_batches: true, allows_fraction: true }] }), adjustmentPath, { method: "POST", body: validBody });
  assert.equal(missingBatch.status, 400);
  const wrongBatch = await call(poolFor({ products: [{ id: productId, track_batches: true, allows_fraction: true }], batches: [{ id: batchId, product_id: "99999999-9999-9999-9999-999999999999" }] }), adjustmentPath, { method: "POST", body: { ...validBody, entries: [{ productId, batchId, quantityDelta: "1" }] } });
  assert.equal(wrongBatch.status, 400);
  const archivedBatch = await call(poolFor({ products: [{ id: productId, track_batches: true, allows_fraction: true }], batches: [] }), adjustmentPath, { method: "POST", body: { ...validBody, entries: [{ productId, batchId, quantityDelta: "1" }] } });
  assert.equal(archivedBatch.status, 400);
});

test("positive adjustment atomically updates ledger, balance, valuation, document, and audit", async () => {
  const pool = poolFor({ balance: { quantity_on_hand: "5.000" }, valuation: { quantity_on_hand: "5.000", inventory_value: "20.0000", average_unit_cost: "4.0000" } });
  const response = await call(pool, adjustmentPath, { method: "POST", body: validBody });
  assert.equal(response.status, 201, response.body);
  assert.equal(bodyOf(response).documentNumber, "ADJ-000003");
  const movement = pool.statements.find(({ sql }) => sql.includes("INSERT INTO stockroom.stock_movements"));
  assert.match(movement.sql, /\(\$2::uuid\)::text/);
  assert.equal(movement.params[5], "2");
  assert.equal(movement.params[7], "8.0000");
  assert.equal(pool.statements.find(({ sql }) => sql.includes("UPDATE stockroom.stock_valuations SET")).params[3], "2.000");
  assert.equal(pool.statements.some(({ sql }) => sql.includes("INSERT INTO stockroom.stock_balances")), true);
  assert.equal(pool.statements.some(({ sql }) => sql.includes("INSERT INTO stockroom.audit_events")), true);
  assert.match(pool.statements.find(({ sql }) => sql.includes("SELECT p.id,p.track_batches,u.allows_fraction")).sql, /FOR UPDATE OF p/);
  assert.equal(pool.statements.at(-1).sql, "COMMIT");
});

test("negative adjustment removes quantity at average cost and rejects taking stock below zero", async () => {
  const decrease = { ...validBody, entries: [{ productId, quantityDelta: "-2.000" }] };
  const pool = poolFor({ balance: { quantity_on_hand: "5.000" }, valuation: { quantity_on_hand: "5.000", inventory_value: "20.0000", average_unit_cost: "4.0000" } });
  const response = await call(pool, adjustmentPath, { method: "POST", body: decrease });
  assert.equal(response.status, 201, response.body);
  const updateBalance = pool.statements.find(({ sql }) => sql.includes("UPDATE stockroom.stock_balances SET"));
  assert.equal(updateBalance.params[4], "-2");
  const movement = pool.statements.find(({ sql }) => sql.includes("INSERT INTO stockroom.stock_movements"));
  assert.equal(movement.params[5], "-2"); assert.equal(movement.params[7], "-8.0000");
  const underflow = await call(poolFor({ balance: { quantity_on_hand: "1.000" } }), adjustmentPath, { method: "POST", body: decrease });
  assert.equal(underflow.status, 409); assert.deepEqual(bodyOf(underflow), { error: "insufficient_stock" });
  const reserved = await call(poolFor({ balance: { quantity_on_hand: "5.000" }, reservedQuantity: "4.000" }), adjustmentPath, { method: "POST", body: decrease });
  assert.equal(reserved.status, 409); assert.deepEqual(bodyOf(reserved), { error: "stock_reserved" });
});

test("unvalued adjustments keep valuation unknown and batch balances use the batch-specific row", async () => {
  const unvalued = poolFor();
  const response = await call(unvalued, adjustmentPath, { method: "POST", body: validBody });
  assert.equal(response.status, 201, response.body);
  assert.equal(unvalued.statements.some(({ sql }) => sql.includes("UPDATE stockroom.stock_valuations SET")), false);
  assert.equal(unvalued.statements.find(({ sql }) => sql.includes("INSERT INTO stockroom.stock_movements")).params[6], null);
  const tracked = poolFor({ products: [{ id: productId, track_batches: true, allows_fraction: true }], batches: [{ id: batchId, product_id: productId }] });
  const batchResponse = await call(tracked, adjustmentPath, { method: "POST", body: { ...validBody, entries: [{ productId, batchId, quantityDelta: "1" }] } });
  assert.equal(batchResponse.status, 201, batchResponse.body);
  assert.equal(tracked.statements.find(({ sql }) => sql.includes("INSERT INTO stockroom.stock_balances")).params[3], batchId);
});

test("same idempotency payload replays; changed reason or quantity conflicts", async () => {
  const prior = { id: documentId, document_number: "ADJ-000003", document_type: "adjustment", status: "posted", warehouse_id: warehouseId, reason: validBody.reason };
  const savedLine = { product_id: productId, product_batch_id: null, quantity_delta: "2.000" };
  const replay = await call(poolFor({ prior, priorLines: [savedLine] }), adjustmentPath, { method: "POST", body: validBody });
  assert.equal(replay.status, 200);
  const changed = await call(poolFor({ prior, priorLines: [savedLine] }), adjustmentPath, { method: "POST", body: { ...validBody, reason: "Different" } });
  assert.equal(changed.status, 409);
  const changedQuantity = await call(poolFor({ prior, priorLines: [savedLine] }), adjustmentPath, { method: "POST", body: { ...validBody, entries: [{ productId, quantityDelta: "3" }] } });
  assert.equal(changedQuantity.status, 409);
});

test("oversized adjustment payload is rejected before opening a transaction", async () => {
  const pool = poolFor();
  const response = await call(pool, adjustmentPath, { method: "POST", body: { ...validBody, reason: "x".repeat(70_000) } });
  assert.equal(response.status, 413);
  assert.equal(pool.statements.some(({ sql }) => sql === "BEGIN"), false);
});

test("audit failure rolls back the adjustment transaction", async () => {
  const pool = poolFor({ failAt: "audit" });
  const response = await call(pool, adjustmentPath, { method: "POST", body: validBody });
  assert.equal(response.status, 503, response.body);
  assert.equal(pool.statements.some(({ sql }) => sql === "ROLLBACK"), true);
  assert.equal(pool.statements.some(({ sql }) => sql === "COMMIT"), false);
});
