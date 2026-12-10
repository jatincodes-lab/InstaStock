import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { createHandler } from "../src/app.mjs";
import { hashToken } from "../src/security.mjs";

const tenantId = "11111111-1111-1111-1111-111111111111";
const sessionToken = "s".repeat(43);
const csrfToken = "c".repeat(43);
const createdRow = {
  id: "22222222-2222-2222-2222-222222222222", sku: "SKU-0123456789ABCDEF", name: "Packing tape", unit_id: "unit-1",
  unit: "Piece", tax_treatment: "taxable", hsn_code: "4811", gst_rate: "18.00", cess_rate: "0.29", track_batches: true, category_id: null,
};

function poolFor({ permissions = ["catalog.read", "catalog.manage"], membership = true, productRows = [createdRow], stockRows = [], insertError = null, insertConflict = false, conflictRow = createdRow, auditError = null, session = true } = {}) {
  const statements = [];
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
          if (sql.includes("SELECT id FROM stockroom.tenants WHERE id=$1 AND status='active' FOR UPDATE")) return { rows: [{ id: tenantId }], rowCount: 1 };
          if (sql.includes("AS used FROM stockroom.tenants")) return { rows: [{ plan_key: "business", used: 0 }], rowCount: 1 };
          if (sql.includes("SELECT m.id AS membership_id, m.role_id, r.key AS role")) return { rows: membership ? [{ membership_id: "member-1", role: "tenant_owner" }] : [], rowCount: membership ? 1 : 0 };
          if (sql.includes("SELECT p.key FROM stockroom.role_permissions")) return { rows: permissions.map((key) => ({ key })), rowCount: permissions.length };
          if (sql.includes("SELECT 1 FROM stockroom.products WHERE tenant_id=$1 AND lower(sku)=lower($2)")) return { rows: [], rowCount: 0 };
          if (sql.includes("SELECT b.product_id,b.warehouse_id,sum(b.quantity)")) return { rows: stockRows, rowCount: stockRows.length };
          if (sql.includes("SELECT s.product_id,s.warehouse_id,s.reorder_point::text")) return { rows: [], rowCount: 0 };
          if (sql.includes("FROM stockroom.products p") && sql.includes("ORDER BY p.name,p.id")) return { rows: productRows, rowCount: productRows.length };
          if (sql.includes("SELECT name,allows_fraction AS \"allowsFraction\" FROM stockroom.units")) return { rows: [], rowCount: 0 };
          if (sql.includes("FROM stockroom.product_categories c LEFT JOIN stockroom.product_categories parent")) return { rows: [], rowCount: 0 };
          if (sql.includes("FROM stockroom.products p JOIN stockroom.units")) return { rows: [conflictRow], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.product_import_batches")) return { rows: [{ idempotency_key: params[1] }], rowCount: 1 };
          if (sql.includes("SELECT id,name,parent_id,status FROM stockroom.product_categories WHERE tenant_id=$1 FOR SHARE")) return { rows: [], rowCount: 0 };
          if (sql.includes("INSERT INTO stockroom.product_categories")) return { rows: [{ id: "33333333-3333-3333-3333-333333333333", name: params[2], parent_id: params[1], status: "active" }], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.units(code,name,allows_fraction,tenant_id)")) return { rows: [{ id: "unit-carton", code: params[0], name: params[1], allows_fraction: params[2], tenant_id: params[3] }], rowCount: 1 };
          if (sql.includes("UPDATE stockroom.product_import_batches SET result=")) return { rows: [], rowCount: 1 };
          if (sql.includes("INSERT INTO stockroom.products")) {
            if (insertError) throw insertError;
            if (insertConflict) return { rows: [], rowCount: 0 };
            return { rows: [{ ...createdRow, sku: params[1], name: params[2], unit: undefined, tax_treatment: params[4], hsn_code: params[5], gst_rate: params[6], cess_rate: params[7], track_batches: params[8], category_id: params[9] }], rowCount: 1 };
          }
          if (sql.includes("FROM stockroom.units WHERE tenant_id IS NULL AND code=$1")) return { rows: [{ id: "unit-1", code: "piece", name: "Piece", allows_fraction: false, tenant_id: null }], rowCount: 1 };
          if (sql.includes("FROM stockroom.units WHERE tenant_id=$1 AND lower(btrim(name))")) return { rows: [], rowCount: 0 };
          if (sql.includes("INSERT INTO stockroom.audit_events")) { if (auditError) throw auditError; return { rows: [], rowCount: 1 }; }
          assert.fail(`Unexpected client query: ${sql}`);
        },
        release() {},
      };
    },
  };
  return pool;
}

