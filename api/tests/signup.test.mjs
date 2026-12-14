import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { createHandler } from "../src/app.mjs";
import { BusyError } from "../src/security.mjs";

const csrf = "csrf-test-value";
const input = {
  email: " New.User@example.com ",
  password: "a long unique test password",
  companyName: "  Northstar Trading  ",
  branchName: "  Main Branch  ",
  warehouseName: "  Main Warehouse  ",
};
const membership = { id: "membership-1", tenant_id: "tenant-1", tenant_name: "Northstar Trading", role: "tenant_owner" };
const options = {
  env: { AUTH_RATE_LIMIT_SECRET: "test-only-secret-that-is-at-least-32-bytes" },
  dummyHash: "test-hash",
  hashPassword: async (password) => `hash:${password}`,
  verifyPassword: async () => false,
};

function response() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers); },
    end(body) { this.body = body; },
  };
}

function request(body = input, headers = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = "POST";
  req.url = "/api/v1/auth/signup";
  req.headers = {
    origin: "http://localhost:5173",
    cookie: `stockroom_csrf=${csrf}`,
    "x-csrf-token": csrf,
    "content-type": "application/json",
    ...headers,
  };
  req.socket = { remoteAddress: "127.0.0.1" };
  return req;
}

function signupPool({ duplicate = false, raceDuplicate = false, failAt = "", blockedLimit = "" } = {}) {
  const state = { user: duplicate ? { id: "existing-user" } : null, created: [], committed: false, rolledBack: false };
  const membershipRow = { ...membership };
  return {
    state,
    async query(sql, params = []) {
      if (sql.includes("auth_rate_limits")) {
        state.rateCall = (state.rateCall || 0) + 1;
        const blocked = (blockedLimit === "ip" && state.rateCall === 1) || (blockedLimit === "email" && state.rateCall === 2);
        const call = state.created.push({ sql, params });
        return { rows: [{ request_count: blocked ? 11 : 1, retry_after: 900 }], rowCount: 1 };
      }
      if (sql.includes("SELECT 1 FROM stockroom.users WHERE email_normalized=$1")) return { rows: duplicate ? [{ id: "existing-user" }] : [], rowCount: duplicate ? 1 : 0 };
      assert.fail(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      const pending = { user: state.user, created: [] };
      return {
        async query(sql, params = []) {
          if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) {
            if (sql === "COMMIT") { state.user = pending.user; state.created.push(...pending.created); state.committed = true; }
            if (sql === "ROLLBACK") state.rolledBack = true;
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes("pg_advisory_xact_lock")) { pending.created.push({ sql, params }); return { rows: [], rowCount: 1 }; }
          if (sql.includes("SELECT 1 FROM stockroom.users WHERE email_normalized=$1 FOR UPDATE")) {
            const found = raceDuplicate || pending.user;
            return { rows: found ? [{ id: found.id || "existing-user" }] : [], rowCount: found ? 1 : 0 };
          }
          let rows = [];
          let rowCount = 1;
          if (sql.startsWith("INSERT INTO stockroom.tenants")) {
            membershipRow.tenant_name = params[0];
            rows = [{ id: "tenant-1" }];
          }
          else if (sql.startsWith("INSERT INTO stockroom.users")) { pending.user = { id: "user-1" }; rows = [{ id: "user-1", email: "new.user@example.com" }]; }
          else if (sql.startsWith("INSERT INTO stockroom.branches")) rows = [{ id: "branch-1" }];
          else if (sql.startsWith("INSERT INTO stockroom.warehouses")) {
            if (failAt === "warehouse") throw Object.assign(new Error("db failure"), { code: "XX000" });
            rows = [{ id: "warehouse-1" }];
          } else if (sql.includes("SELECT id FROM stockroom.roles WHERE key='tenant_owner'")) rows = [{ id: "owner-role" }];
          else if (sql.startsWith("INSERT INTO stockroom.memberships")) rows = [{ id: "membership-1" }];
          else if (sql.startsWith("SELECT m.id, m.tenant_id, t.name AS tenant_name")) rows = [{ ...membershipRow }];
          else if (sql.includes("membership_branch_scopes") || sql.includes("membership_warehouse_scopes")) rows = [];
          else if (sql.startsWith("INSERT INTO stockroom.audit_events") || sql.startsWith("INSERT INTO stockroom.security_events") || sql.startsWith("INSERT INTO stockroom.sessions")) pending.created.push({ sql, params });
          else if (!sql.startsWith("INSERT INTO stockroom.tenants") && !sql.startsWith("INSERT INTO stockroom.users") && !sql.startsWith("INSERT INTO stockroom.branches") && !sql.startsWith("INSERT INTO stockroom.warehouses") && !sql.startsWith("INSERT INTO stockroom.memberships")) assert.fail(`Unexpected client query: ${sql}`);
          pending.created.push({ sql, params });
          return { rows, rowCount };
        },
        release() {},
      };
    },
  };
}

