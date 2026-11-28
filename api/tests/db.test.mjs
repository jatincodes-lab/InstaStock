import assert from "node:assert/strict";
import test from "node:test";

const ca = "-----BEGIN CERTIFICATE-----\ntest-certificate\n-----END CERTIFICATE-----\n";
process.env.DATABASE_URL = "postgresql://stockroom:test@localhost:5432/stockroom";
process.env.DATABASE_SSL_CA = ca.replace(/\n/g, "\\n");
process.env.VERCEL = "1";
delete process.env.DATABASE_SSL_CERT_PATH;

const { pool } = await import("../src/db.mjs");

test("serverless database config skips local dotenv and accepts inline CA certificate", async () => {
  assert.equal(pool.options.ssl.ca, ca);
  await pool.end();
});
