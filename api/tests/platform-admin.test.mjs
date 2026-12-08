import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { createHandler } from "../src/app.mjs";
import { hashToken } from "../src/security.mjs";

const sessionToken = "s".repeat(43);
const csrfToken = "c".repeat(43);

function poolFor(isAdmin) {
  return {
    async query(sql) {
      if (sql.includes("FROM stockroom.sessions s JOIN stockroom.users")) return { rows: [{ session_id: "sid", user_id: "uid", csrf_token_hash: hashToken(csrfToken), expires_at: new Date(Date.now() + 60_000), idle_expires_at: new Date(Date.now() + 60_000), last_seen_at: new Date(), email: "admin@example.com", email_normalized: "admin@example.com", user_status: "active" }] };
      assert.fail(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      return {
        async query(sql) {
          if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [], rowCount: 0 };
          if (sql.includes("FROM stockroom.platform_admins a")) return { rows: isAdmin ? [{ id: "uid", email: "admin@example.com" }] : [] };
          assert.fail(`Unexpected transaction query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

async function call(pool) {
  const handler = await createHandler(pool, { auth: { env: { AUTH_RATE_LIMIT_SECRET: "test-only-secret-that-is-at-least-32-bytes" }, dummyHash: "test", hashPassword: async () => "test", verifyPassword: async () => false } });
  const req = Readable.from([]);
  req.method = "GET"; req.url = "/api/v1/platform-admin/session";
  req.headers = { cookie: `stockroom_session=${sessionToken}` };
  req.socket = { remoteAddress: "127.0.0.1" };
  const res = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers); }, end(body) { this.body = body; } };
  await handler(req, res);
  return res;
}

test("platform admin session requires an active platform-admin grant", async () => {
  const denied = await call(poolFor(false));
  assert.equal(denied.status, 404);
  const allowed = await call(poolFor(true));
  assert.equal(allowed.status, 200);
  assert.deepEqual(JSON.parse(allowed.body), { id: "uid", email: "admin@example.com" });
});
