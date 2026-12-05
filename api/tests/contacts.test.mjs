import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { createHandler } from "../src/app.mjs";
import { hashToken } from "../src/security.mjs";

const tenantId = "11111111-1111-1111-1111-111111111111";
const contactId = "22222222-2222-2222-2222-222222222222";
const sessionToken = "s".repeat(43);
const csrfToken = "c".repeat(43);
const initial = { id: contactId, name: "Northstar Supplier", email: "supplier@example.com", mobile: "+919876543210", gstin: "07ABCDE1234F1Z5", status: "active" };
const address = { label: "Primary", address: "12 Main Road", city: "Delhi", state: "Delhi", postalCode: "110001", countryCode: "IN" };
const input = { name: "  Northstar Supplier ", roles: ["supplier"], email: " Supplier@Example.com ", mobile: "+91 98765-43210", gstin: "07abcde1234f1z5", address };

function response() {
  return { headers: {}, setHeader(name, value) { this.headers[name] = value; }, writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers); }, end(body) { this.body = body; } };
}

function contactPool({ permissions = [{ key: "contacts.read" }, { key: "contacts.manage" }], contact = null, roles = ["supplier"], savedAddress = null, failAudit = false, count = 1 } = {}) {
  const state = { contact: contact ? { ...contact } : null, roles: [...roles], address: savedAddress, audits: [], batches: new Map(), committed: false, rolledBack: false, statements: [] };
  return {
    state,
    async query(sql) {
      state.statements.push({ sql });
      if (sql.includes("FROM stockroom.sessions s JOIN stockroom.users")) return { rows: [{ session_id: "session-1", user_id: "user-1", csrf_token_hash: hashToken(csrfToken), last_seen_at: new Date(), email: "owner@example.com", email_normalized: "owner@example.com", user_status: "active" }], rowCount: 1 };
      assert.fail(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      const pending = { contact: state.contact ? { ...state.contact } : null, roles: [...state.roles], address: state.address ? { ...state.address } : null, audits: [], batches: new Map(state.batches) };
      return {
        async query(sql, params = []) {
          state.statements.push({ sql, params });
          if (sql === "BEGIN") return { rows: [], rowCount: 0 };
          if (sql === "COMMIT") { state.contact = pending.contact; state.roles = pending.roles; state.address = pending.address; state.audits.push(...pending.audits); state.batches = pending.batches; state.committed = true; return { rows: [], rowCount: 0 }; }
          if (sql === "ROLLBACK") { state.rolledBack = true; return { rows: [], rowCount: 0 }; }
          if (sql.includes("SELECT m.id AS membership_id, m.role_id, r.key AS role")) return { rows: [{ membership_id: "member-1", role: "tenant_owner" }], rowCount: 1 };
          if (sql.includes("SELECT p.key FROM stockroom.role_permissions")) return { rows: permissions, rowCount: permissions.length };
          if (sql.startsWith("SELECT pg_advisory_xact_lock")) return { rows: [], rowCount: 1 };
          if (sql.startsWith("SELECT payload_hash,imported_count")) return { rows: pending.batches.has(params[1]) ? [pending.batches.get(params[1])] : [] };
          if (sql.startsWith("INSERT INTO stockroom.contact_import_batches")) {
            pending.batches.set(params[1], { payload_hash: params[2], imported_count: params[3] });
            return { rows: [], rowCount: 1 };
          }
          if (sql.startsWith("SELECT email,mobile,gstin FROM stockroom.contacts")) return { rows: pending.contact ? [pending.contact] : [] };
          if (sql.startsWith("SELECT count(*)::int AS total FROM stockroom.contacts")) return { rows: [{ total: count }], rowCount: 1 };
          if (sql.includes("SELECT c.id,c.name,c.email,c.mobile,c.gstin,c.status,c.customer_discount_percent")) return { rows: state.contact ? [{ ...state.contact, roles: state.roles, label: state.address?.label, address: state.address?.address, city: state.address?.city, state: state.address?.state, postal_code: state.address?.postalCode, country_code: state.address?.countryCode }] : [], rowCount: state.contact ? 1 : 0 };
          if (sql.startsWith("INSERT INTO stockroom.contacts")) {
            pending.contact = { id: "33333333-3333-3333-3333-333333333333", name: params[1], email: params[2], mobile: params[3], gstin: params[4], status: "active" };
            return { rows: [pending.contact], rowCount: 1 };
          }
          if (sql.startsWith("SELECT id,status,customer_discount_percent::text FROM stockroom.contacts") || sql.startsWith("SELECT id,status FROM stockroom.contacts")) return { rows: pending.contact ? [{ id: pending.contact.id, status: pending.contact.status }] : [], rowCount: pending.contact ? 1 : 0 };
          if (sql.startsWith("UPDATE stockroom.contacts SET name=")) {
            pending.contact = { ...pending.contact, name: params[2], email: params[3], mobile: params[4], gstin: params[5] };
            return { rows: [pending.contact], rowCount: 1 };
          }
          if (sql.startsWith("UPDATE stockroom.contacts SET status=")) {
            pending.contact = { ...pending.contact, status: params[2] };
            return { rows: [pending.contact], rowCount: 1 };
          }
          if (sql.startsWith("SELECT id,name,email,mobile,gstin,status")) return { rows: pending.contact ? [pending.contact] : [], rowCount: pending.contact ? 1 : 0 };
          if (sql.startsWith("DELETE FROM stockroom.contact_roles")) { pending.roles = []; return { rows: [], rowCount: 1 }; }
          if (sql.startsWith("INSERT INTO stockroom.contact_roles")) { pending.roles.push(params[2]); return { rows: [], rowCount: 1 }; }
          if (sql.startsWith("DELETE FROM stockroom.contact_addresses")) { pending.address = null; return { rows: [], rowCount: 1 }; }
          if (sql.startsWith("INSERT INTO stockroom.contact_addresses")) {
            pending.address = { label: params[2], address: params[3], city: params[4], state: params[5], postalCode: params[7], countryCode: params[8] };
            return { rows: [], rowCount: 1 };
          }
          if (sql.startsWith("SELECT role FROM stockroom.contact_roles")) return { rows: pending.roles.map((role) => ({ role })), rowCount: pending.roles.length };
          if (sql.startsWith("SELECT label,address,city,state,")) return { rows: pending.address ? [{ label: pending.address.label, address: pending.address.address, city: pending.address.city, state: pending.address.state, postal_code: pending.address.postalCode, country_code: pending.address.countryCode }] : [], rowCount: pending.address ? 1 : 0 };
          if (sql.startsWith("INSERT INTO stockroom.audit_events")) {
            if (failAudit) throw Object.assign(new Error("audit failed"), { code: "XX000" });
            pending.audits.push({ action: params[2], contactId: params[4] }); return { rows: [], rowCount: 1 };
          }
          assert.fail(`Unexpected client query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

async function call(pool, method, path, body, { csrf = true } = {}) {
  const handler = await createHandler(pool, { auth: { env: { AUTH_RATE_LIMIT_SECRET: "test-only-secret-that-is-at-least-32-bytes" } } });
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method; req.url = path;
  req.headers = { cookie: `stockroom_session=${sessionToken}; stockroom_csrf=${csrfToken}`, origin: "http://localhost:5173", "content-type": "application/json", ...(csrf ? { "x-csrf-token": csrfToken } : {}) };
  req.socket = { remoteAddress: "127.0.0.1" };
  const res = response(); await handler(req, res); return res;
}

const collection = `/api/v1/tenants/${tenantId}/contacts`;

test("CSV preview does not write, confirm is audited, and a retry does not create again", async () => {
  const pool = contactPool({ roles: [] });
  const csv = "name*,role*,email\nNorthstar,both,office@example.com";
  const path = collection + "/import";
  const preview = await call(pool, "POST", path, { csv });
  assert.equal(preview.status, 200);
  assert.deepEqual(JSON.parse(preview.body), { rowCount: 1, importedCount: 0, replayed: false, errors: [] });
  assert.equal(pool.state.contact, null);
  const confirmed = await call(pool, "POST", path, { csv, idempotencyKey: contactId });
  assert.equal(confirmed.status, 200);
  assert.equal(JSON.parse(confirmed.body).importedCount, 1);
  assert.deepEqual(pool.state.roles, ["customer", "supplier"]);
  assert.equal(pool.state.audits.length, 1);
  const retry = await call(pool, "POST", path, { csv, idempotencyKey: contactId });
  assert.equal(JSON.parse(retry.body).replayed, true);
  assert.equal(pool.state.audits.length, 1);
  assert.equal((await call(pool, "POST", path, { csv: csv + "\n", idempotencyKey: contactId })).status, 409);
});

test("CSV import reports archived and in-file duplicates without writing any row", async () => {
  const pool = contactPool({ contact: { ...initial, status: "archived" } });
  const csv = "name,role,email\nOne,customer,SUPPLIER@example.com\nTwo,supplier,new@example.com\nThree,both,new@example.com";
  const result = await call(pool, "POST", collection + "/import", { csv, idempotencyKey: contactId });
  assert.equal(result.status, 200);
  const parsed = JSON.parse(result.body);
  assert.equal(parsed.importedCount, 0);
  assert.deepEqual(parsed.errors.map(({ line }) => line), [2, 3, 4]);
  assert.equal(pool.state.contact.id, contactId);
  assert.equal(pool.state.audits.length, 0);
  assert.equal(pool.state.batches.size, 0);
});

test("contact CSV requires both permissions and ignores UI pagination", async () => {
  assert.equal((await call(contactPool(), "GET", collection + "?format=csv")).status, 404);
  const pool = contactPool({ contact: initial, permissions: ["contacts.read", "exports.create"].map((key) => ({ key })) });
  const response = await call(pool, "GET", collection + "?format=csv&role=supplier&status=all");
  assert.equal(response.status, 200);
  assert.match(response.headers["Content-Type"], /^text\/csv/);
  assert.match(response.body, /Northstar Supplier/);
  const query = pool.state.statements.find(({ sql }) => sql.includes("array_agg(cr.role"));
  assert.deepEqual(query.params, [tenantId, "all", "supplier", null, 5001, 0]);
  assert.equal((await call(pool, "GET", collection + "?format=csv&limit=1")).status, 400);
});

test("contact list is tenant-authorized, searchable, filtered, and paginated", async () => {
  const pool = contactPool({ contact: initial, savedAddress: address, count: 7 });
  const res = await call(pool, "GET", `${collection}?q=North&role=supplier&status=all&limit=20&offset=5`);
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.total, 7); assert.equal(body.limit, 20); assert.equal(body.offset, 5);
  assert.deepEqual(body.contacts[0], { id: contactId, name: initial.name, roles: ["supplier"], email: initial.email, mobile: initial.mobile, gstin: initial.gstin, active: true, address });
  const search = pool.state.statements.find(({ sql }) => sql.includes("SELECT c.id,c.name,c.email,c.mobile,c.gstin,c.status,c.customer_discount_percent"));
  assert.deepEqual(search.params.slice(0, 4), [tenantId, "all", "supplier", "%North%"]);
  assert.equal(search.params[4], 20); assert.equal(search.params[5], 5);
});

test("contact list rejects invalid, duplicate, and unsupported query parameters", async () => {
  for (const query of ["?status=unknown", "?role=other", "?limit=101", "?offset=-1", "?extra=1", "?role=all&role=supplier", `?q=${"x".repeat(101)}`]) {
    const res = await call(contactPool(), "GET", `${collection}${query}`);
    assert.equal(res.status, 400, query);
  }
  const noPermission = await call(contactPool({ permissions: [] }), "GET", collection);
  assert.equal(noPermission.status, 404);
});

test("contact creation normalizes fields, stores roles and primary address, and audits atomically", async () => {
  const pool = contactPool();
  const res = await call(pool, "POST", collection, input);
  assert.equal(res.status, 201);
  assert.deepEqual(JSON.parse(res.body).contact, { id: "33333333-3333-3333-3333-333333333333", name: "Northstar Supplier", roles: ["supplier"], email: "supplier@example.com", mobile: "+91 98765-43210", gstin: "07ABCDE1234F1Z5", active: true, address });
  assert.deepEqual(pool.state.audits, [{ action: "contact.created", contactId: "33333333-3333-3333-3333-333333333333" }]);
  assert.equal(pool.state.committed, true);
});

test("contact creation validates names, roles, email, mobile, GSTIN, address, CSRF, and permission", async (t) => {
  const invalid = [
    ["blank name", { ...input, name: " " }], ["control name", { ...input, name: "North\nStar" }],
    ["no roles", { ...input, roles: [] }], ["duplicate roles", { ...input, roles: ["supplier", "supplier"] }],
    ["unknown role", { ...input, roles: ["carrier"] }], ["bad email", { ...input, email: "bad@" }],
    ["bad mobile", { ...input, mobile: "letters" }], ["bad GSTIN", { ...input, gstin: "not-a-gstin" }],
    ["unknown contact key", { ...input, tenantId: "other" }], ["unknown address key", { ...input, address: { ...address, primary: true } }],
  ];
  for (const [label, body] of invalid) await t.test(label, async () => {
    const res = await call(contactPool(), "POST", collection, body);
    assert.equal(res.status, 400);
  });
  assert.equal((await call(contactPool(), "POST", collection, input, { csrf: false })).status, 403);
  assert.equal((await call(contactPool({ permissions: [] }), "POST", collection, input)).status, 404);
});

test("contact edit replaces roles and primary address without crossing tenant scope", async () => {
  const pool = contactPool({ contact: initial, roles: ["supplier"], savedAddress: address });
  const updated = { ...input, name: "Northstar Trading", roles: ["customer"], address: { ...address, city: "Noida" } };
  const res = await call(pool, "PATCH", `${collection}/${contactId}`, updated);
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).contact.name, "Northstar Trading");
  assert.deepEqual(JSON.parse(res.body).contact.roles, ["customer"]);
  assert.equal(JSON.parse(res.body).contact.address.city, "Noida");
  assert.deepEqual(pool.state.roles, ["customer"]);
  assert.equal(pool.state.audits[0].action, "contact.updated");
});

test("contact edit clears optional fields and address, while a missing tenant-scoped contact returns 404", async () => {
  const pool = contactPool({ contact: initial, roles: ["supplier"], savedAddress: address });
  const res = await call(pool, "PATCH", `${collection}/${contactId}`, { name: initial.name, roles: ["supplier"], email: null, mobile: "", gstin: null, address: null });
  assert.equal(res.status, 200);
  assert.equal(pool.state.contact.email, null);
  assert.equal(pool.state.contact.mobile, null);
  assert.equal(pool.state.contact.gstin, null);
  assert.equal(pool.state.address, null);
  assert.equal(JSON.parse(res.body).contact.address, undefined);
  assert.equal((await call(contactPool(), "PATCH", `${collection}/${contactId}`, { ...input })).status, 404);
});

test("contact archive and reactivation preserve the record and make same-status retries idempotent", async () => {
  const pool = contactPool({ contact: initial, roles: ["supplier"], savedAddress: address });
  const path = `${collection}/${contactId}/status`;
  const archived = await call(pool, "PATCH", path, { status: "archived" });
  assert.equal(archived.status, 200); assert.equal(JSON.parse(archived.body).contact.active, false);
  assert.equal(pool.state.contact.id, contactId);
  const audits = pool.state.audits.length;
  await call(pool, "PATCH", path, { status: "archived" });
  assert.equal(pool.state.audits.length, audits);
  const restored = await call(pool, "PATCH", path, { status: "active" });
  assert.equal(restored.status, 200); assert.equal(JSON.parse(restored.body).contact.active, true);
});

test("contact create rolls back if the audit write fails", async () => {
  const pool = contactPool({ failAudit: true });
  const res = await call(pool, "POST", collection, input);
  assert.equal(res.status, 503);
  assert.equal(pool.state.contact, null);
  assert.equal(pool.state.rolledBack, true);
});
