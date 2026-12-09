import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { createHandler } from "../src/app.mjs";
import { hashToken } from "../src/security.mjs";

const tenantId = "11111111-1111-1111-1111-111111111111";
const warehouseId = "22222222-2222-2222-2222-222222222222";
const productId = "33333333-3333-3333-3333-333333333333";
const sessionToken = "s".repeat(43);
const csrfToken = "c".repeat(43);
const documentId = "44444444-4444-4444-4444-444444444444";
const lineId = "55555555-5555-5555-5555-555555555555";
const batchId = "66666666-6666-6666-6666-666666666666";
const validBody = {
  idempotencyKey: "77777777-7777-4777-8777-777777777777",
  entries: [{ productId, stocks: [{ quantity: "2.125", unitCost: "4.50", mrp: "8.99" }] }],
};

function poolFor({
  permissions = ["stock.read", "adjustments.post", "reports.cost.read"], role = "tenant_owner", session = true,
  scopeAllowed = true, products = [{ id: productId, track_batches: false, allows_fraction: true }],
  existingStock = [], openingRows = [], lockedRows = [], prior = null, priorLines = [], batchConflict = null,
  failAt = null,
} = {}) {
  const statements = [];
  let lineIndex = 0;
  const pool = {
    statements,
    async query(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes("FROM stockroom.sessions s JOIN stockroom.users")) return { rows: session ? [{ session_id: "session-1", user_id: "user-1", csrf_token_hash: hashToken(csrfToken), expires_at: new Date(Date.now() + 60000), idle_expires_at: new Date(Date.now() + 60000), last_seen_at: new Date(), email: "owner@example.com", email_normalized: "owner@example.com", user_status: "active" }] : [], rowCount: session ? 1 : 0 };
      assert.fail(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      return {
        async query(sql, params = []) {
          statements.push({ sql, params });
          if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [], rowCount: 0 };
          if (sql.includes("SELECT m.id AS membership_id, m.role_id, r.key AS role")) return { rows: [{ membership_id: "member-1", role }], rowCount: 1 };
          if (sql.includes("SELECT p.key FROM stockroom.role_permissions")) return { rows: permissions.map((key) => ({ key })), rowCount: permissions.length };
          if (sql.includes("FROM stockroom.warehouses w JOIN stockroom.branches")) return { rows: [{ id: warehouseId, branch_id: "branch-1", status: "active", branch_status: "active" }], rowCount: 1 };
          if (sql.includes("SELECT EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes")) return { rows: [{ allowed: scopeAllowed }], rowCount: 1 };
          if (sql.includes("FROM stockroom.stock_documents d") && sql.includes("JOIN stockroom.stock_document_lines")) return { rows: openingRows, rowCount: openingRows.length };
          if (sql.includes("SELECT product_id FROM stockroom.stock_balances") && !sql.includes("product_id=ANY")) return { rows: lockedRows, rowCount: lockedRows.length };
          if (sql.includes("SELECT pg_advisory_xact_lock")) return { rows: [], rowCount: 1 };
          if (sql.includes("FROM stockroom.stock_documents") && sql.includes("idempotency_key=$2")) return { rows: prior ? [prior] : [], rowCount: prior ? 1 : 0 };
          if (sql.includes("FROM stockroom.stock_document_lines l") && sql.includes("WHERE l.tenant_id=$1 AND l.document_id=$2")) return { rows: priorLines, rowCount: priorLines.length };
          if (sql.includes("FROM stockroom.products p JOIN stockroom.units u") && sql.includes("FOR UPDATE OF p")) return { rows: products, rowCount: products.length };
          if (sql.includes("FROM stockroom.stock_balances WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=ANY")) return { rows: existingStock, rowCount: existingStock.length };
          if (sql.includes("INSERT INTO stockroom.product_batches")) {
            if (batchConflict) return { rows: [], rowCount: 0 };
            return { rows: [{ id: batchId, status: "active", manufactured_on: params[3] ?? null, expires_on: params[4] ?? null, mrp: params[5] ?? null }], rowCount: 1 };
          }
          if (sql.includes("FROM stockroom.product_batches") && sql.includes("lower(batch_number)=lower($3)")) return { rows: batchConflict ? [batchConflict] : [], rowCount: batchConflict ? 1 : 0 };
          if (sql.includes("INSERT INTO stockroom.document_number_sequences")) return { rows: [{ prefix: "OS-", allocated: "1" }], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.stock_documents")) return { rows: [{ id: documentId }], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.stock_document_lines")) return { rows: [{ id: ++lineIndex === 1 ? lineId : `${lineId}-${lineIndex}` }], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.stock_movements")) return { rows: [], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.stock_balances")) return { rows: [], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.stock_valuations")) return { rows: [], rowCount: 1 };
          if (sql.includes("UPDATE stockroom.stock_documents SET updated_at")) return { rows: [], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.audit_events")) {
            if (failAt === "audit") throw new Error("audit database error");
            return { rows: [], rowCount: 1 };
          }
          assert.fail(`Unexpected client query: ${sql}`);
        },
        release() {},
      };
    },
  };
  return pool;
}