async function request(pool, { method = "GET", body, csrf = true, origin = "http://localhost:5173", tenant = tenantId, contentType = "application/json", path = "products" } = {}) {
  const handler = await createHandler(pool, { auth: {
    env: { AUTH_RATE_LIMIT_SECRET: "test-only-secret-that-is-at-least-32-bytes" },
    dummyHash: "test-hash", hashPassword: async () => "test-hash", verifyPassword: async () => false,
  } });
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.url = `/api/v1/tenants/${tenant}/${path}`;
  req.headers = {
    cookie: `stockroom_session=${sessionToken}${csrf ? `; stockroom_csrf=${csrfToken}` : ""}`,
    ...(method === "POST" ? { origin, "content-type": contentType, ...(csrf ? { "x-csrf-token": csrfToken } : {}) } : {}),
  };
  req.socket = { remoteAddress: "127.0.0.1" };
  const res = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers); }, end(bodyText) { this.body = bodyText; } };
  await handler(req, res);
  return res;
}

const validInput = { sku: "SKU-0123456789ABCDEF", name: " Packing tape ", unit: "Piece", trackBatches: true, taxTreatment: "taxable", hsnCode: "4811", gstRate: 18, cess: 0.29 };

test("product list is tenant-authorized, active catalog data only, and mapped for the client", async () => {
  const pool = poolFor();
  const res = await request(pool);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { products: [{ id: createdRow.id, sku: createdRow.sku, name: createdRow.name, unit: "Piece", taxTreatment: "taxable", hsnCode: "4811", gstRate: 18, cess: 0.29, trackBatches: true, categoryId: null, categoryName: null, parentCategoryName: null, stockByLocation: [], reorderPointsByLocation: [] }], units: [] });
  const listQuery = pool.statements.find(({ sql }) => sql.includes("FROM stockroom.products p"));
  assert.deepEqual(listQuery.params, [tenantId]);
  assert.match(listQuery.sql, /p\.status='active'/);
});

test("product access returns the same not-found response for missing membership or permission", async () => {
  assert.equal((await request(poolFor({ session: false }))).status, 401);
  assert.equal((await request(poolFor({ membership: false }))).status, 404);
  assert.equal((await request(poolFor({ permissions: ["catalog.manage"] }))).status, 404);
});

test("product stock totals only include warehouses within the membership scope", async () => {
  const pool = poolFor({
    permissions: ["catalog.read", "stock.read"],
    stockRows: [{ product_id: createdRow.id, warehouse_id: "warehouse-in-scope", quantity: "3.250" }],
  });
  const res = await request(pool);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body).products[0].stockByLocation, [{ id: `${createdRow.id}:warehouse-in-scope`, productId: createdRow.id, warehouseId: "warehouse-in-scope", quantity: 3.25 }]);
  const query = pool.statements.find(({ sql }) => sql.includes("SELECT b.product_id,b.warehouse_id"));
  assert.match(query.sql, /membership_branch_scopes/);
  assert.match(query.sql, /membership_warehouse_scopes/);
});

test("product create requires same-origin session CSRF and catalog manage permission", async () => {
  assert.equal((await request(poolFor(), { method: "POST", body: validInput, csrf: false })).status, 403);
  assert.equal((await request(poolFor(), { method: "POST", body: validInput, origin: "https://attacker.example" })).status, 403);
  assert.equal((await request(poolFor({ permissions: ["catalog.read"] }), { method: "POST", body: validInput })).status, 404);
});

test("product create validates names, SKU, unit, treatment, rates, and HSN at the API boundary", async (t) => {
  const invalidCases = [
    ["blank name", { ...validInput, name: "  " }, "name"],
    ["overlong name", { ...validInput, name: "x".repeat(151) }, "name"],
    ["control characters", { ...validInput, name: "bad\nname" }, "name"],
    ["invalid SKU", { ...validInput, sku: "sku user entered" }, "sku"],
    ["unknown unit", { ...validInput, unit: "Carton" }, "unit"],
    ["nonboolean batch option", { ...validInput, trackBatches: "yes" }, "trackBatches"],
    ["unknown tax treatment", { ...validInput, taxTreatment: "zero-rated" }, "taxTreatment"],
    ["missing taxable rate", { ...validInput, gstRate: undefined }, "gstRate"],
    ["too many rate decimals", { ...validInput, gstRate: 18.123 }, "gstRate"],
    ["out of range cess", { ...validInput, cess: 100.01 }, "cess"],
    ["malformed HSN", { ...validInput, hsnCode: "A811" }, "hsnCode"],
    ["HSN on a non-taxable product", { ...validInput, taxTreatment: "exempt" }, "gstRate"],
    ["unknown input key", { ...validInput, tenantId: "other-tenant" }, undefined],
  ];
  for (const [label, body, field] of invalidCases) await t.test(label, async () => {
    const res = await request(poolFor(), { method: "POST", body });
    assert.equal(res.status, 400);
    if (field) assert.ok(JSON.parse(res.body).fields[field]);
  });
});

