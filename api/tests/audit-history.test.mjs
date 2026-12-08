import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { createHandler } from "../src/app.mjs";
import { hashToken } from "../src/security.mjs";

const tenantId = "11111111-1111-1111-1111-111111111111";
const sessionToken = "s".repeat(43);
const csrfToken = "c".repeat(43);
const rows = [
  { id: "22222222-2222-4222-8222-222222222222", action: "transfer.received", entity_type: "stock_document", entity_id: null, occurred_at: new Date("2026-12-08T10:00:00.000Z"), cursor_timestamp: "2026-12-08T10:00:00.000000Z", actor: "owner@example.com", summary: { documentNumber: "TR-000002" } },
  { id: "33333333-3333-4333-8333-333333333333", action: "transfer.shipped", entity_type: "stock_document", entity_id: null, occurred_at: new Date("2026-12-07T10:00:00.000Z"), cursor_timestamp: "2026-12-07T10:00:00.000000Z", actor: "owner@example.com", summary: { documentNumber: "TR-000001" } },
];

function poolFor(permissions = ["audit.read"]) {
  const statements = [];
  return {
    statements,
    async query(sql) {
      if (sql.includes("FROM stockroom.sessions s JOIN stockroom.users")) return { rows: [{ session_id: "sid", user_id: "uid", csrf_token_hash: hashToken(csrfToken), expires_at: new Date(Date.now() + 60_000), idle_expires_at: new Date(Date.now() + 60_000), last_seen_at: new Date(), email: "owner@example.com", email_normalized: "owner@example.com", user_status: "active" }] };
      assert.fail(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      return {
        async query(sql, params = []) {
          statements.push({ sql, params });
          if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [], rowCount: 0 };
          if (sql.includes("SELECT m.id AS membership_id, m.role_id, r.key AS role")) return { rows: [{ membership_id: "mid", role_id: "rid", role: "tenant_owner" }] };
          if (sql.includes("FROM stockroom.tenant_role_permission_sets")) return { rows: [], rowCount: 0 };
          if (sql.includes("SELECT p.key FROM stockroom.role_permissions")) return { rows: permissions.map((key) => ({ key })) };
          if (sql.includes("FROM stockroom.audit_events e LEFT JOIN stockroom.users")) return { rows: params[7] ? rows.slice(1) : rows };
          assert.fail(`Unexpected transaction query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

async function call(pool, path) {
  const handler = await createHandler(pool, { auth: { env: { AUTH_RATE_LIMIT_SECRET: "test-only-secret-that-is-at-least-32-bytes" }, dummyHash: "test", hashPassword: async () => "test", verifyPassword: async () => false } });
  const req = Readable.from([]);
  req.method = "GET"; req.url = path;
  req.headers = { cookie: `stockroom_session=${sessionToken}` };
  req.socket = { remoteAddress: "127.0.0.1" };
  const res = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers); }, end(body) { this.body = body; } };
  await handler(req, res);
  return res;
}

test("audit history filters tenant events and pages newest-first with a stable cursor", async () => {
  const pool = poolFor();
  const filters = "from=2026-12-01&to=2026-12-08&action=transfer.received&entityType=stock_document&actor=owner%40example.com&q=TR-000002&limit=1";
  const first = await call(pool, `/api/v1/tenants/${tenantId}/audit-events?${filters}`);
  assert.equal(first.status, 200);
  const page = JSON.parse(first.body);
  assert.equal(page.events.length, 1);
  assert.equal(page.events[0].action, "transfer.received");
  assert.equal(page.events[0].summary.documentNumber, "TR-000002");
  assert.ok(page.nextCursor);
  const query = pool.statements.find(({ sql }) => sql.includes("FROM stockroom.audit_events e LEFT JOIN stockroom.users"));
  assert.deepEqual(query.params.slice(0, 7), [tenantId, "2026-12-01", "2026-12-08", "transfer.received", "stock_document", "%owner@example.com%", "%TR-000002%"]);
  const second = await call(pool, `/api/v1/tenants/${tenantId}/audit-events?limit=1&cursor=${encodeURIComponent(page.nextCursor)}`);
  assert.equal(second.status, 200);
  assert.equal(JSON.parse(second.body).events[0].action, "transfer.shipped");
});

test("audit history rejects malformed filters and enforces audit.read", async () => {
  for (const query of ["?extra=1", "?from=2026-12-31&to=2026-12-01", "?limit=101", "?action=BadAction", "?cursor=invalid", "?action=x&action=y"]) {
    assert.equal((await call(poolFor(), `/api/v1/tenants/${tenantId}/audit-events${query}`)).status, 400, query);
  }
  assert.equal((await call(poolFor([]), `/api/v1/tenants/${tenantId}/audit-events`)).status, 404);
});