async function request(pool, { method = "GET", body, csrf = true, origin = "http://localhost:5173", rawBody, path = `/api/v1/tenants/${tenantId}/warehouses/${warehouseId}/opening-stock` } = {}) {
  const handler = await createHandler(pool, { auth: {
    env: { AUTH_RATE_LIMIT_SECRET: "test-only-secret-that-is-at-least-32-bytes" },
    dummyHash: "test-hash", hashPassword: async () => "test-hash", verifyPassword: async () => false,
  } });
  const payload = rawBody ?? (body === undefined ? null : Buffer.from(JSON.stringify(body)));
  const req = Readable.from(payload === null ? [] : [payload]);
  req.method = method; req.url = path;
  req.headers = { cookie: `stockroom_session=${sessionToken}${csrf ? `; stockroom_csrf=${csrfToken}` : ""}`, ...(method === "POST" ? { origin, "content-type": "application/json", ...(csrf ? { "x-csrf-token": csrfToken } : {}) } : {}) };
  req.socket = { remoteAddress: "127.0.0.1" };
  const res = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers); }, end(text) { this.body = text; } };
  await handler(req, res);
  return res;
}

function parsed(res) { return JSON.parse(res.body); }

test("opening stock GET is location-scoped and hides costs without the cost permission", async () => {
  const pool = poolFor({
    role: "warehouse_operator", permissions: ["stock.read"],
    openingRows: [{ stock_id: lineId, product_id: productId, quantity: "2.000", unit_cost: "4.5000", mrp: "8.9900", batch_number: null, manufactured_on: null, expires_on: null }],
    lockedRows: [{ product_id: productId }],
  });
  const res = await request(pool);
  assert.equal(res.status, 200);
  assert.deepEqual(parsed(res), {
    stocks: [{ id: lineId, productId, warehouseId, quantity: 2, mrp: 8.99 }],
    lockedProductIds: [productId], canReadCosts: false,
  });
  assert.equal(pool.statements.some(({ sql, params }) => sql.includes("membership_warehouse_scopes") && params.includes(warehouseId)), true);
});

test("opening stock reads require active session, stock permission, and location scope", async () => {
  assert.equal((await request(poolFor({ session: false }))).status, 401);
  assert.equal((await request(poolFor({ permissions: ["adjustments.post"] }))).status, 404);
  assert.equal((await request(poolFor({ role: "warehouse_operator", scopeAllowed: false }))).status, 404);
});

test("opening stock posting requires same-origin CSRF and adjustment permission", async () => {
  assert.equal((await request(poolFor(), { method: "POST", body: validBody, csrf: false })).status, 403);
  assert.equal((await request(poolFor(), { method: "POST", body: validBody, origin: "https://attacker.invalid" })).status, 403);
  assert.equal((await request(poolFor({ permissions: ["stock.read"] }), { method: "POST", body: validBody })).status, 404);
  assert.equal((await request(poolFor({ role: "warehouse_operator", scopeAllowed: false }), { method: "POST", body: validBody })).status, 404);
});