test("product create persists normalized values and audit event atomically", async () => {
  const pool = poolFor();
  const res = await request(pool, { method: "POST", body: validInput });
  assert.equal(res.status, 201, res.body);
  const result = JSON.parse(res.body).product;
  assert.equal(result.name, "Packing tape");
  assert.equal(result.unit, "Piece");
  assert.equal(result.gstRate, 18);
  assert.deepEqual(result.stockByLocation, []);
  const insert = pool.statements.find(({ sql }) => sql.includes("INSERT INTO stockroom.products"));
  assert.deepEqual(insert.params.slice(0, 5), [tenantId, validInput.sku, "Packing tape", "unit-1", "taxable"]);
  assert.equal(pool.statements.some(({ sql }) => sql.includes("'product.created'")), true);
  assert.equal(pool.statements.some(({ sql }) => sql === "COMMIT"), true);
});

test("SKU uniqueness conflicts roll back and return a stable conflict response", async () => {
  const error = Object.assign(new Error("duplicate"), { code: "23505", constraint: "products_sku_uq" });
  const pool = poolFor({ insertError: error });
  const res = await request(pool, { method: "POST", body: validInput });
  assert.equal(res.status, 409);
  assert.deepEqual(JSON.parse(res.body), { error: "sku_conflict" });
  assert.equal(pool.statements.some(({ sql }) => sql === "ROLLBACK"), true);
  assert.equal(pool.statements.some(({ sql }) => sql.includes("INSERT INTO stockroom.audit_events")), false);
});

test("repeated identical product creation is idempotent after a lost response", async () => {
  const pool = poolFor({ insertConflict: true });
  const res = await request(pool, { method: "POST", body: validInput });
  assert.equal(res.status, 201);
  assert.equal(JSON.parse(res.body).product.id, createdRow.id);
  assert.equal(pool.statements.some(({ sql }) => sql.includes("INSERT INTO stockroom.audit_events")), false);
  assert.equal(pool.statements.some(({ sql }) => sql === "COMMIT"), true);
});

test("an occupied SKU with different product data remains a conflict", async () => {
  const pool = poolFor({ insertConflict: true, conflictRow: { ...createdRow, name: "Other item" } });
  const res = await request(pool, { method: "POST", body: validInput });
  assert.equal(res.status, 409);
  assert.deepEqual(JSON.parse(res.body), { error: "sku_conflict" });
  assert.equal(pool.statements.some(({ sql }) => sql === "ROLLBACK"), true);
});

test("product write rolls back if its audit record cannot be persisted", async () => {
  const pool = poolFor({ auditError: new Error("database unavailable") });
  const res = await request(pool, { method: "POST", body: validInput });
  assert.equal(res.status, 503);
  assert.deepEqual(JSON.parse(res.body), { error: "service_unavailable" });
  assert.equal(pool.statements.some(({ sql }) => sql === "ROLLBACK"), true);
  assert.equal(pool.statements.some(({ sql }) => sql === "COMMIT"), false);
});

test("product create rejects wrong content type and malformed JSON", async () => {
  assert.equal((await request(poolFor(), { method: "POST", body: validInput, contentType: "text/plain" })).status, 415);
  const handler = await createHandler(poolFor(), { auth: { env: { AUTH_RATE_LIMIT_SECRET: "test-only-secret-that-is-at-least-32-bytes" }, dummyHash: "test-hash", hashPassword: async () => "test-hash", verifyPassword: async () => false } });
  const req = Readable.from([Buffer.from("{")]); req.method = "POST"; req.url = `/api/v1/tenants/${tenantId}/products`; req.headers = { cookie: `stockroom_session=${sessionToken}; stockroom_csrf=${csrfToken}`, origin: "http://localhost:5173", "content-type": "application/json", "x-csrf-token": csrfToken }; req.socket = { remoteAddress: "127.0.0.1" };
  const res = { setHeader() {}, writeHead(status) { this.status = status; }, end(text) { this.body = text; } };
  await handler(req, res);
  assert.equal(res.status, 400);
});

test("product import creates missing categories and tenant units atomically", async () => {
  const pool = poolFor();
  const res = await request(pool, {
    method: "POST",
    path: "products/import",
    body: {
      idempotencyKey: "44444444-4444-4444-4444-444444444444",
      rows: [{ sku: "IMPORT-1", name: "Carton item", unit: "Carton", trackBatches: false, categoryName: "New category", subcategoryName: "", taxTreatment: null, hsnCode: null, gstRate: null, cess: null }],
      unitDefinitions: [{ name: "Carton", allowsFraction: false }],
    },
  });
  assert.equal(res.status, 201, res.body);
  assert.equal(JSON.parse(res.body).importedCount, 1);
  assert.equal(pool.statements.some(({ sql }) => sql.includes("INSERT INTO stockroom.product_categories")), true);
  assert.equal(pool.statements.some(({ sql }) => sql.includes("INSERT INTO stockroom.units(code,name,allows_fraction,tenant_id)")), true);
  assert.equal(pool.statements.some(({ sql }) => sql.includes("UPDATE stockroom.product_import_batches SET result=")), true);
  assert.equal(pool.statements.some(({ sql }) => sql === "COMMIT"), true);
});
