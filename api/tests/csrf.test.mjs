import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { createHandler } from "../src/app.mjs";
import { hashToken } from "../src/security.mjs";

const sessionToken = "s".repeat(43);
const oldCsrfToken = "c".repeat(43);

function response() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers); },
    end(body) { this.body = body; },
  };
}

function request(csrfToken) {
  const req = Readable.from([]);
  req.method = "GET";
  req.url = "/api/v1/auth/csrf";
  req.headers = { cookie: `stockroom_session=${sessionToken}; stockroom_csrf=${csrfToken}` };
  req.socket = { remoteAddress: "127.0.0.1" };
  return req;
}

function poolWithSession({ validCookie = false } = {}) {
  const state = { csrfHash: hashToken(validCookie ? oldCsrfToken : "x".repeat(43)), updates: 0 };
  return {
    state,
    async query(sql, params = []) {
      if (sql.includes("FROM stockroom.sessions s JOIN stockroom.users")) {
        return { rows: [{ session_id: "session-1", csrf_token_hash: state.csrfHash, last_seen_at: new Date(), email: "owner@example.com", email_normalized: "owner@example.com", user_status: "active" }], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE stockroom.sessions SET csrf_token_hash=")) {
        state.updates += 1;
        state.csrfHash = params[1];
        return { rows: [], rowCount: 1 };
      }
      assert.fail(`Unexpected pool query: ${sql}`);
    },
  };
}

test("authenticated CSRF bootstrap rotates stale cookie and persists the matching session hash", async () => {
  const pool = poolWithSession();
  const handler = await createHandler(pool, { auth: { env: { AUTH_RATE_LIMIT_SECRET: "test-only-secret-that-is-at-least-32-bytes" } } });
  const res = response();

  await handler(request(oldCsrfToken), res);

  const token = JSON.parse(res.body).csrfToken;
  assert.equal(res.status, 200);
  assert.match(res.headers["Set-Cookie"][0], new RegExp(`^stockroom_csrf=${token};`));
  assert.equal(pool.state.csrfHash, hashToken(token));
  assert.equal(pool.state.updates, 1);
});

test("authenticated CSRF bootstrap reuses a valid token without rotating it", async () => {
  const pool = poolWithSession({ validCookie: true });
  const handler = await createHandler(pool, { auth: { env: { AUTH_RATE_LIMIT_SECRET: "test-only-secret-that-is-at-least-32-bytes" } } });
  const res = response();

  await handler(request(oldCsrfToken), res);

  assert.equal(JSON.parse(res.body).csrfToken, oldCsrfToken);
  assert.equal(pool.state.updates, 0);
});