test("opening stock rejects malformed, duplicate, empty, and excessive rows", async (t) => {
  const invalid = [
    ["bad idempotency key", { ...validBody, idempotencyKey: "nope" }],
    ["no entries", { ...validBody, entries: [] }],
    ["duplicate product", { ...validBody, entries: [...validBody.entries, ...validBody.entries] }],
    ["non-array lots", { ...validBody, entries: [{ productId, stocks: {} }] }],
    ["zero quantity", { ...validBody, entries: [{ productId, stocks: [{ quantity: "0" }] }] }],
    ["negative quantity", { ...validBody, entries: [{ productId, stocks: [{ quantity: "-1" }] }] }],
    ["quantity scale", { ...validBody, entries: [{ productId, stocks: [{ quantity: "1.0001" }] }] }, ["stock.read", "adjustments.post"]],
    ["unit cost scale", { ...validBody, entries: [{ productId, stocks: [{ quantity: "1", unitCost: "1.00001" }] }] }],
    ["MRP scale", { ...validBody, entries: [{ productId, stocks: [{ quantity: "1", mrp: "1.00001" }] }] }],
    ["unknown row field", { ...validBody, entries: [{ productId, stocks: [{ quantity: "1", tenantId }] }] }],
    ["invalid date", { ...validBody, entries: [{ productId, stocks: [{ quantity: "1", batchNumber: "B1", manufacturedAt: "2026-02-30" }] }] }],
    ["expiry before manufacture", { ...validBody, entries: [{ productId, stocks: [{ quantity: "1", batchNumber: "B1", manufacturedAt: "2026-02-02", expiresAt: "2026-02-01" }] }] }, [{ id: productId, track_batches: true, allows_fraction: true }]],
    ["fraction for whole unit", { ...validBody, entries: [{ productId, stocks: [{ quantity: "1.5" }] }] }, [{ id: productId, track_batches: false, allows_fraction: false }]],
    ["tracked product missing batch", { ...validBody, entries: [{ productId, stocks: [{ quantity: "1" }] }] }, [{ id: productId, track_batches: true, allows_fraction: true }]],
    ["batch on untracked product", { ...validBody, entries: [{ productId, stocks: [{ quantity: "1", batchNumber: "B1" }] }] }],
    ["duplicate batch number ignoring case", { ...validBody, entries: [{ productId, stocks: [{ quantity: "1", batchNumber: "B1" }, { quantity: "2", batchNumber: "b1" }] }] }, [{ id: productId, track_batches: true, allows_fraction: true }]],
  ];
  for (const [label, body, productsOrPermissions] of invalid) await t.test(label, async () => {
    const options = Array.isArray(productsOrPermissions) && productsOrPermissions[0]?.id ? { products: productsOrPermissions } : {};
    const res = await request(poolFor(options), { method: "POST", body });
    assert.equal(res.status, 400, res.body);
  });
  const tooMany = { ...validBody, entries: [{ productId, stocks: Array.from({ length: 501 }, () => ({ quantity: "1" })) }] };
  assert.equal((await request(poolFor(), { method: "POST", body: tooMany })).status, 400);
});

test("valid unbatched opening stock posts one document, movement, balance, valuation, and audit atomically", async () => {
  const pool = poolFor();
  const res = await request(pool, { method: "POST", body: validBody });
  assert.equal(res.status, 201, res.body);
  assert.deepEqual(parsed(res).stocks, [{ id: lineId, productId, warehouseId, quantity: 2.125, unitCost: 4.5, mrp: 8.99 }]);
  assert.equal(parsed(res).documentNumber, "OS-000001");
  const insertDocument = pool.statements.find(({ sql }) => sql.includes("INSERT INTO stockroom.stock_documents"));
  assert.deepEqual(insertDocument.params, [tenantId, "OS-000001", warehouseId, validBody.idempotencyKey, "user-1"]);
  const line = pool.statements.find(({ sql }) => sql.includes("INSERT INTO stockroom.stock_document_lines"));
  assert.equal(line.params[5], "2.125"); assert.equal(line.params[6], "4.5");
  const movement = pool.statements.find(({ sql }) => sql.includes("INSERT INTO stockroom.stock_movements"));
  assert.match(movement.sql, /\(\$2::uuid\)::text/);
  assert.equal(pool.statements.some(({ sql }) => sql.includes("INSERT INTO stockroom.stock_balances")), true);
  assert.equal(pool.statements.some(({ sql }) => sql.includes("INSERT INTO stockroom.stock_valuations")), true);
  assert.equal(pool.statements.some(({ sql }) => sql.includes("'stock.opening_posted'")), true);
  assert.equal(pool.statements.some(({ sql }) => sql === "COMMIT"), true);
});

test("unknown cost is omitted from valuation and cost fields are hidden from callers without permission", async () => {
  const pool = poolFor({ permissions: ["stock.read", "adjustments.post"] });
  const res = await request(pool, { method: "POST", body: { ...validBody, entries: [{ productId, stocks: [{ quantity: "1" }] }] } });
  assert.equal(res.status, 201, res.body);
  assert.deepEqual(parsed(res).stocks, [{ id: lineId, productId, warehouseId, quantity: 1 }]);
  assert.equal(pool.statements.some(({ sql }) => sql.includes("INSERT INTO stockroom.stock_valuations")), false);

  const denied = await request(poolFor({ permissions: ["stock.read", "adjustments.post"] }), { method: "POST", body: validBody });
  assert.equal(denied.status, 404);
});

