import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { createHandler } from "../src/app.mjs";
import { hashToken } from "../src/security.mjs";

const tenantId = "11111111-1111-1111-1111-111111111111";
const branchId = "22222222-2222-2222-2222-222222222222";
const warehouseId = "33333333-3333-3333-3333-333333333333";
const sessionToken = "s".repeat(43);
const csrfToken = "c".repeat(43);

function response() {
  return { headers: {}, setHeader(name, value) { this.headers[name] = value; }, writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers); }, end(body) { this.body = body; } };
}

function locationPool({ permissions = [{ key: "locations.manage" }], role = "tenant_owner", scopeAllowed = true, branchStatus = "active", warehouseStatus = "active", branchHasActiveWarehouses = false, otherActiveWarehouse = true, hasStock = false, failBranchInsert = false, failAudit = false } = {}) {
  const state = { branchStatus, warehouseStatus, branches: [], warehouses: [], audits: [], committed: false, rolledBack: false };
  const pool = {
    state,
    async query(sql) {
      if (sql.includes("FROM stockroom.sessions s JOIN stockroom.users")) return { rows: [{ session_id: "session-1", user_id: "user-1", csrf_token_hash: hashToken(csrfToken), last_seen_at: new Date(), email: "owner@example.com", email_normalized: "owner@example.com", user_status: "active" }], rowCount: 1 };
      assert.fail(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      const pending = { branchStatus: state.branchStatus, warehouseStatus: state.warehouseStatus, branches: [], warehouses: [], audits: [] };
      return {
        async query(sql, params = []) {
          if (sql === "BEGIN") return { rows: [], rowCount: 0 };
          if (sql === "COMMIT") { state.branchStatus = pending.branchStatus; state.warehouseStatus = pending.warehouseStatus; state.branches.push(...pending.branches); state.warehouses.push(...pending.warehouses); state.audits.push(...pending.audits); state.committed = true; return { rows: [], rowCount: 0 }; }
          if (sql === "ROLLBACK") { state.rolledBack = true; return { rows: [], rowCount: 0 }; }
          if (sql.includes("SELECT id FROM stockroom.tenants")) return { rows: [{ id: tenantId }], rowCount: 1 };
          if (sql.includes("AS used FROM stockroom.tenants")) return { rows: [{ plan_key: "business", used: 1 }], rowCount: 1 };
          if (sql.includes("SELECT m.id AS membership_id, m.role_id, r.key AS role")) return { rows: [{ membership_id: "member-1", role }], rowCount: 1 };
          if (sql.includes("SELECT p.key FROM stockroom.role_permissions")) return { rows: permissions, rowCount: permissions.length };
          if (sql.includes("SELECT EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes")) return { rows: [{ allowed: scopeAllowed }], rowCount: 1 };
          if (sql.startsWith("SELECT id,status FROM stockroom.branches")) return { rows: [{ id: branchId, status: pending.branchStatus }], rowCount: 1 };
          if (sql.startsWith("SELECT id,name,code,address,status FROM stockroom.branches")) return { rows: [{ id: branchId, name: "Main", code: "M", address: null, status: pending.branchStatus }], rowCount: 1 };
          if (sql.includes("FROM stockroom.warehouses w JOIN stockroom.branches b") && sql.includes("FOR UPDATE OF b,w")) return { rows: [{ id: warehouseId, branch_id: branchId, name: "Store", code: "S", address: null, status: pending.warehouseStatus, branch_status: pending.branchStatus }], rowCount: 1 };
          if (sql.startsWith("INSERT INTO stockroom.branches")) {
            if (failBranchInsert) throw Object.assign(new Error("duplicate"), { code: "23505" });
            const row = { id: "44444444-4444-4444-4444-444444444444", name: params[1], code: params[2], address: params[3], status: "active" };
            pending.branches.push(row); return { rows: [row], rowCount: 1 };
          }
          if (sql.startsWith("INSERT INTO stockroom.warehouses")) {
            const row = { id: "55555555-5555-5555-5555-555555555555", branch_id: params[1], name: params[2], code: params[3], address: params[4], status: "active" };
            pending.warehouses.push(row); return { rows: [row], rowCount: 1 };
          }
          if (sql.includes("AS present") && sql.includes("FROM stockroom.warehouses WHERE")) return { rows: [{ present: branchHasActiveWarehouses }], rowCount: 1 };
          if (sql.includes("AS present") && sql.includes("stockroom.stock_balances")) return { rows: [{ present: hasStock }], rowCount: 1 };
          if (sql.includes("AS present") && sql.includes("w.branch_id<>$2")) return { rows: [{ present: otherActiveWarehouse }], rowCount: 1 };
          if (sql.includes("AS present") && sql.includes("w.id<>$2")) return { rows: [{ present: otherActiveWarehouse }], rowCount: 1 };
          if (sql.startsWith("UPDATE stockroom.branches")) {
            pending.branchStatus = params[2];
            return { rows: [{ id: branchId, name: "Main", code: "M", address: null, status: pending.branchStatus }], rowCount: 1 };
          }
          if (sql.startsWith("UPDATE stockroom.warehouses")) {
            pending.warehouseStatus = params[3];
            return { rows: [{ id: warehouseId, branch_id: branchId, name: "Store", code: "S", address: null, status: pending.warehouseStatus }], rowCount: 1 };
          }
          if (sql.startsWith("INSERT INTO stockroom.audit_events")) {
            if (failAudit) throw Object.assign(new Error("audit failed"), { code: "XX000" });
            pending.audits.push({ action: params[2], type: params[3], id: params[4] }); return { rows: [], rowCount: 1 };
          }
          assert.fail(`Unexpected client query: ${sql}`);
        },
        release() {},
      };
    },
  };
  return pool;
}

async function mutate(pool, method, path, body, { csrf = true } = {}) {
  const handler = await createHandler(pool, { auth: { env: { AUTH_RATE_LIMIT_SECRET: "test-only-secret-that-is-at-least-32-bytes" } } });
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method; req.url = path;
  req.headers = { cookie: `stockroom_session=${sessionToken}; stockroom_csrf=${csrfToken}`, origin: "http://localhost:5173", "content-type": "application/json", ...(csrf ? { "x-csrf-token": csrfToken } : {}) };
  req.socket = { remoteAddress: "127.0.0.1" };
  const res = response(); await handler(req, res); return res;
}

const root = `/api/v1/tenants/${tenantId}`;

test("branch creation validates, normalizes, persists, and audits the saved branch", async () => {
  const pool = locationPool();
  const res = await mutate(pool, "POST", `${root}/branches`, { name: "  West branch  ", code: " west-1 ", address: "  12 Main road  " });
  assert.equal(res.status, 201);
  assert.deepEqual(JSON.parse(res.body).branch, { id: "44444444-4444-4444-4444-444444444444", name: "West branch", code: "WEST-1", address: "12 Main road", active: true, warehouses: [] });
  assert.deepEqual(pool.state.audits, [{ action: "location.branch_created", type: "branch", id: "44444444-4444-4444-4444-444444444444" }]);
  assert.equal(pool.state.committed, true);
});

test("location creation rejects malformed fields, missing CSRF, and missing permission", async () => {
  assert.equal((await mutate(locationPool(), "POST", `${root}/branches`, { name: "x", extra: true })).status, 400);
  assert.equal((await mutate(locationPool(), "POST", `${root}/branches`, { name: "West", code: "bad code" })).status, 400);
  assert.equal((await mutate(locationPool(), "POST", `${root}/branches`, { name: "West" }, { csrf: false })).status, 403);
  const noPermission = await mutate(locationPool({ permissions: [] }), "POST", `${root}/branches`, { name: "West" });
  assert.equal(noPermission.status, 404);
});

test("branch creation maps uniqueness conflicts to a safe conflict response", async () => {
  const pool = locationPool({ failBranchInsert: true });
  const res = await mutate(pool, "POST", `${root}/branches`, { name: "Main" });
  assert.equal(res.status, 409);
  assert.deepEqual(JSON.parse(res.body), { error: "conflict" });
  assert.equal(pool.state.rolledBack, true);
});

test("warehouse creation requires an active branch and persists under its tenant", async () => {
  const pool = locationPool();
  const res = await mutate(pool, "POST", `${root}/branches/${branchId}/warehouses`, { name: "Back room", code: " wh-2 " });
  assert.equal(res.status, 201);
  assert.deepEqual(JSON.parse(res.body).warehouse, { id: "55555555-5555-5555-5555-555555555555", name: "Back room", code: "WH-2", active: true });
  assert.equal(pool.state.warehouses.length, 1);
  const inactive = await mutate(locationPool({ branchStatus: "archived" }), "POST", `${root}/branches/${branchId}/warehouses`, { name: "Back room" });
  assert.equal(inactive.status, 409);
  assert.deepEqual(JSON.parse(inactive.body), { error: "branch_inactive" });
});

test("branch archive requires archived child warehouses and another active warehouse", async () => {
  const path = `${root}/branches/${branchId}`;
  const hasChild = await mutate(locationPool({ branchHasActiveWarehouses: true }), "PATCH", path, { status: "archived" });
  assert.equal(hasChild.status, 409); assert.deepEqual(JSON.parse(hasChild.body), { error: "branch_has_active_warehouses" });
  const lastLocation = await mutate(locationPool({ otherActiveWarehouse: false }), "PATCH", path, { status: "archived" });
  assert.equal(lastLocation.status, 409); assert.deepEqual(JSON.parse(lastLocation.body), { error: "last_active_warehouse" });
  const archived = await mutate(locationPool(), "PATCH", path, { status: "archived" });
  assert.equal(archived.status, 200); assert.equal(JSON.parse(archived.body).branch.active, false);
  const reactivated = await mutate(locationPool({ branchStatus: "archived" }), "PATCH", path, { status: "active" });
  assert.equal(reactivated.status, 200); assert.equal(JSON.parse(reactivated.body).branch.active, true);
});

test("warehouse archive protects stock and the final active warehouse; reactivation needs an active branch", async () => {
  const path = `${root}/branches/${branchId}/warehouses/${warehouseId}`;
  const stocked = await mutate(locationPool({ hasStock: true }), "PATCH", path, { status: "archived" });
  assert.equal(stocked.status, 409); assert.deepEqual(JSON.parse(stocked.body), { error: "location_has_stock" });
  const last = await mutate(locationPool({ otherActiveWarehouse: false }), "PATCH", path, { status: "archived" });
  assert.equal(last.status, 409); assert.deepEqual(JSON.parse(last.body), { error: "last_active_warehouse" });
  const archived = await mutate(locationPool(), "PATCH", path, { status: "archived" });
  assert.equal(archived.status, 200); assert.equal(JSON.parse(archived.body).warehouse.active, false);
  const reactivated = await mutate(locationPool({ warehouseStatus: "archived" }), "PATCH", path, { status: "active" });
  assert.equal(reactivated.status, 200); assert.equal(JSON.parse(reactivated.body).warehouse.active, true);
  const parentArchived = await mutate(locationPool({ branchStatus: "archived", warehouseStatus: "archived" }), "PATCH", path, { status: "active" });
  assert.equal(parentArchived.status, 409); assert.deepEqual(JSON.parse(parentArchived.body), { error: "branch_inactive" });
});

test("scoped managers cannot create tenant branches or mutate locations outside their assigned scope", async () => {
  const branchCreation = await mutate(locationPool({ role: "branch_manager" }), "POST", `${root}/branches`, { name: "Restricted" });
  assert.equal(branchCreation.status, 403);
  const outOfScope = await mutate(locationPool({ role: "branch_manager", scopeAllowed: false }), "PATCH", `${root}/branches/${branchId}`, { status: "archived" });
  assert.equal(outOfScope.status, 404);
});

test("location mutation rolls back status changes when audit persistence fails", async () => {
  const pool = locationPool({ failAudit: true });
  const res = await mutate(pool, "PATCH", `${root}/branches/${branchId}`, { status: "archived" });
  assert.equal(res.status, 503);
  assert.equal(pool.state.branchStatus, "active");
  assert.equal(pool.state.rolledBack, true);
});