test("signup atomically creates a tenant owner and session without emailing", async () => {
  const pool = signupPool();
  const handler = await createHandler(pool, { auth: { ...options, hashPassword: async (password) => `stored:${password}` } });
  const res = response();

  await handler(request(), res);

  assert.equal(res.status, 201);
  assert.deepEqual(JSON.parse(res.body), {
    user: { id: "user-1", email: "new.user@example.com" },
    memberships: [{ tenantId: "tenant-1", name: "Northstar Trading", role: "tenant_owner", tenantWide: true, branches: [], warehouses: [] }],
  });
  assert.match(res.headers["Set-Cookie"][0], /^stockroom_session=[A-Za-z0-9_-]{43}; Path=\//);
  assert.match(res.headers["Set-Cookie"][0], /HttpOnly/);
  assert.match(res.headers["Set-Cookie"][1], /^stockroom_csrf=[A-Za-z0-9_-]{43}; Path=\//);
  assert.equal(pool.state.committed, true);
  assert.equal(pool.state.rolledBack, false);
  const sql = pool.state.created.map((item) => item.sql).join("\n");
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /INSERT INTO stockroom.tenants/);
  assert.match(sql, /INSERT INTO stockroom.users/);
  assert.match(sql, /INSERT INTO stockroom.branches/);
  assert.match(sql, /INSERT INTO stockroom.warehouses/);
  assert.match(sql, /INSERT INTO stockroom.memberships/);
  assert.match(sql, /INSERT INTO stockroom.audit_events/);
  assert.match(sql, /INSERT INTO stockroom.sessions/);
  assert.equal(sql.includes("email_outbox"), false);
  assert.equal(pool.state.created.some(({ params }) => params.includes(input.password)), false);
  assert.equal(pool.state.created.some(({ sql: query, params }) => query.startsWith("INSERT INTO stockroom.tenants") && params[0] === "Northstar Trading"), true);
  assert.equal(pool.state.created.some(({ sql: query, params }) => query.startsWith("INSERT INTO stockroom.users") && params[0] === "new.user@example.com" && params[1] === "new.user@example.com"), true);
  assert.equal(pool.state.created.some(({ sql: query, params }) => query.startsWith("INSERT INTO stockroom.branches") && params[1] === "Main Branch"), true);
  assert.equal(pool.state.created.some(({ sql: query, params }) => query.startsWith("INSERT INTO stockroom.warehouses") && params[2] === "Main Warehouse"), true);
});

test("signup uses the email when the company name is omitted or was filled with the password", async () => {
  for (const body of [{ email: input.email, password: input.password }, { ...input, companyName: input.password }]) {
    const pool = signupPool();
    const handler = await createHandler(pool, { auth: options });
    const res = response();
    await handler(request(body), res);
    assert.equal(res.status, 201);
    assert.equal(JSON.parse(res.body).memberships[0].name, "new.user@example.com");
    assert.equal(pool.state.created.some(({ params }) => params.includes(input.password)), false);
  }
});

test("signup rejects invalid email, password, and blank or oversized names", async () => {
  for (const [key, value, expectedField] of [
    ["email", "not-an-email", "email"],
    ["password", "short", "password"],
    ["password", "😀".repeat(600), "password"],
    ["companyName", "  ", "companyName"],
    ["branchName", "x".repeat(151), "branchName"],
    ["warehouseName", "Bad\nName", "warehouseName"],
  ]) {
    const body = { ...input, [key]: value };
    const handler = await createHandler(signupPool(), { auth: options });
    const res = response();
    await handler(request(body), res);
    assert.equal(res.status, 400, key);
    assert.equal(JSON.parse(res.body).fields[expectedField] !== undefined, true, key);
  }
});

test("signup requires same-origin CSRF and valid JSON", async () => {
  const handler = await createHandler({ query: async () => assert.fail("database should not be queried") }, { auth: options });
  const csrfFailure = response();
  await handler(request(input, { origin: "https://attacker.example" }), csrfFailure);
  assert.equal(csrfFailure.status, 403);

  const badContentType = response();
  const invalid = request();
  invalid.headers["content-type"] = "text/plain";
  await handler(invalid, badContentType);
  assert.equal(badContentType.status, 415);
});

test("signup rejects duplicate email before creating another tenant", async () => {
  let hashed = false;
  const pool = signupPool({ duplicate: true });
  const handler = await createHandler(pool, { auth: { ...options, hashPassword: async () => { hashed = true; return "unused"; } } });
  const res = response();
  await handler(request(), res);
  assert.equal(res.status, 409);
  assert.deepEqual(JSON.parse(res.body), { error: "account_exists" });
  assert.equal(hashed, false);
  assert.equal(pool.state.committed, false);
});

test("signup rechecks email under a transaction lock to handle concurrent submissions", async () => {
  const pool = signupPool({ raceDuplicate: true });
  const handler = await createHandler(pool, { auth: options });
  const res = response();
  await handler(request(), res);
  assert.equal(res.status, 409);
  assert.equal(pool.state.rolledBack, true);
  assert.equal(pool.state.created.some(({ sql }) => sql.startsWith("INSERT INTO stockroom.tenants")), false);
});

test("signup returns retry timing when an IP or email limit is exceeded", async () => {
  for (const blockedLimit of ["ip", "email"]) {
    const handler = await createHandler(signupPool({ blockedLimit }), { auth: options });
    const res = response();
    await handler(request(), res);
    assert.equal(res.status, 429, blockedLimit);
    assert.equal(res.headers["Retry-After"], "900", blockedLimit);
  }
});

test("signup reports bounded password-hash capacity without creating records", async () => {
  const pool = signupPool();
  const handler = await createHandler(pool, { auth: { ...options, hashPassword: async () => { throw new BusyError(); } } });
  const res = response();
  await handler(request(), res);
  assert.equal(res.status, 503);
  assert.deepEqual(JSON.parse(res.body), { error: "authentication_busy" });
  assert.equal(pool.state.committed, false);
});

test("signup rolls back all workspace records and sets no session when a write fails", async () => {
  const pool = signupPool({ failAt: "warehouse" });
  const handler = await createHandler(pool, { auth: options });
  const res = response();
  await handler(request(), res);
  assert.equal(res.status, 503);
  assert.equal(JSON.parse(res.body).error, "service_unavailable");
  assert.equal(pool.state.committed, false);
  assert.equal(pool.state.rolledBack, true);
  assert.equal(res.headers["Set-Cookie"], undefined);
});