test("batch opening stock records batch dates, MRP, movement, and per-batch balance", async () => {
  const pool = poolFor({ products: [{ id: productId, track_batches: true, allows_fraction: false }] });
  const body = { ...validBody, entries: [{ productId, stocks: [{ quantity: "4", unitCost: "2.1234", mrp: "3.50", batchNumber: "LOT-A", manufacturedAt: "2026-01-01", expiresAt: "2027-01-01" }] }] };
  const res = await request(pool, { method: "POST", body });
  assert.equal(res.status, 201, res.body);
  assert.deepEqual(parsed(res).stocks[0], { id: lineId, productId, warehouseId, quantity: 4, unitCost: 2.1234, mrp: 3.5, batchNumber: "LOT-A", manufacturedAt: "2026-01-01", expiresAt: "2027-01-01" });
  const batch = pool.statements.find(({ sql }) => sql.includes("INSERT INTO stockroom.product_batches"));
  assert.deepEqual(batch.params.slice(2), ["LOT-A", "2026-01-01", "2027-01-01", "3.5"]);
  const balance = pool.statements.find(({ sql }) => sql.includes("INSERT INTO stockroom.stock_balances"));
  assert.match(balance.sql, /product_batch_id IS NOT NULL/);
});

test("opening stock rejects products that already have stock or conflicting batch details", async () => {
  const stocked = await request(poolFor({ existingStock: [{ product_id: productId }] }), { method: "POST", body: validBody });
  assert.equal(stocked.status, 409);
  assert.deepEqual(parsed(stocked), { error: "opening_stock_exists" });
  const batchConflict = await request(poolFor({ products: [{ id: productId, track_batches: true, allows_fraction: true }], batchConflict: { id: batchId, status: "active", manufactured_on: "2025-01-01", expires_on: null, mrp: "9.00" } }), {
    method: "POST", body: { ...validBody, entries: [{ productId, stocks: [{ quantity: "1", batchNumber: "LOT-A", mrp: "8.00" }] }] },
  });
  assert.equal(batchConflict.status, 409);
  assert.deepEqual(parsed(batchConflict), { error: "batch_conflict" });
});

test("identical retries return the original document; a changed payload or key collision is rejected", async () => {
  const prior = { id: documentId, document_number: "OS-000001", document_type: "opening_stock", status: "posted", warehouse_id: warehouseId };
  const line = { stock_id: lineId, product_id: productId, quantity: "2.125", unit_cost: "4.5", mrp: "8.99", batch_number: null, manufactured_on: null, expires_on: null };
  const replay = await request(poolFor({ prior, priorLines: [line] }), { method: "POST", body: validBody });
  assert.equal(replay.status, 200, replay.body);
  assert.equal(parsed(replay).documentId, documentId);
  const changed = await request(poolFor({ prior, priorLines: [line] }), { method: "POST", body: { ...validBody, entries: [{ productId, stocks: [{ ...validBody.entries[0].stocks[0], quantity: "3" }] }] } });
  assert.equal(changed.status, 409);
  assert.deepEqual(parsed(changed), { error: "idempotency_conflict" });
  const otherDoc = await request(poolFor({ prior: { ...prior, document_type: "adjustment" } }), { method: "POST", body: validBody });
  assert.equal(otherDoc.status, 409);
});

test("an audit failure rolls back the complete opening stock post", async () => {
  const pool = poolFor({ failAt: "audit" });
  const res = await request(pool, { method: "POST", body: validBody });
  assert.equal(res.status, 503);
  assert.deepEqual(parsed(res), { error: "service_unavailable" });
  assert.equal(pool.statements.some(({ sql }) => sql === "ROLLBACK"), true);
  assert.equal(pool.statements.some(({ sql }) => sql === "COMMIT"), false);
});

test("oversized opening stock payloads fail before database access", async () => {
  const pool = poolFor();
  const payload = Buffer.from(JSON.stringify({ idempotencyKey: validBody.idempotencyKey, entries: [{ padding: "x".repeat(300000) }] }));
  const res = await request(pool, { method: "POST", rawBody: payload });
  assert.equal(res.status, 413);
  assert.deepEqual(parsed(res), { error: "request_too_large" });
  assert.equal(pool.statements.some(({ sql }) => sql.includes("FROM stockroom.sessions")), true);
  assert.equal(pool.statements.some(({ sql }) => sql === "BEGIN"), false);
});
