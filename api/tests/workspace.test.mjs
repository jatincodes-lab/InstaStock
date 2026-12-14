import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { createHandler } from "../src/app.mjs";
import { hashToken } from "../src/security.mjs";
const sessionToken = "s".repeat(43);
const csrfToken = "test-csrf-token";
const tenantId = "11111111-1111-1111-1111-111111111111";
const member = { membership_id: "member-1", role: "tenant_owner" };
const branches = [
  { id: "branch-1", name: "Main", code: "M", address: null, status: "active" },
  { id: "branch-old", name: "Old", code: null, address: null, status: "archived" },
];
const warehouses = [
  { id: "warehouse-1", branch_id: "branch-1", name: "Store", code: "S", address: null, status: "active" },
  { id: "warehouse-old", branch_id: "branch-1", name: "Old store", code: null, address: null, status: "archived" },
];

function response() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers); },
    end(body) { this.body = body; },
  };
}

function workspacePool({ permissions = [{ key: "locations.read" }], branchRows = branches, warehouseRows = warehouses } = {}) {
  const statements = [];
  let businessName = "Northstar";
  return {
    statements,
    async query(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes("FROM stockroom.sessions s JOIN stockroom.users")) return { rows: [{ session_id: "session-1", user_id: "user-1", csrf_token_hash: hashToken(csrfToken), expires_at: new Date(Date.now() + 60000), idle_expires_at: new Date(Date.now() + 60000), last_seen_at: new Date(), email: "owner@example.com", email_normalized: "owner@example.com", user_status: "active" }], rowCount: 1 };
      assert.fail(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      return {
        async query(sql, params = []) {
          statements.push({ sql, params });
          if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [], rowCount: 0 };
          if (sql.includes("SELECT m.id AS membership_id, m.role_id, r.key AS role")) return { rows: [member], rowCount: 1 };
          if (sql.includes("SELECT p.key FROM stockroom.role_permissions")) return { rows: permissions, rowCount: permissions.length };
          if (sql.includes("SELECT name FROM stockroom.tenants")) return { rows: [{ name: businessName }], rowCount: 1 };
          if (sql.startsWith("UPDATE stockroom.tenants SET name")) {
            businessName = params[1];
            return { rows: [], rowCount: 1 };
          }
          if (sql.startsWith("INSERT INTO stockroom.audit_events")) return { rows: [], rowCount: 1 };
          if (sql.includes("FROM stockroom.branches b")) return { rows: branchRows, rowCount: branchRows.length };
          if (sql.includes("FROM stockroom.warehouses w")) return { rows: warehouseRows, rowCount: warehouseRows.length };
          assert.fail(`Unexpected client query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

async function getWorkspace(pool, name, csrf = csrfToken) {
  const handler = await createHandler(pool, { auth: {
    env: { AUTH_RATE_LIMIT_SECRET: "test-only-secret-that-is-at-least-32-bytes" },
    dummyHash: "test-hash", hashPassword: async () => "test-hash", verifyPassword: async () => false,
  } });
  const req = Readable.from(name === undefined ? [] : [Buffer.from(JSON.stringify({ businessName: name }))]);
  req.method = name === undefined ? "GET" : "PATCH";
  req.url = `/api/v1/tenants/${tenantId}/workspace`;
  req.headers = {
    cookie: `stockroom_session=${sessionToken}; stockroom_csrf=${csrfToken}`,
    origin: "http://localhost:5173",
    "content-type": "application/json",
    "x-csrf-token": csrf,
  };
  req.socket = { remoteAddress: "127.0.0.1" };
  const res = response();
  await handler(req, res);
  return res;
}

test("workspace is tenant-authorized and returns persisted branches and warehouses", async () => {
  const pool = workspacePool();
  const res = await getWorkspace(pool);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), {
    businessName: "Northstar",
    branches: [
      { id: "branch-1", name: "Main", code: "M", active: true, warehouses: [
        { id: "warehouse-1", name: "Store", code: "S", active: true },
        { id: "warehouse-old", name: "Old store", active: false },
      ] },
      { id: "branch-old", name: "Old", active: false, warehouses: [] },
    ],
    activeBranchId: "branch-1",
    activeWarehouseId: "warehouse-1",
  });
  assert.equal(pool.statements.some(({ sql, params }) => sql.includes("FROM stockroom.memberships m") && params.includes(tenantId)), true);
  assert.equal(pool.statements.some(({ sql }) => sql.includes("membership_warehouse_scopes")), true);
});

test("workspace hides locations without permission and does not disclose tenant membership", async () => {
  const noPermission = await getWorkspace(workspacePool({ permissions: [] }));
  assert.equal(noPermission.status, 404);
  assert.deepEqual(JSON.parse(noPermission.body), { error: "not_found" });

  const noLocations = await getWorkspace(workspacePool({ branchRows: [], warehouseRows: [] }));
  assert.equal(noLocations.status, 409);
  assert.deepEqual(JSON.parse(noLocations.body), { error: "workspace_incomplete" });
});

test("workspace rename validates permission and CSRF, then persists the displayed name", async () => {
  const pool = workspacePool({ permissions: [{ key: "locations.read" }, { key: "settings.manage" }] });
  assert.equal((await getWorkspace(workspacePool(), "Other name")).status, 404);
  assert.equal((await getWorkspace(pool, "Other name", "bad-token")).status, 403);
  assert.equal((await getWorkspace(pool, "  ")).status, 400);
  const saved = await getWorkspace(pool, "  New shop  ");
  assert.equal(saved.status, 200);
  assert.deepEqual(JSON.parse(saved.body), { businessName: "New shop" });
  assert.equal(JSON.parse((await getWorkspace(pool)).body).businessName, "New shop");
  assert.equal(pool.statements.filter(({ sql }) => sql.startsWith("UPDATE stockroom.tenants SET name")).length, 1);
});
