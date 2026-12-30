import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { createHashGate, cookie, hashPassword, hashToken, keyedHash, normalizeEmail, readCookie, safeEqual, validatePassword, verifyPassword, BusyError, createToken } from "./security.mjs";
import { EMAIL_TEMPLATES, templateEmail } from "./mailer.mjs";
import { EXPORT_LIMIT, parseContactCsv, writeCsv } from "./csv.mjs";
import { exchangeGoogleCode, googleAuthorizationUrl, googleEmailIsAuthoritative, verifyGoogleIdToken } from "./google-oauth.mjs";
import { confirmPlanPayment, inspectOpenCheckout, PLAN_RANK, razorpayCredentials, reconcilePlanPayment } from "./plan-payments.mjs";

const API = "/api/v1";
const SESSION_ABSOLUTE_SECONDS = 7 * 24 * 60 * 60;
const SESSION_IDLE_SECONDS = 7 * 24 * 60 * 60;
const INVITATION_SECONDS = 7 * 24 * 60 * 60;
const GOOGLE_SIGNUP_SECONDS = 10 * 60;
const RESET_SECONDS = 30 * 60;
const BODY_LIMIT = 16 * 1024;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const STANDARD_UNIT_CODES = { Piece: "piece", Box: "box", Kg: "kg", Gram: "g", Litre: "l", Meter: "m" };
const UNIT_ALIASES = new Map([
  ["piece", "Piece"], ["pieces", "Piece"], ["pc", "Piece"], ["pcs", "Piece"], ["each", "Piece"], ["ea", "Piece"],
  ["box", "Box"], ["boxes", "Box"], ["kg", "Kg"], ["kgs", "Kg"], ["kilogram", "Kg"], ["kilograms", "Kg"],
  ["g", "Gram"], ["gram", "Gram"], ["grams", "Gram"], ["litre", "Litre"], ["litres", "Litre"], ["liter", "Litre"], ["liters", "Litre"], ["l", "Litre"],
  ["meter", "Meter"], ["meters", "Meter"], ["metre", "Meter"], ["metres", "Meter"], ["m", "Meter"],
]);
const TEAM_ASSIGNABLE_ROLES = new Set(["branch_manager", "warehouse_operator", "sales_staff", "purchasing_staff", "viewer"]);
const PLAN_CATALOG = {
  free: { key: "free", name: "Free", monthlyPrice: 0, annualPrice: 0, teamMembers: 2, activeProducts: 500, monthlyInvoices: 200, branches: 1, warehouses: 1 },
  starter: { key: "starter", name: "Starter", monthlyPrice: 499, annualPrice: 4999, teamMembers: 5, activeProducts: 5000, monthlyInvoices: 3000, branches: 1, warehouses: 3 },
  business: { key: "business", name: "Business", monthlyPrice: 1499, annualPrice: 14999, teamMembers: 20, activeProducts: null, monthlyInvoices: null, branches: 5, warehouses: 10 },
};

function safeEmailVariable(value) {
  return String(value ?? "").replace(/[<>]/g, "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 500);
}

function emailDate(value, timezone = "Asia/Kolkata") {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Invalid email date.");
  const options = { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone: timezone };
  try { return new Intl.DateTimeFormat("en-IN", options).format(date); }
  catch { return new Intl.DateTimeFormat("en-IN", { ...options, timeZone: "Asia/Kolkata" }).format(date); }
}

function emailAmount(paise) {
  const amount = Number(paise);
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error("Invalid payment amount for email.");
  return `₹${(amount / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function plansForEmail(email, env = process.env) {
  const testEmail = env.RAZORPAY_LIVE_TEST_EMAIL;
  const isTestAccount = typeof testEmail === "string" && testEmail.trim().toLowerCase() === email?.trim().toLowerCase();
  return Object.values(PLAN_CATALOG).map((plan) =>
    isTestAccount && plan.key === "business" ? { ...plan, monthlyPrice: 1 } : plan
  );
}
const TEAM_RESERVED_PERMISSIONS = new Set(["members.manage", "ownership.transfer"]);
const TEAM_PERMISSION_REQUIREMENTS = {
  "catalog.manage": "catalog.read", "contacts.manage": "contacts.read",
  "purchases.create": "purchases.read", "purchases.confirm": "purchases.read", "purchases.cost.manage": "purchases.read", "receipts.post": "purchases.read",
  "sales.create": "sales.read", "sales.confirm": "sales.read", "dispatches.post": "sales.read", "invoices.read": "sales.read", "invoices.issue": "sales.read", "payments.record": "sales.read",
  "transfers.create": "stock.read", "transfers.ship": "stock.read", "transfers.receive": "stock.read", "counts.create": "stock.read", "counts.enter": "stock.read", "counts.approve": "stock.read", "adjustments.post": "stock.read",
  "reports.cost.read": "reports.read", "exports.create": "reports.read", "locations.manage": "locations.read",
};

class HttpError extends Error {
  constructor(status, code, fields) { super(code); this.status = status; this.code = code; this.fields = fields; }
}

const quotaUsage = {
  "teamMembers": "(SELECT count(*)::int FROM stockroom.memberships m WHERE m.tenant_id=t.id AND m.status='active') + (SELECT count(*)::int FROM stockroom.invitations v WHERE v.tenant_id=t.id AND v.accepted_at IS NULL AND v.revoked_at IS NULL AND v.expires_at>now())",
  "activeProducts": "(SELECT count(*)::int FROM stockroom.products p WHERE p.tenant_id=t.id AND p.status='active')",
  "monthlyInvoices": "(SELECT count(*)::int FROM stockroom.sales_invoices i WHERE i.tenant_id=t.id AND i.created_at>=(date_trunc('month',now() AT TIME ZONE t.timezone) AT TIME ZONE t.timezone) AND i.created_at<((date_trunc('month',now() AT TIME ZONE t.timezone) + interval '1 month') AT TIME ZONE t.timezone))",
  "branches": "(SELECT count(*)::int FROM stockroom.branches b WHERE b.tenant_id=t.id AND b.status='active')",
  "warehouses": "(SELECT count(*)::int FROM stockroom.warehouses w WHERE w.tenant_id=t.id AND w.status='active')"
};

// The caller holds the tenant row lock. This separate statement sees previously committed writes.
async function requireCapacity(client, tenantId, resource, requested = 1) {
  const { rows: [row] } = await client.query(
    `SELECT (SELECT plan_key FROM stockroom.current_billing(t)) AS plan_key, ${quotaUsage[resource]} AS used FROM stockroom.tenants t WHERE t.id=$1`, [tenantId]
  );
  const limit = PLAN_CATALOG[row.plan_key][resource];
  if (limit !== null && row.used + requested > limit) {
    throw new HttpError(409, "plan_limit_reached", { tenantId, resource, used: String(row.used), requested: String(requested), plan: row.plan_key, limit: String(limit) });
  }
}

function normalizedUnitName(value) {
  const name = value.trim();
  return UNIT_ALIASES.get(name.toLocaleLowerCase("en-US")) || name;
}

function validUnitName(value) {
  return typeof value === "string" && [...value.trim()].length > 0 && [...value.trim()].length <= 40 && !/[\u0000-\u001f\u007f]/u.test(value);
}

async function findUnit(client, tenantId, value) {
  const name = normalizedUnitName(value);
  const code = Object.hasOwn(STANDARD_UNIT_CODES, name) ? STANDARD_UNIT_CODES[name] : null;
  const { rows: [unit] } = code
    ? await client.query("SELECT id,code,name,allows_fraction,tenant_id FROM stockroom.units WHERE tenant_id IS NULL AND code=$1", [code])
    : await client.query("SELECT id,code,name,allows_fraction,tenant_id FROM stockroom.units WHERE tenant_id=$1 AND lower(btrim(name))=lower(btrim($2))", [tenantId, name]);
  return unit || null;
}

async function createTenantUnit(client, tenantId, name, allowsFraction) {
  const normalizedName = normalizedUnitName(name);
  const existing = await findUnit(client, tenantId, normalizedName);
  if (existing) {
    if (existing.allows_fraction !== allowsFraction) throw new HttpError(400, "validation_failed", { unitDefinitions: `The existing ${existing.name} unit has a different fractional-quantity setting.` });
    return { unit: existing, created: false };
  }
  const code = `custom_${tenantId}_${createHash("sha256").update(normalizedName.toLocaleLowerCase("en-US")).digest("hex")}`;
  const { rows: [unit] } = await client.query(
    `INSERT INTO stockroom.units(code,name,allows_fraction,tenant_id)
     VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING
     RETURNING id,code,name,allows_fraction,tenant_id`,
    [code, normalizedName, allowsFraction, tenantId]
  );
  if (unit) return { unit, created: true };
  const raced = await findUnit(client, tenantId, normalizedName);
  if (raced && raced.allows_fraction === allowsFraction) return { unit: raced, created: false };
  throw new HttpError(400, "validation_failed", { unitDefinitions: `The ${normalizedName} unit was created with a different fractional-quantity setting. Refresh the import and retry.` });
}

async function overviewSalesTrend(client, tenantId, locationId, trendDays) {
  const { rows } = await client.query(
    `WITH days AS (SELECT generate_series(current_date-($3::int-1),current_date,interval '1 day')::date AS day),
     sales AS (SELECT i.issued_on AS day,sum(i.total)::numeric(18,2) AS total FROM stockroom.sales_invoices i JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id WHERE i.tenant_id=$1 AND ($2::uuid IS NULL OR so.warehouse_id=$2) AND i.status='issued' AND i.issued_on BETWEEN current_date-($3::int-1) AND current_date GROUP BY i.issued_on),
     payments AS (SELECT p.paid_on AS day,sum(p.amount)::numeric(18,2) AS total FROM stockroom.sales_invoice_payments p JOIN stockroom.sales_invoices i ON i.tenant_id=p.tenant_id AND i.id=p.invoice_id AND i.status='issued' JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id WHERE p.tenant_id=$1 AND ($2::uuid IS NULL OR so.warehouse_id=$2) AND p.status='posted' AND p.paid_on BETWEEN current_date-($3::int-1) AND current_date GROUP BY p.paid_on)
     SELECT days.day::text AS date,COALESCE(sales.total,0)::text AS sales,COALESCE(payments.total,0)::text AS payments FROM days LEFT JOIN sales USING(day) LEFT JOIN payments USING(day) ORDER BY days.day`,
    [tenantId, locationId, trendDays]
  );
  return rows;
}

function parseConfig(env) {
  const production = env.NODE_ENV === "production";
  const appOrigin = env.APP_ORIGIN || (!production ? "http://localhost:5173" : "");
  let origin;
  try { origin = new URL(appOrigin).origin; } catch { throw new Error("APP_ORIGIN must be a valid origin"); }
  if (production && (!origin.startsWith("https://") || origin !== appOrigin.replace(/\/$/, ""))) throw new Error("Production APP_ORIGIN must be an HTTPS origin without a path");
  const secret = env.AUTH_RATE_LIMIT_SECRET || (!production ? randomBytes(32).toString("base64url") : "");
  if (Buffer.byteLength(secret) < 32) throw new Error("AUTH_RATE_LIMIT_SECRET must contain at least 32 bytes");
  const hashConcurrency = Number(env.AUTH_HASH_CONCURRENCY || 1);
  if (!Number.isInteger(hashConcurrency) || hashConcurrency < 1 || hashConcurrency > 8) throw new Error("AUTH_HASH_CONCURRENCY must be an integer from 1 to 8");
  const outboxKey = env.OUTBOX_ENCRYPTION_KEY ? Buffer.from(env.OUTBOX_ENCRYPTION_KEY, "base64") : null;
  if (outboxKey && outboxKey.length !== 32) throw new Error("OUTBOX_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  const emailEnabled = Boolean(env.RESEND_API_KEY && env.EMAIL_FROM && outboxKey);
  if (production && !emailEnabled) throw new Error("RESEND_API_KEY, EMAIL_FROM, and OUTBOX_ENCRYPTION_KEY are required in production");
  const supportFrom = typeof env.EMAIL_FROM === "string" ? env.EMAIL_FROM.match(/<([^<>]+)>/)?.[1] || env.EMAIL_FROM : "";
  const supportEmail = String(env.SUPPORT_EMAIL || supportFrom).trim();
  if (emailEnabled && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(supportEmail)) throw new Error("SUPPORT_EMAIL or EMAIL_FROM must contain a valid support mailbox");
  if (Boolean(env.GOOGLE_CLIENT_ID) !== Boolean(env.GOOGLE_CLIENT_SECRET)) throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together");
  return {
    production, origin, rateSecret: secret, outboxKey, emailEnabled, hashConcurrency,
    resendKey: env.RESEND_API_KEY, emailFrom: env.EMAIL_FROM, supportEmail,
    googleClientId: env.GOOGLE_CLIENT_ID || "", googleClientSecret: env.GOOGLE_CLIENT_SECRET || "",
    googleCallbackUrl: `${origin}${API}/auth/google/callback`,
    trustedProxies: new Set((env.TRUSTED_PROXY_IPS || "").split(",").map((ip) => ip.trim()).filter((ip) => isIP(ip))),
  };
}

function json(res, status, value, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(status === 204 ? undefined : JSON.stringify(value));
}

function setCookies(res, values) {
  res.setHeader("Set-Cookie", values);
}

function redirectGoogleError(res, config, code, clearStateCookie) {
  const headers = { Location: `${config.origin}/?google_error=${encodeURIComponent(code)}`, "Cache-Control": "no-store" };
  if (clearStateCookie) headers["Set-Cookie"] = clearStateCookie;
  res.writeHead(303, headers);
  res.end();
}

function redirectGoogleLinkError(res, config, code, clearStateCookie) {
  const headers = { Location: `${config.origin}/?google_link_error=${encodeURIComponent(code)}`, "Cache-Control": "no-store" };
  if (clearStateCookie) headers["Set-Cookie"] = clearStateCookie;
  res.writeHead(303, headers);
  res.end();
}

function clearCookies(config, secure) {
  const names = secure
    ? ["__Host-stockroom_session", "__Host-stockroom_csrf", "__Host-stockroom_google_signup", "__Host-stockroom_google_oauth_state"]
    : ["stockroom_session", "stockroom_csrf", "stockroom_google_signup", "stockroom_google_oauth_state"];
  return names.map((name, index) => cookie(name, "", { secure, httpOnly: index !== 1, sameSite: index === 1 ? "Strict" : "Lax", maxAge: 0, clear: true }));
}

function clearSessionCookie(sessionCookie, secure) {
  return cookie(sessionCookie, "", { secure, httpOnly: true, maxAge: 0, clear: true });
}

async function readJson(req, allowEmpty = false, maxBytes = BODY_LIMIT) {
  const length = req.headers["content-length"];
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes)) throw new HttpError(413, "request_too_large");
  const type = (req.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase();
  if (type !== "application/json") throw new HttpError(415, "content_type_must_be_json");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, "request_too_large");
    chunks.push(chunk);
  }
  if (!size && allowEmpty) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
    return value;
  } catch { throw new HttpError(400, "invalid_json"); }
}

function requireKeys(body, required, optional = []) {
  const allowed = new Set([...required, ...optional]);
  if (required.some((key) => !(key in body)) || Object.keys(body).some((key) => !allowed.has(key))) throw new HttpError(400, "validation_failed");
}

function locationInput(body) {
  requireKeys(body, ["name"], ["code", "address"]);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const rawCode = body.code === undefined ? "" : body.code;
  const code = typeof rawCode === "string" ? rawCode.trim().toUpperCase() : null;
  const rawAddress = body.address === undefined ? "" : body.address;
  const address = typeof rawAddress === "string" ? rawAddress.trim() : null;
  if (!name || [...name].length > 150 || /[\u0000-\u001f\u007f]/u.test(name) || code === null || (code && !/^[A-Z0-9][A-Z0-9._/-]{0,49}$/.test(code)) || address === null || address.length > 500 || /[\u0000-\u001f\u007f]/u.test(address)) {
    throw new HttpError(400, "validation_failed");
  }
  return { name, code: code || null, address: address || null };
}

function branchPayload(row) {
  return { id: row.id, name: row.name, ...(row.code ? { code: row.code } : {}), ...(row.address ? { address: row.address } : {}), active: row.status === "active", warehouses: [] };
}

function warehousePayload(row) {
  return { id: row.id, name: row.name, ...(row.code ? { code: row.code } : {}), ...(row.address ? { address: row.address } : {}), active: row.status === "active" };
}

function csvRequested(url) {
  if (!url.searchParams.has("format")) return false;
  if (url.searchParams.get("format") !== "csv" || url.searchParams.has("limit") || url.searchParams.has("offset")) {
    throw new HttpError(400, "validation_failed");
  }
  return true;
}

function exportRows(res, filename, headers, rows, map) {
  if (rows.length > EXPORT_LIMIT) throw new HttpError(422, "export_too_large");
  writeCsv(res, filename, headers, rows.map(map));
}

function contactInput(body, update = false) {
  const keys = ["name", "roles", ...(update ? ["email", "mobile", "gstin", "address"] : [])];
  const optional = [...(update ? [] : ["email", "mobile", "gstin", "address"]), "customerDiscountPercent"];
  requireKeys(body, keys, optional);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const roles = body.roles;
  if (!name || [...name].length > 150 || /[\u0000-\u001f\u007f]/u.test(name) || !Array.isArray(roles) || !roles.length || roles.length > 2 || new Set(roles).size !== roles.length || roles.some((role) => !["supplier", "customer"].includes(role))) {
    throw new HttpError(400, "validation_failed");
  }
  const optionalText = (key, maxLength) => {
    const value = body[key] === undefined ? "" : body[key];
    if (value === null) return null;
    if (typeof value !== "string" || [...value.trim()].length > maxLength || /[\u0000-\u001f\u007f]/u.test(value)) throw new HttpError(400, "validation_failed");
    return value.trim() || null;
  };
  const emailValue = optionalText("email", 254);
  const email = emailValue ? normalizeEmail(emailValue) : null;
  if (emailValue && !email) throw new HttpError(400, "validation_failed");
  const mobile = optionalText("mobile", 25);
  if (mobile && (!/^\+?[0-9][0-9 ().-]{5,24}$/.test(mobile) || mobile.replace(/\D/g, "").length < 7 || mobile.replace(/\D/g, "").length > 15)) throw new HttpError(400, "validation_failed");
  const gstinValue = optionalText("gstin", 15);
  const gstin = gstinValue?.toUpperCase() || null;
  if (gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) throw new HttpError(400, "validation_failed");
  let customerDiscountPercent;
  if (Object.hasOwn(body, "customerDiscountPercent")) {
    customerDiscountPercent = body.customerDiscountPercent === null || body.customerDiscountPercent === ""
      ? null : decimalText(body.customerDiscountPercent, 2, 3);
    if (body.customerDiscountPercent !== null && body.customerDiscountPercent !== "" &&
        (!customerDiscountPercent || scaledDecimal(customerDiscountPercent, 2) > 10000n)) {
      throw new HttpError(400, "validation_failed", { customerDiscountPercent: "Enter a percentage from 0 to 100 with up to 2 decimal places." });
    }
    if (customerDiscountPercent !== null && !roles.includes("customer")) {
      throw new HttpError(400, "validation_failed", { customerDiscountPercent: "Only customer contacts can have a sales discount." });
    }
  }

  let address = null;
  if (body.address !== undefined && body.address !== null) {
    if (!body.address || typeof body.address !== "object" || Array.isArray(body.address)) throw new HttpError(400, "validation_failed");
    requireKeys(body.address, [], ["label", "address", "city", "state", "stateCode", "postalCode", "countryCode"]);
    const read = (key, max) => {
      const raw = body.address[key] === undefined ? "" : body.address[key];
      if (typeof raw !== "string" || [...raw.trim()].length > max || /[\u0000-\u001f\u007f]/u.test(raw)) throw new HttpError(400, "validation_failed");
      return raw.trim();
    };
    const values = {
      label: read("label", 80) || "Primary",
      address: read("address", 300), city: read("city", 100), state: read("state", 100),
      postalCode: read("postalCode", 20), stateCode: read("stateCode", 2), countryCode: (read("countryCode", 2) || "IN").toUpperCase(),
    };
    if (!/^[A-Z]{2}$/.test(values.countryCode) || values.stateCode && !/^(0[1-9]|1[0-9]|2[0-9]|3[0-8])$/.test(values.stateCode)) throw new HttpError(400, "validation_failed");
    if ([values.address, values.city, values.state, values.postalCode].some(Boolean)) address = values;
  }
  return { name, roles: [...roles].sort(), email, mobile, gstin, address, customerDiscountPercent: roles.includes("customer") ? customerDiscountPercent : null };
}

function teamMemberInput(body) {
  requireKeys(body, ["name", "email", "mobile", "password", "role", "branches", "warehouses"]);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || [...name].length > 150 || /[\u0000-\u001f\u007f]/u.test(name)) throw new HttpError(400, "validation_failed", { name: "Enter a name up to 150 characters." });
  const email = normalizeEmail(body.email);
  if (!email || email.length > 254) throw new HttpError(400, "validation_failed", { email: "Enter a valid email address." });
  const mobile = typeof body.mobile === "string" ? body.mobile.trim() : "";
  if (!/^\+?[0-9][0-9 ().-]{5,24}$/.test(mobile) || mobile.replace(/\D/g, "").length < 7 || mobile.replace(/\D/g, "").length > 15) throw new HttpError(400, "validation_failed", { mobile: "Enter a valid mobile number." });
  if (typeof body.role !== "string" || body.role.length > 50) throw new HttpError(400, "validation_failed", { role: "Choose a valid role." });
  const passwordError = validatePassword(body.password);
  if (passwordError) throw new HttpError(400, "validation_failed", { password: passwordError });
  return { name, email, mobile, password: body.password, role: body.role, branches: body.branches, warehouses: body.warehouses };
}

function contactPayload(row) {
  return {
    id: row.id, name: row.name, roles: row.roles, email: row.email || undefined, mobile: row.mobile || undefined,
    gstin: row.gstin || undefined, active: row.status === "active",
    ...(Object.hasOwn(row, "customer_discount_percent") ? { customerDiscountPercent: row.customer_discount_percent } : {}),
    ...(row.address || row.city || row.state || row.postal_code ? { address: {
      ...(row.label ? { label: row.label } : {}), ...(row.address ? { address: row.address } : {}), ...(row.city ? { city: row.city } : {}),
      ...(row.state ? { state: row.state } : {}), ...(row.state_code ? { stateCode: row.state_code } : {}), ...(row.postal_code ? { postalCode: row.postal_code } : {}), countryCode: row.country_code || "IN",
    } } : {}),
  };
}

function purchaseOrderInput(body, create = false) {
  requireKeys(body, [...(create ? ["idempotencyKey"] : []), "supplierId", "warehouseId", "orderedOn", "lines"], ["expectedOn"]);
  if (create && (typeof body.idempotencyKey !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.idempotencyKey))) throw new HttpError(400, "validation_failed", { idempotencyKey: "Refresh and try again." });
  if (typeof body.supplierId !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.supplierId) || typeof body.warehouseId !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.warehouseId)) throw new HttpError(400, "validation_failed");
  if (!validDate(body.orderedOn)) throw new HttpError(400, "validation_failed", { orderedOn: "Enter a real date in YYYY-MM-DD format." });
  const expectedOn = body.expectedOn === undefined || body.expectedOn === null || body.expectedOn === "" ? null : body.expectedOn;
  if (expectedOn !== null && (!validDate(expectedOn) || expectedOn < body.orderedOn)) throw new HttpError(400, "validation_failed", { expectedOn: "Expected date must be a real date on or after the order date." });
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 100) throw new HttpError(400, "validation_failed", { lines: "Add between 1 and 100 order lines." });
  const products = new Set(); const lines = [];
  for (const row of body.lines) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new HttpError(400, "validation_failed", { lines: "Each order line must be an object." });
    requireKeys(row, ["productId", "quantity"], ["unitCostEstimate"]);
    if (typeof row.productId !== "string" || !new RegExp(`^${UUID}$`, "i").test(row.productId)) throw new HttpError(400, "validation_failed", { lines: "Each order line needs a valid product." });
    const productId = row.productId.toLowerCase();
    if (products.has(productId)) throw new HttpError(400, "validation_failed", { lines: "A product can appear only once per purchase order." });
    products.add(productId);
    const quantity = decimalText(row.quantity, 3, 12);
    const unitCostEstimate = row.unitCostEstimate === undefined || row.unitCostEstimate === null || row.unitCostEstimate === "" ? null : decimalText(row.unitCostEstimate, 4, 10);
    if (!quantity || scaledDecimal(quantity, 3) <= 0n) throw new HttpError(400, "validation_failed", { lines: "Quantity must be positive with at most 12 integer and 3 fractional digits." });
    if (row.unitCostEstimate !== undefined && row.unitCostEstimate !== null && row.unitCostEstimate !== "" && !unitCostEstimate) throw new HttpError(400, "validation_failed", { lines: "Estimated unit cost must be zero or more with at most 10 integer and 4 fractional digits." });
    lines.push({ productId, quantity, unitCostEstimate });
  }
  return { idempotencyKey: body.idempotencyKey?.toLowerCase(), supplierId: body.supplierId.toLowerCase(), warehouseId: body.warehouseId.toLowerCase(), orderedOn: body.orderedOn, expectedOn, lines };
}

function purchaseReceiptInput(body) {
  requireKeys(body, ["idempotencyKey", "businessDate", "lines"], ["supplierReference"]);
  if (typeof body.idempotencyKey !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.idempotencyKey) || !validDate(body.businessDate)) throw new HttpError(400, "validation_failed");
  const supplierReference = body.supplierReference === undefined || body.supplierReference === null ? null : body.supplierReference;
  if (supplierReference !== null && (typeof supplierReference !== "string" || [...supplierReference.trim()].length > 120 || /[\u0000-\u001f\u007f]/u.test(supplierReference))) throw new HttpError(400, "validation_failed", { supplierReference: "Supplier reference must be at most 120 printable characters." });
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 100) throw new HttpError(400, "validation_failed", { lines: "Add between 1 and 100 receipt lines." });
  const seen = new Set(); const lines = [];
  for (const row of body.lines) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new HttpError(400, "validation_failed", { lines: "Each receipt line must be an object." });
    requireKeys(row, ["purchaseOrderLineId", "quantity"], ["unitCost", "mrp", "batchNumber", "manufacturedAt", "expiresAt"]);
    if (typeof row.purchaseOrderLineId !== "string" || !new RegExp(`^${UUID}$`, "i").test(row.purchaseOrderLineId)) throw new HttpError(400, "validation_failed", { lines: "Each receipt line needs a valid purchase order line." });
    const purchaseOrderLineId = row.purchaseOrderLineId.toLowerCase();
    const batchNumber = row.batchNumber === undefined || row.batchNumber === null ? null : row.batchNumber;
    if (batchNumber !== null && (typeof batchNumber !== "string" || !batchNumber.trim() || [...batchNumber.trim()].length > 80 || /[\u0000-\u001f\u007f]/u.test(batchNumber))) throw new HttpError(400, "validation_failed", { lines: "Batch number must contain 1 to 80 printable characters." });
    const key = `${purchaseOrderLineId}:${batchNumber?.trim().toLowerCase() || ""}`;
    if (seen.has(key)) throw new HttpError(400, "validation_failed", { lines: "A purchase order line and batch can appear only once per receipt." });
    seen.add(key);
    const quantity = decimalText(row.quantity, 3, 12);
    if (!quantity || scaledDecimal(quantity, 3) <= 0n) throw new HttpError(400, "validation_failed", { lines: "Received quantity must be positive with at most 12 integer and 3 fractional digits." });
    const decimalField = (key, scale) => {
      if (row[key] === undefined || row[key] === null || row[key] === "") return null;
      const value = decimalText(row[key], scale, 10);
      if (!value) throw new HttpError(400, "validation_failed", { lines: `${key} must be zero or more with at most 10 integer digits.` });
      return value;
    };
    const unitCost = decimalField("unitCost", 4); const mrp = decimalField("mrp", 4);
    const manufacturedAt = row.manufacturedAt === undefined || row.manufacturedAt === null || row.manufacturedAt === "" ? null : row.manufacturedAt;
    const expiresAt = row.expiresAt === undefined || row.expiresAt === null || row.expiresAt === "" ? null : row.expiresAt;
    if (manufacturedAt !== null && !validDate(manufacturedAt) || expiresAt !== null && !validDate(expiresAt) || manufacturedAt && expiresAt && expiresAt < manufacturedAt) throw new HttpError(400, "validation_failed", { lines: "Batch dates must be real dates and expiry cannot precede manufacturing." });
    lines.push({ purchaseOrderLineId, quantity, unitCost, mrp, batchNumber: batchNumber?.trim() || null, manufacturedAt, expiresAt });
  }
  return { idempotencyKey: body.idempotencyKey.toLowerCase(), businessDate: body.businessDate, supplierReference: supplierReference?.trim() || null, lines };
}

function stockReturnInput(body) {
  requireKeys(body, ["idempotencyKey", "businessDate", "reason", "kind", "sourceDocumentId", "lines"]);
  if (typeof body.idempotencyKey !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.idempotencyKey) || !validDate(body.businessDate) || !["customer", "supplier"].includes(body.kind) || typeof body.sourceDocumentId !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.sourceDocumentId)) throw new HttpError(400, "validation_failed");
  if (typeof body.reason !== "string" || !body.reason.trim() || [...body.reason.trim()].length > 500 || /[\u0000-\u001f\u007f]/u.test(body.reason)) throw new HttpError(400, "validation_failed", { reason: "Enter a reason of up to 500 printable characters." });
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 100) throw new HttpError(400, "validation_failed", { lines: "Add between 1 and 100 return lines." });
  const seen = new Set(); const lines = [];
  for (const row of body.lines) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new HttpError(400, "validation_failed", { lines: "Each return line must be an object." });
    requireKeys(row, ["originalDocumentLineId", "quantity", "disposition"]);
    if (typeof row.originalDocumentLineId !== "string" || !new RegExp(`^${UUID}$`, "i").test(row.originalDocumentLineId)) throw new HttpError(400, "validation_failed", { lines: "Each return line needs a valid source line." });
    const originalDocumentLineId = row.originalDocumentLineId.toLowerCase();
    if (seen.has(originalDocumentLineId)) throw new HttpError(400, "validation_failed", { lines: "A source line can appear only once per return." });
    seen.add(originalDocumentLineId);
    const quantity = decimalText(row.quantity, 3, 12);
    if (!quantity || scaledDecimal(quantity, 3) <= 0n) throw new HttpError(400, "validation_failed", { lines: "Return quantity must be positive with at most 12 integer and 3 fractional digits." });
    if (!["sellable", "quarantine", "damaged"].includes(row.disposition)) throw new HttpError(400, "validation_failed", { lines: "Choose sellable, quarantine, or damaged for every line." });
    lines.push({ originalDocumentLineId, quantity, disposition: row.disposition });
  }
  return { idempotencyKey: body.idempotencyKey.toLowerCase(), businessDate: body.businessDate, reason: body.reason.trim(), kind: body.kind, sourceDocumentId: body.sourceDocumentId.toLowerCase(), lines };
}

function returnReversalInput(body) {
  requireKeys(body, ["idempotencyKey", "reason"]);
  if (typeof body.idempotencyKey !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.idempotencyKey)) throw new HttpError(400, "validation_failed");
  if (typeof body.reason !== "string" || !body.reason.trim() || [...body.reason.trim()].length > 500 || /[\u0000-\u001f\u007f]/u.test(body.reason)) throw new HttpError(400, "validation_failed", { reason: "Enter a reversal reason of up to 500 printable characters." });
  return { idempotencyKey: body.idempotencyKey.toLowerCase(), reason: body.reason.trim() };
}

function salesOrderInput(body, create = false) {
  requireKeys(body, [...(create ? ["idempotencyKey"] : []), "customerId", "warehouseId", "orderedOn", "lines"]);
  if (create && (typeof body.idempotencyKey !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.idempotencyKey))) throw new HttpError(400, "validation_failed", { idempotencyKey: "Refresh and try again." });
  if (typeof body.customerId !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.customerId) || typeof body.warehouseId !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.warehouseId) || !validDate(body.orderedOn)) throw new HttpError(400, "validation_failed");
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 100) throw new HttpError(400, "validation_failed", { lines: "Add between 1 and 100 order lines." });
  const products = new Set(); const lines = [];
  for (const row of body.lines) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new HttpError(400, "validation_failed", { lines: "Each order line must be an object." });
    requireKeys(row, ["productId", "quantity"], ["unitPrice", "batchId"]);
    if (typeof row.productId !== "string" || !new RegExp(`^${UUID}$`, "i").test(row.productId)) throw new HttpError(400, "validation_failed", { lines: "Each order line needs a valid product." });
    const productId = row.productId.toLowerCase();
    if (products.has(productId)) throw new HttpError(400, "validation_failed", { lines: "A product can appear only once per sales order." });
    products.add(productId);
    const quantity = decimalText(row.quantity, 3, 12);
    const unitPrice = row.unitPrice === undefined || row.unitPrice === null || row.unitPrice === "" ? null : decimalText(row.unitPrice, 4, 10);
    const batchId = row.batchId === undefined || row.batchId === null || row.batchId === "" ? null : typeof row.batchId === "string" && new RegExp(`^${UUID}$`, "i").test(row.batchId) ? row.batchId.toLowerCase() : undefined;
    if (!quantity || scaledDecimal(quantity, 3) <= 0n) throw new HttpError(400, "validation_failed", { lines: "Quantity must be positive with at most 12 integer and 3 fractional digits." });
    if (row.unitPrice !== undefined && row.unitPrice !== null && row.unitPrice !== "" && !unitPrice) throw new HttpError(400, "validation_failed", { lines: "Unit price must be zero or more with at most 10 integer and 4 fractional digits." });
    if (batchId === undefined) throw new HttpError(400, "validation_failed", { lines: "Choose a valid product batch." });
    lines.push({ productId, quantity, unitPrice, batchId });
  }
  return { idempotencyKey: body.idempotencyKey?.toLowerCase(), customerId: body.customerId.toLowerCase(), warehouseId: body.warehouseId.toLowerCase(), orderedOn: body.orderedOn, lines };
}

async function validateSalesLineBatches(client, tenantId, lines) {
  const selected = lines.filter((line) => line.batchId);
  if (!selected.length) return;
  const { rows } = await client.query(`SELECT pb.id,pb.product_id,pb.status,p.track_batches
    FROM stockroom.product_batches pb JOIN stockroom.products p ON p.tenant_id=pb.tenant_id AND p.id=pb.product_id
    WHERE pb.tenant_id=$1 AND pb.id=ANY($2::uuid[]) AND (pb.expires_on IS NULL OR pb.expires_on>=current_date) ORDER BY pb.id FOR UPDATE OF pb,p`, [tenantId, selected.map((line) => line.batchId)]);
  const batches = new Map(rows.map((row) => [row.id, row]));
  if (selected.some((line) => {
    const batch = batches.get(line.batchId);
    return !batch || batch.product_id !== line.productId || !batch.track_batches || batch.status !== "active";
  })) throw new HttpError(400, "validation_failed", { lines: "Choose an active, unexpired batch for the selected product." });
}

function salesDispatchInput(body) {
  requireKeys(body, ["idempotencyKey", "businessDate", "lines"]);
  if (typeof body.idempotencyKey !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.idempotencyKey) || !validDate(body.businessDate)) throw new HttpError(400, "validation_failed");
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 100) throw new HttpError(400, "validation_failed", { lines: "Add between 1 and 100 dispatch lines." });
  const seen = new Set(); const lines = [];
  for (const row of body.lines) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new HttpError(400, "validation_failed", { lines: "Each dispatch line must be an object." });
    requireKeys(row, ["salesOrderLineId", "quantity"]);
    if (typeof row.salesOrderLineId !== "string" || !new RegExp(`^${UUID}$`, "i").test(row.salesOrderLineId)) throw new HttpError(400, "validation_failed", { lines: "Each dispatch line needs a valid sales order line." });
    const salesOrderLineId = row.salesOrderLineId.toLowerCase();
    if (seen.has(salesOrderLineId)) throw new HttpError(400, "validation_failed", { lines: "A sales order line can appear only once per dispatch." });
    seen.add(salesOrderLineId);
    const quantity = decimalText(row.quantity, 3, 12);
    if (!quantity || scaledDecimal(quantity, 3) <= 0n) throw new HttpError(400, "validation_failed", { lines: "Dispatch quantity must be positive with at most 12 integer and 3 fractional digits." });
    lines.push({ salesOrderLineId, quantity });
  }
  return { idempotencyKey: body.idempotencyKey.toLowerCase(), businessDate: body.businessDate, lines };
}

function salesLinePriceInput(body) {
  requireKeys(body, ["lines"]);
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 100) throw new HttpError(400, "validation_failed", { lines: "Add between 1 and 100 sale prices." });
  const seen = new Set();
  return body.lines.map((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new HttpError(400, "validation_failed", { lines: "Each price must be an object." });
    requireKeys(row, ["salesOrderLineId", "unitPrice"]);
    if (typeof row.salesOrderLineId !== "string" || !new RegExp(`^${UUID}$`, "i").test(row.salesOrderLineId)) throw new HttpError(400, "validation_failed", { lines: "Each price needs a valid sales order line." });
    const salesOrderLineId = row.salesOrderLineId.toLowerCase(); const unitPrice = decimalText(row.unitPrice, 4, 10);
    if (seen.has(salesOrderLineId)) throw new HttpError(400, "validation_failed", { lines: "A sales order line can appear only once." });
    if (!unitPrice) throw new HttpError(400, "validation_failed", { unitPrice: "Enter a price with up to 10 integer and 4 fractional digits." });
    seen.add(salesOrderLineId); return { salesOrderLineId, unitPrice };
  });
}

const INDIA_STATE_CODES = new Set(["01","02","03","04","05","06","07","08","09","10","11","12","13","14","15","16","17","18","19","20","21","22","23","24","26","27","28","29","30","31","32","33","34","35","36","37","38","97"]);

function invoiceSettingsInput(body) {
  requireKeys(body, ["legalName", "address", "city", "state", "postalCode", "stateCode", "taxRegime", "invoicePrefix"], ["email", "phone", "gstin", "footerNote"]);
  const read = (key, max) => {
    const value = body[key];
    if (typeof value !== "string" || [...value.trim()].length > max || /[\u0000-\u001f\u007f]/u.test(value)) throw new HttpError(400, "validation_failed", { [key]: `Enter up to ${max} printable characters.` });
    return value.trim();
  };
  const legalName = read("legalName", 150); const address = read("address", 500); const city = read("city", 100);
  const state = read("state", 100); const postalCode = read("postalCode", 20); const stateCode = read("stateCode", 2);
  const taxRegime = body.taxRegime; const invoicePrefix = read("invoicePrefix", 3).toUpperCase();
  const email = body.email === undefined || body.email === "" ? null : normalizeEmail(read("email", 254));
  const phone = body.phone === undefined || body.phone === "" ? null : read("phone", 30);
  const gstin = body.gstin === undefined || body.gstin === "" ? null : read("gstin", 15).toUpperCase();
  const footerNote = body.footerNote === undefined || body.footerNote === "" ? null : read("footerNote", 240);
  if (!legalName || !address || !city || !state || !postalCode || !INDIA_STATE_CODES.has(stateCode) || !["regular", "composition", "unregistered"].includes(taxRegime) || !/^[A-Z0-9]{1,3}$/.test(invoicePrefix)) throw new HttpError(400, "validation_failed", { profile: "Complete the business name, address, state, tax registration, and invoice prefix." });
  if (body.email && !email) throw new HttpError(400, "validation_failed", { email: "Enter a valid email address." });
  if (taxRegime === "unregistered" ? gstin !== null : !gstin || !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin) || gstin.slice(0, 2) !== stateCode) throw new HttpError(400, "validation_failed", { gstin: "Enter a valid GSTIN that matches the selected state, or choose unregistered." });
  return { legalName, address, city, state, postalCode, stateCode, taxRegime, invoicePrefix, email, phone, gstin, footerNote };
}

function salesInvoiceInput(body) {
  requireKeys(body, ["idempotencyKey", "dispatchId", "issuedOn"], ["dueOn", "preview", "expectedTotal"]);
  if (body.preview !== undefined && body.preview !== true) throw new HttpError(400, "validation_failed");
  if (body.expectedTotal !== undefined && (typeof body.expectedTotal !== "string" || !/^\d{1,16}\.\d{2}$/.test(body.expectedTotal))) throw new HttpError(400, "validation_failed");
  if (typeof body.idempotencyKey !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.idempotencyKey) || typeof body.dispatchId !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.dispatchId) || !validDate(body.issuedOn)) throw new HttpError(400, "validation_failed");
  const dueOn = body.dueOn === undefined || body.dueOn === null || body.dueOn === "" ? null : body.dueOn;
  if (dueOn !== null && (!validDate(dueOn) || dueOn < body.issuedOn)) throw new HttpError(400, "validation_failed", { dueOn: "Due date must be on or after the invoice date." });
  return { idempotencyKey: body.idempotencyKey.toLowerCase(), dispatchId: body.dispatchId.toLowerCase(), issuedOn: body.issuedOn, dueOn, preview: body.preview, expectedTotal: body.expectedTotal };
}

function invoicePaymentInput(body) {
  requireKeys(body, ["idempotencyKey", "amount", "method", "paidOn"], ["reference"]);
  if (typeof body.idempotencyKey !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.idempotencyKey) || !validDate(body.paidOn) || !["cash", "bank_transfer", "upi", "card", "cheque", "other"].includes(body.method)) throw new HttpError(400, "validation_failed");
  const amount = decimalText(body.amount, 2, 16);
  if (!amount || scaledDecimal(amount, 2) <= 0n) throw new HttpError(400, "validation_failed", { amount: "Payment must be greater than zero, with at most two decimal places." });
  const reference = body.reference === undefined || body.reference === null || body.reference === "" ? null : body.reference;
  if (reference !== null && (typeof reference !== "string" || [...reference.trim()].length > 120 || /[\u0000-\u001f\u007f]/u.test(reference))) throw new HttpError(400, "validation_failed", { reference: "Reference must be at most 120 printable characters." });
  return { idempotencyKey: body.idempotencyKey.toLowerCase(), amount, method: body.method, paidOn: body.paidOn, reference: reference?.trim() || null };
}

function invoicePaymentReversalInput(body) {
  requireKeys(body, ["reason"]);
  if (typeof body.reason !== "string" || !body.reason.trim() || [...body.reason.trim()].length > 240 || /[\u0000-\u001f\u007f]/u.test(body.reason)) throw new HttpError(400, "validation_failed", { reason: "Enter a reason of up to 240 printable characters." });
  return body.reason.trim();
}

function financialYear(date) {
  const [year, month] = date.split("-").map(Number); const start = month >= 4 ? year : year - 1;
  return `${String(start).slice(-2)}-${String(start + 1).slice(-2)}`;
}

function productTaxSettingsInput(body) {
  requireKeys(body, ["taxTreatment", "hsnCode"], ["gstRate", "cess"]);
  const treatments = new Set(["taxable", "exempt", "nil-rated", "non-gst"]); const fields = {};
  if (!treatments.has(body.taxTreatment)) fields.taxTreatment = "Choose a supported tax treatment.";
  const validRate = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;
  if (body.taxTreatment === "taxable" && !validRate(body.gstRate)) fields.gstRate = "Enter a GST rate from 0 to 100 with up to 2 decimal places.";
  else if (body.gstRate !== undefined && body.taxTreatment !== "taxable") fields.gstRate = "GST rate is only allowed for taxable products.";
  if (body.cess !== undefined && (body.taxTreatment !== "taxable" || !validRate(body.cess))) fields.cess = "Cess is only allowed for taxable products and must be from 0 to 100 with up to 2 decimal places.";
  if (typeof body.hsnCode !== "string" || !/^\d{2,8}$/.test(body.hsnCode)) fields.hsnCode = "Enter an HSN code with 2 to 8 digits.";
  if (Object.keys(fields).length) throw new HttpError(400, "validation_failed", fields);
  return { treatment: body.taxTreatment, hsnCode: body.hsnCode || null, gstRate: body.gstRate ?? null, cess: body.cess ?? null };
}

function productResponse(row) {
  return {
    id: row.id, sku: row.sku, name: row.name, unit: row.unit,
    categoryId: row.category_id ?? null,
    categoryName: row.category_name ?? row.category ?? null,
    parentCategoryName: row.parent_category_name ?? null,
    ...(row.tax_treatment ? { taxTreatment: row.tax_treatment } : {}),
    ...(row.hsn_code ? { hsnCode: row.hsn_code } : {}),
    ...(row.gst_rate !== null && row.gst_rate !== undefined ? { gstRate: Number(row.gst_rate) } : {}),
    ...(row.cess_rate !== null && row.cess_rate !== undefined ? { cess: Number(row.cess_rate) } : {}),
    trackBatches: row.track_batches, stockByLocation: [],
  };
}

function productCategoryResponse(row) {
  return {
    id: row.id, name: row.name, parentId: row.parent_id ?? null, status: row.status,
    productCount: Number(row.product_count ?? 0),
    subcategoryCount: Number(row.subcategory_count ?? 0),
    activeSubcategoryCount: Number(row.active_subcategory_count ?? 0),
  };
}

function decimalText(value, scale, maxWholeDigits) {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value.trim())) return null;
  let [whole, fraction = ""] = value.trim().split(".");
  whole = whole.replace(/^0+(?=\d)/, "");
  if (whole.length > maxWholeDigits || fraction.length > scale) return null;
  fraction = fraction.replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

function scaledDecimal(value, scale) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(`${whole}${fraction.padEnd(scale, "0")}`);
}

function formatScaledDecimal(value, scale) {
  const negative = value < 0n; const absolute = negative ? -value : value; const divisor = 10n ** BigInt(scale);
  return `${negative ? "-" : ""}${absolute / divisor}.${String(absolute % divisor).padStart(scale, "0")}`;
}

function signedDecimalText(value, scale, maxWholeDigits) {
  if (typeof value !== "string") return null;
  const negative = value.startsWith("-");
  const unsigned = negative ? value.slice(1) : value;
  const normalized = decimalText(unsigned, scale, maxWholeDigits);
  return normalized && scaledDecimal(normalized, scale) !== 0n ? `${negative ? "-" : ""}${normalized}` : null;
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

async function purchaseOrderPayload(client, tenantId, purchaseOrderId, canManageCosts) {
  const { rows: [order] } = await client.query(
    `SELECT po.id,po.order_number,po.status,po.ordered_on::text,po.expected_on::text,po.created_at,
            c.id AS supplier_id,c.name AS supplier_name,w.id AS warehouse_id,w.name AS warehouse_name
       FROM stockroom.purchase_orders po
       JOIN stockroom.contacts c ON c.tenant_id=po.tenant_id AND c.id=po.supplier_id
       JOIN stockroom.warehouses w ON w.tenant_id=po.tenant_id AND w.id=po.warehouse_id
      WHERE po.tenant_id=$1 AND po.id=$2`, [tenantId, purchaseOrderId]
  );
  if (!order) throw new HttpError(404, "not_found");
  const { rows } = await client.query(
    `SELECT pol.id,pol.product_id,p.sku,p.name AS product_name,p.track_batches,u.name AS unit,pol.ordered_quantity::text,
            COALESCE(sum(sdl.quantity) FILTER (WHERE sd.status='posted'),0)::text AS received_quantity,
            GREATEST(pol.ordered_quantity-COALESCE(sum(sdl.quantity) FILTER (WHERE sd.status='posted'),0),0)::text AS remaining_quantity,
            pol.unit_cost_estimate::text
       FROM stockroom.purchase_order_lines pol
       JOIN stockroom.products p ON p.tenant_id=pol.tenant_id AND p.id=pol.product_id
       JOIN stockroom.units u ON u.id=p.unit_id
       LEFT JOIN stockroom.purchase_receipt_lines prl ON prl.tenant_id=pol.tenant_id AND prl.purchase_order_line_id=pol.id
       LEFT JOIN stockroom.stock_document_lines sdl ON sdl.tenant_id=prl.tenant_id AND sdl.id=prl.stock_document_line_id
       LEFT JOIN stockroom.stock_documents sd ON sd.tenant_id=sdl.tenant_id AND sd.id=sdl.document_id AND sd.document_type='purchase_receipt'
      WHERE pol.tenant_id=$1 AND pol.purchase_order_id=$2
      GROUP BY pol.id,p.id,u.id ORDER BY pol.line_number`, [tenantId, purchaseOrderId]
  );
  return {
    id: order.id, orderNumber: order.order_number, status: order.status,
    supplier: { id: order.supplier_id, name: order.supplier_name },
    warehouse: { id: order.warehouse_id, name: order.warehouse_name },
    orderedOn: order.ordered_on, ...(order.expected_on ? { expectedOn: order.expected_on } : {}),
    createdAt: new Date(order.created_at).toISOString(), canManageCosts,
    lines: rows.map((row) => ({
      id: row.id, productId: row.product_id, sku: row.sku, name: row.product_name, unit: row.unit, trackBatches: row.track_batches,
      orderedQuantity: row.ordered_quantity, receivedQuantity: row.received_quantity, remainingQuantity: row.remaining_quantity,
      ...(canManageCosts && row.unit_cost_estimate !== null ? { unitCostEstimate: row.unit_cost_estimate } : {}),
    })),
  };
}

async function salesOrderPayload(client, tenantId, salesOrderId, canReadPrices) {
  const { rows: [order] } = await client.query(
    `SELECT so.id,so.order_number,so.status,so.ordered_on::text,so.created_at,so.discount_percent::text,so.discount_source,
            c.id AS customer_id,c.name AS customer_name,w.id AS warehouse_id,w.name AS warehouse_name
       FROM stockroom.sales_orders so
       JOIN stockroom.contacts c ON c.tenant_id=so.tenant_id AND c.id=so.customer_id
       JOIN stockroom.warehouses w ON w.tenant_id=so.tenant_id AND w.id=so.warehouse_id
      WHERE so.tenant_id=$1 AND so.id=$2`, [tenantId, salesOrderId]
  );
  if (!order) throw new HttpError(404, "not_found");
  const { rows } = await client.query(
    `SELECT sol.id,sol.product_id,p.sku,p.name AS product_name,p.track_batches,u.name AS unit,sol.selected_batch_id,pb.batch_number AS selected_batch_number,
            sol.ordered_quantity::text,sol.unit_price::text,sol.discount_amount::text,
            CASE WHEN sol.unit_price IS NULL THEN NULL ELSE round(sol.ordered_quantity*sol.unit_price,4)-COALESCE(sol.discount_amount,0) END::text AS line_net_amount,
            COALESCE((SELECT sum(sdl.quantity) FROM stockroom.dispatch_lines dl
              JOIN stockroom.stock_document_lines sdl ON sdl.tenant_id=dl.tenant_id AND sdl.id=dl.stock_document_line_id
              JOIN stockroom.stock_documents sd ON sd.tenant_id=sdl.tenant_id AND sd.id=sdl.document_id
             WHERE dl.tenant_id=sol.tenant_id AND dl.sales_order_line_id=sol.id AND sd.document_type='dispatch' AND sd.status='posted'),0)::text AS dispatched_quantity,
            COALESCE((SELECT sum(sr.quantity) FROM stockroom.stock_reservations sr
             WHERE sr.tenant_id=sol.tenant_id AND sr.sales_order_line_id=sol.id AND sr.status='active'),0)::text AS reserved_quantity
       FROM stockroom.sales_order_lines sol
       JOIN stockroom.products p ON p.tenant_id=sol.tenant_id AND p.id=sol.product_id
       LEFT JOIN stockroom.product_batches pb ON pb.tenant_id=sol.tenant_id AND pb.id=sol.selected_batch_id
       JOIN stockroom.units u ON u.id=p.unit_id
      WHERE sol.tenant_id=$1 AND sol.sales_order_id=$2 ORDER BY sol.line_number`, [tenantId, salesOrderId]
  );
  const { rows: dispatches } = await client.query(
    `SELECT d.id,d.document_number,d.business_date::text,d.posted_at,count(dl.stock_document_line_id)::int AS line_count,
            COALESCE(sum(l.quantity),0)::text AS total_quantity
       FROM stockroom.dispatches x
       JOIN stockroom.stock_documents d ON d.tenant_id=x.tenant_id AND d.id=x.stock_document_id
       JOIN stockroom.dispatch_lines dl ON dl.tenant_id=x.tenant_id
       JOIN stockroom.stock_document_lines l ON l.tenant_id=dl.tenant_id AND l.id=dl.stock_document_line_id AND l.document_id=d.id
      WHERE x.tenant_id=$1 AND x.sales_order_id=$2 AND d.status='posted'
      GROUP BY d.id ORDER BY d.business_date DESC,d.id DESC`, [tenantId, salesOrderId]
  );
  return {
    id: order.id, orderNumber: order.order_number, status: order.status,
    customer: { id: order.customer_id, name: order.customer_name },
    warehouse: { id: order.warehouse_id, name: order.warehouse_name },
    orderedOn: order.ordered_on, createdAt: new Date(order.created_at).toISOString(), canReadPrices,
    ...(canReadPrices ? { discountPercent: order.discount_percent, discountSource: order.discount_source } : {}),
    lines: rows.map((row) => {
      const remaining = scaledDecimal(row.ordered_quantity, 3) - scaledDecimal(row.dispatched_quantity, 3);
      return {
        id: row.id, productId: row.product_id, sku: row.sku, name: row.product_name, unit: row.unit, trackBatches: row.track_batches,
        ...(row.selected_batch_id ? { batchId: row.selected_batch_id, batchNumber: row.selected_batch_number || undefined } : {}),
        orderedQuantity: row.ordered_quantity, dispatchedQuantity: row.dispatched_quantity,
        remainingQuantity: formatScaledDecimal(remaining, 3),
        reservedQuantity: row.reserved_quantity,
        ...(canReadPrices && row.unit_price !== null ? { unitPrice: row.unit_price } : {}),
        ...(canReadPrices && row.discount_amount !== null ? { discountAmount: row.discount_amount } : {}),
        ...(canReadPrices && row.line_net_amount !== null ? { lineNetAmount: row.line_net_amount } : {}),
      };
    }),
    dispatches: dispatches.map((row) => ({ id: row.id, documentNumber: row.document_number, businessDate: row.business_date, postedAt: new Date(row.posted_at).toISOString(), lineCount: row.line_count, totalQuantity: row.total_quantity })),
  };
}

async function salesInvoicePayload(client, tenantId, invoiceId) {
  const { rows: [invoice] } = await client.query(`SELECT i.*,so.order_number,d.document_number AS dispatch_number,d.business_date::text AS dispatch_date,
      COALESCE((SELECT sum(p.amount) FROM stockroom.sales_invoice_payments p WHERE p.tenant_id=i.tenant_id AND p.invoice_id=i.id AND p.status='posted'),0)::numeric(18,2)::text AS paid_total,
      greatest(i.total-COALESCE((SELECT sum(p.amount) FROM stockroom.sales_invoice_payments p WHERE p.tenant_id=i.tenant_id AND p.invoice_id=i.id AND p.status='posted'),0),0)::numeric(18,2)::text AS balance_due,
      (i.due_on < (now() AT TIME ZONE 'Asia/Kolkata')::date) AS overdue
    FROM stockroom.sales_invoices i JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id
    JOIN stockroom.stock_documents d ON d.tenant_id=i.tenant_id AND d.id=i.dispatch_document_id
    WHERE i.tenant_id=$1 AND i.id=$2`, [tenantId, invoiceId]);
  if (!invoice) throw new HttpError(404, "not_found");
  const [{ rows: lines }, { rows: payments }] = await Promise.all([
    client.query("SELECT * FROM stockroom.sales_invoice_lines WHERE tenant_id=$1 AND invoice_id=$2 ORDER BY line_number", [tenantId, invoiceId]),
    client.query("SELECT id,amount::text,method,paid_on::text,reference,status,created_at,reversal_reason,reversed_at FROM stockroom.sales_invoice_payments WHERE tenant_id=$1 AND invoice_id=$2 ORDER BY paid_on,id", [tenantId, invoiceId]),
  ]);
  const settled = scaledDecimal(invoice.paid_total, 2) >= scaledDecimal(invoice.total, 2);
  const paymentStatus = invoice.status === "voided" ? "voided" : settled ? "paid" : scaledDecimal(invoice.paid_total, 2) > 0n ? "partially_paid" : invoice.overdue ? "overdue" : "unpaid";
  return {
    id: invoice.id, invoiceNumber: invoice.invoice_number, financialYear: invoice.financial_year, invoiceType: invoice.invoice_type, status: invoice.status,
    paymentStatus, issuedOn: invoice.issued_on instanceof Date ? invoice.issued_on.toISOString().slice(0, 10) : invoice.issued_on,
    dueOn: invoice.due_on instanceof Date ? invoice.due_on.toISOString().slice(0, 10) : invoice.due_on || undefined,
    order: { id: invoice.sales_order_id, number: invoice.order_number }, dispatch: { id: invoice.dispatch_document_id, number: invoice.dispatch_number, date: invoice.dispatch_date },
    seller: { name: invoice.seller_name, address: invoice.seller_address, city: invoice.seller_city, state: invoice.seller_state, postalCode: invoice.seller_postal_code, stateCode: invoice.seller_state_code, email: invoice.seller_email || undefined, phone: invoice.seller_phone || undefined, gstin: invoice.seller_gstin || undefined, taxRegime: invoice.seller_tax_regime, footerNote: invoice.footer_note || undefined },
    customer: { name: invoice.customer_name, email: invoice.customer_email || undefined, phone: invoice.customer_phone || undefined, gstin: invoice.customer_gstin || undefined, address: invoice.customer_address || undefined, city: invoice.customer_city || undefined, state: invoice.customer_state || undefined, postalCode: invoice.customer_postal_code || undefined, stateCode: invoice.customer_state_code || undefined },
    placeOfSupplyStateCode: invoice.place_of_supply_state_code || undefined,
    totals: { subtotal: invoice.subtotal, discount: invoice.discount_total, taxable: invoice.taxable_total, cgst: invoice.cgst_total, sgst: invoice.sgst_total, igst: invoice.igst_total, cess: invoice.cess_total, total: invoice.total, paid: invoice.paid_total, balanceDue: invoice.balance_due },
    lines: lines.map((line) => ({ id: line.id, number: line.line_number, productId: line.product_id, sku: line.sku, description: line.description, hsnCode: line.hsn_code || undefined, unit: line.unit, quantity: line.quantity, unitPrice: line.unit_price, subtotal: line.subtotal, discountPercent: line.discount_percent, discount: line.discount_amount, taxableValue: line.taxable_value, taxTreatment: line.tax_treatment, gstRate: line.gst_rate, cessRate: line.cess_rate, cgst: line.cgst_amount, sgst: line.sgst_amount, igst: line.igst_amount, cess: line.cess_amount, total: line.line_total })),
     payments: payments.map((payment) => ({ id: payment.id, amount: payment.amount, method: payment.method, paidOn: payment.paid_on, reference: payment.reference || undefined, status: payment.status, createdAt: new Date(payment.created_at).toISOString(), reversalReason: payment.reversal_reason || undefined, reversedAt: payment.reversed_at ? new Date(payment.reversed_at).toISOString() : undefined })),
  };
}

function stockResponse(row, warehouseId, canReadCosts) {
  return {
    id: row.stock_id, productId: row.product_id, warehouseId, quantity: Number(row.quantity),
    ...(canReadCosts && row.unit_cost !== null && row.unit_cost !== undefined ? { unitCost: Number(row.unit_cost) } : {}),
    ...(row.batch_number ? { batchNumber: row.batch_number } : {}),
    ...(row.manufactured_on ? { manufacturedAt: row.manufactured_on instanceof Date ? row.manufactured_on.toISOString().slice(0, 10) : row.manufactured_on } : {}),
    ...(row.expires_on ? { expiresAt: row.expires_on instanceof Date ? row.expires_on.toISOString().slice(0, 10) : row.expires_on } : {}),
    ...(row.mrp !== null && row.mrp !== undefined ? { mrp: Number(row.mrp) } : {}),
  };
}

function publicToken(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

function clientIp(req, config) {
  const remote = req.socket?.remoteAddress || "unknown";
  if (!config.trustedProxies.has(remote)) return remote;
  const forwarded = req.headers["x-forwarded-for"];
  const candidate = typeof forwarded === "string" ? forwarded.split(",")[0].trim() : "";
  return isIP(candidate) ? candidate : remote;
}

function encryptPayload(key, payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return { encrypted, iv, tag: cipher.getAuthTag() };
}

function membershipsFor(pool, userId) {
  return pool.query(
    `SELECT m.id, m.tenant_id, t.name AS tenant_name, r.key AS role
       FROM stockroom.memberships m
       JOIN stockroom.tenants t ON t.id = m.tenant_id
       JOIN stockroom.roles r ON r.id = m.role_id
      WHERE m.user_id = $1 AND m.status = 'active' AND t.status = 'active'
      ORDER BY t.name, m.id`, [userId]
  ).then(async ({ rows }) => {
    if (!rows.length) return [];
    const ids = rows.map((row) => row.id);
    const [branches, warehouses] = await Promise.all([
      pool.query("SELECT membership_id, branch_id FROM stockroom.membership_branch_scopes WHERE membership_id = ANY($1::uuid[])", [ids]),
      pool.query("SELECT membership_id, warehouse_id FROM stockroom.membership_warehouse_scopes WHERE membership_id = ANY($1::uuid[])", [ids]),
    ]);
    return rows.map((row) => ({
      tenantId: row.tenant_id,
      name: row.tenant_name,
      role: row.role,
      tenantWide: ["tenant_owner", "administrator"].includes(row.role),
      branches: branches.rows.filter((scope) => scope.membership_id === row.id).map((scope) => scope.branch_id),
      warehouses: warehouses.rows.filter((scope) => scope.membership_id === row.id).map((scope) => scope.warehouse_id),
    }));
  });
}

export async function createAuthApi(pool, options = {}) {
  const env = options.env || process.env;
  const config = parseConfig(env);
  const gate = options.hashGate || createHashGate(config.hashConcurrency);
  const doHash = options.hashPassword || ((password) => hashPassword(password, gate));
  const doVerify = options.verifyPassword || ((password, encoded) => verifyPassword(password, encoded, gate));
  const dummyHash = options.dummyHash || await doHash(randomBytes(32).toString("base64url"));
  const secure = config.production;
  const sessionCookie = secure ? "__Host-stockroom_session" : "stockroom_session";
  const csrfCookie = secure ? "__Host-stockroom_csrf" : "stockroom_csrf";
  const googleSignupCookie = secure ? "__Host-stockroom_google_signup" : "stockroom_google_signup";
  const googleStateCookie = secure ? "__Host-stockroom_google_oauth_state" : "stockroom_google_oauth_state";
  const clearGoogleStateCookie = cookie(googleStateCookie, "", { secure, httpOnly: true, sameSite: "Lax", maxAge: 0, clear: true });

  async function rateLimit(req, key, max, windowSeconds, { includeIp = true } = {}) {
    const ip = clientIp(req, config);
    const hashes = [...(includeIp ? [keyedHash(config.rateSecret, `ip:${ip}`)] : []), ...(key ? [keyedHash(config.rateSecret, `key:${key}`)] : [])];
    let exceeded = false;
    for (const bucket of hashes) {
      const { rows: [row] } = await pool.query(
        `INSERT INTO stockroom.auth_rate_limits(bucket_hash, window_started_at, request_count, expires_at)
         VALUES ($1, now(), 1, now() + ($2 * interval '1 second'))
         ON CONFLICT (bucket_hash) DO UPDATE SET
           request_count = CASE WHEN stockroom.auth_rate_limits.expires_at <= now() THEN 1 ELSE stockroom.auth_rate_limits.request_count + 1 END,
           window_started_at = CASE WHEN stockroom.auth_rate_limits.expires_at <= now() THEN now() ELSE stockroom.auth_rate_limits.window_started_at END,
           expires_at = CASE WHEN stockroom.auth_rate_limits.expires_at <= now() THEN now() + ($2 * interval '1 second') ELSE stockroom.auth_rate_limits.expires_at END
         RETURNING request_count, greatest(1, ceil(extract(epoch FROM (expires_at - now())))::integer) AS retry_after`,
        [bucket, windowSeconds]
      );
      if (row.request_count > max) exceeded = true;
      if (exceeded) req.retryAfter = Math.max(req.retryAfter || 0, row.retry_after);
    }
    return !exceeded;
  }

  async function requireCsrf(req, session = null) {
    const origin = req.headers.origin;
    const site = req.headers["sec-fetch-site"];
    if (origin !== config.origin || site === "cross-site") throw new HttpError(403, "csrf_rejected");
    const cookies = req.headers.cookie;
    const token = readCookie(cookies, csrfCookie);
    const header = req.headers["x-csrf-token"];
    if (!token || !header || !safeEqual(token, header)) throw new HttpError(403, "csrf_rejected");
    if (session && (!session.csrf_token_hash || !safeEqual(session.csrf_token_hash, hashToken(token)))) throw new HttpError(403, "csrf_rejected");
    return token;
  }

  async function currentSession(req, refresh = true, allowPasswordChange = false) {
    const token = readCookie(req.headers.cookie, sessionCookie);
    if (!publicToken(token)) return null;
    const { rows: [session] } = await pool.query(
      `SELECT s.id AS session_id, s.user_id, s.csrf_token_hash, s.expires_at, s.idle_expires_at, s.last_seen_at,
              u.email, u.email_normalized, u.status AS user_status, u.must_change_password
         FROM stockroom.sessions s JOIN stockroom.users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
          AND s.idle_expires_at > now() AND u.status = 'active'`, [hashToken(token)]
    );
    if (!session) return null;
    if (session.must_change_password && !allowPasswordChange) return null;
    if (refresh && (!session.last_seen_at || Date.now() - new Date(session.last_seen_at).getTime() > 5 * 60 * 1000)) {
      await pool.query("UPDATE stockroom.sessions SET last_seen_at = now(), idle_expires_at = least(expires_at, now() + ($2 * interval '1 second')) WHERE id = $1", [session.session_id, SESSION_IDLE_SECONDS]);
    }
    return session;
  }

  async function saveSecurityEvent(req, action, userId = null) {
    try {
      const ipHash = keyedHash(config.rateSecret, `ip:${clientIp(req, config)}`);
      await pool.query("INSERT INTO stockroom.security_events(user_id, action, ip_hash, request_id) VALUES ($1,$2,$3,$4)", [userId, action, ipHash, req.requestId || null]);
    } catch { /* Authentication remains available if secondary telemetry storage is briefly down. */ }
  }

  async function queueEmail(client, message, dedupeKey = null) {
    if (!config.emailEnabled) throw new HttpError(503, "email_delivery_unavailable");
    if (dedupeKey !== null && (typeof dedupeKey !== "string" || !dedupeKey.length || dedupeKey.length > 200)) throw new Error("Invalid email deduplication key.");
    const payload = encryptPayload(config.outboxKey, message);
    const { rows: [row] } = await client.query(
      `INSERT INTO stockroom.email_outbox(encrypted_payload,payload_iv,payload_tag,dedupe_key)
       VALUES ($1,$2,$3,$4) ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING RETURNING id`,
      [payload.encrypted, payload.iv, payload.tag, dedupeKey]
    );
    return row?.id;
  }

  async function queuePlanPaymentEmail(client, { kind, record, paymentId, paidAt, periodStart, periodEnd, scheduledChange }) {
    if (!config.emailEnabled) return null;
    const { rows: [context] } = await client.query(
      `SELECT u.email,u.display_name,t.timezone
         FROM stockroom.tenants t JOIN stockroom.users u ON u.id=$2
        WHERE t.id=$1 AND u.status='active'`, [record.tenant_id, record.initiated_by]
    );
    if (!context?.email) return null;
    const common = {
      ACTION_URL: config.origin,
      SUPPORT_EMAIL: config.supportEmail,
      USER_NAME: safeEmailVariable(context.display_name || "there"),
      YEAR: String(new Date().getUTCFullYear()),
    };
    const planName = PLAN_CATALOG[record.plan_key]?.name || record.plan_key;
    let id;
    let variables;
    let dedupeKey;

    if (kind === "failed") {
      id = EMAIL_TEMPLATES.paymentFailed;
      variables = { ...common, PLAN_NAME: safeEmailVariable(planName), AMOUNT: emailAmount(record.amount) };
      dedupeKey = `plan-payment:${record.id}:failed`;
    } else if (scheduledChange) {
      if (!periodStart) return null;
      id = EMAIL_TEMPLATES.planChangeScheduled;
      variables = {
        ...common,
        CURRENT_PLAN: safeEmailVariable(PLAN_CATALOG[record.previous_plan_key]?.name || record.previous_plan_key || "Current plan"),
        UPCOMING_PLAN: safeEmailVariable(planName),
        EFFECTIVE_DATE: emailDate(periodStart, context.timezone),
      };
      dedupeKey = `plan-payment:${record.id}:scheduled`;
    } else {
      const billingDate = periodEnd || paidAt;
      if (!paidAt) return null;
      id = EMAIL_TEMPLATES.planActivated;
      variables = {
        ...common,
        PLAN_NAME: safeEmailVariable(planName),
        AMOUNT: emailAmount(record.amount),
        PAYMENT_DATE: emailDate(paidAt, context.timezone),
        BILLING_DATE_LABEL: periodEnd ? "Paid through" : "Payment date",
        BILLING_DATE: emailDate(billingDate, context.timezone),
        PAYMENT_REFERENCE: safeEmailVariable(paymentId || record.razorpay_order_id),
      };
      dedupeKey = `plan-payment:${record.id}:paid`;
    }

    return queueEmail(client, templateEmail({ to: context.email, id, variables }), dedupeKey);
  }

  async function transaction(work) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }

  async function createOwnerWorkspace(client, user, names, req) {
    const tenantId = (await client.query("INSERT INTO stockroom.tenants(name,slug) VALUES ($1,$2) RETURNING id", [user.email.slice(0, 150), `workspace-${randomBytes(16).toString("hex")}`])).rows[0].id;
    const branchId = (await client.query("INSERT INTO stockroom.branches(tenant_id,name,status) VALUES ($1,$2,'active') RETURNING id", [tenantId, names.branchName])).rows[0].id;
    const warehouseId = (await client.query("INSERT INTO stockroom.warehouses(tenant_id,branch_id,name,status) VALUES ($1,$2,$3,'active') RETURNING id", [tenantId, branchId, names.warehouseName])).rows[0].id;
    const { rows: [ownerRole] } = await client.query("SELECT id FROM stockroom.roles WHERE key='tenant_owner'");
    if (!ownerRole) throw new Error("Tenant owner role is missing");
    const membershipId = (await client.query("INSERT INTO stockroom.memberships(tenant_id,user_id,role_id,status) VALUES ($1,$2,$3,'active') RETURNING id", [tenantId, user.id, ownerRole.id])).rows[0].id;
    await client.query("INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,request_id,summary) VALUES ($1,$2,'tenant.signup','membership',$3,$4,$5::jsonb)", [tenantId, user.id, membershipId, req.requestId || null, JSON.stringify({ branchId, warehouseId })]);
    if (config.emailEnabled) await queueEmail(client, templateEmail({
      to: user.email,
      id: EMAIL_TEMPLATES.workspaceWelcome,
      variables: {
        ACTION_URL: config.origin,
        SUPPORT_EMAIL: config.supportEmail,
        USER_NAME: "there",
        YEAR: String(new Date().getUTCFullYear()),
        WORKSPACE_NAME: safeEmailVariable(user.email),
        CREATED_BY: safeEmailVariable(user.email),
      },
    }), `workspace-welcome:${tenantId}`);
    return membershipsFor(client, user.id);
  }

  async function createSession(client, userId, token, csrf) {
    await client.query(
      `INSERT INTO stockroom.sessions(user_id, token_hash, csrf_token_hash, expires_at, idle_expires_at, last_seen_at)
       VALUES ($1,$2,$3, now() + ($4 * interval '1 second'), now() + ($5 * interval '1 second'), now())`,
      [userId, hashToken(token), hashToken(csrf), SESSION_ABSOLUTE_SECONDS, SESSION_IDLE_SECONDS]
    );
  }

  function authCookies(token, csrf, rememberMe = true) {
    const maxAge = rememberMe ? SESSION_ABSOLUTE_SECONDS : undefined;
    return [
      cookie(sessionCookie, token, { secure, httpOnly: true, maxAge }),
      cookie(csrfCookie, csrf, { secure, sameSite: "Strict", maxAge }),
    ];
  }

  async function tenantAccess(client, session, tenantId, permissionKey) {
    const { rows: [row] } = await client.query(
      `SELECT m.id AS membership_id, m.role_id, r.key AS role
         FROM stockroom.memberships m
         JOIN stockroom.roles r ON r.id = m.role_id
         JOIN stockroom.tenants t ON t.id = m.tenant_id
        WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'active' AND t.status = 'active'`,
      [tenantId, session.user_id]
    );
    if (!row) throw new HttpError(404, "not_found");
    const { rowCount: customized } = row.role_id ? await client.query(
      "SELECT 1 FROM stockroom.tenant_role_permission_sets WHERE tenant_id=$1 AND role_id=$2",
      [tenantId, row.role_id]
    ) : { rowCount: 0 };
    const { rows: permissions } = customized
      ? await client.query(
        `SELECT p.key FROM stockroom.tenant_role_permissions trp
          JOIN stockroom.permissions p ON p.id=trp.permission_id
         WHERE trp.tenant_id=$1 AND trp.role_id=$2 ORDER BY p.key`, [tenantId, row.role_id]
      )
      : await client.query(
        `SELECT p.key FROM stockroom.role_permissions rp JOIN stockroom.permissions p ON p.id=rp.permission_id
          JOIN stockroom.memberships m ON m.role_id=rp.role_id WHERE m.id=$1`, [row.membership_id]
      );
    if (permissionKey && !permissions.some((item) => item.key === permissionKey)) throw new HttpError(404, "not_found");
    return { ...row, permissions: new Set(permissions.map((item) => item.key)) };
  }

  async function workspaceNotifications(client, tenantId, actor, userId) {
    const { rows: [tenant] } = await client.query(
      `SELECT b.plan_key,b.billing_state,b.paid_through,b.grace_ends_at,t.timezone, ${quotaUsage.teamMembers} AS active_members,
              ${quotaUsage.activeProducts} AS active_products,
              ${quotaUsage.monthlyInvoices} AS invoices_this_month,
              ${quotaUsage.branches} AS active_branches,
              ${quotaUsage.warehouses} AS active_warehouses
         FROM stockroom.tenants t CROSS JOIN LATERAL stockroom.billing_details(t) b WHERE t.id=$1`, [tenantId]
    );
    if (!tenant) throw new HttpError(404, "not_found");
    const definitions = [
      ["branches", "active_branches", "branches", "branches"],
      ["warehouses", "active_warehouses", "warehouses", "warehouses"],
      ["activeProducts", "active_products", "activeProducts", "active products"],
      ["monthlyInvoices", "invoices_this_month", "monthlyInvoices", "invoices this month"],
      ["teamMembers", "active_members", "teamMembers", "team members"],
    ];
    const plan = PLAN_CATALOG[tenant.plan_key];
    const notifications = definitions.flatMap(([resource, column, planKey, label]) => {
      const limit = plan[planKey];
      const used = Number(tenant[column]);
      if (limit === null || limit < 1 || used / limit < 0.8) return [];
      return [{ id: `plan:${resource}`, category: "plan_usage", title: used >= limit ? `${label} limit reached` : `${label} limit nearly reached`, description: `You’re using ${used.toLocaleString("en-IN")} of ${limit.toLocaleString("en-IN")} ${label} on ${plan.name}.`, actionLabel: "Review plans", action: { type: "plan", resource }, severity: used >= limit ? "warning" : "info", createdAt: new Date().toISOString() }];
    });
    if (actor.role === "tenant_owner" && tenant.billing_state === "grace") {
      const day = Math.floor((Date.now() - tenant.paid_through.getTime()) / 86400000);
      const stage = day >= 9 ? 9 : day >= 5 ? 5 : 0;
      const resource = `renewal${stage}`;
      const deadline = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: tenant.timezone, timeZoneName: "short" }).format(tenant.grace_ends_at);
      notifications.unshift({
        id: `plan:${resource}`, category: "plan_usage", title: `Renew ${plan.name}`,
        description: `Your paid period ended. ${plan.name} access continues until ${deadline}.`,
        actionLabel: "Go to Plan and usage", action: { type: "renewal" }, severity: "warning",
        createdAt: new Date(tenant.paid_through.getTime() + stage * 86400000).toISOString(),
      });
    }
    const allLocations = ["tenant_owner", "administrator"].includes(actor.role);
    const { rows: locations } = await client.query(
      `SELECT w.id AS warehouse_id,w.branch_id
         FROM stockroom.warehouses w JOIN stockroom.branches b ON b.tenant_id=w.tenant_id AND b.id=w.branch_id
        WHERE w.tenant_id=$1 AND w.status='active' AND b.status='active'
          AND ($3::boolean OR EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes bs WHERE bs.tenant_id=w.tenant_id AND bs.membership_id=$2 AND bs.branch_id=w.branch_id)
            OR EXISTS(SELECT 1 FROM stockroom.membership_warehouse_scopes ws WHERE ws.tenant_id=w.tenant_id AND ws.membership_id=$2 AND ws.warehouse_id=w.id))`,
      [tenantId, actor.membership_id, allLocations]
    );
    const warehouseIds = locations.map((item) => item.warehouse_id);
    if (warehouseIds.length && actor.permissions.has("stock.read")) {
      const { rows: [stock] } = await client.query(
        `SELECT count(*)::int AS total,(array_agg(s.warehouse_id ORDER BY COALESCE(b.quantity,0),p.name))[1] AS warehouse_id
           FROM stockroom.product_warehouse_settings s
           JOIN stockroom.warehouses w ON w.tenant_id=s.tenant_id AND w.id=s.warehouse_id AND w.status='active'
           JOIN stockroom.products p ON p.tenant_id=s.tenant_id AND p.id=s.product_id AND p.status='active'
           LEFT JOIN (SELECT tenant_id,warehouse_id,product_id,sum(quantity_on_hand) AS quantity FROM stockroom.stock_balances WHERE tenant_id=$1 GROUP BY tenant_id,warehouse_id,product_id) b
             ON b.tenant_id=s.tenant_id AND b.warehouse_id=s.warehouse_id AND b.product_id=s.product_id
          WHERE s.tenant_id=$1 AND s.warehouse_id=ANY($2::uuid[]) AND COALESCE(b.quantity,0)<=s.reorder_point`, [tenantId, warehouseIds]
      );
      if (stock.total > 0) notifications.push({ id: "stock:low", category: "stock_sales", title: `${stock.total} ${stock.total === 1 ? "product is" : "products are"} low on stock`, description: "Current quantity is at or below the reorder point.", actionLabel: "View low stock", action: { type: "stock", warehouseId: stock.warehouse_id }, severity: "warning", createdAt: new Date().toISOString() });
    }
    if (warehouseIds.length && actor.permissions.has("sales.read")) {
      const { rows: [dispatch] } = await client.query(
        `SELECT count(*)::int AS total,(array_agg(so.id ORDER BY so.ordered_on,so.created_at))[1] AS order_id,
                (array_agg(so.warehouse_id ORDER BY so.ordered_on,so.created_at))[1] AS warehouse_id
           FROM stockroom.sales_orders so
          WHERE so.tenant_id=$1 AND so.warehouse_id=ANY($2::uuid[]) AND so.status IN ('confirmed','partially_dispatched')
            AND EXISTS(SELECT 1 FROM stockroom.sales_order_lines sol WHERE sol.tenant_id=so.tenant_id AND sol.sales_order_id=so.id
              AND sol.ordered_quantity>COALESCE((SELECT sum(sdl.quantity) FROM stockroom.dispatch_lines dl
                JOIN stockroom.stock_document_lines sdl ON sdl.tenant_id=dl.tenant_id AND sdl.id=dl.stock_document_line_id
                JOIN stockroom.stock_documents sd ON sd.tenant_id=sdl.tenant_id AND sd.id=sdl.document_id
                WHERE dl.tenant_id=sol.tenant_id AND dl.sales_order_line_id=sol.id AND sd.document_type='dispatch' AND sd.status='posted'),0))`, [tenantId, warehouseIds]
      );
      if (dispatch.total > 0) notifications.push({ id: "sales:dispatch", category: "stock_sales", title: `${dispatch.total} sales ${dispatch.total === 1 ? "order is" : "orders are"} ready to dispatch`, description: "Confirmed orders still have items waiting to leave the warehouse.", actionLabel: "Open dispatch", action: { type: "dispatch", orderId: dispatch.order_id, warehouseId: dispatch.warehouse_id }, severity: "info", createdAt: new Date().toISOString() });
    }
    if (warehouseIds.length && actor.permissions.has("invoices.read")) {
      const { rows: [invoices] } = await client.query(
        `SELECT count(*)::int AS total,COALESCE(sum(greatest(i.total-COALESCE(p.paid,0),0)),0)::numeric(18,2)::text AS balance_due
           FROM stockroom.sales_invoices i JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id
           LEFT JOIN LATERAL (SELECT sum(amount) AS paid FROM stockroom.sales_invoice_payments WHERE tenant_id=i.tenant_id AND invoice_id=i.id AND status='posted') p ON true
          WHERE i.tenant_id=$1 AND so.warehouse_id=ANY($2::uuid[]) AND i.status='issued' AND i.total>COALESCE(p.paid,0)`, [tenantId, warehouseIds]
      );
      if (invoices.total > 0) notifications.push({ id: "sales:unpaid", category: "stock_sales", title: `${invoices.total} unpaid ${invoices.total === 1 ? "invoice" : "invoices"}`, description: `${invoices.balance_due} remains to collect from issued invoices.`, actionLabel: "Review sales", action: { type: "sales" }, severity: "info", createdAt: new Date().toISOString() });
    }
    const activeIds = notifications.map(({ id }) => id);
    await client.query("DELETE FROM stockroom.notification_reads WHERE tenant_id=$1 AND user_id=$2 AND NOT (notification_key=ANY($3::text[]))", [tenantId, userId, activeIds]);
    const { rows: reads } = await client.query("SELECT notification_key,read_at FROM stockroom.notification_reads WHERE tenant_id=$1 AND user_id=$2", [tenantId, userId]);
    const readAt = new Map(reads.map((row) => [row.notification_key, row.read_at]));
    const items = notifications.map((item) => ({ ...item, readAt: readAt.get(item.id) ?? null }));
    return { notifications: items, unreadCount: items.filter((item) => !item.readAt).length };
  }

  async function platformAdminAccess(client, session) {
    const { rows: [admin] } = await client.query(
      `SELECT u.id,u.email FROM stockroom.platform_admins a
        JOIN stockroom.users u ON u.id=a.user_id
       WHERE a.user_id=$1 AND a.status='active' AND u.status='active'`, [session.user_id]
    );
    if (!admin) throw new HttpError(404, "not_found");
    return admin;
  }

  async function logPlatformAdminEvent(client, adminId, action, entityType, entityId, tenantId, details = {}) {
    await client.query(
      "INSERT INTO stockroom.platform_admin_events(admin_user_id,tenant_id,action,entity_type,entity_id,details) VALUES ($1,$2,$3,$4,$5,$6::jsonb)",
      [adminId, tenantId, action, entityType, entityId, JSON.stringify(details)]
    );
  }

  async function lockContactDirectory(client, tenantId) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`contacts:${tenantId}`]);
  }

  async function insertContact(client, req, tenantId, session, input) {
    const { rows: [row] } = await client.query(
      `INSERT INTO stockroom.contacts(tenant_id,name,email,mobile,gstin,customer_discount_percent) VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id,name,email,mobile,gstin,status,customer_discount_percent::text`, [tenantId, input.name, input.email, input.mobile, input.gstin, input.customerDiscountPercent ?? null]
    );
    for (const role of input.roles) await client.query("INSERT INTO stockroom.contact_roles(tenant_id,contact_id,role) VALUES ($1,$2,$3)", [tenantId, row.id, role]);
    if (input.address) await client.query(
      `INSERT INTO stockroom.contact_addresses(tenant_id,contact_id,label,address,city,state,state_code,postal_code,country_code,is_default)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true)`,
      [tenantId, row.id, input.address.label, input.address.address || null, input.address.city || null, input.address.state || null, input.address.stateCode || null, input.address.postalCode || null, input.address.countryCode]
    );
    await auditLocation(client, req, tenantId, session.user_id, "contact.created", "contact", row.id, { name: row.name, roles: input.roles, customerDiscountPercent: input.customerDiscountPercent ?? null });
    return contactPayload({ ...row, roles: input.roles, label: input.address?.label, address: input.address?.address, city: input.address?.city, state: input.address?.state, state_code: input.address?.stateCode, postal_code: input.address?.postalCode, country_code: input.address?.countryCode });
  }

  async function lockLocationTenant(client, tenantId) {
    const { rowCount } = await client.query("SELECT id FROM stockroom.tenants WHERE id=$1 AND status='active' FOR UPDATE", [tenantId]);
    if (!rowCount) throw new HttpError(404, "not_found");
  }

  async function requireBranchScope(client, tenantId, actor, branchId) {
    if (["tenant_owner", "administrator"].includes(actor.role)) return;
    const { rows: [scope] } = await client.query(
      "SELECT EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes WHERE tenant_id=$1 AND membership_id=$2 AND branch_id=$3) AS allowed",
      [tenantId, actor.membership_id, branchId]
    );
    if (!scope?.allowed) throw new HttpError(404, "not_found");
  }

  async function requireWarehouseScope(client, tenantId, actor, branchId, warehouseId) {
    if (["tenant_owner", "administrator"].includes(actor.role)) return;
    const { rows: [scope] } = await client.query(
      `SELECT EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes WHERE tenant_id=$1 AND membership_id=$2 AND branch_id=$3)
           OR EXISTS(SELECT 1 FROM stockroom.membership_warehouse_scopes WHERE tenant_id=$1 AND membership_id=$2 AND warehouse_id=$4) AS allowed`,
      [tenantId, actor.membership_id, branchId, warehouseId]
    );
    if (!scope?.allowed) throw new HttpError(404, "not_found");
  }

  async function auditLocation(client, req, tenantId, userId, action, entityType, entityId, summary) {
    await client.query(
      "INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,request_id,summary) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)",
      [tenantId, userId, action, entityType, entityId, req.requestId || null, JSON.stringify(summary)]
    );
  }

  async function warehouseAccess(client, tenantId, actor, warehouseId, lock = false) {
    const { rows: [warehouse] } = await client.query(
      `SELECT w.id,w.branch_id,w.status,b.status AS branch_status
         FROM stockroom.warehouses w JOIN stockroom.branches b ON b.tenant_id=w.tenant_id AND b.id=w.branch_id
        WHERE w.tenant_id=$1 AND w.id=$2 ${lock ? "FOR SHARE OF w,b" : ""}`,
      [tenantId, warehouseId]
    );
    if (!warehouse || warehouse.status !== "active" || warehouse.branch_status !== "active") throw new HttpError(404, "not_found");
    if (!["tenant_owner", "administrator"].includes(actor.role)) {
      const { rows: [scope] } = await client.query(
        `SELECT EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes WHERE membership_id=$1 AND branch_id=$2)
             OR EXISTS(SELECT 1 FROM stockroom.membership_warehouse_scopes WHERE membership_id=$1 AND warehouse_id=$3) AS allowed`,
        [actor.membership_id, warehouse.branch_id, warehouseId]
      );
      if (!scope?.allowed) throw new HttpError(404, "not_found");
    }
    return warehouse;
  }

  async function purchaseWarehouseAccess(client, tenantId, actor, warehouseId, requireActive = false, lock = false) {
    const { rows: [warehouse] } = await client.query(
      `SELECT w.id,w.branch_id,w.status,b.status AS branch_status
         FROM stockroom.warehouses w JOIN stockroom.branches b ON b.tenant_id=w.tenant_id AND b.id=w.branch_id
        WHERE w.tenant_id=$1 AND w.id=$2 ${lock ? "FOR SHARE OF w,b" : ""}`, [tenantId, warehouseId]
    );
    if (!warehouse || requireActive && (warehouse.status !== "active" || warehouse.branch_status !== "active")) throw new HttpError(404, "not_found");
    await requireWarehouseScope(client, tenantId, actor, warehouse.branch_id, warehouseId);
    return warehouse;
  }

  const getUserPermissions = (client, session, tenantId) => tenantAccess(client, session, tenantId, "members.manage");

  async function validateInviteScopes(client, tenantId, actor, role, branches, warehouses) {
    if (!Array.isArray(branches) || !Array.isArray(warehouses) || branches.length > 100 || warehouses.length > 100 || branches.length !== new Set(branches).size || warehouses.length !== new Set(warehouses).size) throw new HttpError(400, "validation_failed");
    const validUuid = new RegExp(`^${UUID}$`, "i");
    for (const id of [...branches, ...warehouses]) if (typeof id !== "string" || !validUuid.test(id)) throw new HttpError(400, "validation_failed");
    if (["tenant_owner", "administrator"].includes(role.key)) {
      if (!actor.permissions.has("ownership.transfer")) throw new HttpError(403, "forbidden");
      if (branches.length || warehouses.length) throw new HttpError(400, "validation_failed");
      return;
    }
    if (!branches.length && !warehouses.length) throw new HttpError(400, "location_scope_required");
    let branchAccess = null;
    let warehouseAccess = null;
    if (actor.role !== "tenant_owner" && actor.role !== "administrator") {
      const [{ rows: branchScopes }, { rows: warehouseScopes }] = await Promise.all([
        client.query("SELECT branch_id FROM stockroom.membership_branch_scopes WHERE membership_id=$1", [actor.membership_id]),
        client.query("SELECT warehouse_id FROM stockroom.membership_warehouse_scopes WHERE membership_id=$1", [actor.membership_id]),
      ]);
      branchAccess = new Set(branchScopes.map((item) => item.branch_id));
      warehouseAccess = new Set(warehouseScopes.map((item) => item.warehouse_id));
      if (branches.some((id) => !branchAccess.has(id))) throw new HttpError(404, "not_found");
    }
    if (branches.length) {
      const { rowCount } = await client.query("SELECT id FROM stockroom.branches WHERE tenant_id=$1 AND id=ANY($2::uuid[]) AND status='active'", [tenantId, branches]);
      if (rowCount !== new Set(branches).size) throw new HttpError(400, "invalid_location_scope");
    }
    if (warehouses.length) {
      const { rows } = await client.query("SELECT id,branch_id FROM stockroom.warehouses WHERE tenant_id=$1 AND id=ANY($2::uuid[]) AND status='active'", [tenantId, warehouses]);
      if (rows.length !== new Set(warehouses).size) throw new HttpError(400, "invalid_location_scope");
      if (warehouseAccess && rows.some((row) => !warehouseAccess.has(row.id) && !branchAccess.has(row.branch_id))) throw new HttpError(404, "not_found");
    }
  }

  async function handle(req, res, url) {
    const path = url.pathname;
    const method = req.method;
    if (method === "GET" && path === `${API}/auth/google/start`) {
      if (!config.googleClientId || !config.googleClientSecret) { redirectGoogleError(res, config, "google_unavailable"); return true; }
      if (!await rateLimit(req, null, 20, 15 * 60)) { redirectGoogleError(res, config, "google_signin_failed"); return true; }
      const state = createToken(); const nonce = createToken(); const verifier = createToken();
      await pool.query("INSERT INTO stockroom.google_oauth_attempts(state_hash,nonce,code_verifier,expires_at) VALUES ($1,$2,$3,now()+interval '10 minutes')", [hashToken(state), nonce, verifier]);
      const location = googleAuthorizationUrl({ clientId: config.googleClientId, redirectUri: config.googleCallbackUrl, state, nonce, verifier });
      res.writeHead(302, { Location: location.toString(), "Cache-Control": "no-store", "Set-Cookie": cookie(googleStateCookie, state, { secure, httpOnly: true, sameSite: "Lax", maxAge: 10 * 60 }) });
      res.end();
      return true;
    }
    if (method === "POST" && path === `${API}/auth/google/link/start`) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      if (!config.googleClientId || !config.googleClientSecret) throw new HttpError(503, "google_unavailable");
      if (!await rateLimit(req, keyedHash(config.rateSecret, `google-link:${session.user_id}`), 5, 60 * 60)) throw new HttpError(429, "rate_limited");
      const state = createToken(); const nonce = createToken(); const verifier = createToken();
      await pool.query(
        `INSERT INTO stockroom.google_oauth_attempts(state_hash,nonce,code_verifier,expires_at,intent,user_id,session_id)
         VALUES ($1,$2,$3,now()+interval '10 minutes','link',$4,$5)`,
        [hashToken(state), nonce, verifier, session.user_id, session.session_id]
      );
      const location = googleAuthorizationUrl({ clientId: config.googleClientId, redirectUri: config.googleCallbackUrl, state, nonce, verifier });
      setCookies(res, [cookie(googleStateCookie, state, { secure, httpOnly: true, sameSite: "Lax", maxAge: 10 * 60 })]);
      json(res, 200, { url: location.toString() });
      return true;
    }
    if (method === "GET" && path === `${API}/auth/google/callback`) {
      const state = url.searchParams.get("state") || "";
      const browserState = readCookie(req.headers.cookie, googleStateCookie);
      if (!/^[A-Za-z0-9_-]{43}$/.test(state) || !/^[A-Za-z0-9_-]{43}$/.test(browserState || "") || !safeEqual(state, browserState)) { redirectGoogleError(res, config, "google_signin_failed", clearGoogleStateCookie); return true; }
      const { rows: [attempt] } = await pool.query(
        "UPDATE stockroom.google_oauth_attempts SET consumed_at=now() WHERE state_hash=$1 AND consumed_at IS NULL AND expires_at>now() RETURNING nonce,code_verifier,intent,user_id,session_id",
        [hashToken(state)]
      );
      if (!attempt) { redirectGoogleError(res, config, "google_signin_failed", clearGoogleStateCookie); return true; }
      if (url.searchParams.has("error")) {
        const code = url.searchParams.get("error") === "access_denied" ? "google_cancelled" : "google_signin_failed";
        if (attempt.intent === "link") redirectGoogleLinkError(res, config, code, clearGoogleStateCookie);
        else redirectGoogleError(res, config, code, clearGoogleStateCookie);
        return true;
      }
      const code = url.searchParams.get("code") || "";
      if (!config.googleClientId || !config.googleClientSecret || !code || code.length > 2048) { redirectGoogleError(res, config, "google_signin_failed", clearGoogleStateCookie); return true; }
      try {
        const idToken = await exchangeGoogleCode({ code, clientId: config.googleClientId, clientSecret: config.googleClientSecret, redirectUri: config.googleCallbackUrl, verifier: attempt.code_verifier });
        const googleUser = await verifyGoogleIdToken(idToken, { clientId: config.googleClientId, nonce: attempt.nonce });
        const email = normalizeEmail(googleUser.email);
        if (!email || email.length > 254 || googleUser.subject.length > 255) throw new Error("google_token_invalid");
        if (attempt.intent === "link") {
          const session = await currentSession(req, false);
          if (!session || session.user_id !== attempt.user_id || session.session_id !== attempt.session_id) throw new Error("google_link_session_expired");
          await transaction(async (client) => {
            await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`google-subject:${googleUser.subject}`]);
            const { rows: [user] } = await client.query("SELECT id,status FROM stockroom.users WHERE id=$1 FOR UPDATE", [attempt.user_id]);
            const { rows: [activeSession] } = await client.query(
              `SELECT s.id FROM stockroom.sessions s
                WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now() AND s.idle_expires_at>now()
                FOR UPDATE OF s`,
              [attempt.session_id, attempt.user_id]
            );
            if (!user || user.status !== "active" || !activeSession) throw new Error("google_link_session_expired");
            const { rows: [identityBySubject] } = await client.query(
              "SELECT user_id FROM stockroom.oauth_identities WHERE provider='google' AND provider_subject=$1 FOR UPDATE",
              [googleUser.subject]
            );
            const { rows: [identityByUser] } = await client.query(
              "SELECT provider_subject FROM stockroom.oauth_identities WHERE provider='google' AND user_id=$1 FOR UPDATE",
              [attempt.user_id]
            );
            if (identityBySubject && identityBySubject.user_id !== attempt.user_id) throw new Error("google_identity_conflict");
            if (identityByUser && identityByUser.provider_subject !== googleUser.subject) throw new Error("google_identity_conflict");
            if (!identityBySubject) await client.query(
              "INSERT INTO stockroom.oauth_identities(user_id,provider,provider_subject,email_at_link) VALUES ($1,'google',$2,$3)",
              [attempt.user_id, googleUser.subject, googleUser.email]
            );
            await client.query("INSERT INTO stockroom.security_events(user_id,action,ip_hash,request_id) VALUES ($1,'google_identity_linked',$2,$3)", [attempt.user_id, keyedHash(config.rateSecret, `ip:${clientIp(req, config)}`), req.requestId || null]);
          });
          res.writeHead(303, { Location: `${config.origin}/?google_linked=1`, "Cache-Control": "no-store", "Set-Cookie": clearGoogleStateCookie });
          res.end();
          return true;
        }
        const signupToken = createToken();
        const sessionToken = createToken(); const csrfToken = createToken();
        const result = await transaction(async (client) => {
          let { rows: [user] } = await client.query(
            `SELECT u.id,u.email,u.status FROM stockroom.oauth_identities i JOIN stockroom.users u ON u.id=i.user_id
              WHERE i.provider='google' AND i.provider_subject=$1 FOR UPDATE OF u`, [googleUser.subject]
          );
          if (!user) {
            ({ rows: [user] } = await client.query("SELECT id,email,status FROM stockroom.users WHERE email_normalized=$1 FOR UPDATE", [email]));
            if (!user) {
              await client.query("INSERT INTO stockroom.google_signup_attempts(token_hash,provider_subject,email,email_normalized,hosted_domain,expires_at) VALUES ($1,$2,$3,$4,$5,now()+($6*interval '1 second'))", [hashToken(signupToken), googleUser.subject, googleUser.email, email, googleUser.hostedDomain, GOOGLE_SIGNUP_SECONDS]);
              await client.query("INSERT INTO stockroom.security_events(user_id,action,ip_hash,request_id) VALUES (NULL,'google_signup_started',$1,$2)", [keyedHash(config.rateSecret, `ip:${clientIp(req, config)}`), req.requestId || null]);
              return { signup: true };
            }
            if (!googleEmailIsAuthoritative(email, googleUser.hostedDomain)) throw new Error("google_link_required");
            const { rows: [priorIdentity] } = await client.query("SELECT provider_subject FROM stockroom.oauth_identities WHERE user_id=$1 AND provider='google' FOR UPDATE", [user.id]);
            if (priorIdentity && priorIdentity.provider_subject !== googleUser.subject) throw new Error("google_identity_conflict");
            if (!priorIdentity) await client.query(
              "INSERT INTO stockroom.oauth_identities(user_id,provider,provider_subject,email_at_link) VALUES ($1,'google',$2,$3)",
              [user.id, googleUser.subject, email]
            );
          }
          if (user.status !== "active") throw new Error("google_account_inactive");
          const memberships = await membershipsFor(client, user.id);
          if (!memberships.length) {
            await client.query("INSERT INTO stockroom.google_signup_attempts(token_hash,provider_subject,email,email_normalized,hosted_domain,expires_at) VALUES ($1,$2,$3,$4,$5,now()+($6*interval '1 second'))", [hashToken(signupToken), googleUser.subject, googleUser.email, email, googleUser.hostedDomain, GOOGLE_SIGNUP_SECONDS]);
            return { signup: true };
          }
          await createSession(client, user.id, sessionToken, csrfToken);
          await client.query("INSERT INTO stockroom.security_events(user_id,action,ip_hash,request_id) VALUES ($1,'google_login_succeeded',$2,$3)", [user.id, keyedHash(config.rateSecret, `ip:${clientIp(req, config)}`), req.requestId || null]);
          return { user, memberships };
        });
        if (result.signup) {
          setCookies(res, [cookie(googleSignupCookie, signupToken, { secure, httpOnly: true, sameSite: "Lax", maxAge: GOOGLE_SIGNUP_SECONDS }), clearGoogleStateCookie]);
          res.writeHead(303, { Location: `${config.origin}/?google_signup=1`, "Cache-Control": "no-store" });
        } else {
          setCookies(res, [...authCookies(sessionToken, csrfToken), clearGoogleStateCookie]);
          res.writeHead(303, { Location: `${config.origin}/login`, "Cache-Control": "no-store" });
        }
        res.end();
      } catch (error) {
        if (attempt.intent === "link") {
          const code = ["google_link_session_expired", "google_identity_conflict"].includes(error.message) ? error.message : error.code === "23505" ? "google_identity_conflict" : "google_signin_failed";
          redirectGoogleLinkError(res, config, code, clearGoogleStateCookie);
          return true;
        }
        const code = ["google_link_required", "google_account_inactive", "google_identity_conflict"].includes(error.message) ? error.message : "google_signin_failed";
        redirectGoogleError(res, config, code, clearGoogleStateCookie);
      }
      return true;
    }

    if (path === `${API}/auth/google/signup` && method === "GET") {
      const token = readCookie(req.headers.cookie, googleSignupCookie);
      const { rows: [attempt] } = /^[A-Za-z0-9_-]{43}$/.test(token || "")
        ? await pool.query("SELECT email FROM stockroom.google_signup_attempts WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>now()", [hashToken(token)])
        : { rows: [] };
      if (!attempt) setCookies(res, [cookie(googleSignupCookie, "", { secure, httpOnly: true, sameSite: "Lax", maxAge: 0, clear: true })]);
      json(res, 200, attempt ? { pending: true, email: attempt.email } : { pending: false });
      return true;
    }

    if (path === `${API}/auth/google/signup` && method === "POST") {
      await requireCsrf(req);
      const body = await readJson(req);
      requireKeys(body, [], ["companyName", "branchName", "warehouseName"]);
      const names = { branchName: body.branchName === undefined ? "Main Branch" : typeof body.branchName === "string" ? body.branchName.trim() : "", warehouseName: body.warehouseName === undefined ? "Main Warehouse" : typeof body.warehouseName === "string" ? body.warehouseName.trim() : "" };
      const fields = {};
      for (const [key, label] of [["branchName", "branch"], ["warehouseName", "warehouse"]]) {
        if (!names[key] || [...names[key]].length > 150 || /[\u0000-\u001f\u007f]/u.test(names[key])) fields[key] = `Enter a valid ${label} name (1–150 characters).`;
      }
      if (Object.keys(fields).length) throw new HttpError(400, "validation_failed", fields);
      if (!await rateLimit(req, null, 10, 60 * 60)) throw new HttpError(429, "rate_limited");
      const token = readCookie(req.headers.cookie, googleSignupCookie);
      if (!/^[A-Za-z0-9_-]{43}$/.test(token || "")) throw new HttpError(400, "google_signup_expired");
      const tokenHash = hashToken(token);
      const { rows: [pending] } = await pool.query("SELECT email_normalized FROM stockroom.google_signup_attempts WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>now()", [tokenHash]);
      if (!pending) throw new HttpError(400, "google_signup_expired");
      if (!await rateLimit(req, keyedHash(config.rateSecret, `google-signup:${pending.email_normalized}`), 5, 60 * 60, { includeIp: false })) throw new HttpError(429, "rate_limited");
      const sessionToken = createToken(); const csrfToken = createToken();
      const created = await transaction(async (client) => {
        const { rows: [attempt] } = await client.query("SELECT provider_subject,email,email_normalized,hosted_domain FROM stockroom.google_signup_attempts WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>now() FOR UPDATE", [tokenHash]);
        if (!attempt) throw new HttpError(400, "google_signup_expired");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [keyedHash(config.rateSecret, `signup-lock:${attempt.email_normalized}`)]);
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [keyedHash(config.rateSecret, `google-subject:${attempt.provider_subject}`)]);
        let { rows: [user] } = await client.query("SELECT id,email,status FROM stockroom.users WHERE email_normalized=$1 FOR UPDATE", [attempt.email_normalized]);
        if (user && user.status !== "active") throw new HttpError(409, "account_inactive");
        if (user && !googleEmailIsAuthoritative(attempt.email_normalized, attempt.hosted_domain)) throw new HttpError(409, "google_link_required");
        if (!user) {
          let passwordHash;
          try { passwordHash = await doHash(randomBytes(32).toString("base64url")); }
          catch (error) { if (error instanceof BusyError) throw new HttpError(503, "authentication_busy"); throw error; }
          user = (await client.query("INSERT INTO stockroom.users(email,email_normalized,password_hash,password_login_enabled) VALUES ($1,$2,$3,false) RETURNING id,email,status", [attempt.email, attempt.email_normalized, passwordHash])).rows[0];
        }
        const { rows: [identityBySubject] } = await client.query("SELECT user_id FROM stockroom.oauth_identities WHERE provider='google' AND provider_subject=$1 FOR UPDATE", [attempt.provider_subject]);
        const { rows: [identityByUser] } = await client.query("SELECT provider_subject FROM stockroom.oauth_identities WHERE provider='google' AND user_id=$1 FOR UPDATE", [user.id]);
        if ((identityBySubject && identityBySubject.user_id !== user.id) || (identityByUser && identityByUser.provider_subject !== attempt.provider_subject)) throw new HttpError(409, "google_identity_conflict");
        if (!identityBySubject) await client.query("INSERT INTO stockroom.oauth_identities(user_id,provider,provider_subject,email_at_link) VALUES ($1,'google',$2,$3)", [user.id, attempt.provider_subject, attempt.email]);
        let memberships = await membershipsFor(client, user.id);
        if (!memberships.length) {
          const { rowCount } = await client.query("SELECT 1 FROM stockroom.memberships WHERE user_id=$1 LIMIT 1", [user.id]);
          if (rowCount) throw new HttpError(409, "google_account_inactive");
          memberships = await createOwnerWorkspace(client, user, names, req);
        }
        await client.query("UPDATE stockroom.google_signup_attempts SET consumed_at=now() WHERE token_hash=$1 AND consumed_at IS NULL", [tokenHash]);
        await createSession(client, user.id, sessionToken, csrfToken);
        await client.query("INSERT INTO stockroom.security_events(user_id,action,ip_hash,request_id) VALUES ($1,'google_signup_succeeded',$2,$3)", [user.id, keyedHash(config.rateSecret, `ip:${clientIp(req, config)}`), req.requestId || null]);
        return { user: { id: user.id, email: user.email }, memberships };
      });
      setCookies(res, [...authCookies(sessionToken, csrfToken), cookie(googleSignupCookie, "", { secure, httpOnly: true, sameSite: "Lax", maxAge: 0, clear: true })]);
      json(res, 201, created);
      return true;
    }
    if (method === "GET" && path === `${API}/auth/csrf`) {
      const session = await currentSession(req, false, true);
      const existingToken = readCookie(req.headers.cookie, csrfCookie);
      const token = session && existingToken && safeEqual(session.csrf_token_hash, hashToken(existingToken))
        ? existingToken
        : createToken();
      if (session && token !== existingToken) {
        await pool.query("UPDATE stockroom.sessions SET csrf_token_hash=$2 WHERE id=$1 AND revoked_at IS NULL", [session.session_id, hashToken(token)]);
      }
      setCookies(res, [cookie(csrfCookie, token, { secure, sameSite: "Strict", maxAge: SESSION_IDLE_SECONDS })]);
      json(res, 200, { csrfToken: token });
      return true;
    }

    if (method === "POST" && path === `${API}/auth/signup`) {
      await requireCsrf(req);
      const body = await readJson(req);
      requireKeys(body, ["email", "password"], ["companyName", "branchName", "warehouseName"]);
      const email = normalizeEmail(body.email);
      const branchName = body.branchName === undefined ? "Main Branch" : typeof body.branchName === "string" ? body.branchName.trim() : "";
      const warehouseName = body.warehouseName === undefined ? "Main Warehouse" : typeof body.warehouseName === "string" ? body.warehouseName.trim() : "";
      const validName = (value) => value.length > 0 && [...value].length <= 150 && !/[\u0000-\u001f\u007f]/u.test(value);
      const fields = {};
      if (!email) fields.email = "Enter a valid email address.";
      const passwordError = validatePassword(body.password);
      if (passwordError) fields.password = passwordError;
      if (!validName(branchName)) fields.branchName = "Enter a name between 1 and 150 characters.";
      if (!validName(warehouseName)) fields.warehouseName = "Enter a name between 1 and 150 characters.";
      if (Object.keys(fields).length) throw new HttpError(400, "validation_failed", fields);
      if (!await rateLimit(req, null, 10, 60 * 60)) throw new HttpError(429, "rate_limited");
      if (!await rateLimit(req, keyedHash(config.rateSecret, `signup:${email}`), 5, 60 * 60, { includeIp: false })) throw new HttpError(429, "rate_limited");
      if ((await pool.query("SELECT 1 FROM stockroom.users WHERE email_normalized=$1", [email])).rowCount) throw new HttpError(409, "account_exists");
      let passwordHash;
      try { passwordHash = await doHash(body.password); }
      catch (error) { if (error instanceof BusyError) throw new HttpError(503, "authentication_busy"); throw error; }

      const sessionToken = createToken();
      const csrfToken = createToken();
      const created = await transaction(async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [keyedHash(config.rateSecret, `signup-lock:${email}`)]);
        if ((await client.query("SELECT 1 FROM stockroom.users WHERE email_normalized=$1 FOR UPDATE", [email])).rowCount) throw new HttpError(409, "account_exists");
        const user = (await client.query("INSERT INTO stockroom.users(email,email_normalized,password_hash) VALUES ($1,$2,$3) RETURNING id,email", [email, email, passwordHash])).rows[0];
        const memberships = await createOwnerWorkspace(client, user, { branchName, warehouseName }, req);
        await client.query("INSERT INTO stockroom.security_events(user_id,action,ip_hash,request_id) VALUES ($1,'signup_succeeded',$2,$3)", [user.id, keyedHash(config.rateSecret, `ip:${clientIp(req, config)}`), req.requestId || null]);
        await createSession(client, user.id, sessionToken, csrfToken);
        return { user, memberships };
      });
      setCookies(res, authCookies(sessionToken, csrfToken));
      json(res, 201, created);
      return true;
    }

    if (method === "POST" && path === `${API}/auth/login`) {
      await requireCsrf(req);
      const body = await readJson(req);
      requireKeys(body, ["email", "password"], ["rememberMe"]);
      const email = normalizeEmail(body.email);
      if (!email || typeof body.password !== "string" || Buffer.byteLength(body.password) > 1024 || (body.rememberMe !== undefined && typeof body.rememberMe !== "boolean")) throw new HttpError(400, "validation_failed");
      if (!await rateLimit(req, null, 60, 15 * 60)) throw new HttpError(429, "rate_limited");
      const allowed = await rateLimit(req, keyedHash(config.rateSecret, `email:${email}`), 10, 15 * 60, { includeIp: false });
      if (!allowed) throw new HttpError(429, "rate_limited");
      const { rows: [user] } = await pool.query("SELECT id,email,email_normalized,password_hash,status,must_change_password FROM stockroom.users WHERE email_normalized=$1", [email]);
      let valid = false;
      try { valid = await doVerify(body.password, user?.password_hash || dummyHash); }
      catch (error) { if (error instanceof BusyError) throw new HttpError(503, "authentication_busy"); throw error; }
      const membershipCheck = await pool.query(
        `SELECT 1 FROM stockroom.memberships m JOIN stockroom.tenants t ON t.id=m.tenant_id
          WHERE m.user_id=$1 AND m.status='active' AND t.status='active' LIMIT 1`, [user?.id || "00000000-0000-0000-0000-000000000000"]
      );
      const activeMembership = membershipCheck.rowCount > 0;
      if (!user || !valid || user.status !== "active" || !activeMembership) {
        await saveSecurityEvent(req, "login_failed", user?.id || null);
        throw new HttpError(401, "invalid_credentials");
      }
      const sessionToken = createToken();
      const newCsrf = createToken();
      const loginResult = await transaction(async (client) => {
        const { rows: [current] } = await client.query("SELECT status,must_change_password FROM stockroom.users WHERE id=$1 FOR UPDATE", [user.id]);
        if (current?.status !== "active") throw new HttpError(401, "invalid_credentials");
        const result = await membershipsFor(client, user.id);
        if (!result.length) throw new HttpError(401, "invalid_credentials");
        const affected = result.filter((membership) => membership.role === "tenant_owner" && safeEqual(membership.name, body.password.trim()));
        for (const membership of affected.sort((a, b) => a.tenantId.localeCompare(b.tenantId))) {
          // Fix names saved by autofill without passing the submitted password to SQL or audit logs.
          const { rows: [tenant] } = await client.query("SELECT name FROM stockroom.tenants WHERE id=$1 AND status='active' FOR UPDATE", [membership.tenantId]);
          if (!safeEqual(tenant?.name, body.password.trim())) continue;
          membership.name = email.slice(0, 150);
          await client.query("UPDATE stockroom.tenants SET name=$2,updated_at=now() WHERE id=$1", [membership.tenantId, membership.name]);
          await auditLocation(client, req, membership.tenantId, user.id, "tenant.name_corrected", "tenant", membership.tenantId, {});
        }
        await createSession(client, user.id, sessionToken, newCsrf);
        await client.query("INSERT INTO stockroom.security_events(user_id,action,ip_hash,request_id) VALUES ($1,'login_succeeded',$2,$3)", [user.id, keyedHash(config.rateSecret, `ip:${clientIp(req, config)}`), req.requestId || null]);
        return { memberships: result, mustChangePassword: current.must_change_password };
      });
      setCookies(res, authCookies(sessionToken, newCsrf, body.rememberMe !== false));
      json(res, 200, { user: { id: user.id, email: user.email, mustChangePassword: loginResult.mustChangePassword }, memberships: loginResult.memberships });
      return true;
    }

    if (method === "GET" && path === `${API}/auth/session`) {
      const session = await currentSession(req, true, true);
      if (!session) { setCookies(res, [clearSessionCookie(sessionCookie, secure)]); json(res, 401, { error: "unauthenticated" }); return true; }
      json(res, 200, { user: { id: session.user_id, email: session.email, mustChangePassword: session.must_change_password }, memberships: await membershipsFor(pool, session.user_id) });
      return true;
    }

    if (method === "GET" && path === `${API}/auth/security`) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const { rows: [account] } = await pool.query(
        `SELECT u.email,u.password_login_enabled,i.email_at_link AS google_email
           FROM stockroom.users u
           LEFT JOIN stockroom.oauth_identities i ON i.user_id=u.id AND i.provider='google'
          WHERE u.id=$1`, [session.user_id]
      );
      if (!account) throw new HttpError(401, "unauthenticated");
      json(res, 200, { email: account.email, passwordEnabled: account.password_login_enabled, googleConnected: Boolean(account.google_email), googleEmail: account.google_email || null });
      return true;
    }

    if (method === "DELETE" && path === `${API}/auth/google/identity`) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      await transaction(async (client) => {
        const { rows: [user] } = await client.query("SELECT password_login_enabled FROM stockroom.users WHERE id=$1 AND status='active' FOR UPDATE", [session.user_id]);
        if (!user) throw new HttpError(401, "unauthenticated");
        if (!user.password_login_enabled) throw new HttpError(409, "password_required_before_unlink");
        await client.query("DELETE FROM stockroom.oauth_identities WHERE user_id=$1 AND provider='google'", [session.user_id]);
        await client.query("INSERT INTO stockroom.security_events(user_id,action,ip_hash,request_id) VALUES ($1,'google_identity_unlinked',$2,$3)", [session.user_id, keyedHash(config.rateSecret, `ip:${clientIp(req, config)}`), req.requestId || null]);
      });
      json(res, 204, null);
      return true;
    }

    const permissionsMatch = new RegExp(`^${API}/tenants/(${UUID})/permissions$`, "i").exec(path);
    if (method === "GET" && permissionsMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const result = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, permissionsMatch[1].toLowerCase());
        return [...actor.permissions].sort();
      });
      json(res, 200, { permissions: result });
      return true;
    }

    const workspaceMatch = new RegExp(`^${API}/tenants/(${UUID})/workspace$`, "i").exec(path);
    if (method === "PATCH" && workspaceMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const tenantId = workspaceMatch[1].toLowerCase();
      const body = await readJson(req, false, 8192);
      requireKeys(body, ["businessName"]);
      const businessName = typeof body.businessName === "string" ? body.businessName.trim() : "";
      if (!businessName || [...businessName].length > 150 || /[\u0000-\u001f\u007f]/u.test(businessName)) {
        throw new HttpError(400, "validation_failed", { businessName: "Enter a business name between 1 and 150 characters." });
      }
      await transaction(async (client) => {
        await tenantAccess(client, session, tenantId, "settings.manage");
        const { rows: [tenant] } = await client.query("SELECT name FROM stockroom.tenants WHERE id=$1 AND status='active' FOR UPDATE", [tenantId]);
        if (!tenant) throw new HttpError(404, "not_found");
        if (tenant.name === businessName) return;
        await client.query("UPDATE stockroom.tenants SET name=$2,updated_at=now() WHERE id=$1", [tenantId, businessName]);
        await auditLocation(client, req, tenantId, session.user_id, "tenant.name_updated", "tenant", tenantId, {});
      });
      json(res, 200, { businessName });
      return true;
    }
    if (method === "GET" && workspaceMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const tenantId = workspaceMatch[1];
      const workspace = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "locations.read");
        const tenantWide = ["tenant_owner", "administrator"].includes(actor.role);
        const { rows: [tenant] } = await client.query("SELECT name FROM stockroom.tenants WHERE id=$1 AND status='active'", [tenantId]);
        if (!tenant) throw new HttpError(404, "not_found");
        const [{ rows: branchRows }, { rows: warehouseRows }] = await Promise.all([
          client.query(
            `SELECT b.id,b.name,b.code,b.address,b.status
               FROM stockroom.branches b
              WHERE b.tenant_id=$1 AND ($2::boolean OR
                EXISTS (SELECT 1 FROM stockroom.membership_branch_scopes s WHERE s.membership_id=$3 AND s.branch_id=b.id) OR
                EXISTS (SELECT 1 FROM stockroom.membership_warehouse_scopes s JOIN stockroom.warehouses w ON w.tenant_id=s.tenant_id AND w.id=s.warehouse_id WHERE s.membership_id=$3 AND w.branch_id=b.id))
              ORDER BY b.name,b.id`, [tenantId, tenantWide, actor.membership_id]
          ),
          client.query(
            `SELECT w.id,w.branch_id,w.name,w.code,w.address,w.status
               FROM stockroom.warehouses w
              WHERE w.tenant_id=$1 AND ($2::boolean OR
                EXISTS (SELECT 1 FROM stockroom.membership_branch_scopes s WHERE s.membership_id=$3 AND s.branch_id=w.branch_id) OR
                EXISTS (SELECT 1 FROM stockroom.membership_warehouse_scopes s WHERE s.membership_id=$3 AND s.warehouse_id=w.id))
              ORDER BY w.name,w.id`, [tenantId, tenantWide, actor.membership_id]
          ),
        ]);
        const branches = branchRows.map((branch) => ({
          id: branch.id, name: branch.name, code: branch.code || undefined, address: branch.address || undefined,
          active: branch.status === "active",
          warehouses: warehouseRows.filter((warehouse) => warehouse.branch_id === branch.id).map((warehouse) => ({
            id: warehouse.id, name: warehouse.name, code: warehouse.code || undefined, address: warehouse.address || undefined,
            active: warehouse.status === "active",
          })),
        }));
        const firstBranch = branches.find((branch) => branch.active && branch.warehouses.some((warehouse) => warehouse.active));
        const firstWarehouse = firstBranch?.warehouses.find((warehouse) => warehouse.active);
        if (!firstBranch || !firstWarehouse) throw new HttpError(409, "workspace_incomplete");
        return { businessName: tenant.name, branches, activeBranchId: firstBranch.id, activeWarehouseId: firstWarehouse.id };
      });
      json(res, 200, workspace);
      return true;
    }

    const branchesMatch = new RegExp(`^${API}/tenants/(${UUID})/branches$`, "i").exec(path);
    if (method === "POST" && branchesMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const input = locationInput(await readJson(req));
      const branch = await transaction(async (client) => {
        const tenantId = branchesMatch[1].toLowerCase();
        await lockLocationTenant(client, tenantId);
        const actor = await tenantAccess(client, session, tenantId, "locations.manage");
        if (!["tenant_owner", "administrator"].includes(actor.role)) throw new HttpError(403, "forbidden");
        await requireCapacity(client, tenantId, "branches");
        const { rows: [row] } = await client.query(
          `INSERT INTO stockroom.branches(tenant_id,name,code,address) VALUES ($1,$2,$3,$4)
           RETURNING id,name,code,address,status`, [tenantId, input.name, input.code, input.address]
        );
        await auditLocation(client, req, tenantId, session.user_id, "location.branch_created", "branch", row.id, { name: row.name, code: row.code });
        return branchPayload(row);
      });
      json(res, 201, { branch });
      return true;
    }

    const warehouseCreateMatch = new RegExp(`^${API}/tenants/(${UUID})/branches/(${UUID})/warehouses$`, "i").exec(path);
    if (method === "POST" && warehouseCreateMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const input = locationInput(await readJson(req));
      const warehouse = await transaction(async (client) => {
        const tenantId = warehouseCreateMatch[1].toLowerCase();
        const branchId = warehouseCreateMatch[2].toLowerCase();
        await lockLocationTenant(client, tenantId);
        const actor = await tenantAccess(client, session, tenantId, "locations.manage");
        const { rows: [branch] } = await client.query(
          "SELECT id,status FROM stockroom.branches WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, branchId]
        );
        if (!branch) throw new HttpError(404, "not_found");
        await requireBranchScope(client, tenantId, actor, branchId);
        if (branch.status !== "active") throw new HttpError(409, "branch_inactive");
        await requireCapacity(client, tenantId, "warehouses");
        const { rows: [row] } = await client.query(
          `INSERT INTO stockroom.warehouses(tenant_id,branch_id,name,code,address) VALUES ($1,$2,$3,$4,$5)
           RETURNING id,branch_id,name,code,address,status`, [tenantId, branchId, input.name, input.code, input.address]
        );
        await auditLocation(client, req, tenantId, session.user_id, "location.warehouse_created", "warehouse", row.id, { branchId, name: row.name, code: row.code });
        return warehousePayload(row);
      });
      json(res, 201, { warehouse });
      return true;
    }

    const branchStatusMatch = new RegExp(`^${API}/tenants/(${UUID})/branches/(${UUID})$`, "i").exec(path);
    if (method === "PATCH" && branchStatusMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req);
      requireKeys(body, ["status"]);
      if (!["active", "archived"].includes(body.status)) throw new HttpError(400, "validation_failed");
      const branch = await transaction(async (client) => {
        const tenantId = branchStatusMatch[1].toLowerCase();
        const branchId = branchStatusMatch[2].toLowerCase();
        await lockLocationTenant(client, tenantId);
        const actor = await tenantAccess(client, session, tenantId, "locations.manage");
        const { rows: [current] } = await client.query(
          "SELECT id,name,code,address,status FROM stockroom.branches WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, branchId]
        );
        if (!current) throw new HttpError(404, "not_found");
        await requireBranchScope(client, tenantId, actor, branchId);
        if (body.status === current.status) return branchPayload(current);
        if (body.status === "active") await requireCapacity(client, tenantId, "branches");
        if (body.status === "archived") {
          const { rows: [activeChild] } = await client.query(
            "SELECT EXISTS(SELECT 1 FROM stockroom.warehouses WHERE tenant_id=$1 AND branch_id=$2 AND status='active') AS present", [tenantId, branchId]
          );
          if (activeChild.present) throw new HttpError(409, "branch_has_active_warehouses");
          const { rows: [otherActive] } = await client.query(
            `SELECT EXISTS(SELECT 1 FROM stockroom.warehouses w JOIN stockroom.branches b ON b.tenant_id=w.tenant_id AND b.id=w.branch_id
              WHERE w.tenant_id=$1 AND w.status='active' AND b.status='active' AND w.branch_id<>$2) AS present`, [tenantId, branchId]
          );
          if (!otherActive.present) throw new HttpError(409, "last_active_warehouse");
        }
        const { rows: [updated] } = await client.query(
          "UPDATE stockroom.branches SET status=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING id,name,code,address,status",
          [tenantId, branchId, body.status]
        );
        await auditLocation(client, req, tenantId, session.user_id, `location.branch_${body.status}`, "branch", branchId, { previousStatus: current.status, status: body.status });
        return branchPayload(updated);
      });
      json(res, 200, { branch });
      return true;
    }

    const warehouseStatusMatch = new RegExp(`^${API}/tenants/(${UUID})/branches/(${UUID})/warehouses/(${UUID})$`, "i").exec(path);
    if (method === "PATCH" && warehouseStatusMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req);
      requireKeys(body, ["status"]);
      if (!["active", "archived"].includes(body.status)) throw new HttpError(400, "validation_failed");
      const warehouse = await transaction(async (client) => {
        const tenantId = warehouseStatusMatch[1].toLowerCase();
        const branchId = warehouseStatusMatch[2].toLowerCase();
        const warehouseId = warehouseStatusMatch[3].toLowerCase();
        await lockLocationTenant(client, tenantId);
        const actor = await tenantAccess(client, session, tenantId, "locations.manage");
        const { rows: [current] } = await client.query(
          `SELECT w.id,w.branch_id,w.name,w.code,w.address,w.status,b.status AS branch_status
             FROM stockroom.warehouses w JOIN stockroom.branches b ON b.tenant_id=w.tenant_id AND b.id=w.branch_id
            WHERE w.tenant_id=$1 AND w.branch_id=$2 AND w.id=$3 FOR UPDATE OF b,w`, [tenantId, branchId, warehouseId]
        );
        if (!current) throw new HttpError(404, "not_found");
        await requireWarehouseScope(client, tenantId, actor, branchId, warehouseId);
        if (body.status === "active" && current.branch_status !== "active") throw new HttpError(409, "branch_inactive");
        if (body.status === current.status) return warehousePayload(current);
        if (body.status === "active") await requireCapacity(client, tenantId, "warehouses");
        if (body.status === "archived") {
          const { rows: [stock] } = await client.query(
            `SELECT EXISTS(SELECT 1 FROM stockroom.stock_balances WHERE tenant_id=$1 AND warehouse_id=$2 AND quantity_on_hand>0)
                 OR EXISTS(SELECT 1 FROM stockroom.stock_condition_balances WHERE tenant_id=$1 AND warehouse_id=$2 AND quantity_on_hand>0)
                 OR EXISTS(SELECT 1 FROM stockroom.stock_valuations WHERE tenant_id=$1 AND warehouse_id=$2 AND quantity_on_hand>0) AS present`, [tenantId, warehouseId]
          );
          if (stock.present) throw new HttpError(409, "location_has_stock");
          const { rows: [otherActive] } = await client.query(
            `SELECT EXISTS(SELECT 1 FROM stockroom.warehouses w JOIN stockroom.branches b ON b.tenant_id=w.tenant_id AND b.id=w.branch_id
              WHERE w.tenant_id=$1 AND w.id<>$2 AND w.status='active' AND b.status='active') AS present`, [tenantId, warehouseId]
          );
          if (!otherActive.present) throw new HttpError(409, "last_active_warehouse");
        }
        const { rows: [updated] } = await client.query(
          "UPDATE stockroom.warehouses SET status=$4,updated_at=now() WHERE tenant_id=$1 AND branch_id=$2 AND id=$3 RETURNING id,branch_id,name,code,address,status",
          [tenantId, branchId, warehouseId, body.status]
        );
        await auditLocation(client, req, tenantId, session.user_id, `location.warehouse_${body.status}`, "warehouse", warehouseId, { branchId, previousStatus: current.status, status: body.status });
        return warehousePayload(updated);
      });
      json(res, 200, { warehouse });
      return true;
    }

    const salesDiscountSettingsMatch = new RegExp(`^${API}/tenants/(${UUID})/settings/sales-discounts$`, "i").exec(path);
    if (salesDiscountSettingsMatch && ["GET", "PUT"].includes(method)) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      if (method === "PUT") await requireCsrf(req, session);
      const body = method === "PUT" ? await readJson(req) : null;
      let defaultDiscountPercent;
      if (body) {
        requireKeys(body, ["defaultDiscountPercent"]);
        defaultDiscountPercent = decimalText(body.defaultDiscountPercent, 2, 3);
        if (!defaultDiscountPercent || scaledDecimal(defaultDiscountPercent, 2) > 10000n) {
          throw new HttpError(400, "validation_failed", { defaultDiscountPercent: "Enter a percentage from 0 to 100 with up to 2 decimal places." });
        }
      }
      const result = await transaction(async (client) => {
        const tenantId = salesDiscountSettingsMatch[1].toLowerCase();
        const actor = await tenantAccess(client, session, tenantId, method === "PUT" ? "settings.manage" : "sales.read");
        let row;
        if (method === "PUT") {
          ({ rows: [row] } = await client.query(
            `INSERT INTO stockroom.sales_discount_settings(tenant_id,default_discount_percent,updated_by)
             VALUES ($1,$2,$3) ON CONFLICT (tenant_id) DO UPDATE
               SET default_discount_percent=EXCLUDED.default_discount_percent,updated_by=EXCLUDED.updated_by,updated_at=now()
             RETURNING default_discount_percent::text`, [tenantId, defaultDiscountPercent, session.user_id]
          ));
          await auditLocation(client, req, tenantId, session.user_id, "sales.discount_default_updated", "tenant", tenantId, { defaultDiscountPercent: row.default_discount_percent });
        } else {
          ({ rows: [row] } = await client.query(
            "SELECT COALESCE(default_discount_percent,0)::text AS default_discount_percent FROM stockroom.sales_discount_settings WHERE tenant_id=$1", [tenantId]
          ));
        }
        const canManage = actor.permissions.has("settings.manage");
        const canReadPrices = canManage || actor.permissions.has("sales.create") || actor.permissions.has("sales.confirm");
        return { defaultDiscountPercent: canReadPrices ? row?.default_discount_percent || "0" : "0", canManage, canReadPrices };
      });
      json(res, 200, result); return true;
    }

    const invoiceProfileMatch = new RegExp(`^${API}/tenants/(${UUID})/settings/invoice-profile$`, "i").exec(path);
    if (invoiceProfileMatch && ["GET", "PUT"].includes(method)) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      if (method === "PUT") await requireCsrf(req, session);
      const input = method === "PUT" ? invoiceSettingsInput(await readJson(req)) : null;
      const result = await transaction(async (client) => {
        const tenantId = invoiceProfileMatch[1].toLowerCase();
        const actor = await tenantAccess(client, session, tenantId, method === "PUT" ? "settings.manage" : "invoices.read");
        let row;
        if (input) {
          ({ rows: [row] } = await client.query(`INSERT INTO stockroom.sales_invoice_settings
              (tenant_id,legal_name,address,city,state,postal_code,state_code,email,phone,gstin,tax_regime,invoice_prefix,footer_note,updated_by)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
            ON CONFLICT (tenant_id) DO UPDATE SET legal_name=EXCLUDED.legal_name,address=EXCLUDED.address,city=EXCLUDED.city,state=EXCLUDED.state,
              postal_code=EXCLUDED.postal_code,state_code=EXCLUDED.state_code,email=EXCLUDED.email,phone=EXCLUDED.phone,gstin=EXCLUDED.gstin,
              tax_regime=EXCLUDED.tax_regime,invoice_prefix=EXCLUDED.invoice_prefix,footer_note=EXCLUDED.footer_note,updated_by=EXCLUDED.updated_by,updated_at=now()
            RETURNING legal_name,address,city,state,postal_code,state_code,email,phone,gstin,tax_regime,invoice_prefix,footer_note`,
            [tenantId,input.legalName,input.address,input.city,input.state,input.postalCode,input.stateCode,input.email,input.phone,input.gstin,input.taxRegime,input.invoicePrefix,input.footerNote,session.user_id]));
          await client.query("UPDATE stockroom.tenants SET name=$2,updated_at=now() WHERE id=$1 AND name IS DISTINCT FROM $2", [tenantId, row.legal_name]);
          await auditLocation(client, req, tenantId, session.user_id, "invoice.profile_updated", "tenant", tenantId, { taxRegime: input.taxRegime, stateCode: input.stateCode });
        } else {
          ({ rows: [row] } = await client.query(`SELECT legal_name,address,city,state,postal_code,state_code,email,phone,gstin,tax_regime,invoice_prefix,footer_note
            FROM stockroom.sales_invoice_settings WHERE tenant_id=$1`, [tenantId]));
        }
        const profile = row ? { legalName: row.legal_name, address: row.address, city: row.city, state: row.state, postalCode: row.postal_code, stateCode: row.state_code, email: row.email || "", phone: row.phone || "", gstin: row.gstin || "", taxRegime: row.tax_regime, invoicePrefix: row.invoice_prefix, footerNote: row.footer_note || "" } : null;
        return { profile, configured: Boolean(profile), canManage: actor.permissions.has("settings.manage") };
      });
      json(res, 200, result); return true;
    }


    const contactImport = new RegExp("^" + API + "/tenants/(" + UUID + ")/contacts/import$", "i").exec(path);
    if (method === "POST" && contactImport) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req, false, 800 * 1024);
      requireKeys(body, ["csv"], ["idempotencyKey"]);
      const key = body.idempotencyKey;
      if (typeof body.csv !== "string" || Buffer.byteLength(body.csv) > 128 * 1024 ||
          (key !== undefined && (typeof key !== "string" || !new RegExp("^" + UUID + "$", "i").test(key)))) {
        throw new HttpError(400, "validation_failed");
      }
      const tenantId = contactImport[1].toLowerCase();
      const result = await transaction(async (client) => {
        await tenantAccess(client, session, tenantId, "contacts.manage");
        let parsed;
        try { parsed = parseContactCsv(body.csv); }
        catch (error) { throw new HttpError(400, "validation_failed", { csv: error.message }); }

        const errors = [];
        const rows = [];
        for (const { line, values } of parsed) {
          if (!values) { errors.push({ line, message: "Column count does not match the header." }); continue; }
          const role = values.role.toLowerCase();
          if (!values.name || !["customer", "supplier", "both"].includes(role)) {
            errors.push({ line, message: "Enter a name and use customer, supplier, or both for role." });
            continue;
          }
          const { address = "", city = "", state = "", postal_code = "", state_code = "", country_code = "" } = values;
          if ((state_code || country_code) && !(address || city || state || postal_code)) {
            errors.push({ line, message: "Add an address, city, state, or postal code for the supplied address codes." });
            continue;
          }
          try {
            const contact = contactInput({
              name: values.name, roles: role === "both" ? ["customer", "supplier"] : [role],
              email: values.email, mobile: values.mobile, gstin: values.gstin,
              address: { address, city, state, postalCode: postal_code, stateCode: state_code, countryCode: country_code },
            });
            rows.push({ line, contact });
          } catch (error) {
            if (!(error instanceof HttpError)) throw error;
            errors.push({ line, message: "Check the name, email, mobile, GSTIN, and address formats." });
          }
        }
        if (key) await lockContactDirectory(client, tenantId);
        const hash = createHash("sha256").update(body.csv).digest("hex");
        if (key) {
          const { rows: [batch] } = await client.query(
            "SELECT payload_hash,imported_count FROM stockroom.contact_import_batches WHERE tenant_id=$1 AND idempotency_key=$2",
            [tenantId, key]
          );
          if (batch) {
            if (batch.payload_hash !== hash) throw new HttpError(409, "idempotency_conflict");
            return { errors: [], rowCount: parsed.length, importedCount: batch.imported_count, replayed: true };
          }
        }

        const identifiers = ({ email, mobile, gstin }) => [
          ["email", email?.toLowerCase()], ["mobile", mobile?.replace(/\D/g, "")], ["gstin", gstin?.toUpperCase()],
        ].filter(([, value]) => value);
        if (rows.length) {
          const valuesFor = (field) => rows.flatMap(({ contact }) => identifiers(contact).filter(([key]) => key === field).map(([, value]) => value));
          const { rows: existing } = await client.query(
            "SELECT email,mobile,gstin FROM stockroom.contacts WHERE tenant_id=$1 AND (lower(email)=ANY($2::text[]) OR regexp_replace(mobile,'[^0-9]','','g')=ANY($3::text[]) OR upper(gstin)=ANY($4::text[]))",
            [tenantId, valuesFor("email"), valuesFor("mobile"), valuesFor("gstin")]
          );
          const counts = new Map();
          const existingKeys = new Set(existing.flatMap(identifiers).map(([field, value]) => field + ":" + value));
          for (const { contact } of rows) {
            for (const [field, value] of identifiers(contact)) {
              const id = field + ":" + value;
              counts.set(id, (counts.get(id) || 0) + 1);
            }
          }
          for (const { line, contact } of rows) {
            const duplicates = identifiers(contact).filter(([field, value]) => {
              const id = field + ":" + value;
              return existingKeys.has(id) || counts.get(id) > 1;
            });
            if (duplicates.length) errors.push({ line, message: "Possible duplicate " + duplicates.map(([field]) => field).join(", ") + " in this file or workspace." });
          }
        }
        errors.sort((a, b) => a.line - b.line);
        if (!key || errors.length) return { errors, rowCount: parsed.length, importedCount: 0, replayed: false };

        for (const { contact } of rows) await insertContact(client, req, tenantId, session, contact);
        await client.query(
          "INSERT INTO stockroom.contact_import_batches(tenant_id,idempotency_key,payload_hash,imported_count) VALUES ($1,$2,$3,$4)",
          [tenantId, key, hash, rows.length]
        );
        return { errors: [], rowCount: parsed.length, importedCount: rows.length, replayed: false };
      });
      json(res, 200, result);
      return true;
    }

    const contactsMatch = new RegExp(`^${API}/tenants/(${UUID})/contacts$`, "i").exec(path);
    if (method === "GET" && contactsMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const allowedQuery = new Set(["q", "role", "status", "limit", "offset", "format"]);
      const exporting = csvRequested(url);
      for (const key of url.searchParams.keys()) if (!allowedQuery.has(key) || url.searchParams.getAll(key).length !== 1) throw new HttpError(400, "validation_failed");
      const q = (url.searchParams.get("q") || "").trim();
      const role = url.searchParams.get("role") || "all";
      const status = url.searchParams.get("status") || "active";
      const limitText = url.searchParams.get("limit") || "50";
      const offsetText = url.searchParams.get("offset") || "0";
      if ([...q].length > 100 || !["all", "supplier", "customer"].includes(role) || !["all", "active", "archived"].includes(status) || !/^\d{1,3}$/.test(limitText) || !/^\d{1,7}$/.test(offsetText)) throw new HttpError(400, "validation_failed");
      const limit = Number(limitText); const offset = Number(offsetText);
      if (limit < 1 || limit > 100 || offset > 1000000) throw new HttpError(400, "validation_failed");
      const contacts = await transaction(async (client) => {
        const tenantId = contactsMatch[1].toLowerCase();
        const actor = await tenantAccess(client, session, tenantId, "contacts.read");
        if (exporting && !actor.permissions.has("exports.create")) throw new HttpError(404, "not_found");
        const canReadDiscounts = actor.permissions.has("contacts.manage") || actor.permissions.has("sales.create") || actor.permissions.has("sales.confirm");
        const escaped = q ? `%${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : null;
        const filters = `c.tenant_id=$1 AND ($2='all' OR c.status=$2)
          AND ($3::text IS NULL OR EXISTS(SELECT 1 FROM stockroom.contact_roles rf WHERE rf.tenant_id=c.tenant_id AND rf.contact_id=c.id AND rf.role=$3))
          AND ($4::text IS NULL OR c.name ILIKE $4 ESCAPE chr(92) OR COALESCE(c.email,'') ILIKE $4 ESCAPE chr(92) OR COALESCE(c.mobile,'') ILIKE $4 ESCAPE chr(92) OR COALESCE(c.gstin,'') ILIKE $4 ESCAPE chr(92))`;
        const params = [tenantId, status, role === "all" ? null : role, escaped];
        const [{ rows: [count] }, { rows }] = await Promise.all([
          client.query(`SELECT count(*)::int AS total FROM stockroom.contacts c WHERE ${filters}`, params),
          client.query(
            `SELECT c.id,c.name,c.email,c.mobile,c.gstin,c.status,c.customer_discount_percent::text,array_agg(cr.role ORDER BY cr.role) AS roles,
                    ca.label,ca.address,ca.city,ca.state,ca.state_code,ca.postal_code,ca.country_code
               FROM stockroom.contacts c JOIN stockroom.contact_roles cr ON cr.tenant_id=c.tenant_id AND cr.contact_id=c.id
              LEFT JOIN stockroom.contact_addresses ca ON ca.tenant_id=c.tenant_id AND ca.contact_id=c.id AND ca.is_default
              WHERE ${filters} GROUP BY c.id,ca.id ORDER BY c.name,c.id LIMIT $5 OFFSET $6`, [...params, exporting ? EXPORT_LIMIT + 1 : limit, offset]
          ),
        ]);
         return { contacts: rows.map((row) => contactPayload(canReadDiscounts ? row : Object.fromEntries(Object.entries(row).filter(([key]) => key !== "customer_discount_percent")))), total: count.total, limit, offset };
      });
      if (exporting) {
        exportRows(res, "contacts", ["Name", "Roles", "Email", "Mobile", "GSTIN", "Status"], contacts.contacts, (row) => [row.name, row.roles.join(", "), row.email, row.mobile, row.gstin, row.active ? "active" : "archived"]);
        return true;
      }
      json(res, 200, contacts);
      return true;
    }

    if (method === "POST" && contactsMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const input = contactInput(await readJson(req));
      const contact = await transaction(async (client) => {
        const tenantId = contactsMatch[1].toLowerCase();
        await tenantAccess(client, session, tenantId, "contacts.manage");
        await lockContactDirectory(client, tenantId);
        return insertContact(client, req, tenantId, session, input);
      });
      json(res, 201, { contact });
      return true;
    }

    const contactMatch = new RegExp(`^${API}/tenants/(${UUID})/contacts/(${UUID})$`, "i").exec(path);
    const contactStateMatch = new RegExp(`^${API}/tenants/(${UUID})/contacts/(${UUID})/invoice-state$`, "i").exec(path);
    if (method === "PUT" && contactStateMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req);
      requireKeys(body, ["state", "stateCode"]);
      if (!INDIA_STATE_CODES.has(body.stateCode) || typeof body.state !== "string" ||
          !/^[\p{L} .&()-]{2,100}$/u.test(body.state)) throw new HttpError(400, "validation_failed");
      const tenantId = contactStateMatch[1].toLowerCase();
      const contactId = contactStateMatch[2].toLowerCase();
      await transaction(async (client) => {
        await tenantAccess(client, session, tenantId, "contacts.manage");
        await lockContactDirectory(client, tenantId);
        const { rows: [contact] } = await client.query(`SELECT c.id,c.gstin FROM stockroom.contacts c
          JOIN stockroom.contact_roles r ON r.tenant_id=c.tenant_id AND r.contact_id=c.id AND r.role='customer'
          WHERE c.tenant_id=$1 AND c.id=$2 FOR UPDATE OF c`, [tenantId, contactId]);
        if (!contact) throw new HttpError(404, "not_found");
        if (contact.gstin && !contact.gstin.startsWith(body.stateCode)) throw new HttpError(400, "validation_failed", { state: "Choose the state that matches this customer's GSTIN." });
        await client.query(`INSERT INTO stockroom.contact_addresses (tenant_id,contact_id,label,state,state_code,is_default)
          VALUES ($1,$2,'Primary',$3,$4,true)
          ON CONFLICT (tenant_id,contact_id) WHERE is_default DO UPDATE SET state=EXCLUDED.state,state_code=EXCLUDED.state_code`,
          [tenantId, contactId, body.state, body.stateCode]);
        await auditLocation(client, req, tenantId, session.user_id, "contact.invoice_state_updated", "contact", contactId, { stateCode: body.stateCode });
      });
      json(res, 200, { contactId }); return true;
    }

    if (method === "PATCH" && contactMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const input = contactInput(await readJson(req), true);
      const contact = await transaction(async (client) => {
        const tenantId = contactMatch[1].toLowerCase(); const contactId = contactMatch[2].toLowerCase();
        await tenantAccess(client, session, tenantId, "contacts.manage");
        await lockContactDirectory(client, tenantId);
        const { rows: [current] } = await client.query("SELECT id,status,customer_discount_percent::text FROM stockroom.contacts WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, contactId]);
        if (!current) throw new HttpError(404, "not_found");
        const { rows: [updated] } = await client.query(
          `UPDATE stockroom.contacts SET name=$3,email=$4,mobile=$5,gstin=$6,customer_discount_percent=$7,updated_at=now()
            WHERE tenant_id=$1 AND id=$2 RETURNING id,name,email,mobile,gstin,status,customer_discount_percent::text`,
          [tenantId, contactId, input.name, input.email, input.mobile, input.gstin, input.customerDiscountPercent === undefined ? current.customer_discount_percent : input.customerDiscountPercent]
        );
        await client.query("DELETE FROM stockroom.contact_roles WHERE tenant_id=$1 AND contact_id=$2", [tenantId, contactId]);
        for (const role of input.roles) await client.query("INSERT INTO stockroom.contact_roles(tenant_id,contact_id,role) VALUES ($1,$2,$3)", [tenantId, contactId, role]);
        await client.query("DELETE FROM stockroom.contact_addresses WHERE tenant_id=$1 AND contact_id=$2 AND is_default=true", [tenantId, contactId]);
        if (input.address) await client.query(
          `INSERT INTO stockroom.contact_addresses(tenant_id,contact_id,label,address,city,state,state_code,postal_code,country_code,is_default)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true)`,
          [tenantId, contactId, input.address.label, input.address.address || null, input.address.city || null, input.address.state || null, input.address.stateCode || null, input.address.postalCode || null, input.address.countryCode]
        );
        await auditLocation(client, req, tenantId, session.user_id, "contact.updated", "contact", contactId, { name: updated.name, roles: input.roles, customerDiscountPercent: updated.customer_discount_percent });
        return contactPayload({ ...updated, roles: input.roles, label: input.address?.label, address: input.address?.address, city: input.address?.city, state: input.address?.state, state_code: input.address?.stateCode, postal_code: input.address?.postalCode, country_code: input.address?.countryCode });
      });
      json(res, 200, { contact });
      return true;
    }

    const contactStatusMatch = new RegExp(`^${API}/tenants/(${UUID})/contacts/(${UUID})/status$`, "i").exec(path);
    if (method === "PATCH" && contactStatusMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req);
      requireKeys(body, ["status"]);
      if (!["active", "archived"].includes(body.status)) throw new HttpError(400, "validation_failed");
      const contact = await transaction(async (client) => {
        const tenantId = contactStatusMatch[1].toLowerCase(); const contactId = contactStatusMatch[2].toLowerCase();
        await tenantAccess(client, session, tenantId, "contacts.manage");
        const { rows: [current] } = await client.query("SELECT id,status FROM stockroom.contacts WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, contactId]);
        if (!current) throw new HttpError(404, "not_found");
        const { rows: [row] } = await client.query(
          body.status === current.status
            ? "SELECT id,name,email,mobile,gstin,status,customer_discount_percent::text FROM stockroom.contacts WHERE tenant_id=$1 AND id=$2"
            : "UPDATE stockroom.contacts SET status=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING id,name,email,mobile,gstin,status,customer_discount_percent::text",
          body.status === current.status ? [tenantId, contactId] : [tenantId, contactId, body.status]
        );
        const { rows: roles } = await client.query("SELECT role FROM stockroom.contact_roles WHERE tenant_id=$1 AND contact_id=$2 ORDER BY role", [tenantId, contactId]);
        const { rows: [address] } = await client.query(
          "SELECT label,address,city,state,state_code,postal_code,country_code FROM stockroom.contact_addresses WHERE tenant_id=$1 AND contact_id=$2 AND is_default=true", [tenantId, contactId]
        );
        if (body.status !== current.status) await auditLocation(client, req, tenantId, session.user_id, `contact.${body.status}`, "contact", contactId, { name: row.name, status: body.status });
        return contactPayload({ ...row, roles: roles.map((item) => item.role), ...address });
      });
      json(res, 200, { contact });
      return true;
    }

    const purchasesMatch = new RegExp(`^${API}/tenants/(${UUID})/purchases$`, "i").exec(path);
    if (method === "GET" && purchasesMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const allowed = new Set(["status", "limit", "offset", "format"]);
      const exporting = csvRequested(url);
      for (const key of url.searchParams.keys()) if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) throw new HttpError(400, "validation_failed");
      const status = url.searchParams.get("status") || "all";
      const limitText = url.searchParams.get("limit") || "50"; const offsetText = url.searchParams.get("offset") || "0";
      if (!['all','open','draft','confirmed','partially_received','closed','cancelled'].includes(status) || !/^\d{1,3}$/.test(limitText) || !/^\d{1,7}$/.test(offsetText)) throw new HttpError(400, "validation_failed");
      const limit = Number(limitText); const offset = Number(offsetText);
      if (limit < 1 || limit > 100 || offset > 1000000) throw new HttpError(400, "validation_failed");
      const result = await transaction(async (client) => {
        const tenantId = purchasesMatch[1].toLowerCase(); const actor = await tenantAccess(client, session, tenantId, "purchases.read");
        if (exporting && !actor.permissions.has("exports.create")) throw new HttpError(404, "not_found");
        const canManageCosts = actor.permissions.has("purchases.cost.manage");
        const costColumn = exporting && canManageCosts
          ? ", CASE WHEN count(pol.id)>0 AND count(pol.unit_cost_estimate)=count(pol.id) THEN sum(pol.ordered_quantity*pol.unit_cost_estimate)::text END AS csv_amount"
          : "";
        const canSeeAllLocations = ["tenant_owner", "administrator"].includes(actor.role);
        const params = [tenantId, status, canSeeAllLocations, actor.membership_id];
        const [{ rows: [count] }, { rows }] = await Promise.all([
          client.query(
            `SELECT count(*)::int AS total FROM stockroom.purchase_orders po
              WHERE po.tenant_id=$1 AND ($2='all' OR ($2='open' AND po.status IN ('confirmed','partially_received')) OR po.status=$2)
                AND ($3::boolean OR EXISTS(SELECT 1 FROM stockroom.warehouses w WHERE w.tenant_id=po.tenant_id AND w.id=po.warehouse_id AND
                  (EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes bs WHERE bs.tenant_id=w.tenant_id AND bs.membership_id=$4 AND bs.branch_id=w.branch_id)
                    OR EXISTS(SELECT 1 FROM stockroom.membership_warehouse_scopes ws WHERE ws.tenant_id=w.tenant_id AND ws.membership_id=$4 AND ws.warehouse_id=w.id))))`, params
          ),
          client.query(
            `SELECT po.id,po.order_number,po.status,po.ordered_on::text,po.expected_on::text,po.created_at,
                    c.id AS supplier_id,c.name AS supplier_name,w.id AS warehouse_id,w.name AS warehouse_name,count(pol.id)::int AS line_count${costColumn}
               FROM stockroom.purchase_orders po
               JOIN stockroom.contacts c ON c.tenant_id=po.tenant_id AND c.id=po.supplier_id
               JOIN stockroom.warehouses w ON w.tenant_id=po.tenant_id AND w.id=po.warehouse_id
               LEFT JOIN stockroom.purchase_order_lines pol ON pol.tenant_id=po.tenant_id AND pol.purchase_order_id=po.id
              WHERE po.tenant_id=$1 AND ($2='all' OR ($2='open' AND po.status IN ('confirmed','partially_received')) OR po.status=$2)
                AND ($3::boolean OR EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes bs WHERE bs.tenant_id=po.tenant_id AND bs.membership_id=$4 AND bs.branch_id=w.branch_id)
                  OR EXISTS(SELECT 1 FROM stockroom.membership_warehouse_scopes ws WHERE ws.tenant_id=po.tenant_id AND ws.membership_id=$4 AND ws.warehouse_id=w.id))
              GROUP BY po.id,c.id,w.id ORDER BY po.created_at DESC,po.id DESC LIMIT $5 OFFSET $6`, [...params, exporting ? EXPORT_LIMIT + 1 : limit, offset]
          ),
        ]);
        return { orders: rows.map((row) => ({
          id: row.id, orderNumber: row.order_number, status: row.status,
          supplier: { id: row.supplier_id, name: row.supplier_name }, warehouse: { id: row.warehouse_id, name: row.warehouse_name },
          orderedOn: row.ordered_on, ...(row.expected_on ? { expectedOn: row.expected_on } : {}), lineCount: row.line_count,
          ...(costColumn ? { csvAmount: row.csv_amount } : {}),
        })), total: count.total, limit, offset, canManageCosts };
      });
      if (exporting) {
        exportRows(res, "purchases", ["Order number", "Supplier", "Warehouse", "Status", "Ordered on", "Expected on", "Line count", ...(result.canManageCosts ? ["Estimated total"] : [])],
          result.orders, (row) => [row.orderNumber, row.supplier.name, row.warehouse.name, row.status, row.orderedOn, row.expectedOn, row.lineCount, ...(result.canManageCosts ? [row.csvAmount] : [])]);
        return true;
      }
      json(res, 200, result); return true;
    }

    const purchaseMatch = new RegExp(`^${API}/tenants/(${UUID})/purchases/(${UUID})$`, "i").exec(path);
    if (method === "GET" && purchaseMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const order = await transaction(async (client) => {
        const tenantId = purchaseMatch[1].toLowerCase(); const actor = await tenantAccess(client, session, tenantId, "purchases.read");
        const found = await client.query("SELECT warehouse_id FROM stockroom.purchase_orders WHERE tenant_id=$1 AND id=$2", [tenantId, purchaseMatch[2].toLowerCase()]);
        if (!found.rows[0]) throw new HttpError(404, "not_found");
        await purchaseWarehouseAccess(client, tenantId, actor, found.rows[0].warehouse_id);
        return purchaseOrderPayload(client, tenantId, purchaseMatch[2].toLowerCase(), actor.permissions.has("purchases.cost.manage"));
      });
      json(res, 200, { order }); return true;
    }

    if (method === "POST" && purchasesMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const input = purchaseOrderInput(await readJson(req, false, 128 * 1024), true);
      let result;
      try {
        result = await transaction(async (client) => {
          const tenantId = purchasesMatch[1].toLowerCase(); const actor = await tenantAccess(client, session, tenantId, "purchases.create");
          if (input.lines.some((line) => line.unitCostEstimate !== null) && !actor.permissions.has("purchases.cost.manage")) throw new HttpError(404, "not_found");
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`purchase-order:${tenantId}:${input.idempotencyKey}`]);
          const { rows: [prior] } = await client.query("SELECT id,supplier_id,warehouse_id,ordered_on::text,expected_on::text FROM stockroom.purchase_orders WHERE tenant_id=$1 AND idempotency_key=$2 FOR UPDATE", [tenantId, input.idempotencyKey]);
          if (prior) {
            const { rows: saved } = await client.query("SELECT product_id,ordered_quantity::text,unit_cost_estimate::text FROM stockroom.purchase_order_lines WHERE tenant_id=$1 AND purchase_order_id=$2 ORDER BY line_number", [tenantId, prior.id]);
            const matches = prior.supplier_id === input.supplierId && prior.warehouse_id === input.warehouseId && prior.ordered_on === input.orderedOn && (prior.expected_on || null) === input.expectedOn && saved.length === input.lines.length && saved.every((line, index) => line.product_id === input.lines[index].productId && decimalText(line.ordered_quantity, 3, 12) === input.lines[index].quantity && (line.unit_cost_estimate == null ? null : decimalText(line.unit_cost_estimate, 4, 10)) === input.lines[index].unitCostEstimate);
            if (!matches) throw new HttpError(409, "idempotency_conflict");
            await purchaseWarehouseAccess(client, tenantId, actor, prior.warehouse_id);
            return { order: await purchaseOrderPayload(client, tenantId, prior.id, actor.permissions.has("purchases.cost.manage")), replay: true };
          }
          await purchaseWarehouseAccess(client, tenantId, actor, input.warehouseId, true, true);
          const { rows: [supplier] } = await client.query(
            `SELECT c.id FROM stockroom.contacts c JOIN stockroom.contact_roles cr ON cr.tenant_id=c.tenant_id AND cr.contact_id=c.id
              WHERE c.tenant_id=$1 AND c.id=$2 AND c.status='active' AND cr.role='supplier' FOR UPDATE OF c`, [tenantId, input.supplierId]
          );
          if (!supplier) throw new HttpError(404, "not_found");
          const { rows: products } = await client.query(
            `SELECT p.id,u.allows_fraction FROM stockroom.products p JOIN stockroom.units u ON u.id=p.unit_id
              WHERE p.tenant_id=$1 AND p.status='active' AND p.id=ANY($2::uuid[]) ORDER BY p.id FOR UPDATE OF p`, [tenantId, input.lines.map((line) => line.productId)]
          );
          if (products.length !== input.lines.length) throw new HttpError(404, "not_found");
          const productMap = new Map(products.map((row) => [row.id, row]));
          for (const line of input.lines) if (!productMap.get(line.productId).allows_fraction && scaledDecimal(line.quantity, 3) % 1000n !== 0n) throw new HttpError(400, "validation_failed", { lines: "Whole-unit products require whole quantities." });
          const { rows: [sequence] } = await client.query(
            `INSERT INTO stockroom.document_number_sequences(tenant_id,document_type,series,next_value,prefix)
             VALUES ($1,'purchase_order','default',2,'PO-')
             ON CONFLICT (tenant_id,document_type,series) DO UPDATE SET next_value=stockroom.document_number_sequences.next_value+1,updated_at=now()
             RETURNING prefix,next_value-1 AS allocated`, [tenantId]
          );
          const orderNumber = `${sequence.prefix}${String(sequence.allocated).padStart(6, "0")}`;
          const { rows: [order] } = await client.query(
            `INSERT INTO stockroom.purchase_orders(tenant_id,order_number,supplier_id,warehouse_id,status,ordered_on,expected_on,created_by,idempotency_key)
             VALUES ($1,$2,$3,$4,'draft',$5,$6,$7,$8) RETURNING id`, [tenantId, orderNumber, input.supplierId, input.warehouseId, input.orderedOn, input.expectedOn, session.user_id, input.idempotencyKey]
          );
          for (const [index, line] of input.lines.entries()) await client.query(
            `INSERT INTO stockroom.purchase_order_lines(tenant_id,purchase_order_id,line_number,product_id,ordered_quantity,unit_cost_estimate)
             VALUES ($1,$2,$3,$4,$5,$6)`, [tenantId, order.id, index + 1, line.productId, line.quantity, line.unitCostEstimate]
          );
          await auditLocation(client, req, tenantId, session.user_id, "purchase.created", "purchase_order", order.id, { orderNumber, supplierId: input.supplierId, lines: input.lines.length });
          return { order: await purchaseOrderPayload(client, tenantId, order.id, actor.permissions.has("purchases.cost.manage")), replay: false };
        });
      } catch (error) {
        if (error.code === "23505" && error.constraint === "purchase_orders_tenant_idempotency_uq") throw new HttpError(409, "idempotency_conflict");
        if (error.code === "22003") throw new HttpError(400, "validation_failed", { lines: "Quantity or estimated cost exceeds the supported limit." });
        throw error;
      }
      json(res, result.replay ? 200 : 201, result); return true;
    }

    if (method === "PATCH" && purchaseMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const input = purchaseOrderInput(await readJson(req, false, 128 * 1024));
      const order = await transaction(async (client) => {
        const tenantId = purchaseMatch[1].toLowerCase(); const orderId = purchaseMatch[2].toLowerCase();
        const actor = await tenantAccess(client, session, tenantId, "purchases.create");
        if (input.lines.some((line) => line.unitCostEstimate !== null) && !actor.permissions.has("purchases.cost.manage")) throw new HttpError(404, "not_found");
        const { rows: [current] } = await client.query("SELECT id,status,warehouse_id FROM stockroom.purchase_orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, orderId]);
        if (!current) throw new HttpError(404, "not_found");
        if (current.status !== "draft") throw new HttpError(409, "purchase_order_not_editable");
        await purchaseWarehouseAccess(client, tenantId, actor, current.warehouse_id);
        await purchaseWarehouseAccess(client, tenantId, actor, input.warehouseId, true, true);
        const { rows: [supplier] } = await client.query(
          `SELECT c.id FROM stockroom.contacts c JOIN stockroom.contact_roles cr ON cr.tenant_id=c.tenant_id AND cr.contact_id=c.id
            WHERE c.tenant_id=$1 AND c.id=$2 AND c.status='active' AND cr.role='supplier' FOR UPDATE OF c`, [tenantId, input.supplierId]
        );
        if (!supplier) throw new HttpError(404, "not_found");
        const { rows: products } = await client.query(
          `SELECT p.id,u.allows_fraction FROM stockroom.products p JOIN stockroom.units u ON u.id=p.unit_id
            WHERE p.tenant_id=$1 AND p.status='active' AND p.id=ANY($2::uuid[]) ORDER BY p.id FOR UPDATE OF p`, [tenantId, input.lines.map((line) => line.productId)]
        );
        if (products.length !== input.lines.length) throw new HttpError(404, "not_found");
        const productMap = new Map(products.map((row) => [row.id, row]));
        for (const line of input.lines) if (!productMap.get(line.productId).allows_fraction && scaledDecimal(line.quantity, 3) % 1000n !== 0n) throw new HttpError(400, "validation_failed", { lines: "Whole-unit products require whole quantities." });
        await client.query("UPDATE stockroom.purchase_orders SET supplier_id=$3,warehouse_id=$4,ordered_on=$5,expected_on=$6,updated_at=now() WHERE tenant_id=$1 AND id=$2", [tenantId, orderId, input.supplierId, input.warehouseId, input.orderedOn, input.expectedOn]);
        await client.query("DELETE FROM stockroom.purchase_order_lines WHERE tenant_id=$1 AND purchase_order_id=$2", [tenantId, orderId]);
        for (const [index, line] of input.lines.entries()) await client.query(
          `INSERT INTO stockroom.purchase_order_lines(tenant_id,purchase_order_id,line_number,product_id,ordered_quantity,unit_cost_estimate)
           VALUES ($1,$2,$3,$4,$5,$6)`, [tenantId, orderId, index + 1, line.productId, line.quantity, line.unitCostEstimate]
        );
        await auditLocation(client, req, tenantId, session.user_id, "purchase.updated", "purchase_order", orderId, { lines: input.lines.length });
        return purchaseOrderPayload(client, tenantId, orderId, actor.permissions.has("purchases.cost.manage"));
      });
      json(res, 200, { order }); return true;
    }

    const purchaseStatusMatch = new RegExp(`^${API}/tenants/(${UUID})/purchases/(${UUID})/status$`, "i").exec(path);
    if (method === "PATCH" && purchaseStatusMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req); requireKeys(body, ["status"]);
      if (!["confirmed", "cancelled", "closed"].includes(body.status)) throw new HttpError(400, "validation_failed");
      const order = await transaction(async (client) => {
        const tenantId = purchaseStatusMatch[1].toLowerCase(); const orderId = purchaseStatusMatch[2].toLowerCase();
        const actor = await tenantAccess(client, session, tenantId, "purchases.confirm");
        const { rows: [current] } = await client.query("SELECT id,status,supplier_id,warehouse_id FROM stockroom.purchase_orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, orderId]);
        if (!current) throw new HttpError(404, "not_found");
        await purchaseWarehouseAccess(client, tenantId, actor, current.warehouse_id);
        if (current.status === body.status) return purchaseOrderPayload(client, tenantId, orderId, actor.permissions.has("purchases.cost.manage"));
        if (body.status === "confirmed") {
          if (current.status !== "draft") throw new HttpError(409, "purchase_order_transition_invalid");
          await purchaseWarehouseAccess(client, tenantId, actor, current.warehouse_id, true, true);
          const { rows: [supplier] } = await client.query(
            `SELECT c.id FROM stockroom.contacts c JOIN stockroom.contact_roles cr ON cr.tenant_id=c.tenant_id AND cr.contact_id=c.id
              WHERE c.tenant_id=$1 AND c.id=$2 AND c.status='active' AND cr.role='supplier' FOR UPDATE OF c`, [tenantId, current.supplier_id]
          );
          if (!supplier) throw new HttpError(409, "purchase_supplier_inactive");
          const { rows: lines } = await client.query(
            `SELECT pol.product_id,pol.ordered_quantity::text,u.allows_fraction,p.status
               FROM stockroom.purchase_order_lines pol JOIN stockroom.products p ON p.tenant_id=pol.tenant_id AND p.id=pol.product_id
               JOIN stockroom.units u ON u.id=p.unit_id WHERE pol.tenant_id=$1 AND pol.purchase_order_id=$2 ORDER BY p.id FOR UPDATE OF p`, [tenantId, orderId]
          );
          if (!lines.length || lines.some((line) => line.status !== "active" || !line.allows_fraction && scaledDecimal(line.ordered_quantity, 3) % 1000n !== 0n)) throw new HttpError(409, "purchase_products_unavailable");
        } else if (body.status === "cancelled") {
          if (!["draft", "confirmed", "partially_received"].includes(current.status)) throw new HttpError(409, "purchase_order_transition_invalid");
        } else if (current.status !== "partially_received") throw new HttpError(409, "purchase_order_transition_invalid");
        await client.query("UPDATE stockroom.purchase_orders SET status=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2", [tenantId, orderId, body.status]);
        await auditLocation(client, req, tenantId, session.user_id, `purchase.${body.status}`, "purchase_order", orderId, { previousStatus: current.status, status: body.status });
        return purchaseOrderPayload(client, tenantId, orderId, actor.permissions.has("purchases.cost.manage"));
      });
      json(res, 200, { order }); return true;
    }

    const purchaseReceiptMatch = new RegExp(`^${API}/tenants/(${UUID})/purchases/(${UUID})/receipts$`, "i").exec(path);
    if (method === "POST" && purchaseReceiptMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const input = purchaseReceiptInput(await readJson(req, false, 256 * 1024));
      const tenantId = purchaseReceiptMatch[1].toLowerCase(); const orderId = purchaseReceiptMatch[2].toLowerCase();
      let result;
      try {
        result = await transaction(async (client) => {
          const actor = await tenantAccess(client, session, tenantId, "receipts.post");
          const { rows: [order] } = await client.query("SELECT id,status,supplier_id,warehouse_id FROM stockroom.purchase_orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, orderId]);
          if (!order) throw new HttpError(404, "not_found");
          await purchaseWarehouseAccess(client, tenantId, actor, order.warehouse_id, true, true);
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`purchase-receipt:${tenantId}:${input.idempotencyKey}`]);
          const { rows: [prior] } = await client.query(
            `SELECT d.id,d.document_number,d.status,d.document_type,d.business_date::text,r.purchase_order_id,r.supplier_reference,d.warehouse_id,d.contact_id
               FROM stockroom.stock_documents d JOIN stockroom.purchase_receipts r ON r.tenant_id=d.tenant_id AND r.stock_document_id=d.id
              WHERE d.tenant_id=$1 AND d.idempotency_key=$2 FOR UPDATE OF d`, [tenantId, input.idempotencyKey]
          );
          if (prior) {
            const { rows: saved } = await client.query(
              `SELECT prl.purchase_order_line_id,l.quantity::text,l.acquisition_unit_cost::text,l.mrp::text,pb.batch_number,pb.manufactured_on::text AS manufactured_on,pb.expires_on::text AS expires_on
                 FROM stockroom.purchase_receipt_lines prl JOIN stockroom.stock_document_lines l ON l.tenant_id=prl.tenant_id AND l.id=prl.stock_document_line_id
                 LEFT JOIN stockroom.product_batches pb ON pb.tenant_id=l.tenant_id AND pb.id=l.product_batch_id
                WHERE prl.tenant_id=$1 AND l.document_id=$2 ORDER BY l.line_number`, [tenantId, prior.id]
            );
            const sameLines = saved.length === input.lines.length && saved.every((line, index) => {
              const requested = input.lines[index];
              return line.purchase_order_line_id === requested.purchaseOrderLineId && decimalText(line.quantity, 3, 12) === requested.quantity && (line.acquisition_unit_cost == null ? null : decimalText(line.acquisition_unit_cost, 4, 10)) === requested.unitCost && (line.mrp == null ? null : decimalText(line.mrp, 4, 10)) === requested.mrp && (line.batch_number || "").toLowerCase() === (requested.batchNumber || "").toLowerCase() && (!requested.manufacturedAt || line.manufactured_on === requested.manufacturedAt) && (!requested.expiresAt || line.expires_on === requested.expiresAt);
            });
            if (prior.document_type !== "purchase_receipt" || prior.status !== "posted" || prior.purchase_order_id !== orderId || prior.warehouse_id !== order.warehouse_id || prior.contact_id !== order.supplier_id || prior.business_date !== input.businessDate || (prior.supplier_reference || null) !== input.supplierReference || !sameLines) throw new HttpError(409, "idempotency_conflict");
            return { receipt: { id: prior.id, documentNumber: prior.document_number, replay: true }, replay: true };
          }
          if (!["confirmed", "partially_received"].includes(order.status)) throw new HttpError(409, "purchase_order_not_receivable");
          const canManageCosts = actor.permissions.has("purchases.cost.manage");
          if (input.lines.some((line) => line.unitCost !== null) && !canManageCosts) throw new HttpError(404, "not_found");
          const { rows: orderLines } = await client.query(
            `SELECT pol.id,pol.product_id,pol.ordered_quantity::text,pol.unit_cost_estimate::text,p.track_batches,u.allows_fraction,p.status AS product_status,
                    COALESCE((SELECT sum(sdl.quantity) FROM stockroom.purchase_receipt_lines prl JOIN stockroom.stock_document_lines sdl ON sdl.tenant_id=prl.tenant_id AND sdl.id=prl.stock_document_line_id JOIN stockroom.stock_documents sd ON sd.tenant_id=sdl.tenant_id AND sd.id=sdl.document_id WHERE prl.tenant_id=pol.tenant_id AND prl.purchase_order_line_id=pol.id AND sd.document_type='purchase_receipt' AND sd.status='posted'),0)::text AS received_quantity
               FROM stockroom.purchase_order_lines pol JOIN stockroom.products p ON p.tenant_id=pol.tenant_id AND p.id=pol.product_id JOIN stockroom.units u ON u.id=p.unit_id
              WHERE pol.tenant_id=$1 AND pol.purchase_order_id=$2 ORDER BY p.id,pol.id FOR UPDATE OF p`, [tenantId, orderId]
          );
          const byId = new Map(orderLines.map((line) => [line.id, line]));
          const totalIncoming = new Map(); const normalized = [];
          for (const line of input.lines) {
            const purchaseLine = byId.get(line.purchaseOrderLineId);
            if (!purchaseLine) throw new HttpError(404, "not_found");
            if (!purchaseLine.allows_fraction && scaledDecimal(line.quantity, 3) % 1000n !== 0n) throw new HttpError(400, "validation_failed", { lines: "Whole-unit products require whole received quantities." });
            if (purchaseLine.track_batches && !line.batchNumber || !purchaseLine.track_batches && (line.batchNumber || line.manufacturedAt || line.expiresAt)) throw new HttpError(400, "validation_failed", { lines: "Batch-tracked products need a batch number; untracked products cannot use batch details." });
            const sum = (totalIncoming.get(line.purchaseOrderLineId) || 0n) + scaledDecimal(line.quantity, 3);
            totalIncoming.set(line.purchaseOrderLineId, sum);
            normalized.push({ ...line, effectiveCost: line.unitCost });
          }
          for (const [lineId, incoming] of totalIncoming) {
            const line = byId.get(lineId); const remaining = scaledDecimal(line.ordered_quantity, 3) - scaledDecimal(line.received_quantity, 3);
            if (remaining <= 0n || incoming > remaining) throw new HttpError(409, "purchase_quantity_exceeded");
          }
          const productIds = [...new Set(orderLines.map((line) => line.product_id))].sort();
          const [{ rows: valuations }, { rows: balances }] = await Promise.all([
            client.query("SELECT product_id,quantity_on_hand::text,inventory_value::text,average_unit_cost::text FROM stockroom.stock_valuations WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=ANY($3::uuid[]) ORDER BY product_id FOR UPDATE", [tenantId, order.warehouse_id, productIds]),
            client.query("SELECT product_id,COALESCE(sum(quantity_on_hand),0)::text AS quantity FROM stockroom.stock_balances WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=ANY($3::uuid[]) GROUP BY product_id ORDER BY product_id", [tenantId, order.warehouse_id, productIds]),
          ]);
          const valuationByProduct = new Map(valuations.map((row) => [row.product_id, row]));
          const balanceByProduct = new Map(balances.map((row) => [row.product_id, row.quantity]));
          const batchIds = new Map();
          for (const line of normalized.filter((entry) => entry.batchNumber)) {
            const purchaseLine = byId.get(line.purchaseOrderLineId);
            const { rows: [inserted] } = await client.query(
              `INSERT INTO stockroom.product_batches(tenant_id,product_id,batch_number,manufactured_on,expires_on,mrp)
               VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id,product_id,lower(batch_number)) DO NOTHING
               RETURNING id,status,manufactured_on::text,expires_on::text,mrp::text`,
              [tenantId, purchaseLine.product_id, line.batchNumber, line.manufacturedAt, line.expiresAt, line.mrp]
            );
            let batch = inserted;
            if (!batch) {
              const { rows: [existing] } = await client.query("SELECT id,status,manufactured_on::text,expires_on::text,mrp::text FROM stockroom.product_batches WHERE tenant_id=$1 AND product_id=$2 AND lower(batch_number)=lower($3) FOR UPDATE", [tenantId, purchaseLine.product_id, line.batchNumber]);
              if (!existing || existing.status !== "active" || line.manufacturedAt && existing.manufactured_on !== line.manufacturedAt || line.expiresAt && existing.expires_on !== line.expiresAt || line.mrp !== null && (existing.mrp == null || decimalText(existing.mrp, 4, 10) !== line.mrp)) throw new HttpError(409, "batch_conflict");
              batch = existing;
            }
            batchIds.set(`${line.purchaseOrderLineId}:${line.batchNumber.toLowerCase()}`, batch.id);
          }
          const { rows: [sequence] } = await client.query(
            `INSERT INTO stockroom.document_number_sequences(tenant_id,document_type,series,next_value,prefix)
             VALUES ($1,'purchase_receipt','default',2,'PR-') ON CONFLICT (tenant_id,document_type,series)
             DO UPDATE SET next_value=stockroom.document_number_sequences.next_value+1,updated_at=now()
             RETURNING prefix,next_value-1 AS allocated`, [tenantId]
          );
          const documentNumber = `${sequence.prefix}${String(sequence.allocated).padStart(6, "0")}`;
          const { rows: [document] } = await client.query(
            `INSERT INTO stockroom.stock_documents(tenant_id,document_type,document_number,status,business_date,warehouse_id,contact_id,idempotency_key,created_by,posted_by,posted_at)
             VALUES ($1,'purchase_receipt',$2,'posted',$3,$4,$5,$6,$7,$7,now()) RETURNING id`,
            [tenantId, documentNumber, input.businessDate, order.warehouse_id, order.supplier_id, input.idempotencyKey, session.user_id]
          );
          await client.query("INSERT INTO stockroom.purchase_receipts(stock_document_id,tenant_id,purchase_order_id,supplier_id,supplier_reference) VALUES ($1,$2,$3,$4,$5)", [document.id, tenantId, orderId, order.supplier_id, input.supplierReference]);
          const inboundByProduct = new Map();
          for (const [index, line] of normalized.entries()) {
            const purchaseLine = byId.get(line.purchaseOrderLineId); const productBatchId = line.batchNumber ? batchIds.get(`${line.purchaseOrderLineId}:${line.batchNumber.toLowerCase()}`) : null;
            const valuation = valuationByProduct.get(purchaseLine.product_id);
            const effectiveCost = line.effectiveCost ?? (valuation ? decimalText(valuation.average_unit_cost, 4, 10) : null);
            const quantityScaled = scaledDecimal(line.quantity, 3); const costScaled = effectiveCost === null ? null : scaledDecimal(effectiveCost, 4);
            const valueScaled = costScaled === null ? 0n : (quantityScaled * costScaled + 500n) / 1000n;
            const totals = inboundByProduct.get(purchaseLine.product_id) || { quantity: 0n, value: 0n, allCostsKnown: true };
            totals.quantity += quantityScaled; totals.value += valueScaled; totals.allCostsKnown &&= costScaled !== null;
            if (totals.value > 999999999999999999n) throw new HttpError(400, "validation_failed", { lines: "Receipt value exceeds the supported limit." });
            inboundByProduct.set(purchaseLine.product_id, totals);
            const { rows: [documentLine] } = await client.query(
              `INSERT INTO stockroom.stock_document_lines(tenant_id,document_id,line_number,product_id,product_batch_id,quantity,acquisition_unit_cost,mrp,purchase_order_line_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
              [tenantId, document.id, index + 1, purchaseLine.product_id, productBatchId, line.quantity, line.unitCost, line.mrp, line.purchaseOrderLineId]
            );
            await client.query("INSERT INTO stockroom.purchase_receipt_lines(stock_document_line_id,tenant_id,purchase_order_line_id) VALUES ($1,$2,$3)", [documentLine.id, tenantId, line.purchaseOrderLineId]);
            await client.query(
              `INSERT INTO stockroom.stock_movements(tenant_id,document_line_id,warehouse_id,product_id,product_batch_id,event_type,quantity_delta,unit_cost,value_delta,business_date,actor_id,posting_key)
               VALUES ($1,$2,$3,$4,$5,'receipt',$6,$7,$8,$9,$10,($2::uuid)::text)`,
              [tenantId, documentLine.id, order.warehouse_id, purchaseLine.product_id, productBatchId, line.quantity, effectiveCost, `${valueScaled / 10000n}.${String(valueScaled % 10000n).padStart(4, "0")}`, input.businessDate, session.user_id]
            );
            if (productBatchId) await client.query(
              `INSERT INTO stockroom.stock_balances(tenant_id,warehouse_id,product_id,product_batch_id,quantity_on_hand) VALUES ($1,$2,$3,$4,$5)
               ON CONFLICT (tenant_id,warehouse_id,product_id,product_batch_id) WHERE product_batch_id IS NOT NULL DO UPDATE SET quantity_on_hand=stockroom.stock_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`,
              [tenantId, order.warehouse_id, purchaseLine.product_id, productBatchId, line.quantity]
            );
            else await client.query(
              `INSERT INTO stockroom.stock_balances(tenant_id,warehouse_id,product_id,product_batch_id,quantity_on_hand) VALUES ($1,$2,$3,NULL,$4)
               ON CONFLICT (tenant_id,warehouse_id,product_id) WHERE product_batch_id IS NULL DO UPDATE SET quantity_on_hand=stockroom.stock_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`,
              [tenantId, order.warehouse_id, purchaseLine.product_id, line.quantity]
            );
          }
          for (const [productId, totals] of inboundByProduct) {
            if (!totals.allCostsKnown) continue;
            const valuation = valuationByProduct.get(productId);
            if (!valuation && scaledDecimal(balanceByProduct.get(productId) || "0", 3) > 0n) continue;
            const quantity = `${totals.quantity / 1000n}.${String(totals.quantity % 1000n).padStart(3, "0")}`;
            const value = `${totals.value / 10000n}.${String(totals.value % 10000n).padStart(4, "0")}`;
            await client.query(
              `INSERT INTO stockroom.stock_valuations(tenant_id,warehouse_id,product_id,quantity_on_hand,inventory_value,average_unit_cost)
               VALUES ($1,$2,$3,$4,$5,CASE WHEN $4::numeric=0 THEN 0 ELSE round($5::numeric/$4::numeric,4) END)
               ON CONFLICT (tenant_id,warehouse_id,product_id) DO UPDATE SET
                 quantity_on_hand=stockroom.stock_valuations.quantity_on_hand+EXCLUDED.quantity_on_hand,
                 inventory_value=stockroom.stock_valuations.inventory_value+EXCLUDED.inventory_value,
                 average_unit_cost=CASE WHEN stockroom.stock_valuations.quantity_on_hand+EXCLUDED.quantity_on_hand=0 THEN 0 ELSE round((stockroom.stock_valuations.inventory_value+EXCLUDED.inventory_value)/(stockroom.stock_valuations.quantity_on_hand+EXCLUDED.quantity_on_hand),4) END,
                 updated_at=now()`, [tenantId, order.warehouse_id, productId, quantity, value]
            );
          }
          const { rows: received } = await client.query(
            `SELECT pol.id,pol.ordered_quantity::text,COALESCE(sum(sdl.quantity) FILTER (WHERE sd.status='posted'),0)::text AS received_quantity
               FROM stockroom.purchase_order_lines pol
               LEFT JOIN stockroom.purchase_receipt_lines prl ON prl.tenant_id=pol.tenant_id AND prl.purchase_order_line_id=pol.id
               LEFT JOIN stockroom.stock_document_lines sdl ON sdl.tenant_id=prl.tenant_id AND sdl.id=prl.stock_document_line_id
               LEFT JOIN stockroom.stock_documents sd ON sd.tenant_id=sdl.tenant_id AND sd.id=sdl.document_id AND sd.document_type='purchase_receipt'
              WHERE pol.tenant_id=$1 AND pol.purchase_order_id=$2 GROUP BY pol.id ORDER BY pol.id`, [tenantId, orderId]
          );
          const fullyReceived = received.length > 0 && received.every((line) => scaledDecimal(line.received_quantity, 3) >= scaledDecimal(line.ordered_quantity, 3));
          await client.query("UPDATE stockroom.purchase_orders SET status=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2", [tenantId, orderId, fullyReceived ? "closed" : "partially_received"]);
          await auditLocation(client, req, tenantId, session.user_id, "purchase.receipt_posted", "stock_document", document.id, { orderId, documentNumber, warehouseId: order.warehouse_id, lines: normalized.length });
          return { receipt: { id: document.id, documentNumber, replay: false }, replay: false };
        });
      } catch (error) {
        if (error.code === "23505" && error.constraint === "stock_documents_tenant_id_idempotency_key_key") throw new HttpError(409, "idempotency_conflict");
        if (error.code === "22003") throw new HttpError(400, "validation_failed", { lines: "Quantity or inventory value exceeds the supported limit." });
        throw error;
      }
      json(res, result.replay ? 200 : 201, result); return true;
    }

    const returnsCollectionMatch = new RegExp(`^${API}/tenants/(${UUID})/returns$`, "i").exec(path);
    if (method === "GET" && returnsCollectionMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const kind = url.searchParams.get("kind");
      if (!["customer", "supplier"].includes(kind) || [...url.searchParams.keys()].some((key) => key !== "kind") || url.searchParams.getAll("kind").length !== 1) throw new HttpError(400, "validation_failed");
      const tenantId = returnsCollectionMatch[1].toLowerCase();
      const rows = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, kind === "customer" ? "customer_returns.post" : "supplier_returns.post");
        const { rows } = await client.query(
          `SELECT d.id,d.document_number,d.business_date::text,d.posted_at,c.name AS contact_name,w.name AS warehouse_name,
                  src.document_number AS source_document_number,src.id AS source_document_id,
                  count(l.id)::int AS line_count,COALESCE(sum(l.quantity),0)::text AS quantity,
                  jsonb_agg(jsonb_build_object('product',p.name,'sku',p.sku,'unit',u.name,'batch',pb.batch_number,'quantity',l.quantity::text,'disposition',rl.disposition) ORDER BY l.line_number) AS lines,
                  (rr.return_document_id IS NOT NULL) AS reversed,rr.reason AS reversal_reason
             FROM stockroom.returns r JOIN stockroom.stock_documents d ON d.tenant_id=r.tenant_id AND d.id=r.stock_document_id
             JOIN stockroom.stock_documents src ON src.tenant_id=r.tenant_id AND src.id=r.original_document_id
             JOIN stockroom.contacts c ON c.tenant_id=d.tenant_id AND c.id=d.contact_id
             JOIN stockroom.warehouses w ON w.tenant_id=d.tenant_id AND w.id=d.warehouse_id
             JOIN stockroom.stock_document_lines l ON l.tenant_id=d.tenant_id AND l.document_id=d.id
             JOIN stockroom.return_lines rl ON rl.tenant_id=l.tenant_id AND rl.stock_document_line_id=l.id
             JOIN stockroom.products p ON p.tenant_id=l.tenant_id AND p.id=l.product_id
             JOIN stockroom.units u ON u.id=p.unit_id
             LEFT JOIN stockroom.product_batches pb ON pb.tenant_id=l.tenant_id AND pb.id=l.product_batch_id
             LEFT JOIN stockroom.return_reversals rr ON rr.tenant_id=r.tenant_id AND rr.return_document_id=r.stock_document_id
            WHERE r.tenant_id=$1 AND r.return_kind=$2 AND d.status='posted'
              AND ($3::boolean OR EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes bs WHERE bs.tenant_id=w.tenant_id AND bs.membership_id=$4 AND bs.branch_id=w.branch_id)
                OR EXISTS(SELECT 1 FROM stockroom.membership_warehouse_scopes ws WHERE ws.tenant_id=w.tenant_id AND ws.membership_id=$4 AND ws.warehouse_id=w.id))
            GROUP BY d.id,c.name,w.name,src.document_number,src.id,rr.return_document_id,rr.reason
            ORDER BY d.posted_at DESC,d.id DESC LIMIT 200`, [tenantId, kind, ["tenant_owner", "administrator"].includes(actor.role), actor.membership_id]
        );
        return rows.map((row) => ({ id: row.id, documentNumber: row.document_number, businessDate: row.business_date, postedAt: row.posted_at, contact: row.contact_name, warehouse: row.warehouse_name, sourceDocumentId: row.source_document_id, sourceDocumentNumber: row.source_document_number, lineCount: row.line_count, quantity: row.quantity, lines: row.lines, reversed: row.reversed, reversalReason: row.reversal_reason, canReverse: !row.reversed && actor.permissions.has(`${kind}_returns.reverse`) }));
      });
      json(res, 200, { returns: rows }); return true;
    }

    const returnSourcesMatch = new RegExp(`^${API}/tenants/(${UUID})/returns/sources$`, "i").exec(path);
    if (method === "GET" && returnSourcesMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const kind = url.searchParams.get("kind");
      if (!["customer", "supplier"].includes(kind) || [...url.searchParams.keys()].some((key) => key !== "kind") || url.searchParams.getAll("kind").length !== 1) throw new HttpError(400, "validation_failed");
      const tenantId = returnSourcesMatch[1].toLowerCase();
      const sources = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, kind === "customer" ? "customer_returns.post" : "supplier_returns.post");
        const sourceType = kind === "customer" ? "dispatch" : "purchase_receipt";
        const childTable = kind === "customer" ? "dispatch_lines" : "purchase_receipt_lines";
        const { rows } = await client.query(
          `SELECT d.id AS source_document_id,d.document_number,d.business_date::text,d.warehouse_id,w.name AS warehouse_name,c.name AS contact_name,
                  l.id AS source_line_id,l.product_id,l.product_batch_id,l.quantity::text AS original_quantity,p.name AS product_name,p.sku,u.name AS unit,u.allows_fraction,
                  pb.batch_number,COALESCE(ret.returned_quantity,0)::text AS returned_quantity,
                  sm.unit_cost::text AS unit_cost
             FROM stockroom.stock_documents d JOIN stockroom.${kind === "customer" ? "dispatches" : "purchase_receipts"} src ON src.tenant_id=d.tenant_id AND src.stock_document_id=d.id
             JOIN stockroom.${childTable} sl ON sl.tenant_id=d.tenant_id AND sl.stock_document_line_id IS NOT NULL
             JOIN stockroom.stock_document_lines l ON l.tenant_id=sl.tenant_id AND l.id=sl.stock_document_line_id AND l.document_id=d.id
             JOIN stockroom.products p ON p.tenant_id=l.tenant_id AND p.id=l.product_id JOIN stockroom.units u ON u.id=p.unit_id
             LEFT JOIN stockroom.product_batches pb ON pb.tenant_id=l.tenant_id AND pb.id=l.product_batch_id
             JOIN stockroom.contacts c ON c.tenant_id=d.tenant_id AND c.id=d.contact_id JOIN stockroom.warehouses w ON w.tenant_id=d.tenant_id AND w.id=d.warehouse_id
             JOIN stockroom.branches b ON b.tenant_id=w.tenant_id AND b.id=w.branch_id
             LEFT JOIN stockroom.stock_movements sm ON sm.tenant_id=l.tenant_id AND sm.document_line_id=l.id AND sm.event_type IN ('issue','receipt')
             LEFT JOIN LATERAL (
               SELECT COALESCE(sum(rdl.quantity),0) AS returned_quantity
                 FROM stockroom.return_lines rl JOIN stockroom.stock_document_lines rdl ON rdl.tenant_id=rl.tenant_id AND rdl.id=rl.stock_document_line_id
                 JOIN stockroom.returns r ON r.tenant_id=rdl.tenant_id AND r.stock_document_id=rdl.document_id
                 JOIN stockroom.stock_documents rd ON rd.tenant_id=r.tenant_id AND rd.id=r.stock_document_id
                 LEFT JOIN stockroom.return_reversals rr ON rr.tenant_id=r.tenant_id AND rr.return_document_id=r.stock_document_id
                WHERE r.tenant_id=d.tenant_id AND r.original_document_id=d.id AND r.return_kind=$2
                  AND rl.original_document_line_id=l.id AND rd.status='posted' AND rr.return_document_id IS NULL
             ) ret ON true
            WHERE d.tenant_id=$1 AND d.document_type=$3 AND d.status='posted' AND w.status='active' AND b.status='active'
              AND ($4::boolean OR EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes bs WHERE bs.tenant_id=w.tenant_id AND bs.membership_id=$5 AND bs.branch_id=w.branch_id)
                OR EXISTS(SELECT 1 FROM stockroom.membership_warehouse_scopes ws WHERE ws.tenant_id=w.tenant_id AND ws.membership_id=$5 AND ws.warehouse_id=w.id))
            ORDER BY d.business_date DESC,d.id DESC,l.line_number`, [tenantId, kind, sourceType, ["tenant_owner", "administrator"].includes(actor.role), actor.membership_id]
        );
        const sourceMap = new Map();
        for (const row of rows) {
          const original = scaledDecimal(row.original_quantity, 3); const returned = scaledDecimal(row.returned_quantity, 3);
          if (returned >= original) continue;
          let source = sourceMap.get(row.source_document_id);
          if (!source) { source = { id: row.source_document_id, documentNumber: row.document_number, businessDate: row.business_date, contact: row.contact_name, warehouseId: row.warehouse_id, warehouse: row.warehouse_name, lines: [] }; sourceMap.set(row.source_document_id, source); }
          source.lines.push({ id: row.source_line_id, productId: row.product_id, product: row.product_name, sku: row.sku, unit: row.unit, allowsFraction: row.allows_fraction, batchId: row.product_batch_id, batch: row.batch_number, originalQuantity: row.original_quantity, returnedQuantity: row.returned_quantity, remainingQuantity: formatScaledDecimal(original - returned, 3), unitCost: actor.permissions.has("reports.cost.read") ? row.unit_cost : null });
        }
        return [...sourceMap.values()];
      });
      json(res, 200, { sources }); return true;
    }

    if (method === "POST" && returnsCollectionMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const input = stockReturnInput(await readJson(req, false, 256 * 1024));
      const tenantId = returnsCollectionMatch[1].toLowerCase(); const returnType = `${input.kind}_return`;
      let result;
      try {
        result = await transaction(async (client) => {
          const actor = await tenantAccess(client, session, tenantId, `${input.kind}_returns.post`);
          const { rows: [source] } = await client.query(
            `SELECT d.id,d.document_type,d.status,d.warehouse_id,d.contact_id,d.business_date::text
               FROM stockroom.stock_documents d
              WHERE d.tenant_id=$1 AND d.id=$2 FOR UPDATE`, [tenantId, input.sourceDocumentId]
          );
          if (!source || source.status !== "posted" || source.document_type !== (input.kind === "customer" ? "dispatch" : "purchase_receipt")) throw new HttpError(404, "not_found");
          await purchaseWarehouseAccess(client, tenantId, actor, source.warehouse_id, true, true);
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`stock-return:${tenantId}:${input.idempotencyKey}`]);
          const { rows: [prior] } = await client.query(
            `SELECT d.id,d.document_type,d.document_number,d.status,d.business_date::text,d.reason,r.return_kind,r.original_document_id
               FROM stockroom.stock_documents d JOIN stockroom.returns r ON r.tenant_id=d.tenant_id AND r.stock_document_id=d.id
              WHERE d.tenant_id=$1 AND d.idempotency_key=$2 FOR UPDATE OF d`, [tenantId, input.idempotencyKey]
          );
          if (prior) {
            const { rows: saved } = await client.query(
              `SELECT rl.original_document_line_id,l.quantity::text,rl.disposition
                 FROM stockroom.return_lines rl JOIN stockroom.stock_document_lines l ON l.tenant_id=rl.tenant_id AND l.id=rl.stock_document_line_id
                WHERE rl.tenant_id=$1 AND l.document_id=$2 ORDER BY rl.original_document_line_id`, [tenantId, prior.id]
            );
            const requested = [...input.lines].sort((a,b) => a.originalDocumentLineId.localeCompare(b.originalDocumentLineId));
            const sameLines = saved.length === requested.length && saved.every((line,index) => line.original_document_line_id === requested[index].originalDocumentLineId && decimalText(line.quantity,3,12) === requested[index].quantity && line.disposition === requested[index].disposition);
            if (prior.document_type !== returnType || prior.status !== "posted" || prior.return_kind !== input.kind || prior.original_document_id !== input.sourceDocumentId || prior.business_date !== input.businessDate || prior.reason !== input.reason || !sameLines) throw new HttpError(409,"idempotency_conflict");
            return { id: prior.id, documentNumber: prior.document_number, replay: true };
          }

          const lineTable = input.kind === "customer" ? "dispatch_lines" : "purchase_receipt_lines";
          const sourceEvent = input.kind === "customer" ? "issue" : "receipt";
          const { rows: sourceLines } = await client.query(
            `SELECT l.id,l.product_id,l.product_batch_id,l.quantity::text,p.track_batches,u.allows_fraction,p.name AS product_name,
                    sm.unit_cost::text AS unit_cost,
                    COALESCE((SELECT sum(rdl.quantity) FROM stockroom.returns r
                      JOIN stockroom.stock_documents rd ON rd.tenant_id=r.tenant_id AND rd.id=r.stock_document_id AND rd.status='posted'
                      JOIN stockroom.return_lines rl ON rl.tenant_id=r.tenant_id
                      JOIN stockroom.stock_document_lines rdl ON rdl.tenant_id=rl.tenant_id AND rdl.id=rl.stock_document_line_id
                      LEFT JOIN stockroom.return_reversals rr ON rr.tenant_id=r.tenant_id AND rr.return_document_id=r.stock_document_id
                     WHERE r.tenant_id=d.tenant_id AND r.original_document_id=d.id AND r.return_kind=$3
                       AND rl.original_document_line_id=l.id AND rr.return_document_id IS NULL),0)::text AS returned_quantity
               FROM stockroom.stock_documents d JOIN stockroom.stock_document_lines l ON l.tenant_id=d.tenant_id AND l.document_id=d.id
               JOIN stockroom.${lineTable} sl ON sl.tenant_id=l.tenant_id AND sl.stock_document_line_id=l.id
               JOIN stockroom.products p ON p.tenant_id=l.tenant_id AND p.id=l.product_id JOIN stockroom.units u ON u.id=p.unit_id
               LEFT JOIN stockroom.stock_movements sm ON sm.tenant_id=l.tenant_id AND sm.document_line_id=l.id AND sm.event_type=$4
              WHERE d.tenant_id=$1 AND d.id=$2 AND d.status='posted' ORDER BY l.id FOR UPDATE OF l`,
            [tenantId,input.sourceDocumentId,input.kind,sourceEvent]
          );
          const byId = new Map(sourceLines.map((line) => [line.id,line]));
          const normalized = [];
          for (const requested of input.lines) {
            const line = byId.get(requested.originalDocumentLineId);
            if (!line) throw new HttpError(404,"not_found");
            const quantity = scaledDecimal(requested.quantity,3); const original = scaledDecimal(line.quantity,3); const alreadyReturned = scaledDecimal(line.returned_quantity,3);
            if (!line.allows_fraction && quantity % 1000n !== 0n) throw new HttpError(400,"validation_failed",{lines:`${line.product_name} requires whole-unit quantities.`});
            if (alreadyReturned + quantity > original) throw new HttpError(409,"return_quantity_exceeded");
            normalized.push({ ...requested, line, quantity, unitCost: line.unit_cost == null ? null : decimalText(line.unit_cost,4,10) });
          }

          const stockTotals = new Map();
          for (const item of normalized) {
            const key = `${item.line.product_id}:${item.line.product_batch_id || ""}:${item.disposition}`;
            const total = stockTotals.get(key) || { productId:item.line.product_id,batchId:item.line.product_batch_id,disposition:item.disposition,quantity:0n };
            total.quantity += item.quantity; stockTotals.set(key,total);
          }
          if (input.kind === "supplier") {
            for (const item of [...stockTotals.values()].sort((a,b) => a.productId.localeCompare(b.productId) || (a.batchId || "").localeCompare(b.batchId || "") || a.disposition.localeCompare(b.disposition))) {
              if (item.disposition === "sellable") {
                const { rows: [balance] } = await client.query(
                  `SELECT quantity_on_hand::text FROM stockroom.stock_balances WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid FOR UPDATE`,
                  [tenantId,source.warehouse_id,item.productId,item.batchId]
                );
                const { rows: [reserved] } = await client.query(
                  `SELECT COALESCE(sum(quantity),0)::text AS quantity FROM stockroom.stock_reservations WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND status='active'`,
                  [tenantId,source.warehouse_id,item.productId,item.batchId]
                );
                if (!balance || scaledDecimal(balance.quantity_on_hand,3)-scaledDecimal(reserved.quantity,3) < item.quantity) throw new HttpError(409,"insufficient_stock");
              } else {
                const { rows: [balance] } = await client.query(
                  `SELECT quantity_on_hand::text FROM stockroom.stock_condition_balances WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND disposition=$5 FOR UPDATE`,
                  [tenantId,source.warehouse_id,item.productId,item.batchId,item.disposition]
                );
                if (!balance || scaledDecimal(balance.quantity_on_hand,3) < item.quantity) throw new HttpError(409,"insufficient_stock");
              }
            }
          } else {
            for (const item of normalized.slice().sort((a,b)=>a.line.product_id.localeCompare(b.line.product_id)||(a.line.product_batch_id||"").localeCompare(b.line.product_batch_id||"")||a.disposition.localeCompare(b.disposition))) {
              if (item.disposition === "sellable") await client.query(
                `SELECT quantity_on_hand FROM stockroom.stock_balances WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid FOR UPDATE`,[tenantId,source.warehouse_id,item.line.product_id,item.line.product_batch_id]
              );
              else await client.query(
                `SELECT quantity_on_hand FROM stockroom.stock_condition_balances WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND disposition=$5 FOR UPDATE`,[tenantId,source.warehouse_id,item.line.product_id,item.line.product_batch_id,item.disposition]
              );
            }
          }

          const productIds = [...new Set(normalized.map((item) => item.line.product_id))].sort();
          const { rows: valuations } = await client.query(
            `SELECT product_id,quantity_on_hand::text,inventory_value::text,average_unit_cost::text FROM stockroom.stock_valuations
              WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=ANY($3::uuid[]) ORDER BY product_id FOR UPDATE`, [tenantId,source.warehouse_id,productIds]
          );
          const valuationByProduct = new Map(valuations.map((row) => [row.product_id,row]));
          const valuationDraft = new Map(valuations.map((row) => [row.product_id,{ quantity:scaledDecimal(row.quantity_on_hand,3),value:scaledDecimal(row.inventory_value,4),cost:scaledDecimal(row.average_unit_cost,4) }]));
          const lineValues = normalized.map((item) => {
            const draft = valuationDraft.get(item.line.product_id);
            const cost = input.kind === "supplier" && draft ? draft.cost : item.unitCost === null ? null : scaledDecimal(item.unitCost,4);
            let value = cost === null ? 0n : (item.quantity*cost+500n)/1000n;
            if (input.kind === "supplier" && draft && item.quantity === draft.quantity) value = draft.value;
            if (value > 999999999999999999n) throw new HttpError(400,"validation_failed",{lines:"Return value exceeds the supported limit."});
            if (draft && cost !== null) {
              const sign=input.kind === "customer" ? 1n : -1n;
              draft.quantity += sign*item.quantity; draft.value += sign*value;
              if (draft.quantity<0n||draft.value<0n) throw new HttpError(409,"stock_valuation_conflict");
              draft.cost = draft.quantity === 0n ? 0n : (draft.value*10000n+draft.quantity/2n)/draft.quantity;
            }
            return { ...item,sourceCost:item.unitCost,cost,value };
          });
          for (const item of lineValues) {
            const valuation = valuationByProduct.get(item.line.product_id);
            if (!valuation || item.cost === null) continue;
            const sign = input.kind === "customer" ? 1n : -1n;
            const quantityDelta = sign*item.quantity; const valueDelta = sign*item.value;
            const quantity = scaledDecimal(valuation.quantity_on_hand,3)+quantityDelta; const value = scaledDecimal(valuation.inventory_value,4)+valueDelta;
            if (quantity < 0n || value < 0n) throw new HttpError(409,"stock_valuation_conflict");
            const qText = formatScaledDecimal(quantityDelta,3); const vText = formatScaledDecimal(valueDelta,4);
            await client.query(
              `UPDATE stockroom.stock_valuations SET quantity_on_hand=quantity_on_hand+$4::numeric,inventory_value=inventory_value+$5::numeric,
                 average_unit_cost=CASE WHEN quantity_on_hand+$4::numeric=0 THEN 0 ELSE round((inventory_value+$5::numeric)/(quantity_on_hand+$4::numeric),4) END,updated_at=now()
                WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3`, [tenantId,source.warehouse_id,item.line.product_id,qText,vText]
            );
            valuation.quantity_on_hand = formatScaledDecimal(quantity,3); valuation.inventory_value = formatScaledDecimal(value,4);
          }

          const prefix = input.kind === "customer" ? "CR-" : "SR-";
          const { rows: [sequence] } = await client.query(
            `INSERT INTO stockroom.document_number_sequences(tenant_id,document_type,series,next_value,prefix) VALUES ($1,$2,'default',2,$3)
             ON CONFLICT (tenant_id,document_type,series) DO UPDATE SET next_value=stockroom.document_number_sequences.next_value+1,updated_at=now()
             RETURNING prefix,next_value-1 AS allocated`, [tenantId,returnType,prefix]
          );
          const documentNumber = `${sequence.prefix}${String(sequence.allocated).padStart(6,"0")}`;
          const { rows: [document] } = await client.query(
            `INSERT INTO stockroom.stock_documents(tenant_id,document_type,document_number,status,business_date,warehouse_id,contact_id,idempotency_key,reason,created_by,posted_by,posted_at)
             VALUES ($1,$2,$3,'posted',$4,$5,$6,$7,$8,$9,$9,now()) RETURNING id`,
            [tenantId,returnType,documentNumber,input.businessDate,source.warehouse_id,source.contact_id,input.idempotencyKey,input.reason,session.user_id]
          );
          await client.query("INSERT INTO stockroom.returns(stock_document_id,tenant_id,original_document_id,return_kind) VALUES ($1,$2,$3,$4)",[document.id,tenantId,input.sourceDocumentId,input.kind]);
          for (const [index,item] of lineValues.entries()) {
            const { rows: [documentLine] } = await client.query(
              `INSERT INTO stockroom.stock_document_lines(tenant_id,document_id,line_number,product_id,product_batch_id,quantity,acquisition_unit_cost,source_document_line_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
              [tenantId,document.id,index+1,item.line.product_id,item.line.product_batch_id,formatScaledDecimal(item.quantity,3),item.sourceCost,item.line.id]
            );
            await client.query("INSERT INTO stockroom.return_lines(stock_document_line_id,tenant_id,original_document_line_id,disposition) VALUES ($1,$2,$3,$4)",[documentLine.id,tenantId,item.line.id,item.disposition]);
            const sign = input.kind === "customer" ? 1n : -1n;
            const quantityText = formatScaledDecimal(sign*item.quantity,3); const valueText = formatScaledDecimal(sign*item.value,4);
            await client.query(
              `INSERT INTO stockroom.stock_movements(tenant_id,document_line_id,warehouse_id,product_id,product_batch_id,event_type,quantity_delta,unit_cost,value_delta,business_date,actor_id,posting_key)
               VALUES ($1,$2,$3,$4,$5,'return',$6,$7,$8,$9,$10,($2::uuid)::text)`,
              [tenantId,documentLine.id,source.warehouse_id,item.line.product_id,item.line.product_batch_id,quantityText,item.cost === null ? null : formatScaledDecimal(item.cost,4),valueText,input.businessDate,session.user_id]
            );
            if (input.kind === "supplier" && item.disposition === "sellable") {
              const updated = await client.query(
                `UPDATE stockroom.stock_balances SET quantity_on_hand=quantity_on_hand-$5::numeric,updated_at=now()
                  WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND quantity_on_hand >= $5::numeric`,
                [tenantId,source.warehouse_id,item.line.product_id,item.line.product_batch_id,formatScaledDecimal(item.quantity,3)]
              );
              if (!updated.rowCount) throw new HttpError(409,"insufficient_stock");
            } else if (input.kind === "supplier") {
              const updated = await client.query(
                `UPDATE stockroom.stock_condition_balances SET quantity_on_hand=quantity_on_hand-$6::numeric,updated_at=now()
                  WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND disposition=$5 AND quantity_on_hand >= $6::numeric`,
                [tenantId,source.warehouse_id,item.line.product_id,item.line.product_batch_id,item.disposition,formatScaledDecimal(item.quantity,3)]
              );
              if (!updated.rowCount) throw new HttpError(409,"insufficient_stock");
            } else if (item.disposition === "sellable") {
              if (item.line.product_batch_id) await client.query(
                `INSERT INTO stockroom.stock_balances(tenant_id,warehouse_id,product_id,product_batch_id,quantity_on_hand) VALUES ($1,$2,$3,$4,$5)
                 ON CONFLICT (tenant_id,warehouse_id,product_id,product_batch_id) WHERE product_batch_id IS NOT NULL DO UPDATE SET quantity_on_hand=stockroom.stock_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`,
                [tenantId,source.warehouse_id,item.line.product_id,item.line.product_batch_id,formatScaledDecimal(item.quantity,3)]
              );
              else await client.query(
                `INSERT INTO stockroom.stock_balances(tenant_id,warehouse_id,product_id,quantity_on_hand) VALUES ($1,$2,$3,$4)
                 ON CONFLICT (tenant_id,warehouse_id,product_id) WHERE product_batch_id IS NULL DO UPDATE SET quantity_on_hand=stockroom.stock_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`,
                [tenantId,source.warehouse_id,item.line.product_id,formatScaledDecimal(item.quantity,3)]
              );
            } else {
              if (item.line.product_batch_id) await client.query(
                `INSERT INTO stockroom.stock_condition_balances(tenant_id,warehouse_id,product_id,product_batch_id,disposition,quantity_on_hand) VALUES ($1,$2,$3,$4,$5,$6)
                 ON CONFLICT (tenant_id,warehouse_id,product_id,product_batch_id,disposition) WHERE product_batch_id IS NOT NULL DO UPDATE SET quantity_on_hand=stockroom.stock_condition_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`,
                [tenantId,source.warehouse_id,item.line.product_id,item.line.product_batch_id,item.disposition,formatScaledDecimal(item.quantity,3)]
              );
              else await client.query(
                `INSERT INTO stockroom.stock_condition_balances(tenant_id,warehouse_id,product_id,disposition,quantity_on_hand) VALUES ($1,$2,$3,$4,$5)
                 ON CONFLICT (tenant_id,warehouse_id,product_id,disposition) WHERE product_batch_id IS NULL DO UPDATE SET quantity_on_hand=stockroom.stock_condition_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`,
                [tenantId,source.warehouse_id,item.line.product_id,item.disposition,formatScaledDecimal(item.quantity,3)]
              );
            }
          }
          await auditLocation(client,req,tenantId,session.user_id,`${input.kind}.return_posted`,"stock_document",document.id,{documentNumber,sourceDocumentId:input.sourceDocumentId,reason:input.reason,warehouseId:source.warehouse_id,lines:lineValues.map((item)=>({sourceLineId:item.line.id,quantity:formatScaledDecimal(item.quantity,3),disposition:item.disposition}))});
          return { id:document.id,documentNumber,replay:false };
        });
      } catch (error) {
        if (error.code === "23505" && error.constraint === "stock_documents_tenant_id_idempotency_key_key") throw new HttpError(409,"idempotency_conflict");
        if (error.code === "22003") throw new HttpError(400,"validation_failed",{lines:"Quantity or inventory value exceeds the supported limit."});
        throw error;
      }
      json(res,result.replay ? 200 : 201,result); return true;
    }

    const returnReversalMatch = new RegExp(`^${API}/tenants/(${UUID})/returns/(${UUID})/reversal$`, "i").exec(path);
    if (method === "POST" && returnReversalMatch) {
      const session = await currentSession(req,false);
      if (!session) throw new HttpError(401,"unauthenticated");
      await requireCsrf(req,session);
      const input = returnReversalInput(await readJson(req,false,64*1024));
      const tenantId = returnReversalMatch[1].toLowerCase(); const returnId = returnReversalMatch[2].toLowerCase();
      let result;
      try {
        result = await transaction(async (client) => {
          const { rows: [target] } = await client.query(
            `SELECT d.id,d.document_type,d.document_number,d.status,d.business_date::text,d.warehouse_id,d.contact_id,d.reason,
                    r.return_kind,r.original_document_id
               FROM stockroom.stock_documents d JOIN stockroom.returns r ON r.tenant_id=d.tenant_id AND r.stock_document_id=d.id
              WHERE d.tenant_id=$1 AND d.id=$2 FOR UPDATE OF d`,[tenantId,returnId]
          );
          if (!target || target.status !== "posted") throw new HttpError(404,"not_found");
          const kind = target.return_kind;
          const actor = await tenantAccess(client,session,tenantId,`${kind}_returns.reverse`);
          await purchaseWarehouseAccess(client,tenantId,actor,target.warehouse_id);
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`return-reversal:${tenantId}:${input.idempotencyKey}`]);
          const { rows: [prior] } = await client.query(
            `SELECT d.id,d.document_number,d.reason,rr.return_document_id
               FROM stockroom.stock_documents d JOIN stockroom.return_reversals rr ON rr.tenant_id=d.tenant_id AND rr.reversal_document_id=d.id
              WHERE d.tenant_id=$1 AND d.idempotency_key=$2 FOR UPDATE OF d`,[tenantId,input.idempotencyKey]
          );
          if (prior) {
            if (prior.return_document_id !== returnId || prior.reason !== input.reason) throw new HttpError(409,"idempotency_conflict");
            return { id:prior.id,documentNumber:prior.document_number,replay:true };
          }
          const { rows: [existingReversal] } = await client.query("SELECT reversal_document_id FROM stockroom.return_reversals WHERE tenant_id=$1 AND return_document_id=$2",[tenantId,returnId]);
          if (existingReversal) throw new HttpError(409,"return_already_reversed");
          const { rows: lines } = await client.query(
            `SELECT rl.stock_document_line_id AS return_line_id,rl.original_document_line_id,rl.disposition,
                    l.product_id,l.product_batch_id,l.quantity::text,l.acquisition_unit_cost::text AS unit_cost,
                    sm.id AS movement_id,sm.quantity_delta::text,sm.value_delta::text,sm.unit_cost::text AS movement_unit_cost
               FROM stockroom.return_lines rl JOIN stockroom.stock_document_lines l ON l.tenant_id=rl.tenant_id AND l.id=rl.stock_document_line_id
               JOIN stockroom.stock_movements sm ON sm.tenant_id=l.tenant_id AND sm.document_line_id=l.id AND sm.event_type='return'
              WHERE rl.tenant_id=$1 AND l.document_id=$2 ORDER BY l.product_id,l.product_batch_id NULLS FIRST,l.id FOR UPDATE OF l,sm`,[tenantId,returnId]
          );
          if (!lines.length) throw new HttpError(409,"return_not_reversible");
          const buckets = new Map();
          for (const line of lines) {
            const key = `${line.product_id}:${line.product_batch_id || ""}:${line.disposition}`;
            const bucket = buckets.get(key) || { productId:line.product_id,batchId:line.product_batch_id,disposition:line.disposition,quantity:0n };
            bucket.quantity += scaledDecimal(line.quantity,3); buckets.set(key,bucket);
          }
          for (const bucket of [...buckets.values()].sort((a,b)=>a.productId.localeCompare(b.productId)||(a.batchId||"").localeCompare(b.batchId||"")||a.disposition.localeCompare(b.disposition))) {
            if (bucket.disposition === "sellable") {
              const { rows: [balance] } = await client.query(
                `SELECT quantity_on_hand::text FROM stockroom.stock_balances WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid FOR UPDATE`,[tenantId,target.warehouse_id,bucket.productId,bucket.batchId]
              );
              if (kind === "customer") {
                const { rows: [reserved] } = await client.query(
                  `SELECT COALESCE(sum(quantity),0)::text AS quantity FROM stockroom.stock_reservations WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND status='active'`,[tenantId,target.warehouse_id,bucket.productId,bucket.batchId]
                );
                if (!balance || scaledDecimal(balance.quantity_on_hand,3)-scaledDecimal(reserved.quantity,3)<bucket.quantity) throw new HttpError(409,"return_reversal_stock_unavailable");
              }
            } else {
              const { rows: [balance] } = await client.query(
                `SELECT quantity_on_hand::text FROM stockroom.stock_condition_balances WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND disposition=$5 FOR UPDATE`,[tenantId,target.warehouse_id,bucket.productId,bucket.batchId,bucket.disposition]
              );
              if (!balance || scaledDecimal(balance.quantity_on_hand,3)<bucket.quantity) throw new HttpError(409,"return_reversal_stock_unavailable");
            }
          }
          const productIds = [...new Set(lines.map((line)=>line.product_id))].sort();
          const { rows: valuations } = await client.query(
            `SELECT product_id,quantity_on_hand::text,inventory_value::text FROM stockroom.stock_valuations WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=ANY($3::uuid[]) ORDER BY product_id FOR UPDATE`,[tenantId,target.warehouse_id,productIds]
          );
          const valuationByProduct = new Map(valuations.map((row)=>[row.product_id,row]));
          for (const line of lines) {
            const movementQty = scaledDecimal(line.quantity_delta,3); const movementValue = scaledDecimal(line.value_delta,4);
            const quantityDelta = -movementQty; const valueDelta = -movementValue; const valuation = valuationByProduct.get(line.product_id);
            if (valuation && line.movement_unit_cost !== null) {
              const quantity = scaledDecimal(valuation.quantity_on_hand,3)+quantityDelta; const value = scaledDecimal(valuation.inventory_value,4)+valueDelta;
              if (quantity<0n||value<0n) throw new HttpError(409,"stock_valuation_conflict");
              await client.query(
                `UPDATE stockroom.stock_valuations SET quantity_on_hand=quantity_on_hand+$4::numeric,inventory_value=inventory_value+$5::numeric,
                   average_unit_cost=CASE WHEN quantity_on_hand+$4::numeric=0 THEN 0 ELSE round((inventory_value+$5::numeric)/(quantity_on_hand+$4::numeric),4) END,updated_at=now()
                  WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3`,[tenantId,target.warehouse_id,line.product_id,formatScaledDecimal(quantityDelta,3),formatScaledDecimal(valueDelta,4)]
              );
              valuation.quantity_on_hand=formatScaledDecimal(quantity,3); valuation.inventory_value=formatScaledDecimal(value,4);
            }
          }
          const { rows: [sequence] } = await client.query(
            `INSERT INTO stockroom.document_number_sequences(tenant_id,document_type,series,next_value,prefix) VALUES ($1,'return_reversal','default',2,'RV-')
             ON CONFLICT (tenant_id,document_type,series) DO UPDATE SET next_value=stockroom.document_number_sequences.next_value+1,updated_at=now()
             RETURNING prefix,next_value-1 AS allocated`,[tenantId]
          );
          const documentNumber=`${sequence.prefix}${String(sequence.allocated).padStart(6,"0")}`;
          const { rows: [reversal] } = await client.query(
            `INSERT INTO stockroom.stock_documents(tenant_id,document_type,document_number,status,business_date,warehouse_id,contact_id,idempotency_key,reason,created_by,posted_by,posted_at)
             VALUES ($1,'return_reversal',$2,'posted',current_date,$3,$4,$5,$6,$7,$7,now()) RETURNING id`,
            [tenantId,documentNumber,target.warehouse_id,target.contact_id,input.idempotencyKey,input.reason,session.user_id]
          );
          await client.query("INSERT INTO stockroom.return_reversals(tenant_id,return_document_id,reversal_document_id,reason) VALUES ($1,$2,$3,$4)",[tenantId,returnId,reversal.id,input.reason]);
          for (const [index,line] of lines.entries()) {
            const quantity=scaledDecimal(line.quantity,3); const reversalQuantity=formatScaledDecimal(-scaledDecimal(line.quantity_delta,3),3); const reversalValue=formatScaledDecimal(-scaledDecimal(line.value_delta,4),4);
            const { rows: [reversalLine] } = await client.query(
              `INSERT INTO stockroom.stock_document_lines(tenant_id,document_id,line_number,product_id,product_batch_id,quantity,acquisition_unit_cost,source_document_line_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,[tenantId,reversal.id,index+1,line.product_id,line.product_batch_id,formatScaledDecimal(quantity,3),line.movement_unit_cost,line.return_line_id]
            );
            await client.query(
              `INSERT INTO stockroom.stock_movements(tenant_id,document_line_id,warehouse_id,product_id,product_batch_id,event_type,quantity_delta,unit_cost,value_delta,business_date,actor_id,posting_key,reverses_movement_id)
               VALUES ($1,$2,$3,$4,$5,'reversal',$6,$7,$8,current_date,$9,($2::uuid)::text,$10)`,
              [tenantId,reversalLine.id,target.warehouse_id,line.product_id,line.product_batch_id,reversalQuantity,line.movement_unit_cost,reversalValue,session.user_id,line.movement_id]
            );
            if (line.disposition === "sellable") {
              if (kind === "supplier") {
                if (line.product_batch_id) await client.query(
                  `INSERT INTO stockroom.stock_balances(tenant_id,warehouse_id,product_id,product_batch_id,quantity_on_hand) VALUES ($1,$2,$3,$4,$5)
                   ON CONFLICT (tenant_id,warehouse_id,product_id,product_batch_id) WHERE product_batch_id IS NOT NULL DO UPDATE SET quantity_on_hand=stockroom.stock_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`,[tenantId,target.warehouse_id,line.product_id,line.product_batch_id,formatScaledDecimal(quantity,3)]
                );
                else await client.query(
                  `INSERT INTO stockroom.stock_balances(tenant_id,warehouse_id,product_id,quantity_on_hand) VALUES ($1,$2,$3,$4)
                   ON CONFLICT (tenant_id,warehouse_id,product_id) WHERE product_batch_id IS NULL DO UPDATE SET quantity_on_hand=stockroom.stock_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`,[tenantId,target.warehouse_id,line.product_id,formatScaledDecimal(quantity,3)]
                );
              } else {
                const updated=await client.query(`UPDATE stockroom.stock_balances SET quantity_on_hand=quantity_on_hand-$5::numeric,updated_at=now() WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND quantity_on_hand >= $5::numeric`,[tenantId,target.warehouse_id,line.product_id,line.product_batch_id,formatScaledDecimal(quantity,3)]);
                if (!updated.rowCount) throw new HttpError(409,"return_reversal_stock_unavailable");
              }
            } else {
              if (kind === "supplier") {
                if (line.product_batch_id) await client.query(
                  `INSERT INTO stockroom.stock_condition_balances(tenant_id,warehouse_id,product_id,product_batch_id,disposition,quantity_on_hand) VALUES ($1,$2,$3,$4,$5,$6)
                   ON CONFLICT (tenant_id,warehouse_id,product_id,product_batch_id,disposition) WHERE product_batch_id IS NOT NULL DO UPDATE SET quantity_on_hand=stockroom.stock_condition_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`,[tenantId,target.warehouse_id,line.product_id,line.product_batch_id,line.disposition,formatScaledDecimal(quantity,3)]
                );
                else await client.query(
                  `INSERT INTO stockroom.stock_condition_balances(tenant_id,warehouse_id,product_id,disposition,quantity_on_hand) VALUES ($1,$2,$3,$4,$5)
                   ON CONFLICT (tenant_id,warehouse_id,product_id,disposition) WHERE product_batch_id IS NULL DO UPDATE SET quantity_on_hand=stockroom.stock_condition_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`,[tenantId,target.warehouse_id,line.product_id,line.disposition,formatScaledDecimal(quantity,3)]
                );
              } else {
                const updated=await client.query(`UPDATE stockroom.stock_condition_balances SET quantity_on_hand=quantity_on_hand-$6::numeric,updated_at=now() WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND disposition=$5 AND quantity_on_hand >= $6::numeric`,[tenantId,target.warehouse_id,line.product_id,line.product_batch_id,line.disposition,formatScaledDecimal(quantity,3)]);
                if (!updated.rowCount) throw new HttpError(409,"return_reversal_stock_unavailable");
              }
            }
          }
          await auditLocation(client,req,tenantId,session.user_id,`${kind}.return_reversed`,"stock_document",reversal.id,{documentNumber,returnId,reason:input.reason,lines:lines.length,warehouseId:target.warehouse_id});
          return { id:reversal.id,documentNumber,replay:false };
        });
      } catch (error) {
        if (error.code === "23505" && error.constraint === "stock_documents_tenant_id_idempotency_key_key") throw new HttpError(409,"idempotency_conflict");
        if (error.code === "23505" && error.constraint === "return_reversals_pkey") throw new HttpError(409,"return_already_reversed");
        if (error.code === "22003") throw new HttpError(400,"validation_failed",{lines:"Quantity or inventory value exceeds the supported limit."});
        throw error;
      }
      json(res,result.replay ? 200 : 201,result); return true;
    }

    const salesCollectionMatch = new RegExp(`^${API}/tenants/(${UUID})/sales$`, "i").exec(path);
    if (method === "GET" && salesCollectionMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const allowed = new Set(["status", "limit", "offset", "q", "format"]);
      const exporting = csvRequested(url);
      for (const key of url.searchParams.keys()) if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) throw new HttpError(400, "validation_failed");
      const status = url.searchParams.get("status") || "all"; const limitText = url.searchParams.get("limit") || "50"; const offsetText = url.searchParams.get("offset") || "0";
      if (!["all", "open", "draft", "confirmed", "partially_dispatched", "closed", "cancelled"].includes(status) || !/^\d{1,3}$/.test(limitText) || !/^\d{1,7}$/.test(offsetText)) throw new HttpError(400, "validation_failed");
      const searchText = (url.searchParams.get("q") || "").trim();
      if ([...searchText].length > 100 || /[\u0000-\u001f\u007f]/u.test(searchText)) throw new HttpError(400, "validation_failed");
      const searchPattern = searchText ? `%${searchText.replace(/[\\%_]/g, "\\$&")}%` : null;
      const limit = Number(limitText); const offset = Number(offsetText);
      if (limit < 1 || limit > 100 || offset > 1000000) throw new HttpError(400, "validation_failed");
      const result = await transaction(async (client) => {
        const tenantId = salesCollectionMatch[1].toLowerCase(); const actor = await tenantAccess(client, session, tenantId, "sales.read");
        if (exporting && !actor.permissions.has("exports.create")) throw new HttpError(404, "not_found");
        const canReadPrices = actor.permissions.has("sales.create") || actor.permissions.has("sales.confirm");
        const priceColumn = exporting && canReadPrices
          ? ", CASE WHEN count(sol.id)>0 AND count(sol.unit_price)=count(sol.id) THEN sum(round(sol.ordered_quantity*sol.unit_price,4)-COALESCE(sol.discount_amount,0))::text END AS csv_amount"
          : "";
        const all = ["tenant_owner", "administrator"].includes(actor.role); const canSearchInvoices = actor.permissions.has("invoices.read"); const params = [tenantId, status, all, actor.membership_id, searchPattern, canSearchInvoices];
        const [{ rows: [count] }, { rows }] = await Promise.all([
          client.query(`SELECT count(*)::int AS total FROM stockroom.sales_orders so JOIN stockroom.warehouses w ON w.tenant_id=so.tenant_id AND w.id=so.warehouse_id
            JOIN stockroom.contacts c ON c.tenant_id=so.tenant_id AND c.id=so.customer_id
            WHERE so.tenant_id=$1 AND ($2='all' OR ($2='open' AND so.status IN ('confirmed','partially_dispatched')) OR so.status=$2) AND ($3::boolean OR
              EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes bs WHERE bs.tenant_id=w.tenant_id AND bs.membership_id=$4 AND bs.branch_id=w.branch_id) OR
              EXISTS(SELECT 1 FROM stockroom.membership_warehouse_scopes ws WHERE ws.tenant_id=w.tenant_id AND ws.membership_id=$4 AND ws.warehouse_id=w.id))
              AND ($5::text IS NULL OR so.order_number ILIKE $5 ESCAPE chr(92) OR c.name ILIKE $5 ESCAPE chr(92) OR ($6::boolean AND EXISTS(SELECT 1 FROM stockroom.sales_invoices i WHERE i.tenant_id=so.tenant_id AND i.sales_order_id=so.id AND i.invoice_number ILIKE $5 ESCAPE chr(92))))`, params),
          client.query(`SELECT so.id,so.order_number,so.status,so.ordered_on::text,c.id AS customer_id,c.name AS customer_name,w.id AS warehouse_id,w.name AS warehouse_name,count(sol.id)::int AS line_count${priceColumn}
            FROM stockroom.sales_orders so JOIN stockroom.contacts c ON c.tenant_id=so.tenant_id AND c.id=so.customer_id
            JOIN stockroom.warehouses w ON w.tenant_id=so.tenant_id AND w.id=so.warehouse_id
            LEFT JOIN stockroom.sales_order_lines sol ON sol.tenant_id=so.tenant_id AND sol.sales_order_id=so.id
            WHERE so.tenant_id=$1 AND ($2='all' OR ($2='open' AND so.status IN ('confirmed','partially_dispatched')) OR so.status=$2) AND ($3::boolean OR
              EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes bs WHERE bs.tenant_id=so.tenant_id AND bs.membership_id=$4 AND bs.branch_id=w.branch_id) OR
              EXISTS(SELECT 1 FROM stockroom.membership_warehouse_scopes ws WHERE ws.tenant_id=so.tenant_id AND ws.membership_id=$4 AND ws.warehouse_id=w.id))
              AND ($5::text IS NULL OR so.order_number ILIKE $5 ESCAPE chr(92) OR c.name ILIKE $5 ESCAPE chr(92) OR ($6::boolean AND EXISTS(SELECT 1 FROM stockroom.sales_invoices i WHERE i.tenant_id=so.tenant_id AND i.sales_order_id=so.id AND i.invoice_number ILIKE $5 ESCAPE chr(92))))
            GROUP BY so.id,c.id,w.id ORDER BY so.created_at DESC,so.id DESC LIMIT $7 OFFSET $8`, [...params, exporting ? EXPORT_LIMIT + 1 : limit, offset]),
        ]);
        const orders = rows.map((row) => ({
          id: row.id, orderNumber: row.order_number, status: row.status, orderedOn: row.ordered_on, lineCount: row.line_count,
          customer: { id: row.customer_id, name: row.customer_name }, warehouse: { id: row.warehouse_id, name: row.warehouse_name },
          ...(priceColumn ? { csvAmount: row.csv_amount } : {}),
        }));
        return { orders, total: count.total, limit, offset, canReadPrices, canCreate: actor.permissions.has("sales.create"), canConfirm: actor.permissions.has("sales.confirm"), canDispatch: actor.permissions.has("dispatches.post") };
      });
      if (exporting) {
        exportRows(res, "sales", ["Order number", "Customer", "Warehouse", "Status", "Ordered on", "Line count", ...(result.canReadPrices ? ["Order net total before tax"] : [])],
          result.orders, (row) => [row.orderNumber, row.customer.name, row.warehouse.name, row.status, row.orderedOn, row.lineCount, ...(result.canReadPrices ? [row.csvAmount] : [])]);
        return true;
      }
      json(res, 200, result); return true;
    }

    const salesOrderMatch = new RegExp(`^${API}/tenants/(${UUID})/sales/(${UUID})$`, "i").exec(path);
    if (method === "GET" && salesOrderMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const order = await transaction(async (client) => {
        const tenantId = salesOrderMatch[1].toLowerCase(); const actor = await tenantAccess(client, session, tenantId, "sales.read");
        const { rows: [found] } = await client.query("SELECT warehouse_id FROM stockroom.sales_orders WHERE tenant_id=$1 AND id=$2", [tenantId, salesOrderMatch[2].toLowerCase()]);
        if (!found) throw new HttpError(404, "not_found");
        await purchaseWarehouseAccess(client, tenantId, actor, found.warehouse_id);
        return salesOrderPayload(client, tenantId, salesOrderMatch[2].toLowerCase(), actor.permissions.has("sales.create") || actor.permissions.has("sales.confirm"));
      });
      json(res, 200, { order }); return true;
    }

    if (method === "POST" && salesCollectionMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const input = salesOrderInput(await readJson(req, false, 128 * 1024), true);
      let result;
      try {
        result = await transaction(async (client) => {
          const tenantId = salesCollectionMatch[1].toLowerCase(); const actor = await tenantAccess(client, session, tenantId, "sales.create");
          await purchaseWarehouseAccess(client, tenantId, actor, input.warehouseId, true, true);
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`sales-order:${tenantId}:${input.idempotencyKey}`]);
          const { rows: [prior] } = await client.query("SELECT id,customer_id,warehouse_id,ordered_on::text FROM stockroom.sales_orders WHERE tenant_id=$1 AND idempotency_key=$2 FOR UPDATE", [tenantId, input.idempotencyKey]);
          if (prior) {
            const { rows: saved } = await client.query("SELECT product_id,ordered_quantity::text,unit_price::text,selected_batch_id FROM stockroom.sales_order_lines WHERE tenant_id=$1 AND sales_order_id=$2 ORDER BY line_number", [tenantId, prior.id]);
            const matches = prior.customer_id === input.customerId && prior.warehouse_id === input.warehouseId && prior.ordered_on === input.orderedOn && saved.length === input.lines.length && saved.every((line, index) => line.product_id === input.lines[index].productId && decimalText(line.ordered_quantity, 3, 12) === input.lines[index].quantity && (line.unit_price == null ? null : decimalText(line.unit_price, 4, 10)) === input.lines[index].unitPrice && (line.selected_batch_id || null) === input.lines[index].batchId);
            if (!matches) throw new HttpError(409, "idempotency_conflict");
            await purchaseWarehouseAccess(client, tenantId, actor, prior.warehouse_id);
            return { order: await salesOrderPayload(client, tenantId, prior.id, true), replay: true };
          }
          const { rows: [customer] } = await client.query(`SELECT c.id,c.customer_discount_percent::text,
              COALESCE(s.default_discount_percent,0)::text AS default_discount_percent
             FROM stockroom.contacts c JOIN stockroom.contact_roles cr ON cr.tenant_id=c.tenant_id AND cr.contact_id=c.id
             LEFT JOIN stockroom.sales_discount_settings s ON s.tenant_id=c.tenant_id
            WHERE c.tenant_id=$1 AND c.id=$2 AND c.status='active' AND cr.role='customer' FOR UPDATE OF c`, [tenantId, input.customerId]);
          if (!customer) throw new HttpError(404, "not_found");
          const discountPercent = customer.customer_discount_percent ?? customer.default_discount_percent ?? "0";
          const discountSource = customer.customer_discount_percent !== null && customer.customer_discount_percent !== undefined
            ? "customer" : scaledDecimal(discountPercent, 2) > 0n ? "workspace" : "none";
          const { rows: products } = await client.query(`SELECT p.id,u.allows_fraction FROM stockroom.products p JOIN stockroom.units u ON u.id=p.unit_id
            WHERE p.tenant_id=$1 AND p.status='active' AND p.id=ANY($2::uuid[]) ORDER BY p.id FOR UPDATE OF p`, [tenantId, input.lines.map((line) => line.productId)]);
          if (products.length !== input.lines.length) throw new HttpError(404, "not_found");
          await validateSalesLineBatches(client, tenantId, input.lines);
          const productMap = new Map(products.map((row) => [row.id, row]));
          for (const line of input.lines) if (!productMap.get(line.productId).allows_fraction && scaledDecimal(line.quantity, 3) % 1000n !== 0n) throw new HttpError(400, "validation_failed", { lines: "Whole-unit products require whole quantities." });
          const { rows: [sequence] } = await client.query(`INSERT INTO stockroom.document_number_sequences(tenant_id,document_type,series,next_value,prefix)
            VALUES ($1,'sales_order','default',2,'SO-') ON CONFLICT (tenant_id,document_type,series)
            DO UPDATE SET next_value=stockroom.document_number_sequences.next_value+1,updated_at=now() RETURNING prefix,next_value-1 AS allocated`, [tenantId]);
          const orderNumber = `${sequence.prefix}${String(sequence.allocated).padStart(6, "0")}`;
          const { rows: [order] } = await client.query(`INSERT INTO stockroom.sales_orders(tenant_id,order_number,customer_id,warehouse_id,status,ordered_on,created_by,idempotency_key,discount_percent,discount_source)
            VALUES ($1,$2,$3,$4,'draft',$5,$6,$7,$8,$9) RETURNING id`, [tenantId, orderNumber, input.customerId, input.warehouseId, input.orderedOn, session.user_id, input.idempotencyKey, discountPercent, discountSource]);
          for (const [index, line] of input.lines.entries()) await client.query(`INSERT INTO stockroom.sales_order_lines(tenant_id,sales_order_id,line_number,product_id,ordered_quantity,unit_price,discount_amount,selected_batch_id)
            VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $6::numeric IS NULL THEN NULL ELSE round(round($5::numeric*$6::numeric,4)*$7::numeric/100,4) END,$8)`, [tenantId, order.id, index + 1, line.productId, line.quantity, line.unitPrice, discountPercent, line.batchId]);
          await auditLocation(client, req, tenantId, session.user_id, "sales.created", "sales_order", order.id, { orderNumber, customerId: input.customerId, lines: input.lines.length, discountPercent, discountSource });
          return { order: await salesOrderPayload(client, tenantId, order.id, true), replay: false };
        });
      } catch (error) {
        if (error.code === "23505" && error.constraint === "sales_orders_tenant_idempotency_uq") throw new HttpError(409, "idempotency_conflict");
        if (error.code === "22003") throw new HttpError(400, "validation_failed", { lines: "Quantity or price exceeds the supported limit." });
        throw error;
      }
      json(res, result.replay ? 200 : 201, result); return true;
    }

    if (method === "PATCH" && salesOrderMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const input = salesOrderInput(await readJson(req, false, 128 * 1024));
      let order;
      try { order = await transaction(async (client) => {
        const tenantId = salesOrderMatch[1].toLowerCase(); const orderId = salesOrderMatch[2].toLowerCase(); const actor = await tenantAccess(client, session, tenantId, "sales.create");
        const { rows: [current] } = await client.query("SELECT id,status,warehouse_id,customer_id,discount_percent::text,discount_source FROM stockroom.sales_orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, orderId]);
        if (!current) throw new HttpError(404, "not_found");
        await purchaseWarehouseAccess(client, tenantId, actor, current.warehouse_id);
        if (current.status !== "draft") throw new HttpError(409, "sales_order_not_editable");
        await purchaseWarehouseAccess(client, tenantId, actor, input.warehouseId, true, true);
        const { rows: [customer] } = await client.query(`SELECT c.id,c.customer_discount_percent::text,
            COALESCE(s.default_discount_percent,0)::text AS default_discount_percent
           FROM stockroom.contacts c JOIN stockroom.contact_roles cr ON cr.tenant_id=c.tenant_id AND cr.contact_id=c.id
           LEFT JOIN stockroom.sales_discount_settings s ON s.tenant_id=c.tenant_id
          WHERE c.tenant_id=$1 AND c.id=$2 AND c.status='active' AND cr.role='customer' FOR UPDATE OF c`, [tenantId, input.customerId]);
        if (!customer) throw new HttpError(404, "not_found");
        const discountPercent = current.customer_id === input.customerId
          ? current.discount_percent
          : customer.customer_discount_percent ?? customer.default_discount_percent ?? "0";
        const discountSource = current.customer_id === input.customerId
          ? current.discount_source
          : customer.customer_discount_percent !== null && customer.customer_discount_percent !== undefined
            ? "customer" : scaledDecimal(discountPercent, 2) > 0n ? "workspace" : "none";
        const { rows: products } = await client.query(`SELECT p.id,u.allows_fraction FROM stockroom.products p JOIN stockroom.units u ON u.id=p.unit_id
          WHERE p.tenant_id=$1 AND p.status='active' AND p.id=ANY($2::uuid[]) ORDER BY p.id FOR UPDATE OF p`, [tenantId, input.lines.map((line) => line.productId)]);
        if (products.length !== input.lines.length) throw new HttpError(404, "not_found");
        await validateSalesLineBatches(client, tenantId, input.lines);
        const productMap = new Map(products.map((row) => [row.id, row]));
        for (const line of input.lines) if (!productMap.get(line.productId).allows_fraction && scaledDecimal(line.quantity, 3) % 1000n !== 0n) throw new HttpError(400, "validation_failed", { lines: "Whole-unit products require whole quantities." });
        await client.query("UPDATE stockroom.sales_orders SET customer_id=$3,warehouse_id=$4,ordered_on=$5,discount_percent=$6,discount_source=$7,updated_at=now() WHERE tenant_id=$1 AND id=$2", [tenantId, orderId, input.customerId, input.warehouseId, input.orderedOn, discountPercent, discountSource]);
        await client.query("DELETE FROM stockroom.sales_order_lines WHERE tenant_id=$1 AND sales_order_id=$2", [tenantId, orderId]);
        for (const [index, line] of input.lines.entries()) await client.query(`INSERT INTO stockroom.sales_order_lines(tenant_id,sales_order_id,line_number,product_id,ordered_quantity,unit_price,discount_amount,selected_batch_id)
          VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $6::numeric IS NULL THEN NULL ELSE round(round($5::numeric*$6::numeric,4)*$7::numeric/100,4) END,$8)`, [tenantId, orderId, index + 1, line.productId, line.quantity, line.unitPrice, discountPercent, line.batchId]);
        await auditLocation(client, req, tenantId, session.user_id, "sales.updated", "sales_order", orderId, { lines: input.lines.length, discountPercent, discountSource });
        return salesOrderPayload(client, tenantId, orderId, true);
      }); } catch (error) {
        if (error.code === "22003") throw new HttpError(400, "validation_failed", { lines: "Quantity or price exceeds the supported limit." });
        throw error;
      }
      json(res, 200, { order }); return true;
    }

    const salesStatusMatch = new RegExp(`^${API}/tenants/(${UUID})/sales/(${UUID})/status$`, "i").exec(path);
    if (method === "PATCH" && salesStatusMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req); requireKeys(body, ["status"]);
      if (!["confirmed", "cancelled", "closed"].includes(body.status)) throw new HttpError(400, "validation_failed");
      const order = await transaction(async (client) => {
        const tenantId = salesStatusMatch[1].toLowerCase(); const orderId = salesStatusMatch[2].toLowerCase(); const actor = await tenantAccess(client, session, tenantId, "sales.confirm");
        const { rows: [current] } = await client.query("SELECT id,status,customer_id,warehouse_id FROM stockroom.sales_orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, orderId]);
        if (!current) throw new HttpError(404, "not_found");
        await purchaseWarehouseAccess(client, tenantId, actor, current.warehouse_id);
        if (current.status === body.status) return salesOrderPayload(client, tenantId, orderId, true);
        if (body.status === "confirmed") {
          if (current.status !== "draft") throw new HttpError(409, "sales_order_transition_invalid");
          await purchaseWarehouseAccess(client, tenantId, actor, current.warehouse_id, true, true);
          const { rows: [customer] } = await client.query(`SELECT c.id FROM stockroom.contacts c JOIN stockroom.contact_roles cr ON cr.tenant_id=c.tenant_id AND cr.contact_id=c.id
            WHERE c.tenant_id=$1 AND c.id=$2 AND c.status='active' AND cr.role='customer' FOR UPDATE OF c`, [tenantId, current.customer_id]);
          if (!customer) throw new HttpError(409, "sales_customer_inactive");
          const { rows: lines } = await client.query(`SELECT sol.id,sol.product_id,sol.ordered_quantity::text,p.track_batches,u.allows_fraction,p.status,sol.selected_batch_id
            FROM stockroom.sales_order_lines sol JOIN stockroom.products p ON p.tenant_id=sol.tenant_id AND p.id=sol.product_id
            JOIN stockroom.units u ON u.id=p.unit_id WHERE sol.tenant_id=$1 AND sol.sales_order_id=$2 ORDER BY p.id FOR UPDATE OF p`, [tenantId, orderId]);
          if (!lines.length || lines.some((line) => line.status !== "active" || !line.allows_fraction && scaledDecimal(line.ordered_quantity, 3) % 1000n !== 0n)) throw new HttpError(409, "sales_products_unavailable");
          for (const line of lines) {
            let buckets;
            if (line.track_batches) {
              const { rows } = await client.query(`SELECT b.product_batch_id,pb.batch_number,pb.expires_on::text,b.quantity_on_hand::text,
                  COALESCE((SELECT sum(sr.quantity) FROM stockroom.stock_reservations sr WHERE sr.tenant_id=b.tenant_id AND sr.warehouse_id=b.warehouse_id AND sr.product_id=b.product_id AND sr.product_batch_id=b.product_batch_id AND sr.status='active'),0)::text AS reserved_quantity
                FROM stockroom.stock_balances b JOIN stockroom.product_batches pb ON pb.tenant_id=b.tenant_id AND pb.id=b.product_batch_id
                WHERE b.tenant_id=$1 AND b.warehouse_id=$2 AND b.product_id=$3 AND pb.status='active' AND (pb.expires_on IS NULL OR pb.expires_on>=current_date)
                  AND ($4::uuid IS NULL OR pb.id=$4)
                ORDER BY pb.expires_on ASC NULLS LAST,pb.batch_number,pb.id FOR UPDATE OF b,pb`, [tenantId, current.warehouse_id, line.product_id, line.selected_batch_id]);
              buckets = rows;
            } else {
              const { rows } = await client.query(`SELECT b.product_batch_id,b.quantity_on_hand::text,
                  COALESCE((SELECT sum(sr.quantity) FROM stockroom.stock_reservations sr WHERE sr.tenant_id=b.tenant_id AND sr.warehouse_id=b.warehouse_id AND sr.product_id=b.product_id AND sr.product_batch_id IS NULL AND sr.status='active'),0)::text AS reserved_quantity
                FROM stockroom.stock_balances b WHERE b.tenant_id=$1 AND b.warehouse_id=$2 AND b.product_id=$3 AND b.product_batch_id IS NULL FOR UPDATE OF b`, [tenantId, current.warehouse_id, line.product_id]);
              buckets = rows;
            }
            let remaining = scaledDecimal(line.ordered_quantity, 3);
            for (const bucket of buckets) {
              const available = scaledDecimal(bucket.quantity_on_hand, 3) - scaledDecimal(bucket.reserved_quantity, 3);
              if (available <= 0n) continue;
              const reserve = available < remaining ? available : remaining;
              await client.query(`INSERT INTO stockroom.stock_reservations(tenant_id,sales_order_line_id,warehouse_id,product_id,product_batch_id,quantity,status)
                VALUES ($1,$2,$3,$4,$5,$6,'active')`, [tenantId, line.id, current.warehouse_id, line.product_id, bucket.product_batch_id, formatScaledDecimal(reserve, 3)]);
              remaining -= reserve;
              if (remaining === 0n) break;
            }
            if (remaining > 0n) throw new HttpError(409, "insufficient_stock");
          }
        } else if (body.status === "cancelled") {
          if (!["draft", "confirmed"].includes(current.status)) throw new HttpError(409, "sales_order_transition_invalid");
          await client.query(`UPDATE stockroom.stock_reservations SET status='cancelled' WHERE tenant_id=$1 AND status='active' AND sales_order_line_id IN
            (SELECT id FROM stockroom.sales_order_lines WHERE tenant_id=$1 AND sales_order_id=$2)`, [tenantId, orderId]);
        } else {
          if (current.status !== "partially_dispatched") throw new HttpError(409, "sales_order_transition_invalid");
          await client.query(`UPDATE stockroom.stock_reservations SET status='cancelled' WHERE tenant_id=$1 AND status='active' AND sales_order_line_id IN
            (SELECT id FROM stockroom.sales_order_lines WHERE tenant_id=$1 AND sales_order_id=$2)`, [tenantId, orderId]);
        }
        await client.query("UPDATE stockroom.sales_orders SET status=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2", [tenantId, orderId, body.status]);
        await auditLocation(client, req, tenantId, session.user_id, `sales.${body.status}`, "sales_order", orderId, { previousStatus: current.status, status: body.status });
        return salesOrderPayload(client, tenantId, orderId, true);
      });
      json(res, 200, { order }); return true;
    }

    const salesDispatchMatch = new RegExp(`^${API}/tenants/(${UUID})/sales/(${UUID})/dispatches$`, "i").exec(path);
    if (method === "POST" && salesDispatchMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const input = salesDispatchInput(await readJson(req, false, 128 * 1024)); const tenantId = salesDispatchMatch[1].toLowerCase(); const orderId = salesDispatchMatch[2].toLowerCase();
      let result;
      try {
        result = await transaction(async (client) => {
          const actor = await tenantAccess(client, session, tenantId, "dispatches.post");
          const { rows: [order] } = await client.query("SELECT id,status,customer_id,warehouse_id FROM stockroom.sales_orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, orderId]);
          if (!order) throw new HttpError(404, "not_found");
          await purchaseWarehouseAccess(client, tenantId, actor, order.warehouse_id, true, true);
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`sales-dispatch:${tenantId}:${input.idempotencyKey}`]);
          const { rows: [prior] } = await client.query(`SELECT d.id,d.document_number,d.document_type,d.status,d.warehouse_id,d.contact_id,d.business_date::text,x.sales_order_id
            FROM stockroom.stock_documents d LEFT JOIN stockroom.dispatches x ON x.tenant_id=d.tenant_id AND x.stock_document_id=d.id
            WHERE d.tenant_id=$1 AND d.idempotency_key=$2 FOR UPDATE OF d`, [tenantId, input.idempotencyKey]);
          if (prior) {
            const { rows: saved } = await client.query(`SELECT dl.sales_order_line_id,sum(l.quantity)::text AS quantity FROM stockroom.dispatch_lines dl
              JOIN stockroom.stock_document_lines l ON l.tenant_id=dl.tenant_id AND l.id=dl.stock_document_line_id
              WHERE dl.tenant_id=$1 AND l.document_id=$2 GROUP BY dl.sales_order_line_id ORDER BY dl.sales_order_line_id`, [tenantId, prior.id]);
            const requested = [...input.lines].sort((a,b) => a.salesOrderLineId.localeCompare(b.salesOrderLineId));
            const matches = prior.document_type === "dispatch" && prior.status === "posted" && prior.sales_order_id === orderId && prior.warehouse_id === order.warehouse_id && prior.contact_id === order.customer_id && prior.business_date === input.businessDate && saved.length === requested.length && saved.every((line,index) => line.sales_order_line_id === requested[index].salesOrderLineId && decimalText(line.quantity,3,12) === requested[index].quantity);
            if (!matches) throw new HttpError(409, "idempotency_conflict");
            return { dispatch: { id: prior.id, documentNumber: prior.document_number, replay: true }, replay: true };
          }
          const { rows: [dateCheck] } = await client.query("SELECT $1::date<=current_date AS valid", [input.businessDate]);
          if (!dateCheck.valid) throw new HttpError(400, "validation_failed", { businessDate: "Dispatch date cannot be in the future." });
          if (!["confirmed", "partially_dispatched"].includes(order.status)) throw new HttpError(409, "sales_order_not_dispatchable");
          const { rows: lines } = await client.query(`SELECT sol.id,sol.product_id,sol.ordered_quantity::text,p.track_batches,u.allows_fraction,
              COALESCE((SELECT sum(l.quantity) FROM stockroom.dispatch_lines dl JOIN stockroom.stock_document_lines l ON l.tenant_id=dl.tenant_id AND l.id=dl.stock_document_line_id
                JOIN stockroom.stock_documents d ON d.tenant_id=l.tenant_id AND d.id=l.document_id WHERE dl.tenant_id=sol.tenant_id AND dl.sales_order_line_id=sol.id AND d.document_type='dispatch' AND d.status='posted'),0)::text AS dispatched_quantity
            FROM stockroom.sales_order_lines sol JOIN stockroom.products p ON p.tenant_id=sol.tenant_id AND p.id=sol.product_id
            JOIN stockroom.units u ON u.id=p.unit_id WHERE sol.tenant_id=$1 AND sol.sales_order_id=$2 ORDER BY p.id FOR UPDATE OF p`, [tenantId, orderId]);
          const byId = new Map(lines.map((line) => [line.id, line]));
          const normalized = input.lines.map((line) => {
            const saved = byId.get(line.salesOrderLineId); if (!saved) throw new HttpError(404, "not_found");
            if (!saved.allows_fraction && scaledDecimal(line.quantity, 3) % 1000n !== 0n) throw new HttpError(400, "validation_failed", { lines: "Whole-unit products require whole dispatch quantities." });
            const remaining = scaledDecimal(saved.ordered_quantity, 3) - scaledDecimal(saved.dispatched_quantity, 3);
            if (remaining <= 0n || scaledDecimal(line.quantity, 3) > remaining) throw new HttpError(409, "sales_quantity_exceeded");
            return { ...line, productId: saved.product_id, trackBatches: saved.track_batches, remaining };
          });
          const allocations = [];
          for (const line of normalized) {
            let reservations;
            if (line.trackBatches) {
              const { rows } = await client.query(`SELECT sr.id,sr.quantity::text,sr.product_batch_id,b.quantity_on_hand::text,pb.batch_number,pb.expires_on::text
                FROM stockroom.stock_reservations sr JOIN stockroom.stock_balances b ON b.tenant_id=sr.tenant_id AND b.warehouse_id=sr.warehouse_id AND b.product_id=sr.product_id AND b.product_batch_id=sr.product_batch_id
                JOIN stockroom.product_batches pb ON pb.tenant_id=sr.tenant_id AND pb.id=sr.product_batch_id
                WHERE sr.tenant_id=$1 AND sr.sales_order_line_id=$2 AND sr.status='active' AND pb.status='active' AND (pb.expires_on IS NULL OR pb.expires_on >= $3::date)
                ORDER BY pb.expires_on ASC NULLS LAST,pb.batch_number,sr.id FOR UPDATE OF sr,b,pb`, [tenantId, line.salesOrderLineId, input.businessDate]);
              reservations = rows;
            } else {
              const { rows } = await client.query(`SELECT sr.id,sr.quantity::text,sr.product_batch_id,b.quantity_on_hand::text,NULL::text AS batch_number,NULL::text AS expires_on
                FROM stockroom.stock_reservations sr JOIN stockroom.stock_balances b ON b.tenant_id=sr.tenant_id AND b.warehouse_id=sr.warehouse_id AND b.product_id=sr.product_id AND b.product_batch_id IS NULL
                WHERE sr.tenant_id=$1 AND sr.sales_order_line_id=$2 AND sr.status='active' ORDER BY sr.id FOR UPDATE OF sr,b`, [tenantId, line.salesOrderLineId]);
              reservations = rows;
            }
            let remaining = scaledDecimal(line.quantity, 3);
            for (const reservation of reservations) {
              if (remaining === 0n) break;
              const onHand = scaledDecimal(reservation.quantity_on_hand, 3);
              const reserved = scaledDecimal(reservation.quantity, 3);
              const take = [remaining, reserved, onHand].reduce((minimum, value) => value < minimum ? value : minimum);
              if (take <= 0n) continue;
              allocations.push({ ...line, reservationId: reservation.id, batchId: reservation.product_batch_id, quantity: take, reservationQuantity: reserved });
              remaining -= take;
            }
            if (remaining > 0n) throw new HttpError(409, "reserved_stock_unavailable");
          }
          const productIds = [...new Set(allocations.map((line) => line.productId))].sort();
          const { rows: valuations } = await client.query(`SELECT product_id,quantity_on_hand::text,inventory_value::text,average_unit_cost::text
            FROM stockroom.stock_valuations WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=ANY($3::uuid[]) ORDER BY product_id FOR UPDATE`, [tenantId, order.warehouse_id, productIds]);
          const valuationMap = new Map(valuations.map((row) => [row.product_id, { quantity: scaledDecimal(row.quantity_on_hand, 3), value: scaledDecimal(row.inventory_value, 4), cost: scaledDecimal(row.average_unit_cost, 4) }]));
          const { rows: [sequence] } = await client.query(`INSERT INTO stockroom.document_number_sequences(tenant_id,document_type,series,next_value,prefix)
            VALUES ($1,'dispatch','default',2,'DSP-') ON CONFLICT (tenant_id,document_type,series)
            DO UPDATE SET next_value=stockroom.document_number_sequences.next_value+1,updated_at=now() RETURNING prefix,next_value-1 AS allocated`, [tenantId]);
          const documentNumber = `${sequence.prefix}${String(sequence.allocated).padStart(6, "0")}`;
          const { rows: [document] } = await client.query(`INSERT INTO stockroom.stock_documents(tenant_id,document_type,document_number,status,business_date,warehouse_id,contact_id,idempotency_key,created_by,posted_by,posted_at)
            VALUES ($1,'dispatch',$2,'posted',$3,$4,$5,$6,$7,$7,now()) RETURNING id`, [tenantId, documentNumber, input.businessDate, order.warehouse_id, order.customer_id, input.idempotencyKey, session.user_id]);
          await client.query("INSERT INTO stockroom.dispatches(stock_document_id,tenant_id,sales_order_id,customer_id) VALUES ($1,$2,$3,$4)", [document.id, tenantId, orderId, order.customer_id]);
          for (const [index, allocation] of allocations.entries()) {
            const valuation = valuationMap.get(allocation.productId); let valueDelta = 0n; let unitCost = null;
            if (valuation) {
              if (valuation.quantity < allocation.quantity) throw new HttpError(409, "stock_balance_conflict");
              unitCost = valuation.cost;
              valueDelta = valuation.quantity === allocation.quantity ? -valuation.value : -((allocation.quantity * valuation.cost + 500n) / 1000n);
              if (valuation.value + valueDelta < 0n) throw new HttpError(409, "stock_balance_conflict");
              const nextQuantity = valuation.quantity - allocation.quantity; const nextValue = valuation.value + valueDelta;
              await client.query(`UPDATE stockroom.stock_valuations SET quantity_on_hand=$4,inventory_value=$5,average_unit_cost=CASE WHEN $4::numeric=0 THEN 0 ELSE round($5::numeric/$4::numeric,4) END,updated_at=now()
                WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3`, [tenantId, order.warehouse_id, allocation.productId, formatScaledDecimal(nextQuantity, 3), formatScaledDecimal(nextValue, 4)]);
              valuation.quantity = nextQuantity; valuation.value = nextValue;
            }
            const quantity = formatScaledDecimal(allocation.quantity, 3); const value = formatScaledDecimal(valueDelta, 4);
            const { rows: [documentLine] } = await client.query(`INSERT INTO stockroom.stock_document_lines(tenant_id,document_id,line_number,product_id,product_batch_id,quantity,acquisition_unit_cost,sales_order_line_id)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [tenantId, document.id, index + 1, allocation.productId, allocation.batchId, quantity, unitCost === null ? null : formatScaledDecimal(unitCost, 4), allocation.salesOrderLineId]);
            await client.query("INSERT INTO stockroom.dispatch_lines(stock_document_line_id,tenant_id,sales_order_line_id) VALUES ($1,$2,$3)", [documentLine.id, tenantId, allocation.salesOrderLineId]);
            await client.query(`INSERT INTO stockroom.stock_movements(tenant_id,document_line_id,warehouse_id,product_id,product_batch_id,event_type,quantity_delta,unit_cost,value_delta,business_date,actor_id,posting_key)
              VALUES ($1,$2,$3,$4,$5,'issue',$6,$7,$8,$9,$10,($2::uuid)::text)`, [tenantId, documentLine.id, order.warehouse_id, allocation.productId, allocation.batchId, formatScaledDecimal(-allocation.quantity, 3), unitCost === null ? null : formatScaledDecimal(unitCost, 4), value, input.businessDate, session.user_id]);
            const updated = await client.query(`UPDATE stockroom.stock_balances SET quantity_on_hand=quantity_on_hand-$5::numeric,updated_at=now()
              WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND quantity_on_hand >= $5::numeric`, [tenantId, order.warehouse_id, allocation.productId, allocation.batchId, quantity]);
            if (!updated.rowCount) throw new HttpError(409, "insufficient_stock");
            const remainder = allocation.reservationQuantity - allocation.quantity;
            if (remainder === 0n) await client.query("UPDATE stockroom.stock_reservations SET status='fulfilled' WHERE tenant_id=$1 AND id=$2", [tenantId, allocation.reservationId]);
            else {
              await client.query("UPDATE stockroom.stock_reservations SET quantity=$3 WHERE tenant_id=$1 AND id=$2", [tenantId, allocation.reservationId, formatScaledDecimal(remainder, 3)]);
              await client.query(`INSERT INTO stockroom.stock_reservations(tenant_id,sales_order_line_id,warehouse_id,product_id,product_batch_id,quantity,status)
                VALUES ($1,$2,$3,$4,$5,$6,'fulfilled')`, [tenantId, allocation.salesOrderLineId, order.warehouse_id, allocation.productId, allocation.batchId, quantity]);
            }
          }
          const { rows: totals } = await client.query(`SELECT sol.id,sol.ordered_quantity::text,COALESCE(sum(l.quantity) FILTER (WHERE d.status='posted'),0)::text AS dispatched_quantity
            FROM stockroom.sales_order_lines sol LEFT JOIN stockroom.dispatch_lines dl ON dl.tenant_id=sol.tenant_id AND dl.sales_order_line_id=sol.id
            LEFT JOIN stockroom.stock_document_lines l ON l.tenant_id=dl.tenant_id AND l.id=dl.stock_document_line_id
            LEFT JOIN stockroom.stock_documents d ON d.tenant_id=l.tenant_id AND d.id=l.document_id AND d.document_type='dispatch'
            WHERE sol.tenant_id=$1 AND sol.sales_order_id=$2 GROUP BY sol.id ORDER BY sol.id`, [tenantId, orderId]);
          const isComplete = totals.length > 0 && totals.every((line) => scaledDecimal(line.dispatched_quantity, 3) >= scaledDecimal(line.ordered_quantity, 3));
          const nextStatus = isComplete ? "closed" : "partially_dispatched";
          await client.query("UPDATE stockroom.sales_orders SET status=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2", [tenantId, orderId, nextStatus]);
          await auditLocation(client, req, tenantId, session.user_id, "sales.dispatch_posted", "stock_document", document.id, { orderId, documentNumber, warehouseId: order.warehouse_id, lines: allocations.length });
          return { dispatch: { id: document.id, documentNumber, replay: false }, replay: false };
        });
      } catch (error) {
        if (error.code === "23505" && error.constraint === "stock_documents_tenant_id_idempotency_key_key") throw new HttpError(409, "idempotency_conflict");
        if (error.code === "22003") throw new HttpError(400, "validation_failed", { lines: "Quantity or inventory value exceeds the supported limit." });
        throw error;
      }
      json(res, result.replay ? 200 : 201, result); return true;
    }

    const salesLinePricesMatch = new RegExp(`^${API}/tenants/(${UUID})/sales/(${UUID})/prices$`, "i").exec(path);
    if (method === "PUT" && salesLinePricesMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const lines = salesLinePriceInput(await readJson(req)); const tenantId = salesLinePricesMatch[1].toLowerCase(); const orderId = salesLinePricesMatch[2].toLowerCase();
      const result = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "invoices.issue");
        const { rows: [order] } = await client.query("SELECT warehouse_id FROM stockroom.sales_orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, orderId]);
        if (!order) throw new HttpError(404, "not_found");
        await purchaseWarehouseAccess(client, tenantId, actor, order.warehouse_id);
        const ids = lines.map((line) => line.salesOrderLineId);
        const { rows: existing } = await client.query(`SELECT sol.id,sol.unit_price::text,
            COALESCE(sum(sl.quantity) FILTER (WHERE d.status='posted'),0)::text AS dispatched_quantity
          FROM stockroom.sales_order_lines sol
          LEFT JOIN stockroom.dispatch_lines dl ON dl.tenant_id=sol.tenant_id AND dl.sales_order_line_id=sol.id
          LEFT JOIN stockroom.stock_document_lines sl ON sl.tenant_id=dl.tenant_id AND sl.id=dl.stock_document_line_id
          LEFT JOIN stockroom.stock_documents d ON d.tenant_id=sl.tenant_id AND d.id=sl.document_id AND d.status='posted'
          WHERE sol.tenant_id=$1 AND sol.sales_order_id=$2 AND sol.id=ANY($3::uuid[])
          GROUP BY sol.id`, [tenantId, orderId, ids]);
        if (existing.length !== lines.length) throw new HttpError(404, "not_found");
        const byId = new Map(existing.map((row) => [row.id, row])); const changed = [];
        for (const line of lines) {
          const row = byId.get(line.salesOrderLineId);
          if (scaledDecimal(row.dispatched_quantity, 3) <= 0n) throw new HttpError(409, "invoice_price_line_not_dispatched");
          if (row.unit_price !== null && scaledDecimal(row.unit_price, 4) !== scaledDecimal(line.unitPrice, 4)) throw new HttpError(409, "sales_price_already_set");
          if (row.unit_price === null) {
            await client.query("UPDATE stockroom.sales_order_lines SET unit_price=$3 WHERE tenant_id=$1 AND id=$2 AND unit_price IS NULL", [tenantId, line.salesOrderLineId, line.unitPrice]);
            changed.push({ salesOrderLineId: line.salesOrderLineId, unitPrice: line.unitPrice });
          }
        }
        if (changed.length) await auditLocation(client, req, tenantId, session.user_id, "sales.invoice_price_saved", "sales_order", orderId, { lines: changed });
        return { updated: changed.length };
      });
      json(res, 200, result); return true;
    }

    const salesInvoicesMatch = new RegExp(`^${API}/tenants/(${UUID})/sales/(${UUID})/invoices$`, "i").exec(path);
    if (salesInvoicesMatch && method === "GET") {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const result = await transaction(async (client) => {
        const tenantId = salesInvoicesMatch[1].toLowerCase(); const orderId = salesInvoicesMatch[2].toLowerCase();
        const actor = await tenantAccess(client, session, tenantId, "invoices.read");
        const { rows: [order] } = await client.query("SELECT warehouse_id FROM stockroom.sales_orders WHERE tenant_id=$1 AND id=$2", [tenantId, orderId]);
        if (!order) throw new HttpError(404, "not_found");
        await purchaseWarehouseAccess(client, tenantId, actor, order.warehouse_id);
        const { rows } = await client.query(`SELECT d.id,d.document_number,d.business_date::text,count(dl.stock_document_line_id)::int AS line_count,
            COALESCE(sum(sl.quantity),0)::text AS total_quantity,i.id AS invoice_id,i.invoice_number,i.invoice_type,i.status AS invoice_status,i.total::text AS invoice_total,
            i.due_on::text AS due_on,COALESCE(p.paid,0)::numeric(18,2)::text AS paid_total,
            greatest(i.total-COALESCE(p.paid,0),0)::numeric(18,2)::text AS balance_due,(i.due_on < (now() AT TIME ZONE 'Asia/Kolkata')::date) AS overdue
            ,COALESCE((SELECT jsonb_agg(jsonb_build_object('salesOrderLineId',missing.id,'sku',missing.sku,'name',missing.name,'unit',missing.unit,'quantity',missing.quantity)) FROM (
              SELECT sol.id,p.sku,p.name,u.name AS unit,sum(sl2.quantity)::text AS quantity
              FROM stockroom.dispatch_lines dl2 JOIN stockroom.stock_document_lines sl2 ON sl2.tenant_id=dl2.tenant_id AND sl2.id=dl2.stock_document_line_id
              JOIN stockroom.sales_order_lines sol ON sol.tenant_id=dl2.tenant_id AND sol.id=dl2.sales_order_line_id
              JOIN stockroom.products p ON p.tenant_id=sol.tenant_id AND p.id=sol.product_id JOIN stockroom.units u ON u.id=p.unit_id
              WHERE sl2.document_id=d.id AND sol.tenant_id=dl2.tenant_id AND sol.unit_price IS NULL GROUP BY sol.id,p.sku,p.name,u.name
            ) missing),'[]'::jsonb) AS missing_price_lines
          FROM stockroom.dispatches x JOIN stockroom.stock_documents d ON d.tenant_id=x.tenant_id AND d.id=x.stock_document_id
          JOIN stockroom.dispatch_lines dl ON dl.tenant_id=x.tenant_id
          JOIN stockroom.stock_document_lines sl ON sl.tenant_id=dl.tenant_id AND sl.id=dl.stock_document_line_id AND sl.document_id=d.id
          LEFT JOIN stockroom.sales_invoices i ON i.tenant_id=d.tenant_id AND i.dispatch_document_id=d.id
          LEFT JOIN LATERAL (SELECT sum(amount) AS paid FROM stockroom.sales_invoice_payments WHERE tenant_id=i.tenant_id AND invoice_id=i.id AND status='posted') p ON true
          WHERE x.tenant_id=$1 AND x.sales_order_id=$2 AND d.status='posted' GROUP BY d.id,i.id,p.paid ORDER BY d.business_date,d.id`, [tenantId, orderId]);
        return { dispatches: rows.map((row) => ({ id: row.id, number: row.document_number, date: row.business_date, lineCount: row.line_count, quantity: row.total_quantity, missingPriceLines: row.missing_price_lines,
          ...(row.invoice_id ? { invoice: { id: row.invoice_id, number: row.invoice_number, type: row.invoice_type, status: row.invoice_status, total: row.invoice_total, balanceDue: row.balance_due, dueOn: row.due_on || undefined, paymentStatus: row.invoice_status === "voided" ? "voided" : scaledDecimal(row.paid_total, 2) >= scaledDecimal(row.invoice_total, 2) ? "paid" : scaledDecimal(row.paid_total, 2) > 0n ? "partially_paid" : row.overdue ? "overdue" : "unpaid" } } : {}) })),
          canIssue: actor.permissions.has("invoices.issue"), canRecordPayments: actor.permissions.has("payments.record") };
      });
      json(res, 200, result); return true;
    }

    if (salesInvoicesMatch && method === "POST") {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const input = salesInvoiceInput(await readJson(req)); const tenantId = salesInvoicesMatch[1].toLowerCase(); const orderId = salesInvoicesMatch[2].toLowerCase();
      let invoice;
      try {
        invoice = await transaction(async (client) => {
          await lockLocationTenant(client, tenantId);
          const actor = await tenantAccess(client, session, tenantId, "invoices.issue");
          const { rows: [order] } = await client.query(`SELECT id,order_number,status,customer_id,warehouse_id,discount_percent::text,discount_source
            FROM stockroom.sales_orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, orderId]);
          if (!order) throw new HttpError(404, "not_found");
          await purchaseWarehouseAccess(client, tenantId, actor, order.warehouse_id);
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`sales-invoice:${tenantId}:${input.idempotencyKey}`]);
          const { rows: [prior] } = await client.query(`SELECT id,dispatch_document_id,issued_on::text,due_on::text FROM stockroom.sales_invoices
            WHERE tenant_id=$1 AND idempotency_key=$2 FOR UPDATE`, [tenantId, input.idempotencyKey]);
          if (prior) {
            if (input.preview) throw new HttpError(409, "idempotency_conflict");
            if (prior.dispatch_document_id !== input.dispatchId || prior.issued_on !== input.issuedOn || (prior.due_on || null) !== input.dueOn) throw new HttpError(409, "idempotency_conflict");
            return salesInvoicePayload(client, tenantId, prior.id);
          }
          const { rows: [dispatch] } = await client.query(`SELECT d.id,d.document_number,d.status,d.document_type,d.business_date::text,x.customer_id,x.sales_order_id
            FROM stockroom.stock_documents d JOIN stockroom.dispatches x ON x.tenant_id=d.tenant_id AND x.stock_document_id=d.id
            WHERE d.tenant_id=$1 AND d.id=$2 AND x.sales_order_id=$3 FOR UPDATE OF d`, [tenantId, input.dispatchId, orderId]);
          if (!dispatch || dispatch.status !== "posted" || dispatch.document_type !== "dispatch") throw new HttpError(409, "dispatch_not_invoiceable");
           const { rows: [dateCheck] } = await client.query("SELECT $1::date <= (now() AT TIME ZONE 'Asia/Kolkata')::date AND $1::date >= $2::date AS valid", [input.issuedOn, dispatch.business_date]);
          if (!dateCheck.valid) throw new HttpError(400, "validation_failed", { issuedOn: "Invoice date must be on or after dispatch and cannot be in the future." });
          const { rows: [profile] } = await client.query("SELECT * FROM stockroom.sales_invoice_settings WHERE tenant_id=$1", [tenantId]);
          if (!profile) throw new HttpError(409, "invoice_profile_incomplete");
          const { rows: [customer] } = await client.query(`SELECT c.name,c.email,c.mobile,c.gstin,ca.address,ca.city,ca.state,ca.state_code,ca.postal_code
            FROM stockroom.contacts c LEFT JOIN stockroom.contact_addresses ca ON ca.tenant_id=c.tenant_id AND ca.contact_id=c.id AND ca.is_default=true
            WHERE c.tenant_id=$1 AND c.id=$2`, [tenantId, order.customer_id]);
          if (!customer) throw new HttpError(409, "sales_customer_unavailable");
          const { rows: lines } = await client.query(`SELECT sol.id AS order_line_id,sol.product_id,sol.unit_price::text,o.discount_percent::text,p.sku,p.name,p.hsn_code,
              u.name AS unit,p.tax_treatment,p.gst_rate::text,COALESCE(p.cess_rate,0)::text AS cess_rate,sum(sl.quantity)::text AS quantity
            FROM stockroom.dispatch_lines dl JOIN stockroom.stock_document_lines sl ON sl.tenant_id=dl.tenant_id AND sl.id=dl.stock_document_line_id
            JOIN stockroom.sales_order_lines sol ON sol.tenant_id=dl.tenant_id AND sol.id=dl.sales_order_line_id
            JOIN stockroom.sales_orders o ON o.tenant_id=sol.tenant_id AND o.id=sol.sales_order_id
            JOIN stockroom.products p ON p.tenant_id=sol.tenant_id AND p.id=sol.product_id JOIN stockroom.units u ON u.id=p.unit_id
            WHERE dl.tenant_id=$1 AND sl.document_id=$2 GROUP BY sol.id,o.id,p.id,u.id ORDER BY min(sl.line_number),sol.line_number`, [tenantId, input.dispatchId]);
          if (!lines.length) throw new HttpError(409, "dispatch_not_invoiceable");
          if (lines.some((line) => line.unit_price === null)) throw new HttpError(409, "invoice_price_required");
          const taxIssue = lines.find(line => !["taxable", "exempt", "nil-rated", "non-gst"].includes(line.tax_treatment) ||
            (profile.tax_regime === "regular" && line.tax_treatment === "taxable" && line.gst_rate === null));
          if (taxIssue) throw new HttpError(409, "invoice_tax_setup_required", {
            productId: taxIssue.product_id, product: taxIssue.name, field: "Tax treatment and rate"
          });
          const missingHsn = profile.tax_regime !== "unregistered" && lines.find(line => !line.hsn_code);
          if (missingHsn) throw new HttpError(409, "invoice_hsn_required", {
            productId: missingHsn.product_id, product: missingHsn.name, field: "HSN code"
          });
          const hasTaxableLines = profile.tax_regime === "regular" && lines.some(line => line.tax_treatment === "taxable");
          if (hasTaxableLines && !INDIA_STATE_CODES.has(customer.state_code || "")) throw new HttpError(409, "invoice_customer_state_required", {
            customer: customer.name, field: "Billing state"
          });
          const intrastate = hasTaxableLines && profile.state_code === customer.state_code;
          const interstate = hasTaxableLines && profile.state_code !== customer.state_code;
          const invoiceType = profile.tax_regime === "composition" ? "bill_of_supply" : profile.tax_regime === "unregistered" ? "invoice" : hasTaxableLines ? "tax_invoice" : "bill_of_supply";
          await requireCapacity(client, tenantId, "monthlyInvoices");
          const pricedLines = [];
          for (const line of lines) {
            const gstRate = line.gst_rate || "0"; const cessRate = line.cess_rate || "0";
            const taxable = profile.tax_regime === "regular" && line.tax_treatment === "taxable";
            const { rows: [amounts] } = await client.query(`WITH base AS (SELECT round($1::numeric*$2::numeric,2) AS subtotal),
              discount AS (SELECT subtotal,least(subtotal,round(subtotal*$3::numeric/100,2)) AS discount FROM base),
              value AS (SELECT subtotal,discount,greatest(subtotal-discount,0) AS taxable FROM discount),
              taxes AS (SELECT *,CASE WHEN $4::boolean THEN round(taxable*$5::numeric/100,2) ELSE 0::numeric END AS gst,
                CASE WHEN $4::boolean THEN round(taxable*$8::numeric/100,2) ELSE 0::numeric END AS cess FROM value)
              SELECT subtotal::text,discount::text,taxable::text,
                CASE WHEN $6::boolean THEN round(gst/2,2) ELSE 0::numeric END::text AS cgst,
                CASE WHEN $6::boolean THEN gst-round(gst/2,2) ELSE 0::numeric END::text AS sgst,
                CASE WHEN $7::boolean THEN gst ELSE 0::numeric END::text AS igst,cess::text,
                (taxable+gst+cess)::numeric(18,2)::text AS total FROM taxes`, [line.quantity,line.unit_price,order.discount_percent,taxable,gstRate,intrastate,interstate,cessRate]);
            pricedLines.push({ line, amounts, taxable, gstRate, cessRate });
          }
          const cents = pricedLines.reduce((sum, item) => sum + BigInt(item.amounts.total.replace(".", "")), 0n);
          const total = `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
          if (input.preview) return { total };
          if (input.expectedTotal !== undefined && input.expectedTotal !== total) throw new HttpError(409, "invoice_total_changed");
          const fy = financialYear(input.issuedOn); const series = `${fy}:${profile.invoice_prefix}`;
          const { rows: [sequence] } = await client.query(`INSERT INTO stockroom.document_number_sequences(tenant_id,document_type,series,next_value,prefix)
              VALUES ($1,'sales_invoice',$2,2,$3) ON CONFLICT (tenant_id,document_type,series) DO UPDATE
              SET next_value=stockroom.document_number_sequences.next_value+1,prefix=EXCLUDED.prefix,updated_at=now()
              RETURNING next_value-1 AS sequence`, [tenantId, series, profile.invoice_prefix]);
          const invoiceNumber = `${profile.invoice_prefix}-${fy}-${String(sequence.sequence).padStart(5, "0")}`;
          if (invoiceNumber.length > 16) throw new HttpError(409, "invoice_number_series_exhausted");
          const { rows: [created] } = await client.query(`INSERT INTO stockroom.sales_invoices
              (tenant_id,invoice_number,financial_year,invoice_type,sales_order_id,dispatch_document_id,issued_on,due_on,seller_name,seller_address,seller_city,seller_state,seller_postal_code,seller_state_code,seller_email,seller_phone,seller_gstin,seller_tax_regime,footer_note,
               customer_name,customer_email,customer_phone,customer_gstin,customer_address,customer_city,customer_state,customer_postal_code,customer_state_code,place_of_supply_state_code,
               subtotal,discount_total,discount_percent,discount_source,taxable_total,cgst_total,sgst_total,igst_total,cess_total,total,idempotency_key,created_by)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,0,0,$30,$31,0,0,0,0,0,0,$32,$33) RETURNING id`,
            [tenantId,invoiceNumber,fy,invoiceType,orderId,input.dispatchId,input.issuedOn,input.dueOn,profile.legal_name,profile.address,profile.city,profile.state,profile.postal_code,profile.state_code,profile.email,profile.phone,profile.gstin,profile.tax_regime,profile.footer_note,
             customer.name,customer.email,customer.mobile,customer.gstin,customer.address,customer.city,customer.state,customer.postal_code,customer.state_code,customer.state_code,order.discount_percent,order.discount_source,input.idempotencyKey,session.user_id]);
          for (const [index, { line, amounts, taxable, gstRate, cessRate }] of pricedLines.entries()) {
            await client.query(`INSERT INTO stockroom.sales_invoice_lines
                (tenant_id,invoice_id,line_number,product_id,sku,description,hsn_code,unit,quantity,unit_price,subtotal,discount_percent,discount_amount,taxable_value,tax_treatment,gst_rate,cess_rate,cgst_amount,sgst_amount,igst_amount,cess_amount,line_total)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
              [tenantId,created.id,index+1,line.product_id,line.sku,line.name,line.hsn_code,line.unit,line.quantity,line.unit_price,amounts.subtotal,order.discount_percent,amounts.discount,amounts.taxable,line.tax_treatment,taxable?gstRate:"0",taxable?cessRate:"0",amounts.cgst,amounts.sgst,amounts.igst,amounts.cess,amounts.total]);
          }
          await client.query(`UPDATE stockroom.sales_invoices i SET subtotal=x.subtotal,discount_total=x.discount,taxable_total=x.taxable,cgst_total=x.cgst,sgst_total=x.sgst,igst_total=x.igst,cess_total=x.cess,total=x.total
            FROM (SELECT invoice_id,sum(subtotal)::numeric(18,2) subtotal,sum(discount_amount)::numeric(18,2) discount,sum(taxable_value)::numeric(18,2) taxable,
              sum(cgst_amount)::numeric(18,2) cgst,sum(sgst_amount)::numeric(18,2) sgst,sum(igst_amount)::numeric(18,2) igst,sum(cess_amount)::numeric(18,2) cess,sum(line_total)::numeric(18,2) total
              FROM stockroom.sales_invoice_lines WHERE tenant_id=$1 AND invoice_id=$2 GROUP BY invoice_id) x WHERE i.tenant_id=$1 AND i.id=x.invoice_id`, [tenantId,created.id]);
          await auditLocation(client, req, tenantId, session.user_id, "sales.invoice_issued", "sales_invoice", created.id, { invoiceNumber, salesOrderId: orderId, dispatchId: input.dispatchId, total: (await client.query("SELECT total::text FROM stockroom.sales_invoices WHERE tenant_id=$1 AND id=$2", [tenantId,created.id])).rows[0].total });
          return salesInvoicePayload(client, tenantId, created.id);
        });
      } catch (error) {
        if (error.code === "23505" && error.constraint === "sales_invoices_tenant_id_dispatch_document_id_key") throw new HttpError(409, "dispatch_already_invoiced");
        if (error.code === "23505" && error.constraint === "sales_invoices_tenant_id_idempotency_key_key") throw new HttpError(409, "idempotency_conflict");
        if (error.code === "22003") throw new HttpError(400, "validation_failed", { amount: "Invoice totals exceed the supported amount range." });
        throw error;
      }
      if (input.preview) { json(res, 200, invoice); return true; }
      json(res, 201, { invoice }); return true;
    }

    const invoiceMatch = new RegExp(`^${API}/tenants/(${UUID})/invoices/(${UUID})$`, "i").exec(path);
    if (method === "GET" && invoiceMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const invoice = await transaction(async (client) => {
        const tenantId = invoiceMatch[1].toLowerCase(); const invoiceId = invoiceMatch[2].toLowerCase();
        const actor = await tenantAccess(client, session, tenantId, "invoices.read");
        const { rows: [location] } = await client.query(`SELECT so.warehouse_id FROM stockroom.sales_invoices i JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id WHERE i.tenant_id=$1 AND i.id=$2`, [tenantId,invoiceId]);
        if (!location) throw new HttpError(404, "not_found");
        await purchaseWarehouseAccess(client,tenantId,actor,location.warehouse_id);
        return salesInvoicePayload(client,tenantId,invoiceId);
      });
      json(res,200,{invoice}); return true;
    }

    const invoicePaymentsMatch = new RegExp(`^${API}/tenants/(${UUID})/invoices/(${UUID})/payments$`, "i").exec(path);
    if (method === "POST" && invoicePaymentsMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req,session);
      const input = invoicePaymentInput(await readJson(req)); const tenantId = invoicePaymentsMatch[1].toLowerCase(); const invoiceId = invoicePaymentsMatch[2].toLowerCase();
      const invoice = await transaction(async (client) => {
        const actor = await tenantAccess(client,session,tenantId,"payments.record");
        const { rows: [current] } = await client.query(`SELECT i.id,i.status,i.issued_on::text,i.total,so.warehouse_id FROM stockroom.sales_invoices i JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id WHERE i.tenant_id=$1 AND i.id=$2 FOR UPDATE OF i`,[tenantId,invoiceId]);
        if (!current) throw new HttpError(404,"not_found");
        await purchaseWarehouseAccess(client,tenantId,actor,current.warehouse_id);
        if (current.status !== "issued") throw new HttpError(409,"invoice_not_payable");
        if (input.paidOn < current.issued_on) throw new HttpError(400,"validation_failed",{paidOn:"Payment date must be on or after the invoice date."});
         const { rows: [dateCheck] } = await client.query("SELECT $1::date <= (now() AT TIME ZONE 'Asia/Kolkata')::date AS valid",[input.paidOn]);
        if (!dateCheck.valid) throw new HttpError(400,"validation_failed",{paidOn:"Payment date cannot be in the future."});
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`invoice-payment:${tenantId}:${input.idempotencyKey}`]);
        const { rows: [prior] } = await client.query("SELECT id,invoice_id,amount::text,method,paid_on::text,reference FROM stockroom.sales_invoice_payments WHERE tenant_id=$1 AND idempotency_key=$2 FOR UPDATE",[tenantId,input.idempotencyKey]);
        if (prior) {
          if (prior.amount !== input.amount || prior.method !== input.method || prior.paid_on !== input.paidOn || (prior.reference || null) !== input.reference || prior.invoice_id && prior.invoice_id !== invoiceId) throw new HttpError(409,"idempotency_conflict");
          return salesInvoicePayload(client,tenantId,invoiceId);
        }
        const { rows: [balance] } = await client.query(`SELECT greatest($2::numeric-COALESCE(sum(amount) FILTER (WHERE status='posted'),0),0)::numeric(18,2)::text AS due
          FROM stockroom.sales_invoice_payments WHERE tenant_id=$1 AND invoice_id=$3`,[tenantId,current.total,invoiceId]);
        if (scaledDecimal(input.amount,2) > scaledDecimal(balance.due,2)) throw new HttpError(409,"payment_exceeds_balance",{balanceDue:balance.due});
        await client.query(`INSERT INTO stockroom.sales_invoice_payments(tenant_id,invoice_id,amount,method,paid_on,reference,idempotency_key,created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,[tenantId,invoiceId,input.amount,input.method,input.paidOn,input.reference,input.idempotencyKey,session.user_id]);
        await auditLocation(client,req,tenantId,session.user_id,"invoice.payment_recorded","sales_invoice",invoiceId,{ amount:input.amount,method:input.method,paidOn:input.paidOn });
        return salesInvoicePayload(client,tenantId,invoiceId);
      });
      json(res,201,{invoice}); return true;
    }

    const paymentReversalMatch = new RegExp(`^${API}/tenants/(${UUID})/invoices/(${UUID})/payments/(${UUID})/reversal$`, "i").exec(path);
    if (method === "POST" && paymentReversalMatch) {
      const session = await currentSession(req,false);
      if (!session) throw new HttpError(401,"unauthenticated");
      await requireCsrf(req,session);
      const reason = invoicePaymentReversalInput(await readJson(req)); const tenantId = paymentReversalMatch[1].toLowerCase(); const invoiceId = paymentReversalMatch[2].toLowerCase(); const paymentId = paymentReversalMatch[3].toLowerCase();
      const invoice = await transaction(async (client) => {
        const actor = await tenantAccess(client,session,tenantId,"payments.record");
        const { rows: [current] } = await client.query(`SELECT i.status,so.warehouse_id FROM stockroom.sales_invoices i JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id WHERE i.tenant_id=$1 AND i.id=$2 FOR UPDATE OF i`,[tenantId,invoiceId]);
        if (!current) throw new HttpError(404,"not_found");
        await purchaseWarehouseAccess(client,tenantId,actor,current.warehouse_id);
        const { rows: [payment] } = await client.query("SELECT status FROM stockroom.sales_invoice_payments WHERE tenant_id=$1 AND invoice_id=$2 AND id=$3 FOR UPDATE",[tenantId,invoiceId,paymentId]);
        if (!payment) throw new HttpError(404,"not_found");
        if (payment.status === "posted") {
          await client.query("UPDATE stockroom.sales_invoice_payments SET status='reversed',reversed_at=now(),reversed_by=$4,reversal_reason=$5 WHERE tenant_id=$1 AND invoice_id=$2 AND id=$3",[tenantId,invoiceId,paymentId,session.user_id,reason]);
          await auditLocation(client,req,tenantId,session.user_id,"invoice.payment_reversed","sales_invoice",invoiceId,{paymentId,reason});
        }
        return salesInvoicePayload(client,tenantId,invoiceId);
      });
      json(res,200,{invoice}); return true;
    }

    const overviewTrendMatch = new RegExp(`^${API}/tenants/(${UUID})/overview/trend$`, "i").exec(path);
    if (method === "GET" && overviewTrendMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      for (const key of url.searchParams.keys()) if (!["warehouseId", "scope", "trendDays", "date"].includes(key) || url.searchParams.getAll(key).length !== 1) throw new HttpError(400, "validation_failed");
      const warehouseId = url.searchParams.get("warehouseId");
      const trendDays = url.searchParams.get("trendDays") ?? "14";
      const allLocations = url.searchParams.get("scope") === "all";
      if (!["14", "30", "90"].includes(trendDays) || (allLocations ? warehouseId !== null || url.searchParams.getAll("scope").length !== 1 : !warehouseId || !new RegExp(`^${UUID}$`, "i").test(warehouseId) || url.searchParams.has("scope"))) throw new HttpError(400, "validation_failed");
      const tenantId = overviewTrendMatch[1].toLowerCase();
      const date = url.searchParams.get("date");
      if (date !== null && !validDate(date)) throw new HttpError(400, "validation_failed");
      const result = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "invoices.read");
        if (allLocations) {
          if (!["tenant_owner", "administrator"].includes(actor.role)) throw new HttpError(404, "not_found");
        } else await warehouseAccess(client, tenantId, actor, warehouseId.toLowerCase());
        if (date) {
          const { rows } = await client.query(
            `WITH invoices AS (
              SELECT i.id AS "invoiceId", i.invoice_number AS "invoiceNumber", i.issued_on::text AS "issuedOn",
                     so.id AS "orderId", c.name AS customer, w.name AS warehouse, i.total
              FROM stockroom.sales_invoices i
              JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id
              JOIN stockroom.contacts c ON c.tenant_id=so.tenant_id AND c.id=so.customer_id
              JOIN stockroom.warehouses w ON w.tenant_id=so.tenant_id AND w.id=so.warehouse_id
              WHERE i.tenant_id=$1 AND ($2::uuid IS NULL OR so.warehouse_id=$2) AND i.status='issued'
            )
            SELECT i.*, i."invoiceId" AS id, 'sales' AS kind, i.total::text AS amount, NULL AS method, NULL AS reference
            FROM invoices i WHERE i."issuedOn"=($3::date)::text
            UNION ALL
            SELECT i.*, p.id, 'payments', p.amount::text, p.method, p.reference
            FROM stockroom.sales_invoice_payments p JOIN invoices i ON i."invoiceId"=p.invoice_id
            WHERE p.tenant_id=$1 AND p.status='posted' AND p.paid_on=$3::date
            ORDER BY customer, "invoiceNumber", id`,
            [tenantId, warehouseId, date]
          );
          return { rows };
        }
        return overviewSalesTrend(client, tenantId, warehouseId?.toLowerCase() ?? null, Number(trendDays));
      });
      json(res, 200, date ? result : { salesTrend: result });
      return true;
    }

    const overviewMatch = new RegExp(`^${API}/tenants/(${UUID})/overview$`, "i").exec(path);
    if (method === "GET" && overviewMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      for (const key of url.searchParams.keys()) if (!["warehouseId", "scope", "trendDays"].includes(key) || url.searchParams.getAll(key).length !== 1) throw new HttpError(400, "validation_failed");
      const warehouseId = url.searchParams.get("warehouseId");
      const trendDays = url.searchParams.get("trendDays") ?? "14";
      const allLocations = url.searchParams.get("scope") === "all";
      if (!["14", "30", "90"].includes(trendDays) || (allLocations ? warehouseId !== null || url.searchParams.getAll("scope").length !== 1 : !warehouseId || !new RegExp(`^${UUID}$`, "i").test(warehouseId) || url.searchParams.has("scope"))) throw new HttpError(400, "validation_failed");
      const tenantId = overviewMatch[1].toLowerCase();
      const metrics = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId);
        if (allLocations) {
          if (!['tenant_owner', 'administrator'].includes(actor.role)) throw new HttpError(404, "not_found");
        } else await warehouseAccess(client, tenantId, actor, warehouseId.toLowerCase());
        const locationId = warehouseId?.toLowerCase() ?? null;
        const result = { salesThisMonth: null, paymentsThisMonth: null, outstandingInvoices: null, stockValue: null, productsCount: null, lowStockCount: null, toReceiveCount: null, toDispatchCount: null, salesTrend: [], branches: [], recentActivity: [], attention: { lowStock: [], toReceive: [], toDispatch: [], unpaidInvoices: [] } };
        if (actor.permissions.has("catalog.read")) {
          const { rows: [row] } = await client.query("SELECT count(*)::int AS total FROM stockroom.products WHERE tenant_id=$1 AND status='active'", [tenantId]);
          result.productsCount = row.total;
        }
        if (actor.permissions.has("stock.read")) {
          const { rows: [row] } = await client.query(
            `SELECT count(*)::int AS total
               FROM stockroom.product_warehouse_settings s
               JOIN stockroom.warehouses w ON w.tenant_id=s.tenant_id AND w.id=s.warehouse_id AND w.status='active'
               JOIN stockroom.products p ON p.tenant_id=s.tenant_id AND p.id=s.product_id AND p.status='active'
               LEFT JOIN (
                   SELECT warehouse_id,product_id,sum(quantity_on_hand) AS quantity
                    FROM stockroom.stock_balances WHERE tenant_id=$1 AND ($2::uuid IS NULL OR warehouse_id=$2) GROUP BY warehouse_id,product_id
                ) b ON b.product_id=s.product_id AND b.warehouse_id=s.warehouse_id
               WHERE s.tenant_id=$1 AND ($2::uuid IS NULL OR s.warehouse_id=$2) AND COALESCE(b.quantity,0)<=s.reorder_point`,
            [tenantId, locationId]
          );
          result.lowStockCount = row.total;
          const { rows: items } = await client.query(
            `SELECT p.id,p.name,w.id AS warehouse_id,w.name AS warehouse_name,b.name AS branch_name,COALESCE(q.quantity,0)::text AS quantity,s.reorder_point::text AS reorder_point
               FROM stockroom.product_warehouse_settings s
               JOIN stockroom.warehouses w ON w.tenant_id=s.tenant_id AND w.id=s.warehouse_id AND w.status='active'
               JOIN stockroom.branches b ON b.tenant_id=w.tenant_id AND b.id=w.branch_id AND b.status='active'
               JOIN stockroom.products p ON p.tenant_id=s.tenant_id AND p.id=s.product_id AND p.status='active'
               LEFT JOIN (SELECT warehouse_id,product_id,sum(quantity_on_hand) AS quantity FROM stockroom.stock_balances WHERE tenant_id=$1 GROUP BY warehouse_id,product_id) q ON q.warehouse_id=s.warehouse_id AND q.product_id=s.product_id
              WHERE s.tenant_id=$1 AND ($2::uuid IS NULL OR s.warehouse_id=$2) AND COALESCE(q.quantity,0)<=s.reorder_point
              ORDER BY COALESCE(q.quantity,0)-s.reorder_point,p.name,w.name LIMIT 4`, [tenantId, locationId]
          );
          result.attention.lowStock = items.map((item) => ({ id: item.id, name: item.name, warehouseId: item.warehouse_id, warehouse: item.warehouse_name, branch: item.branch_name, quantity: item.quantity, reorderPoint: item.reorder_point }));
        }
        if (actor.permissions.has("invoices.read")) {
          const { rows: [row] } = await client.query(
            `SELECT COALESCE(sum(i.total),0)::numeric(18,2)::text AS total
               FROM stockroom.sales_invoices i
               JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id
              WHERE i.tenant_id=$1 AND ($2::uuid IS NULL OR so.warehouse_id=$2) AND i.status='issued'
                AND i.issued_on>=date_trunc('month',current_date)::date
                AND i.issued_on<(date_trunc('month',current_date)+interval '1 month')::date`,
            [tenantId, locationId]
          );
          result.salesThisMonth = row.total;
          const { rows: [payment] } = await client.query(
            `SELECT COALESCE(sum(p.amount),0)::numeric(18,2)::text AS total
               FROM stockroom.sales_invoice_payments p
               JOIN stockroom.sales_invoices i ON i.tenant_id=p.tenant_id AND i.id=p.invoice_id AND i.status='issued'
               JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id
              WHERE p.tenant_id=$1 AND ($2::uuid IS NULL OR so.warehouse_id=$2) AND p.status='posted'
                AND p.paid_on>=date_trunc('month',current_date)::date
                AND p.paid_on<(date_trunc('month',current_date)+interval '1 month')::date`,
            [tenantId, locationId]
          );
          result.paymentsThisMonth = payment.total;
          const { rows: [receivable] } = await client.query(
            `SELECT COALESCE(sum(greatest(i.total-COALESCE(p.paid,0),0)),0)::numeric(18,2)::text AS total
               FROM stockroom.sales_invoices i
               JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id
               LEFT JOIN LATERAL (SELECT sum(amount) AS paid FROM stockroom.sales_invoice_payments WHERE tenant_id=i.tenant_id AND invoice_id=i.id AND status='posted') p ON true
              WHERE i.tenant_id=$1 AND ($2::uuid IS NULL OR so.warehouse_id=$2) AND i.status='issued'`,
            [tenantId, locationId]
          );
          result.outstandingInvoices = receivable.total;
          result.salesTrend = await overviewSalesTrend(client, tenantId, locationId, Number(trendDays));
        }
        if (actor.permissions.has("reports.cost.read")) {
          const { rows: [valuation] } = await client.query(`SELECT COALESCE(sum(inventory_value),0)::numeric(18,2)::text AS total FROM stockroom.stock_valuations WHERE tenant_id=$1 AND ($2::uuid IS NULL OR warehouse_id=$2)`, [tenantId, locationId]);
          result.stockValue = valuation.total;
        }
        if (actor.permissions.has("purchases.read")) {
          const { rows: [row] } = await client.query(
            `SELECT count(*)::int AS total FROM stockroom.purchase_orders po
              WHERE po.tenant_id=$1 AND ($2::uuid IS NULL OR po.warehouse_id=$2) AND po.status IN ('confirmed','partially_received')
                AND EXISTS (
                  SELECT 1 FROM stockroom.purchase_order_lines pol
                   WHERE pol.tenant_id=po.tenant_id AND pol.purchase_order_id=po.id
                     AND pol.ordered_quantity>COALESCE((
                       SELECT sum(sdl.quantity) FROM stockroom.purchase_receipt_lines prl
                       JOIN stockroom.stock_document_lines sdl ON sdl.tenant_id=prl.tenant_id AND sdl.id=prl.stock_document_line_id
                       JOIN stockroom.stock_documents sd ON sd.tenant_id=sdl.tenant_id AND sd.id=sdl.document_id
                       WHERE prl.tenant_id=pol.tenant_id AND prl.purchase_order_line_id=pol.id AND sd.document_type='purchase_receipt' AND sd.status='posted'
                     ),0)
                )`,
            [tenantId, locationId]
          );
          result.toReceiveCount = row.total;
          const { rows: items } = await client.query(
            `SELECT pending.pending_lines, po.id,po.order_number,c.name AS party_name,w.name AS warehouse_name,po.expected_on::text AS expected_on
               FROM stockroom.purchase_orders po
               JOIN stockroom.contacts c ON c.tenant_id=po.tenant_id AND c.id=po.supplier_id
               JOIN stockroom.warehouses w ON w.tenant_id=po.tenant_id AND w.id=po.warehouse_id AND w.status='active'
              CROSS JOIN LATERAL (SELECT count(*)::int FROM stockroom.purchase_order_lines pol WHERE pol.tenant_id=po.tenant_id AND pol.purchase_order_id=po.id
                  AND pol.ordered_quantity>COALESCE((SELECT sum(sdl.quantity) FROM stockroom.purchase_receipt_lines prl
                    JOIN stockroom.stock_document_lines sdl ON sdl.tenant_id=prl.tenant_id AND sdl.id=prl.stock_document_line_id
                    JOIN stockroom.stock_documents sd ON sd.tenant_id=sdl.tenant_id AND sd.id=sdl.document_id
                    WHERE prl.tenant_id=pol.tenant_id AND prl.purchase_order_line_id=pol.id AND sd.document_type='purchase_receipt' AND sd.status='posted'),0)) pending(pending_lines)
              WHERE po.tenant_id=$1 AND ($2::uuid IS NULL OR po.warehouse_id=$2) AND po.status IN ('confirmed','partially_received')
                AND pending.pending_lines>0
              ORDER BY po.expected_on NULLS FIRST,po.created_at LIMIT 4`, [tenantId, locationId]
          );
          result.attention.toReceive = items.map((item) => ({ pendingLines: item.pending_lines, id: item.id, number: item.order_number, party: item.party_name, warehouse: item.warehouse_name, date: item.expected_on }));
        }
        if (actor.permissions.has("sales.read")) {
          const { rows: [row] } = await client.query(
            `SELECT count(*)::int AS total FROM stockroom.sales_orders so
              WHERE so.tenant_id=$1 AND ($2::uuid IS NULL OR so.warehouse_id=$2) AND so.status IN ('confirmed','partially_dispatched')
                AND EXISTS (
                  SELECT 1 FROM stockroom.sales_order_lines sol
                   WHERE sol.tenant_id=so.tenant_id AND sol.sales_order_id=so.id
                     AND sol.ordered_quantity>COALESCE((
                       SELECT sum(sdl.quantity) FROM stockroom.dispatch_lines dl
                       JOIN stockroom.stock_document_lines sdl ON sdl.tenant_id=dl.tenant_id AND sdl.id=dl.stock_document_line_id
                       JOIN stockroom.stock_documents sd ON sd.tenant_id=sdl.tenant_id AND sd.id=sdl.document_id
                       WHERE dl.tenant_id=sol.tenant_id AND dl.sales_order_line_id=sol.id AND sd.document_type='dispatch' AND sd.status='posted'
                     ),0)
                )`,
            [tenantId, locationId]
          );
          result.toDispatchCount = row.total;
          const { rows: items } = await client.query(
            `SELECT pending.pending_lines, so.id,so.order_number,c.name AS party_name,w.name AS warehouse_name,so.ordered_on::text AS ordered_on
               FROM stockroom.sales_orders so
               JOIN stockroom.contacts c ON c.tenant_id=so.tenant_id AND c.id=so.customer_id
               JOIN stockroom.warehouses w ON w.tenant_id=so.tenant_id AND w.id=so.warehouse_id AND w.status='active'
              CROSS JOIN LATERAL (SELECT count(*)::int FROM stockroom.sales_order_lines sol WHERE sol.tenant_id=so.tenant_id AND sol.sales_order_id=so.id
                  AND sol.ordered_quantity>COALESCE((SELECT sum(sdl.quantity) FROM stockroom.dispatch_lines dl
                    JOIN stockroom.stock_document_lines sdl ON sdl.tenant_id=dl.tenant_id AND sdl.id=dl.stock_document_line_id
                    JOIN stockroom.stock_documents sd ON sd.tenant_id=sdl.tenant_id AND sd.id=sdl.document_id
                    WHERE dl.tenant_id=sol.tenant_id AND dl.sales_order_line_id=sol.id AND sd.document_type='dispatch' AND sd.status='posted'),0)) pending(pending_lines)
              WHERE so.tenant_id=$1 AND ($2::uuid IS NULL OR so.warehouse_id=$2) AND so.status IN ('confirmed','partially_dispatched')
                AND pending.pending_lines>0
              ORDER BY so.ordered_on,so.created_at LIMIT 4`, [tenantId, locationId]
          );
          result.attention.toDispatch = items.map((item) => ({ pendingLines: item.pending_lines, id: item.id, number: item.order_number, party: item.party_name, warehouse: item.warehouse_name, date: item.ordered_on }));
        }
        if (actor.permissions.has("invoices.read")) {
          const { rows: items } = await client.query(
            `SELECT i.id,i.sales_order_id,i.invoice_number,c.name AS party_name,i.due_on::text AS due_on,
                    greatest(i.total-COALESCE(p.paid,0),0)::numeric(18,2)::text AS balance_due,
                    COALESCE(i.due_on < (now() AT TIME ZONE 'Asia/Kolkata')::date,false) AS overdue
               FROM stockroom.sales_invoices i
               JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id
               JOIN stockroom.contacts c ON c.tenant_id=so.tenant_id AND c.id=so.customer_id
               LEFT JOIN LATERAL (SELECT sum(amount) AS paid FROM stockroom.sales_invoice_payments WHERE tenant_id=i.tenant_id AND invoice_id=i.id AND status='posted') p ON true
              WHERE i.tenant_id=$1 AND ($2::uuid IS NULL OR so.warehouse_id=$2) AND i.status='issued'
                AND i.total>COALESCE(p.paid,0)
              ORDER BY COALESCE(i.due_on < (now() AT TIME ZONE 'Asia/Kolkata')::date,false) DESC,i.due_on NULLS LAST,i.issued_on LIMIT 5`, [tenantId, locationId]
          );
          result.attention.unpaidInvoices = items.map((item) => ({ id: item.id, orderId: item.sales_order_id, number: item.invoice_number, party: item.party_name, balanceDue: item.balance_due, date: item.due_on, overdue: item.overdue }));
        }
        if (allLocations && actor.permissions.has("sales.read")) {
          const { rows } = await client.query(
            `SELECT b.id,b.name,COALESCE(sum(i.total) FILTER (WHERE i.status='issued' AND i.issued_on>=date_trunc('month',current_date)::date AND i.issued_on<(date_trunc('month',current_date)+interval '1 month')::date),0)::numeric(18,2)::text AS sales,
                    (SELECT count(*)::int FROM stockroom.product_warehouse_settings s JOIN stockroom.warehouses sw ON sw.tenant_id=s.tenant_id AND sw.id=s.warehouse_id AND sw.status='active' JOIN stockroom.products sp ON sp.tenant_id=s.tenant_id AND sp.id=s.product_id AND sp.status='active' LEFT JOIN (SELECT tenant_id,warehouse_id,product_id,sum(quantity_on_hand) AS quantity FROM stockroom.stock_balances WHERE tenant_id=$1 GROUP BY tenant_id,warehouse_id,product_id) sb ON sb.tenant_id=s.tenant_id AND sb.warehouse_id=s.warehouse_id AND sb.product_id=s.product_id WHERE s.tenant_id=b.tenant_id AND sw.branch_id=b.id AND COALESCE(sb.quantity,0)<=s.reorder_point) AS low_stock,
                    (SELECT count(*)::int FROM stockroom.purchase_orders po WHERE po.tenant_id=b.tenant_id AND po.status IN ('confirmed','partially_received') AND EXISTS (SELECT 1 FROM stockroom.warehouses pw WHERE pw.tenant_id=po.tenant_id AND pw.id=po.warehouse_id AND pw.branch_id=b.id AND pw.status='active') AND EXISTS (SELECT 1 FROM stockroom.purchase_order_lines pol WHERE pol.tenant_id=po.tenant_id AND pol.purchase_order_id=po.id AND pol.ordered_quantity>COALESCE((SELECT sum(sdl.quantity) FROM stockroom.purchase_receipt_lines prl JOIN stockroom.stock_document_lines sdl ON sdl.tenant_id=prl.tenant_id AND sdl.id=prl.stock_document_line_id JOIN stockroom.stock_documents sd ON sd.tenant_id=sdl.tenant_id AND sd.id=sdl.document_id WHERE prl.tenant_id=pol.tenant_id AND prl.purchase_order_line_id=pol.id AND sd.document_type='purchase_receipt' AND sd.status='posted'),0))) AS to_receive,
                    (SELECT count(*)::int FROM stockroom.sales_orders pending WHERE pending.tenant_id=b.tenant_id AND pending.status IN ('confirmed','partially_dispatched') AND EXISTS (SELECT 1 FROM stockroom.warehouses dw WHERE dw.tenant_id=pending.tenant_id AND dw.id=pending.warehouse_id AND dw.branch_id=b.id AND dw.status='active') AND EXISTS (SELECT 1 FROM stockroom.sales_order_lines sol WHERE sol.tenant_id=pending.tenant_id AND sol.sales_order_id=pending.id AND sol.ordered_quantity>COALESCE((SELECT sum(sdl.quantity) FROM stockroom.dispatch_lines dl JOIN stockroom.stock_document_lines sdl ON sdl.tenant_id=dl.tenant_id AND sdl.id=dl.stock_document_line_id JOIN stockroom.stock_documents sd ON sd.tenant_id=sdl.tenant_id AND sd.id=sdl.document_id WHERE dl.tenant_id=sol.tenant_id AND dl.sales_order_line_id=sol.id AND sd.document_type='dispatch' AND sd.status='posted'),0))) AS to_dispatch
               FROM stockroom.branches b LEFT JOIN stockroom.warehouses w ON w.tenant_id=b.tenant_id AND w.branch_id=b.id AND w.status='active'
               LEFT JOIN stockroom.sales_orders so ON so.tenant_id=w.tenant_id AND so.warehouse_id=w.id
               LEFT JOIN stockroom.sales_invoices i ON i.tenant_id=so.tenant_id AND i.sales_order_id=so.id
              WHERE b.tenant_id=$1 AND b.status='active' GROUP BY b.id,b.name ORDER BY b.name,b.id`, [tenantId]
          );
          result.branches = rows.map((row) => ({ id: row.id, name: row.name, sales: row.sales, lowStock: row.low_stock, toReceive: row.to_receive, toDispatch: row.to_dispatch }));
        }
        if (actor.permissions.has("stock.read")) {
          const { rows } = await client.query(
            `SELECT m.id,m.event_type,m.quantity_delta::text,m.posted_at,p.name AS product_name,w.name AS warehouse_name,b.name AS branch_name,COALESCE(u.display_name,'Team member') AS actor_name
               FROM stockroom.stock_movements m JOIN stockroom.products p ON p.tenant_id=m.tenant_id AND p.id=m.product_id
               JOIN stockroom.warehouses w ON w.tenant_id=m.tenant_id AND w.id=m.warehouse_id JOIN stockroom.branches b ON b.tenant_id=w.tenant_id AND b.id=w.branch_id
               LEFT JOIN stockroom.users u ON u.id=m.actor_id
              WHERE m.tenant_id=$1 AND m.location_type='warehouse' AND ($2::uuid IS NULL OR m.warehouse_id=$2)
              ORDER BY m.posted_at DESC,m.id DESC LIMIT 6`, [tenantId, locationId]
          );
          result.recentActivity = rows.map((row) => ({ id: row.id, event: row.event_type, quantity: row.quantity_delta, product: row.product_name, warehouse: row.warehouse_name, branch: row.branch_name, actor: row.actor_name || "Team member", at: new Date(row.posted_at).toISOString() }));
        }
        return result;
      });
      json(res, 200, { metrics }); return true;
    }

    const categoriesMatch = new RegExp(`^${API}/tenants/(${UUID})/categories$`, "i").exec(path);
    if (categoriesMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const tenantId = categoriesMatch[1].toLowerCase();
      if (method === "GET") {
        for (const key of url.searchParams.keys()) throw new HttpError(400, "validation_failed", { [key]: "Unsupported category filter." });
        const result = await transaction(async (client) => {
          const actor = await tenantAccess(client, session, tenantId, "catalog.read");
          const { rows } = await client.query(
            `SELECT c.id,c.name,c.parent_id,c.status,
                    CASE WHEN c.parent_id IS NULL THEN
                      (SELECT count(*) FROM stockroom.products p
                        LEFT JOIN stockroom.product_categories child ON child.tenant_id=p.tenant_id AND child.id=p.category_id
                       WHERE p.tenant_id=c.tenant_id AND p.status='active' AND (p.category_id=c.id OR child.parent_id=c.id))
                    ELSE (SELECT count(*) FROM stockroom.products p WHERE p.tenant_id=c.tenant_id AND p.category_id=c.id AND p.status='active') END::int AS product_count,
                    (SELECT count(*) FROM stockroom.product_categories child WHERE child.tenant_id=c.tenant_id AND child.parent_id=c.id)::int AS subcategory_count,
                    (SELECT count(*) FROM stockroom.product_categories child WHERE child.tenant_id=c.tenant_id AND child.parent_id=c.id AND child.status='active')::int AS active_subcategory_count
               FROM stockroom.product_categories c
              WHERE c.tenant_id=$1
              ORDER BY (c.parent_id IS NOT NULL),lower(c.name),c.id`, [tenantId]
          );
          return { categories: rows.map(productCategoryResponse), canManage: actor.permissions.has("catalog.manage") };
        });
        json(res, 200, result); return true;
      }
      if (method === "POST") {
        await requireCsrf(req, session);
        const body = await readJson(req);
        requireKeys(body, ["name"], ["parentId"]);
        const name = typeof body.name === "string" ? body.name.trim() : "";
        const parentId = body.parentId == null ? null : typeof body.parentId === "string" && new RegExp(`^${UUID}$`, "i").test(body.parentId) ? body.parentId.toLowerCase() : undefined;
        const fields = {};
        if (!name || [...name].length > 200 || /[\u0000-\u001f\u007f]/u.test(name)) fields.name = "Enter a category name between 1 and 200 characters.";
        if (parentId === undefined) fields.parentId = "Choose a valid top-level category.";
        if (Object.keys(fields).length) throw new HttpError(400, "validation_failed", fields);
        try {
          const category = await transaction(async (client) => {
            await tenantAccess(client, session, tenantId, "catalog.manage");
            if (parentId) {
              const { rows: [parent] } = await client.query("SELECT id,parent_id,status FROM stockroom.product_categories WHERE tenant_id=$1 AND id=$2 FOR SHARE", [tenantId, parentId]);
              if (!parent || parent.parent_id || parent.status !== "active") throw new HttpError(400, "validation_failed", { parentId: "Choose an active top-level category." });
            }
            const { rows: [row] } = await client.query(
              `INSERT INTO stockroom.product_categories(tenant_id,parent_id,name) VALUES ($1,$2,$3)
               RETURNING id,name,parent_id,status`, [tenantId, parentId, name]
            );
            await auditLocation(client, req, tenantId, session.user_id, "product_category.created", "product_category", row.id, { name: row.name, parentId: row.parent_id });
            return productCategoryResponse(row);
          });
          json(res, 201, { category }); return true;
        } catch (error) {
          if (error.code === "23505" && error.constraint === "product_categories_sibling_name_uq") throw new HttpError(409, "category_conflict");
          throw error;
        }
      }
      throw new HttpError(405, "method_not_allowed");
    }

    const categoryMatch = new RegExp(`^${API}/tenants/(${UUID})/categories/(${UUID})$`, "i").exec(path);
    if (method === "PATCH" && categoryMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req);
      requireKeys(body, ["name", "parentId", "status"]);
      const tenantId = categoryMatch[1].toLowerCase(); const categoryId = categoryMatch[2].toLowerCase();
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const parentId = body.parentId === null ? null : typeof body.parentId === "string" && new RegExp(`^${UUID}$`, "i").test(body.parentId) ? body.parentId.toLowerCase() : undefined;
      const fields = {};
      if (!name || [...name].length > 200 || /[\u0000-\u001f\u007f]/u.test(name)) fields.name = "Enter a category name between 1 and 200 characters.";
      if (parentId === undefined) fields.parentId = "Choose a valid top-level category or no parent.";
      if (!["active", "archived"].includes(body.status)) fields.status = "Choose active or archived.";
      if (Object.keys(fields).length) throw new HttpError(400, "validation_failed", fields);
      try {
        const category = await transaction(async (client) => {
          await tenantAccess(client, session, tenantId, "catalog.manage");
          const { rows: [current] } = await client.query("SELECT id,parent_id,status FROM stockroom.product_categories WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, categoryId]);
          if (!current) throw new HttpError(404, "not_found");
          if (parentId) {
            if (parentId === categoryId) throw new HttpError(400, "validation_failed", { parentId: "A category cannot be its own parent." });
            const { rows: [parent] } = await client.query("SELECT id,parent_id,status FROM stockroom.product_categories WHERE tenant_id=$1 AND id=$2 FOR SHARE", [tenantId, parentId]);
            if (!parent || parent.parent_id || parent.status !== "active") throw new HttpError(400, "validation_failed", { parentId: "Choose an active top-level category." });
          }
          if (parentId && !current.parent_id) {
            const { rows: [children] } = await client.query("SELECT count(*)::int AS count FROM stockroom.product_categories WHERE tenant_id=$1 AND parent_id=$2", [tenantId, categoryId]);
            if (children.count) throw new HttpError(409, "category_has_subcategories");
          }
          if (body.status === "active" && parentId) {
            const { rows: [parent] } = await client.query("SELECT status FROM stockroom.product_categories WHERE tenant_id=$1 AND id=$2", [tenantId, parentId]);
            if (parent?.status !== "active") throw new HttpError(400, "validation_failed", { status: "Reactivate the parent category first." });
          }
          if (body.status === "archived") {
            const { rows: [usage] } = await client.query(
              `SELECT EXISTS(SELECT 1 FROM stockroom.products p WHERE p.tenant_id=$1 AND p.status='active' AND
                       (p.category_id=$2 OR EXISTS(SELECT 1 FROM stockroom.product_categories child WHERE child.tenant_id=$1 AND child.parent_id=$2 AND child.id=p.category_id))) AS has_products,
                      EXISTS(SELECT 1 FROM stockroom.product_categories child WHERE child.tenant_id=$1 AND child.parent_id=$2 AND child.status='active') AS has_active_children`,
              [tenantId, categoryId]
            );
            if (usage.has_products) throw new HttpError(409, "category_in_use");
            if (usage.has_active_children) throw new HttpError(409, "category_has_subcategories");
          }
          const { rows: [row] } = await client.query(
            `UPDATE stockroom.product_categories SET name=$3,parent_id=$4,status=$5,updated_at=now()
              WHERE tenant_id=$1 AND id=$2 RETURNING id,name,parent_id,status`,
            [tenantId, categoryId, name, parentId, body.status]
          );
          await auditLocation(client, req, tenantId, session.user_id, "product_category.updated", "product_category", categoryId, { name: row.name, parentId: row.parent_id, status: row.status });
          return productCategoryResponse(row);
        });
        json(res, 200, { category }); return true;
      } catch (error) {
        if (error.code === "23505" && error.constraint === "product_categories_sibling_name_uq") throw new HttpError(409, "category_conflict");
        throw error;
      }
    }

    const productMatch = new RegExp(`^${API}/tenants/(${UUID})/products/(${UUID})$`, "i").exec(path);
    if ((method === "PUT" || method === "DELETE") && productMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const tenantId = productMatch[1].toLowerCase(); const productId = productMatch[2].toLowerCase();
      if (method === "DELETE") {
        await transaction(async (client) => {
          await tenantAccess(client, session, tenantId, "catalog.manage");
          const { rows: [current] } = await client.query("SELECT id,status FROM stockroom.products WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, productId]);
          if (!current) throw new HttpError(404, "not_found");
          if (current.status === "archived") return;
          const { rows: [usage] } = await client.query(
            `SELECT
                EXISTS(SELECT 1 FROM stockroom.stock_balances WHERE tenant_id=$1 AND product_id=$2 AND quantity_on_hand>0) OR
                EXISTS(SELECT 1 FROM stockroom.stock_condition_balances WHERE tenant_id=$1 AND product_id=$2 AND quantity_on_hand>0) AS has_stock,
               EXISTS(SELECT 1 FROM stockroom.purchase_order_lines l JOIN stockroom.purchase_orders o ON o.tenant_id=l.tenant_id AND o.id=l.purchase_order_id WHERE l.tenant_id=$1 AND l.product_id=$2 AND o.status IN ('draft','confirmed','partially_received')) OR
               EXISTS(SELECT 1 FROM stockroom.sales_order_lines l JOIN stockroom.sales_orders o ON o.tenant_id=l.tenant_id AND o.id=l.sales_order_id WHERE l.tenant_id=$1 AND l.product_id=$2 AND o.status IN ('draft','confirmed','partially_dispatched')) OR
               EXISTS(SELECT 1 FROM stockroom.stock_reservations WHERE tenant_id=$1 AND product_id=$2 AND status='active') OR
               EXISTS(SELECT 1 FROM stockroom.stock_document_lines l JOIN stockroom.stock_documents d ON d.tenant_id=l.tenant_id AND d.id=l.document_id WHERE l.tenant_id=$1 AND l.product_id=$2 AND d.document_type='transfer' AND d.status IN ('draft','partially_shipped','in_transit','partially_received')) OR
               EXISTS(SELECT 1 FROM stockroom.stock_document_lines l JOIN stockroom.stock_counts c ON c.tenant_id=l.tenant_id AND c.stock_document_id=l.document_id WHERE l.tenant_id=$1 AND l.product_id=$2 AND c.count_status IN ('in_progress','submitted')) AS has_open_orders`,
            [tenantId, productId]
          );
          if (usage.has_stock) throw new HttpError(409, "product_has_stock");
          if (usage.has_open_orders) throw new HttpError(409, "product_has_open_orders");
          await client.query("UPDATE stockroom.products SET status='archived',updated_at=now() WHERE tenant_id=$1 AND id=$2", [tenantId, productId]);
          await auditLocation(client, req, tenantId, session.user_id, "product.archived", "product", productId, {});
        });
        json(res, 200, { productId, archived: true }); return true;
      }

      const body = await readJson(req);
      requireKeys(body, ["sku", "name", "unit", "trackBatches"], ["taxTreatment", "hsnCode", "gstRate", "cess", "warehouseId", "reorderPoint", "categoryId"]);
      const sku = typeof body.sku === "string" ? body.sku.trim().toUpperCase() : "";
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const unitName = typeof body.unit === "string" ? normalizedUnitName(body.unit) : "";
      const fields = {};
      if (!/^[A-Z0-9][A-Z0-9._/-]{0,79}$/.test(sku)) fields.sku = "Use 1 to 80 letters, digits, dots, dashes, underscores, or slashes for the SKU.";
      if (!name || [...name].length > 150 || /[\u0000-\u001f\u007f]/u.test(name)) fields.name = "Enter a product name between 1 and 150 characters.";
      if (!validUnitName(unitName)) fields.unit = "Choose a valid base unit from this workspace.";
      if (typeof body.trackBatches !== "boolean") fields.trackBatches = "Choose whether this product tracks batches.";
      if (body.categoryId !== undefined && body.categoryId !== null && (typeof body.categoryId !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.categoryId))) fields.categoryId = "Choose a valid category or leave it unassigned.";
      const treatment = body.taxTreatment == null ? null : body.taxTreatment;
      const treatments = new Set(["taxable", "exempt", "nil-rated", "non-gst"]);
      const validRate = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;
      if (treatment !== null && !treatments.has(treatment)) fields.taxTreatment = "Choose a supported tax treatment.";
      if (treatment === "taxable" && !validRate(body.gstRate)) fields.gstRate = "Enter a GST rate from 0 to 100 with up to 2 decimal places.";
      else if (body.gstRate !== undefined && (treatment !== "taxable" || !validRate(body.gstRate))) fields.gstRate = "GST rate is only allowed for taxable products.";
      if (body.cess !== undefined && (treatment !== "taxable" || !validRate(body.cess))) fields.cess = "Cess is only allowed for taxable products and must be from 0 to 100 with up to 2 decimal places.";
      if (body.hsnCode != null && (typeof body.hsnCode !== "string" || !/^\d{2,8}$/.test(body.hsnCode))) fields.hsnCode = "HSN must contain 2 to 8 digits.";
      const hasReorderPointUpdate = body.warehouseId !== undefined || body.reorderPoint !== undefined;
      if (hasReorderPointUpdate && (typeof body.warehouseId !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.warehouseId))) fields.warehouseId = "Choose an active warehouse for the low-stock alert.";
      if (hasReorderPointUpdate && body.reorderPoint !== null && (typeof body.reorderPoint !== "number" || !Number.isFinite(body.reorderPoint) || body.reorderPoint < 0 || body.reorderPoint > 999999999999999 || Math.abs(body.reorderPoint * 1000 - Math.round(body.reorderPoint * 1000)) >= 1e-7)) fields.reorderPoint = "Enter a threshold from 0 to 999999999999999 with up to 3 decimal places, or leave it empty to clear it.";
      if (Object.keys(fields).length) throw new HttpError(400, "validation_failed", fields);
      try {
        const product = await transaction(async (client) => {
          const actor = await tenantAccess(client, session, tenantId, "catalog.manage");
          const { rows: [current] } = await client.query("SELECT id,unit_id,track_batches,category_id FROM stockroom.products WHERE tenant_id=$1 AND id=$2 AND status='active' FOR UPDATE", [tenantId, productId]);
          if (!current) throw new HttpError(404, "not_found");
          const unit = await findUnit(client, tenantId, unitName);
          if (!unit) throw new HttpError(400, "validation_failed", { unit: "Choose an existing base unit from this workspace." });
          if (body.categoryId) {
            const { rows: [category] } = await client.query("SELECT id,parent_id,status FROM stockroom.product_categories WHERE tenant_id=$1 AND id=$2 FOR SHARE", [tenantId, body.categoryId.toLowerCase()]);
            if (!category || category.status !== "active") throw new HttpError(400, "validation_failed", { categoryId: "Choose an active category or subcategory." });
            if (category.parent_id) {
              const { rows: [parent] } = await client.query("SELECT status FROM stockroom.product_categories WHERE tenant_id=$1 AND id=$2 FOR SHARE", [tenantId, category.parent_id]);
              if (parent?.status !== "active") throw new HttpError(400, "validation_failed", { categoryId: "Choose a subcategory whose parent is active." });
            }
          }
          if (hasReorderPointUpdate) await warehouseAccess(client, tenantId, actor, body.warehouseId);
          if ((current.unit_id !== unit.id || current.track_batches !== body.trackBatches)) {
            const { rows: [history] } = await client.query(
              `SELECT EXISTS(SELECT 1 FROM stockroom.stock_balances WHERE tenant_id=$1 AND product_id=$2) OR
                      EXISTS(SELECT 1 FROM stockroom.product_batches WHERE tenant_id=$1 AND product_id=$2) OR
                      EXISTS(SELECT 1 FROM stockroom.stock_document_lines WHERE tenant_id=$1 AND product_id=$2) OR
                      EXISTS(SELECT 1 FROM stockroom.purchase_order_lines WHERE tenant_id=$1 AND product_id=$2) OR
                      EXISTS(SELECT 1 FROM stockroom.sales_order_lines WHERE tenant_id=$1 AND product_id=$2) AS has_history`,
              [tenantId, productId]
            );
            if (history.has_history) throw new HttpError(409, "product_has_history");
          }
          const { rows: [row] } = await client.query(
          `UPDATE stockroom.products SET sku=$3,name=$4,unit_id=$5,track_batches=$6,tax_treatment=$7,hsn_code=$8,gst_rate=$9,cess_rate=$10,
                 category_id=CASE WHEN $12::boolean THEN $11::uuid ELSE category_id END,
                 category=CASE WHEN $12::boolean THEN NULL ELSE category END,updated_at=now()
              WHERE tenant_id=$1 AND id=$2 AND status='active'
              RETURNING id,sku,name,unit_id,tax_treatment,hsn_code,gst_rate,cess_rate,track_batches,category_id`,
            [tenantId, productId, sku, name, unit.id, body.trackBatches, treatment, body.hsnCode || null, body.gstRate ?? null, body.cess ?? null, body.categoryId === undefined ? current.category_id : body.categoryId, body.categoryId !== undefined]
          );
          const { rows: [category] } = await client.query(
            `SELECT c.name AS category_name,parent.name AS parent_category_name
               FROM stockroom.product_categories c LEFT JOIN stockroom.product_categories parent ON parent.tenant_id=c.tenant_id AND parent.id=c.parent_id
              WHERE c.tenant_id=$1 AND c.id=$2`, [tenantId, row.category_id]
          );
          if (hasReorderPointUpdate) {
            if (body.reorderPoint === null) await client.query("DELETE FROM stockroom.product_warehouse_settings WHERE tenant_id=$1 AND product_id=$2 AND warehouse_id=$3", [tenantId, productId, body.warehouseId]);
            else await client.query(
              `INSERT INTO stockroom.product_warehouse_settings(tenant_id,product_id,warehouse_id,reorder_point)
               VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id,product_id,warehouse_id)
               DO UPDATE SET reorder_point=EXCLUDED.reorder_point,updated_at=now()`,
              [tenantId, productId, body.warehouseId, body.reorderPoint]
            );
          }
          await auditLocation(client, req, tenantId, session.user_id, "product.updated", "product", productId, { sku, name, unit: unit.name, ...(body.categoryId !== undefined ? { categoryId: row.category_id } : {}), ...(hasReorderPointUpdate ? { warehouseId: body.warehouseId, reorderPoint: body.reorderPoint } : {}) });
          return productResponse({ ...row, ...category, unit: unit.name });
        });
        json(res, 200, { product }); return true;
      } catch (error) {
        if (error.code === "23505" && error.constraint === "products_sku_uq") throw new HttpError(409, "sku_conflict");
        throw error;
      }
    }

    const productTaxMatch = new RegExp(`^${API}/tenants/(${UUID})/products/(${UUID})/tax$`, "i").exec(path);
    if (method === "PUT" && productTaxMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const input = productTaxSettingsInput(await readJson(req)); const tenantId = productTaxMatch[1].toLowerCase(); const productId = productTaxMatch[2].toLowerCase();
      const product = await transaction(async (client) => {
        await tenantAccess(client, session, tenantId, "catalog.manage");
        const { rows: [row] } = await client.query(`UPDATE stockroom.products SET tax_treatment=$3,hsn_code=$4,gst_rate=$5,cess_rate=$6
          WHERE tenant_id=$1 AND id=$2 AND status='active'
          RETURNING id,sku,name,unit_id,tax_treatment,hsn_code,gst_rate,cess_rate,track_batches`,
          [tenantId, productId, input.treatment, input.hsnCode, input.gstRate, input.cess]);
        if (!row) throw new HttpError(404, "not_found");
        const { rows: [unit] } = await client.query("SELECT name FROM stockroom.units WHERE id=$1", [row.unit_id]);
        await auditLocation(client, req, tenantId, session.user_id, "product.tax_settings_updated", "product", productId, { taxTreatment: input.treatment, hsnCode: input.hsnCode, gstRate: input.gstRate, cess: input.cess });
        return productResponse({ ...row, unit: unit.name });
      });
      json(res, 200, { product }); return true;
    }

    const productsMatch = new RegExp(`^${API}/tenants/(${UUID})/products$`, "i").exec(path);
    if ((method === "GET" || method === "POST") && productsMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const tenantId = productsMatch[1];
      if (method === "GET") {
        const exporting = csvRequested(url);
        if (exporting) {
          for (const key of url.searchParams.keys()) {
            if (!["format", "q", "category"].includes(key) || url.searchParams.getAll(key).length !== 1) {
              throw new HttpError(400, "validation_failed");
            }
          }
          const q = (url.searchParams.get("q") || "").trim();
          const category = url.searchParams.get("category") || "all";
          if ([...q].length > 150 || /[\u0000-\u001f\u007f]/u.test(q) ||
              (!["all", "uncategorized"].includes(category) && !new RegExp("^" + UUID + "$", "i").test(category))) {
            throw new HttpError(400, "validation_failed");
          }
          const rows = await transaction(async (client) => {
            const actor = await tenantAccess(client, session, tenantId, "catalog.read");
            if (!actor.permissions.has("exports.create")) throw new HttpError(404, "not_found");
            const result = await client.query(
              `SELECT p.sku,p.name,u.name AS unit,c.name AS category,parent.name AS parent,p.status
                 FROM stockroom.products p JOIN stockroom.units u ON u.id=p.unit_id
                 LEFT JOIN stockroom.product_categories c ON c.tenant_id=p.tenant_id AND c.id=p.category_id
                 LEFT JOIN stockroom.product_categories parent ON parent.tenant_id=c.tenant_id AND parent.id=c.parent_id
                WHERE p.tenant_id=$1 AND p.status='active'
                  AND strpos(lower(concat(p.name,' ',p.sku,' ',parent.name,' ',c.name)),lower($2))>0
                  AND ($3='all' OR ($3='uncategorized' AND p.category_id IS NULL) OR c.id::text=$3 OR c.parent_id::text=$3)
                ORDER BY p.name,p.id LIMIT $4`, [tenantId, q, category.toLowerCase(), EXPORT_LIMIT + 1]
            );
            return result.rows;
          });
          exportRows(res, "products", ["SKU", "Name", "Category", "Base unit", "Status"], rows,
            (row) => [row.sku, row.name, [row.parent, row.category].filter(Boolean).join(" / "), row.unit, row.status]);
          return true;
        }
        const catalog = await transaction(async (client) => {
          const actor = await tenantAccess(client, session, tenantId, "catalog.read");
          const { rows } = await client.query(
            `SELECT p.id,p.sku,p.name,u.name AS unit,p.tax_treatment,p.hsn_code,
                    p.gst_rate,p.cess_rate,p.track_batches,p.category_id,
                    c.name AS category_name,parent.name AS parent_category_name,p.category
               FROM stockroom.products p
               JOIN stockroom.units u ON u.id=p.unit_id
               LEFT JOIN stockroom.product_categories c ON c.tenant_id=p.tenant_id AND c.id=p.category_id
               LEFT JOIN stockroom.product_categories parent ON parent.tenant_id=c.tenant_id AND parent.id=c.parent_id
              WHERE p.tenant_id=$1 AND p.status='active'
              ORDER BY p.name,p.id`, [tenantId]
          );
          const stocks = actor.permissions.has("stock.read") ? await client.query(
            `SELECT b.product_id,b.warehouse_id,sum(b.quantity)::text AS quantity
               FROM (SELECT tenant_id,warehouse_id,product_id,quantity_on_hand AS quantity FROM stockroom.stock_balances
                     UNION ALL SELECT tenant_id,warehouse_id,product_id,quantity_on_hand AS quantity FROM stockroom.stock_condition_balances) b
               JOIN stockroom.warehouses w ON w.tenant_id=b.tenant_id AND w.id=b.warehouse_id
              WHERE b.tenant_id=$1 AND ($2::boolean OR
                EXISTS (SELECT 1 FROM stockroom.membership_branch_scopes s WHERE s.membership_id=$3 AND s.branch_id=w.branch_id) OR
                EXISTS (SELECT 1 FROM stockroom.membership_warehouse_scopes s WHERE s.membership_id=$3 AND s.warehouse_id=w.id))
              GROUP BY b.product_id,b.warehouse_id`, [tenantId, ["tenant_owner", "administrator"].includes(actor.role), actor.membership_id]
          ) : { rows: [] };
          const reorderPoints = actor.permissions.has("stock.read") || actor.permissions.has("catalog.manage") ? await client.query(
            `SELECT s.product_id,s.warehouse_id,s.reorder_point::text
               FROM stockroom.product_warehouse_settings s
               JOIN stockroom.warehouses w ON w.tenant_id=s.tenant_id AND w.id=s.warehouse_id AND w.status='active'
               JOIN stockroom.branches b ON b.tenant_id=w.tenant_id AND b.id=w.branch_id AND b.status='active'
              WHERE s.tenant_id=$1 AND ($2::boolean OR
                EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes ms WHERE ms.tenant_id=w.tenant_id AND ms.membership_id=$3 AND ms.branch_id=w.branch_id) OR
                EXISTS(SELECT 1 FROM stockroom.membership_warehouse_scopes ms WHERE ms.tenant_id=w.tenant_id AND ms.membership_id=$3 AND ms.warehouse_id=w.id))`,
            [tenantId, ["tenant_owner", "administrator"].includes(actor.role), actor.membership_id]
          ) : { rows: [] };
          const products = rows.map((product) => ({
            ...productResponse(product),
            stockByLocation: stocks.rows.filter((stock) => stock.product_id === product.id).map((stock) => ({
              id: `${product.id}:${stock.warehouse_id}`, productId: product.id, warehouseId: stock.warehouse_id, quantity: Number(stock.quantity),
            })),
            reorderPointsByLocation: reorderPoints.rows.filter((setting) => setting.product_id === product.id).map((setting) => ({ warehouseId: setting.warehouse_id, reorderPoint: Number(setting.reorder_point) })),
          }));
          const { rows: units } = await client.query(
            "SELECT name,allows_fraction AS \"allowsFraction\" FROM stockroom.units WHERE tenant_id IS NULL OR tenant_id=$1 ORDER BY tenant_id NULLS FIRST,name",
            [tenantId]
          );
          return { products, units };
        });
        json(res, 200, catalog);
        return true;
      }

      await requireCsrf(req, session);
      const body = await readJson(req);
      requireKeys(body, ["sku", "name", "unit", "trackBatches"], ["taxTreatment", "hsnCode", "gstRate", "cess", "categoryId"]);
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const sku = typeof body.sku === "string" ? body.sku.trim().toUpperCase() : "";
      const fields = {};
      if (!/^SKU-[A-F0-9]{16}$/.test(sku)) fields.sku = "Refresh the form and try again.";
      if (!name || [...name].length > 150 || /[\u0000-\u001f\u007f]/u.test(name)) fields.name = "Enter a product name between 1 and 150 characters.";
      const unitName = typeof body.unit === "string" ? normalizedUnitName(body.unit) : "";
      if (!validUnitName(unitName)) fields.unit = "Choose a valid base unit from this workspace.";
      if (typeof body.trackBatches !== "boolean") fields.trackBatches = "Choose whether this product tracks batches.";
      const categoryId = body.categoryId == null ? null : typeof body.categoryId === "string" && new RegExp(`^${UUID}$`, "i").test(body.categoryId) ? body.categoryId.toLowerCase() : undefined;
      if (categoryId === undefined) fields.categoryId = "Choose a valid category or leave it unassigned.";
      const taxTreatments = new Set(["taxable", "exempt", "nil-rated", "non-gst"]);
      const treatment = body.taxTreatment === undefined ? null : body.taxTreatment;
      if (treatment !== null && !taxTreatments.has(treatment)) fields.taxTreatment = "Choose a supported tax treatment.";
      const validRate = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;
      const gstRate = body.gstRate;
      const cess = body.cess;
      if (treatment === "taxable" && !validRate(gstRate)) fields.gstRate = "Enter a GST rate from 0 to 100 with up to 2 decimal places.";
      else if (gstRate !== undefined && (treatment !== "taxable" || !validRate(gstRate))) fields.gstRate = "GST rate is only allowed for taxable products.";
      if (cess !== undefined && (treatment !== "taxable" || !validRate(cess))) fields.cess = "Cess is only allowed for taxable products and must be from 0 to 100 with up to 2 decimal places.";
      if (body.hsnCode !== undefined && (typeof body.hsnCode !== "string" || !/^\d{2,8}$/.test(body.hsnCode))) fields.hsnCode = "HSN must contain 2 to 8 digits.";
      if (Object.keys(fields).length) throw new HttpError(400, "validation_failed", fields);
      let created;
      try {
        created = await transaction(async (client) => {
          await tenantAccess(client, session, tenantId, "catalog.manage");
          await lockLocationTenant(client, tenantId);
          const unitRow = await findUnit(client, tenantId, unitName);
          if (!unitRow) throw new HttpError(400, "validation_failed", { unit: "Choose an existing base unit from this workspace." });
          if (categoryId) {
            const { rows: [category] } = await client.query("SELECT id,parent_id,status FROM stockroom.product_categories WHERE tenant_id=$1 AND id=$2 FOR SHARE", [tenantId, categoryId]);
            if (!category || category.status !== "active") throw new HttpError(400, "validation_failed", { categoryId: "Choose an active category or subcategory." });
            if (category.parent_id) {
              const { rows: [parent] } = await client.query("SELECT status FROM stockroom.product_categories WHERE tenant_id=$1 AND id=$2 FOR SHARE", [tenantId, category.parent_id]);
              if (parent?.status !== "active") throw new HttpError(400, "validation_failed", { categoryId: "Choose a subcategory whose parent is active." });
            }
          }
          const { rowCount: duplicateSku } = await client.query("SELECT 1 FROM stockroom.products WHERE tenant_id=$1 AND lower(sku)=lower($2)", [tenantId, sku]);
          if (!duplicateSku) await requireCapacity(client, tenantId, "activeProducts");
          const { rows: [product] } = await client.query(
            `INSERT INTO stockroom.products(tenant_id,sku,name,unit_id,tax_treatment,hsn_code,gst_rate,cess_rate,track_batches,category_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
             ON CONFLICT (tenant_id,lower(sku)) DO NOTHING
             RETURNING id,sku,name,unit_id,tax_treatment,hsn_code,gst_rate,cess_rate,track_batches,category_id`,
            [tenantId, sku, name, unitRow.id, treatment, body.hsnCode || null, gstRate ?? null, cess ?? null, body.trackBatches, categoryId]
          );
          if (!product) {
            const { rows: [existing] } = await client.query(
              `SELECT p.id,p.sku,p.name,u.name AS unit,p.tax_treatment,p.hsn_code,p.gst_rate,p.cess_rate,p.track_batches,p.category_id,
                      c.name AS category_name,parent.name AS parent_category_name,p.category
                 FROM stockroom.products p JOIN stockroom.units u ON u.id=p.unit_id
                 LEFT JOIN stockroom.product_categories c ON c.tenant_id=p.tenant_id AND c.id=p.category_id
                 LEFT JOIN stockroom.product_categories parent ON parent.tenant_id=c.tenant_id AND parent.id=c.parent_id
                WHERE p.tenant_id=$1 AND lower(p.sku)=lower($2) AND p.status='active'`, [tenantId, sku]
            );
            const existingRate = existing?.gst_rate == null ? null : Number(existing.gst_rate);
            const existingCess = existing?.cess_rate == null ? null : Number(existing.cess_rate);
            if (existing && existing.name === name && existing.unit === unitRow.name && existing.track_batches === body.trackBatches && existing.category_id === categoryId &&
              existing.tax_treatment === treatment && existing.hsn_code === (body.hsnCode || null) &&
              existingRate === (gstRate ?? null) && existingCess === (cess ?? null)) return productResponse(existing);
            throw new HttpError(409, "sku_conflict");
          }
          await client.query(
            `INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,request_id,summary)
             VALUES ($1,$2,'product.created','product',$3,$4,$5::jsonb)`,
            [tenantId, session.user_id, product.id, req.requestId || null, JSON.stringify({ sku: product.sku, name: product.name })]
          );
          const { rows: [category] } = await client.query(
            `SELECT c.name AS category_name,parent.name AS parent_category_name
               FROM stockroom.product_categories c LEFT JOIN stockroom.product_categories parent ON parent.tenant_id=c.tenant_id AND parent.id=c.parent_id
              WHERE c.tenant_id=$1 AND c.id=$2`, [tenantId, product.category_id]
          );
          return productResponse({ ...product, ...category, unit: unitRow.name });
        });
      } catch (error) {
        if (error.code === "23505" && error.constraint === "products_sku_uq") throw new HttpError(409, "sku_conflict");
        throw error;
      }
      json(res, 201, { product: created });
      return true;
    }

    const productImportMatch = new RegExp(`^${API}/tenants/(${UUID})/products/import$`, "i").exec(path);
    if (method === "POST" && productImportMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req, false, 512 * 1024);
      requireKeys(body, ["idempotencyKey", "rows"], ["unitDefinitions"]);
      const tenantId = productImportMatch[1].toLowerCase();
      if (typeof body.idempotencyKey !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.idempotencyKey)) throw new HttpError(400, "validation_failed", { idempotencyKey: "Reload the import and try again." });
      if (!Array.isArray(body.rows) || body.rows.length < 1 || body.rows.length > 250) throw new HttpError(400, "validation_failed", { rows: "Import between 1 and 250 products per file." });
      const idempotencyKey = body.idempotencyKey.toLowerCase();
      const treatments = new Set(["taxable", "exempt", "nil-rated", "non-gst"]);
      const errors = {};
      const seenSkus = new Set();
      const suppliedUnitDefinitions = body.unitDefinitions ?? [];
      if (!Array.isArray(suppliedUnitDefinitions) || suppliedUnitDefinitions.length > 100) throw new HttpError(400, "validation_failed", { unitDefinitions: "Provide no more than 100 custom unit definitions." });
      const unitDefinitions = new Map();
      suppliedUnitDefinitions.forEach((definition, index) => {
        const prefix = `unitDefinitions.${index}.`;
        if (!definition || typeof definition !== "object" || Array.isArray(definition) || Object.keys(definition).some((key) => !["name", "allowsFraction"].includes(key))) {
          errors[`${prefix}name`] = "Each custom unit needs a name and quantity rule.";
          return;
        }
        const name = typeof definition.name === "string" ? normalizedUnitName(definition.name) : "";
        if (!validUnitName(name) || Object.hasOwn(STANDARD_UNIT_CODES, name)) errors[`${prefix}name`] = "Use a new unit name up to 40 characters; built-in units need no definition.";
        if (typeof definition.allowsFraction !== "boolean") errors[`${prefix}allowsFraction`] = "Choose whether quantities can be fractional.";
        const key = name.toLocaleLowerCase("en-US");
        if (unitDefinitions.has(key)) errors[`${prefix}name`] = "Each custom unit can only be defined once.";
        else unitDefinitions.set(key, { name, allowsFraction: definition.allowsFraction });
      });
      const rows = body.rows.map((value, index) => {
        const prefix = `rows.${index}.`;
        if (!value || typeof value !== "object" || Array.isArray(value)) { errors[`${prefix}row`] = "Each row must be a product object."; return null; }
        const allowed = new Set(["sku", "name", "unit", "trackBatches", "categoryName", "subcategoryName", "taxTreatment", "hsnCode", "gstRate", "cess"]);
        if (Object.keys(value).some((key) => !allowed.has(key))) errors[`${prefix}row`] = "This row contains an unsupported column.";
        const name = typeof value.name === "string" ? value.name.trim() : "";
        const unit = typeof value.unit === "string" ? normalizedUnitName(value.unit) : "";
        const skuInput = value.sku == null ? "" : typeof value.sku === "string" ? value.sku.trim().toUpperCase() : "!invalid!";
        const categoryName = value.categoryName == null ? "" : typeof value.categoryName === "string" ? value.categoryName.trim() : "!invalid!";
        const subcategoryName = value.subcategoryName == null ? "" : typeof value.subcategoryName === "string" ? value.subcategoryName.trim() : "!invalid!";
        const taxTreatment = value.taxTreatment == null || value.taxTreatment === "" ? null : value.taxTreatment;
        const hsnCode = value.hsnCode == null || value.hsnCode === "" ? null : value.hsnCode;
        const gstRate = value.gstRate == null || value.gstRate === "" ? null : value.gstRate;
        const cess = value.cess == null || value.cess === "" ? null : value.cess;
        if (!name || [...name].length > 150 || /[\u0000-\u001f\u007f]/u.test(name)) errors[`${prefix}name`] = "Enter a product name between 1 and 150 characters.";
        if (!validUnitName(unit)) errors[`${prefix}unit`] = "Choose a base unit or set a default unit for blank rows.";
        if (typeof value.trackBatches !== "boolean") errors[`${prefix}trackBatches`] = "Choose whether this product tracks batches.";
        if (skuInput && !/^[A-Z0-9][A-Z0-9._/-]{0,79}$/.test(skuInput)) errors[`${prefix}sku`] = "Use 1 to 80 letters, numbers, dots, dashes, underscores, or slashes for a SKU. Leave it blank to generate one.";
        if (categoryName === "!invalid!" || subcategoryName === "!invalid!" || [...categoryName].length > 200 || [...subcategoryName].length > 200 || /[\u0000-\u001f\u007f]/u.test(categoryName) || /[\u0000-\u001f\u007f]/u.test(subcategoryName)) errors[`${prefix}categoryName`] = "Enter valid category names up to 200 characters.";
        if (subcategoryName && !categoryName) errors[`${prefix}subcategoryName`] = "Choose a top-level category for this subcategory.";
        if (taxTreatment !== null && !treatments.has(taxTreatment)) errors[`${prefix}taxTreatment`] = "Choose a supported tax treatment.";
        const validRate = (rate) => typeof rate === "number" && Number.isFinite(rate) && rate >= 0 && rate <= 100 && Math.abs(rate * 100 - Math.round(rate * 100)) < 1e-8;
        if (taxTreatment === "taxable" && !validRate(gstRate)) errors[`${prefix}gstRate`] = "Taxable products need a GST rate from 0 to 100 with up to 2 decimal places.";
        else if (gstRate !== null && (taxTreatment !== "taxable" || !validRate(gstRate))) errors[`${prefix}gstRate`] = "GST rate is only allowed for taxable products.";
        if (cess !== null && (taxTreatment !== "taxable" || !validRate(cess))) errors[`${prefix}cess`] = "Cess is only allowed for taxable products and must be from 0 to 100.";
        if (hsnCode !== null && (typeof hsnCode !== "string" || !/^\d{2,8}$/.test(hsnCode))) errors[`${prefix}hsnCode`] = "HSN must contain 2 to 8 digits.";
        const normalized = { sku: skuInput, name, unit, trackBatches: value.trackBatches, categoryName, subcategoryName, taxTreatment, hsnCode, gstRate, cess };
        return normalized;
      });
      if (Object.keys(errors).length) throw new HttpError(400, "validation_failed", errors);
      const normalizedRows = rows;
      const usedUnitNames = new Set(normalizedRows.map((row) => row.unit.toLocaleLowerCase("en-US")));
      for (const [key] of unitDefinitions) if (!usedUnitNames.has(key)) errors.unitDefinitions = "Every custom unit definition must be used by at least one row.";
      if (Object.keys(errors).length) throw new HttpError(400, "validation_failed", errors);
      for (let index = 0; index < normalizedRows.length; index += 1) {
        const row = normalizedRows[index];
        if (!row.sku) row.sku = `SKU-${createHash("sha256").update(`${tenantId}:${JSON.stringify(row)}`).digest("hex").slice(0, 16).toUpperCase()}`;
        const key = row.sku.toLowerCase();
        if (seenSkus.has(key)) errors[`rows.${index}.sku`] = "This SKU appears more than once in the file.";
        seenSkus.add(key);
      }
      if (Object.keys(errors).length) throw new HttpError(400, "validation_failed", errors);
      const normalizedUnitDefinitions = [...unitDefinitions.values()].sort((a, b) => a.name.toLocaleLowerCase("en-US").localeCompare(b.name.toLocaleLowerCase("en-US")));
      const payloadHash = createHash("sha256").update(JSON.stringify(normalizedUnitDefinitions.length ? { rows: normalizedRows, unitDefinitions: normalizedUnitDefinitions } : normalizedRows)).digest();
      const result = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "catalog.manage");
        await lockLocationTenant(client, tenantId);
        const { rows: [batch] } = await client.query(
          `INSERT INTO stockroom.product_import_batches(tenant_id,idempotency_key,payload_hash)
           VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING idempotency_key`,
          [tenantId, idempotencyKey, payloadHash]
        );
        if (!batch) {
          const { rows: [prior] } = await client.query("SELECT payload_hash,result FROM stockroom.product_import_batches WHERE tenant_id=$1 AND idempotency_key=$2 FOR UPDATE", [tenantId, idempotencyKey]);
          if (!prior || !Buffer.from(prior.payload_hash).equals(payloadHash)) throw new HttpError(409, "idempotency_conflict");
          if (!prior.result) throw new HttpError(503, "service_unavailable");
          return { ...prior.result, replayed: true };
        }
        await requireCapacity(client, tenantId, "activeProducts", normalizedRows.length);
        const { rows: categoryRows } = await client.query("SELECT id,name,parent_id,status FROM stockroom.product_categories WHERE tenant_id=$1 FOR SHARE", [tenantId]);
        const nameKey = (name) => name.trim().toLocaleLowerCase("en-US");
        const categories = categoryRows.map((category) => ({ ...category, name_key: nameKey(category.name) }));
        const resolveCategory = async (name, parentId, errorKey, inactiveMessage) => {
          const key = nameKey(name);
          const current = categories.find((category) => category.parent_id === parentId && category.name_key === key);
          if (current) {
            if (current.status !== "active") errors[errorKey] = inactiveMessage;
            return current.status === "active" ? current : null;
          }
          const { rows: [created] } = await client.query(
            `INSERT INTO stockroom.product_categories(tenant_id,parent_id,name)
             VALUES ($1,$2,$3) ON CONFLICT DO NOTHING
             RETURNING id,name,parent_id,status`,
            [tenantId, parentId, name.trim()]
          );
          let category = created;
          if (!category) {
            const { rows: [raced] } = await client.query(
              `SELECT id,name,parent_id,status FROM stockroom.product_categories
                WHERE tenant_id=$1 AND parent_id IS NOT DISTINCT FROM $2::uuid AND lower(btrim(name))=$3 FOR SHARE`,
              [tenantId, parentId, key]
            );
            category = raced;
          }
          if (!category) throw new HttpError(409, "category_create_conflict");
          category.name_key = nameKey(category.name);
          if (category.status !== "active") { errors[errorKey] = inactiveMessage; return null; }
          categories.push(category);
          if (created) await client.query(
            `INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,request_id,summary)
             VALUES ($1,$2,'product_category.created','product_category',$3,$4,$5::jsonb)`,
            [tenantId, session.user_id, category.id, req.requestId || null, JSON.stringify({ name: category.name, parentId })]
          );
          return category;
        };
        for (let index = 0; index < normalizedRows.length; index += 1) {
          const row = normalizedRows[index];
          if (!row.categoryName) continue;
          const root = await resolveCategory(row.categoryName, null, `rows.${index}.categoryName`, "Category exists but is archived. Reactivate it or use a different name.");
          if (!root) continue;
          row.categoryId = root.id;
          if (row.subcategoryName) {
            const child = await resolveCategory(row.subcategoryName, root.id, `rows.${index}.subcategoryName`, "Subcategory exists but is archived. Reactivate it or use a different name.");
            if (child) row.categoryId = child.id;
          }
        }
        const units = new Map();
        for (let index = 0; index < normalizedRows.length; index += 1) {
          const row = normalizedRows[index];
          const key = row.unit.toLocaleLowerCase("en-US");
          if (units.has(key)) continue;
          const definition = unitDefinitions.get(key);
          let unit = await findUnit(client, tenantId, row.unit);
          if (unit && definition && unit.allows_fraction !== definition.allowsFraction) {
            errors[`rows.${index}.unit`] = `The existing ${unit.name} unit uses a different fractional-quantity setting.`;
          } else if (!unit && definition) {
            const created = await createTenantUnit(client, tenantId, definition.name, definition.allowsFraction);
            unit = created.unit;
            if (created.created) await client.query(
              `INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,request_id,summary)
               VALUES ($1,$2,'unit.created','unit',$3,$4,$5::jsonb)`,
              [tenantId, session.user_id, unit.id, req.requestId || null, JSON.stringify({ name: unit.name, allowsFraction: unit.allows_fraction })]
            );
          } else if (!unit) errors[`rows.${index}.unit`] = `Unit “${row.unit}” does not exist; define it as a new unit before importing.`;
          if (unit) units.set(key, unit);
        }
        if (Object.keys(errors).length) throw new HttpError(400, "validation_failed", errors);
        const products = [];
        for (let index = 0; index < normalizedRows.length; index += 1) {
          const row = normalizedRows[index];
          const unit = units.get(row.unit.toLocaleLowerCase("en-US"));
          if (!unit) throw new HttpError(400, "validation_failed", { [`rows.${index}.unit`]: "Choose a supported base unit." });
          const { rows: [product] } = await client.query(
            `INSERT INTO stockroom.products(tenant_id,sku,name,unit_id,tax_treatment,hsn_code,gst_rate,cess_rate,track_batches,category_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
             ON CONFLICT (tenant_id,lower(sku)) DO NOTHING
             RETURNING id,sku,name,tax_treatment,hsn_code,gst_rate,cess_rate,track_batches,category_id`,
            [tenantId, row.sku, row.name, unit.id, row.taxTreatment, row.hsnCode, row.gstRate, row.cess, row.trackBatches, row.categoryId ?? null]
          );
          if (!product) throw new HttpError(409, "import_sku_conflict", { [`rows.${index}.sku`]: "This SKU already exists. No products from this file were imported." });
          await client.query(
            `INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,request_id,summary)
             VALUES ($1,$2,'product.created','product',$3,$4,$5::jsonb)`,
            [tenantId, session.user_id, product.id, req.requestId || null, JSON.stringify({ sku: product.sku, name: product.name, source: "csv_import" })]
          );
          const category = categories.find((item) => item.id === product.category_id);
          const parent = category?.parent_id ? categories.find((item) => item.id === category.parent_id) : null;
          products.push(productResponse({ ...product, unit: unit.name, category_name: category?.name, parent_category_name: parent?.name }));
        }
        const response = { importedCount: products.length, products };
        await client.query("UPDATE stockroom.product_import_batches SET result=$3::jsonb WHERE tenant_id=$1 AND idempotency_key=$2", [tenantId, idempotencyKey, JSON.stringify(response)]);
        await client.query(
          `INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,request_id,summary)
           VALUES ($1,$2,'products.imported','product_import',$3,$4,$5::jsonb)`,
          [tenantId, session.user_id, idempotencyKey, req.requestId || null, JSON.stringify({ importedCount: products.length })]
        );
        return { ...response, replayed: false };
      });
      json(res, 201, result); return true;
    }

    const salesReportMatch = new RegExp(`^${API}/tenants/(${UUID})/reports/sales$`, "i").exec(path);
    if (method === "GET" && salesReportMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const params = new URL(req.url, "http://localhost").searchParams;
      const warehouseId = params.get("warehouseId"); const from = params.get("from"); const to = params.get("to");
      const search = params.get("search") ?? ""; const payment = params.get("payment") ?? "all"; const requestedLimit = params.get("limit") ?? "100"; const requestedOffset = params.get("offset") ?? "0";
      if ([...params.keys()].some((key) => !["warehouseId", "from", "to", "search", "payment", "limit", "offset"].includes(key)) || new Set(params.keys()).size !== [...params.keys()].length ||
        !new RegExp(`^${UUID}$`, "i").test(warehouseId || "") || !validDate(from) || !validDate(to) || from > to || to > new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()) ||
        Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 5 * 366 * 86400000 || search.length > 100 || !["all", "unpaid", "paid"].includes(payment) ||
        !/^\d{1,3}$/.test(requestedLimit) || Number(requestedLimit) < 1 || Number(requestedLimit) > 100 || !/^\d{1,7}$/.test(requestedOffset) || Number(requestedOffset) > 1000000) throw new HttpError(400, "validation_failed");
      const tenantId = salesReportMatch[1].toLowerCase(); const limit = Number(requestedLimit); const offset = Number(requestedOffset);
      const report = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "reports.read");
        if (!actor.permissions.has("sales.read") || !actor.permissions.has("invoices.read")) throw new HttpError(404, "not_found");
        await warehouseAccess(client, tenantId, actor, warehouseId.toLowerCase());
        const { rows: [data] } = await client.query(`WITH all_matched AS (
          SELECT i.id,i.invoice_number,so.order_number,i.issued_on::text AS issued_on,i.customer_name,i.total::text AS total,
                 COALESCE(p.paid,0)::numeric(18,2)::text AS paid,
                 greatest(i.total-COALESCE(p.paid,0),0)::numeric(18,2)::text AS balance_due
            FROM stockroom.sales_invoices i JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id
            LEFT JOIN LATERAL (SELECT sum(amount) AS paid FROM stockroom.sales_invoice_payments WHERE tenant_id=i.tenant_id AND invoice_id=i.id AND status='posted') p ON true
           WHERE i.tenant_id=$1 AND so.warehouse_id=$2 AND i.status='issued' AND i.issued_on BETWEEN $3::date AND $4::date
             AND ($7='' OR strpos(lower(i.invoice_number),lower($7))>0 OR strpos(lower(i.customer_name),lower($7))>0)
        ), matched AS (SELECT * FROM all_matched WHERE $8='all' OR ($8='unpaid' AND balance_due::numeric>0) OR ($8='paid' AND balance_due::numeric=0))
        SELECT (SELECT count(*)::int FROM matched) AS total,
          (SELECT jsonb_build_object('invoices',count(*)::int,'invoiced',COALESCE(sum(total::numeric),0)::numeric(18,2)::text,
              'average',COALESCE(avg(total::numeric),0)::numeric(18,2)::text,'unpaidInvoices',(count(*) FILTER (WHERE balance_due::numeric>0))::int,
             'unpaidBalance',COALESCE(sum(balance_due::numeric),0)::numeric(18,2)::text) FROM all_matched) AS summary,
          COALESCE((SELECT jsonb_agg(to_jsonb(page_row)) FROM (
            SELECT id,invoice_number,order_number,issued_on,customer_name,total,paid,balance_due FROM matched ORDER BY issued_on DESC,invoice_number DESC,id DESC LIMIT $5 OFFSET $6
          ) page_row),'[]'::jsonb) AS rows`, [tenantId, warehouseId.toLowerCase(), from, to, limit, offset, search.trim(), payment]);
        return { warehouseId: warehouseId.toLowerCase(), from, to, limit, offset, total: data.total, summary: data.summary,
          rows: (data.rows ?? []).map((row) => ({ id: row.id, invoiceNumber: row.invoice_number, orderNumber: row.order_number, issuedOn: row.issued_on, customerName: row.customer_name, total: row.total, paid: row.paid, balanceDue: row.balance_due })) };
      });
      json(res, 200, report); return true;
    }

    const customerAnalysisDetailMatch = new RegExp(`^${API}/tenants/(${UUID})/reports/customer-analysis/(${UUID})$`, "i").exec(path);
    if (method === "GET" && customerAnalysisDetailMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const params = new URL(req.url, "http://localhost").searchParams;
      const warehouseId = params.get("warehouseId"); const from = params.get("from"); const to = params.get("to");
      const paymentOffset = Number(params.get("paymentOffset") ?? "0");
      if (!/^\d{1,7}$/.test(params.get("paymentOffset") ?? "0")) throw new HttpError(400, "validation_failed");
      const keys = [...params.keys()];
      if (keys.some((key) => !["warehouseId", "from", "to", "paymentOffset"].includes(key)) || new Set(keys).size !== keys.length || !new RegExp(`^${UUID}$`, "i").test(warehouseId || "") ||
        !validDate(from) || !validDate(to) || from > to || to > new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()) || Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 5 * 366 * 86400000) throw new HttpError(400, "validation_failed");
      const tenantId = customerAnalysisDetailMatch[1].toLowerCase(); const customerId = customerAnalysisDetailMatch[2].toLowerCase();
      const detail = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "reports.read");
        if (!actor.permissions.has("sales.read") || !actor.permissions.has("invoices.read")) throw new HttpError(404, "not_found");
        await warehouseAccess(client, tenantId, actor, warehouseId.toLowerCase());
        const { rows: [customer] } = await client.query(
          `SELECT c.id,c.name,c.email,c.mobile,c.status FROM stockroom.contacts c JOIN stockroom.contact_roles r ON r.tenant_id=c.tenant_id AND r.contact_id=c.id AND r.role='customer'
           WHERE c.tenant_id=$1 AND c.id=$2 AND EXISTS (SELECT 1 FROM stockroom.sales_invoices i JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id
             WHERE i.tenant_id=c.tenant_id AND so.customer_id=c.id AND so.warehouse_id=$3 AND i.status='issued' AND i.issued_on<=$4::date)`, [tenantId, customerId, warehouseId.toLowerCase(), to]
        );
        if (!customer) throw new HttpError(404, "not_found");
        // shortcut: customer detail returns the latest 100 invoices and payments; add cursor pagination when older history is needed.
        const [{ rows: invoices }, { rows: products }, { rows: payments }] = await Promise.all([
          client.query(`SELECT i.id,i.sales_order_id,i.invoice_number,i.issued_on::text AS issued_on,i.total::text,
              COALESCE(p.paid,0)::numeric::text AS paid,
              GREATEST(i.total-COALESCE(p.paid,0),0)::numeric::text AS balance
            FROM stockroom.sales_invoices i JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id
            LEFT JOIN LATERAL (SELECT sum(amount) AS paid FROM stockroom.sales_invoice_payments
              WHERE tenant_id=i.tenant_id AND invoice_id=i.id AND (status='posted' OR (status='reversed' AND (reversed_at AT TIME ZONE 'Asia/Kolkata')::date > $4::date)) AND paid_on<=$4::date) p ON true
            WHERE i.tenant_id=$1 AND so.customer_id=$2 AND so.warehouse_id=$3 AND i.status='issued' AND i.issued_on<=$4::date
            ORDER BY i.issued_on DESC,i.invoice_number DESC LIMIT 100`, [tenantId, customerId, warehouseId.toLowerCase(), to]),
          client.query(`SELECT l.sku,l.description,l.unit,sum(l.quantity)::numeric::text AS quantity,sum(l.line_total)::numeric::text AS sales
            FROM stockroom.sales_invoice_lines l JOIN stockroom.sales_invoices i ON i.tenant_id=l.tenant_id AND i.id=l.invoice_id
            JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id
            WHERE l.tenant_id=$1 AND so.customer_id=$2 AND so.warehouse_id=$3 AND i.status='issued' AND i.issued_on BETWEEN $4::date AND $5::date
            GROUP BY l.sku,l.description,l.unit ORDER BY sum(l.line_total) DESC,l.description,l.sku LIMIT 20`, [tenantId, customerId, warehouseId.toLowerCase(), from, to]),
          client.query(`SELECT p.id,p.invoice_id,i.sales_order_id,i.invoice_number,p.amount::text,p.method,p.paid_on::text,p.reference,p.status,
            (p.status='posted' OR COALESCE((p.reversed_at AT TIME ZONE 'Asia/Kolkata')::date > $5::date,false)) AS counted
            FROM stockroom.sales_invoice_payments p JOIN stockroom.sales_invoices i ON i.tenant_id=p.tenant_id AND i.id=p.invoice_id
            JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id
            WHERE p.tenant_id=$1 AND so.customer_id=$2 AND so.warehouse_id=$3 AND i.status='issued' AND i.issued_on<=$5::date AND p.paid_on BETWEEN $4::date AND $5::date
            ORDER BY p.paid_on DESC,p.created_at DESC,p.id DESC LIMIT 101 OFFSET $6`, [tenantId, customerId, warehouseId.toLowerCase(), from, to, paymentOffset]),
        ]);
        return { warehouseId: warehouseId.toLowerCase(), from, to,
          customer: { id: customer.id, name: customer.name, email: customer.email, mobile: customer.mobile, status: customer.status },
          invoices: invoices.map((row) => ({ id: row.id, orderId: row.sales_order_id, number: row.invoice_number, issuedOn: row.issued_on, total: row.total, paidAsOf: row.paid, outstanding: row.balance })),
          products: products.map((row) => ({ sku: row.sku, name: row.description, unit: row.unit, quantity: row.quantity, sales: row.sales })),
          hasMorePayments: payments.length > 100,
          payments: payments.slice(0, 100).map((row) => ({ id: row.id, invoiceId: row.invoice_id, orderId: row.sales_order_id, counted: row.counted, invoiceNumber: row.invoice_number, amount: row.amount, method: row.method, paidOn: row.paid_on, reference: row.reference, status: row.status })) };
      });
      json(res, 200, detail);
      return true;
    }

    const customerAnalysisMatch = new RegExp(`^${API}/tenants/(${UUID})/reports/customer-analysis$`, "i").exec(path);
    if (method === "GET" && customerAnalysisMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const params = new URL(req.url, "http://localhost").searchParams;
      const warehouseId = params.get("warehouseId");
      const from = params.get("from");
      const to = params.get("to");
      const search = params.get("search") ?? "";
      const requestedLimit = params.get("limit") ?? "100";
      const requestedOffset = params.get("offset") ?? "0";
      const keys = [...params.keys()];
      if (keys.some((key) => !["warehouseId", "from", "to", "search", "limit", "offset"].includes(key)) || new Set(keys).size !== keys.length ||
        !new RegExp(`^${UUID}$`, "i").test(warehouseId || "") || !validDate(from) || !validDate(to) || from > to || to > new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()) ||
        Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 5 * 366 * 86400000 || search.length > 100 ||
        !/^\d{1,3}$/.test(requestedLimit) || Number(requestedLimit) < 1 || Number(requestedLimit) > 100 || !/^\d{1,7}$/.test(requestedOffset) || Number(requestedOffset) > 1000000) throw new HttpError(400, "validation_failed");
      const tenantId = customerAnalysisMatch[1].toLowerCase();
      const limit = Number(requestedLimit); const offset = Number(requestedOffset);
      const report = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "reports.read");
        if (!actor.permissions.has("sales.read") || !actor.permissions.has("invoices.read")) throw new HttpError(404, "not_found");
        await warehouseAccess(client, tenantId, actor, warehouseId.toLowerCase());
        const { rows: [data] } = await client.query(
          `WITH customer_invoices AS (
             SELECT i.id, i.sales_order_id, so.customer_id, i.issued_on, i.total,
                    COALESCE(p.paid_as_of, 0)::numeric AS paid_as_of,
                    COALESCE(p.paid_in_period, 0)::numeric AS paid_in_period
             FROM stockroom.sales_invoices i
             JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id
             LEFT JOIN LATERAL (
               SELECT sum(amount) FILTER (WHERE (status='posted' OR (status='reversed' AND (reversed_at AT TIME ZONE 'Asia/Kolkata')::date > $4::date)) AND paid_on <= $4::date) AS paid_as_of,
                      sum(amount) FILTER (WHERE (status='posted' OR (status='reversed' AND (reversed_at AT TIME ZONE 'Asia/Kolkata')::date > $4::date)) AND paid_on BETWEEN $3::date AND $4::date) AS paid_in_period
               FROM stockroom.sales_invoice_payments WHERE tenant_id=i.tenant_id AND invoice_id=i.id
             ) p ON true
             WHERE i.tenant_id=$1 AND i.status='issued' AND i.issued_on <= $4::date AND so.warehouse_id=$2
           ), customer_totals AS (
             SELECT customer_id,
               count(*) FILTER (WHERE issued_on BETWEEN $3::date AND $4::date)::int AS invoice_count,
               count(DISTINCT sales_order_id) FILTER (WHERE issued_on BETWEEN $3::date AND $4::date)::int AS order_count,
               COALESCE(sum(total) FILTER (WHERE issued_on BETWEEN $3::date AND $4::date),0)::numeric AS sales,
               COALESCE(sum(paid_in_period),0)::numeric AS collected,
               COALESCE(sum(GREATEST(total-paid_as_of,0)),0)::numeric AS outstanding,
               max(issued_on) AS last_purchase
             FROM customer_invoices GROUP BY customer_id
           ), customer_rows AS (
             SELECT c.id,c.name,c.email,c.mobile,c.status,
               COALESCE(t.invoice_count,0)::int AS invoice_count,
               COALESCE(t.order_count,0)::int AS order_count,
               COALESCE(t.sales,0)::numeric AS sales,
               COALESCE(t.collected,0)::numeric AS collected,
               COALESCE(t.outstanding,0)::numeric AS outstanding,
               t.last_purchase
             FROM stockroom.contacts c
             JOIN stockroom.contact_roles cr ON cr.tenant_id=c.tenant_id AND cr.contact_id=c.id AND cr.role='customer'
             LEFT JOIN customer_totals t ON t.customer_id=c.id
             WHERE c.tenant_id=$1 AND (COALESCE(t.invoice_count,0)>0 OR COALESCE(t.outstanding,0)>0 OR COALESCE(t.collected,0)>0)
               AND ($7='' OR strpos(lower(c.name),lower($7))>0 OR strpos(lower(COALESCE(c.email,'')),lower($7))>0 OR strpos(lower(COALESCE(c.mobile,'')),lower($7))>0)
           )
           SELECT (SELECT count(*)::int FROM customer_rows) AS total,
             COALESCE((SELECT sum(sales) FROM customer_rows),0)::text AS period_sales,
             COALESCE((SELECT sum(collected) FROM customer_rows),0)::text AS period_collected,
             COALESCE((SELECT sum(outstanding) FROM customer_rows),0)::text AS outstanding,
             (SELECT count(*)::int FROM customer_rows WHERE invoice_count>0) AS purchasing_customers,
             (SELECT count(*)::int FROM customer_rows WHERE invoice_count>1) AS repeat_customers,
             COALESCE((SELECT jsonb_agg(page_row) FROM (
               SELECT id,name,email,mobile,status,invoice_count,order_count,sales::text,collected::text,outstanding::text,
                      CASE WHEN invoice_count>0 THEN (sales/invoice_count)::numeric(18,2)::text ELSE '0.00' END AS average_invoice,
                      last_purchase::text
               FROM customer_rows ORDER BY sales DESC, outstanding DESC, lower(name), id LIMIT $5 OFFSET $6
             ) page_row),'[]'::jsonb) AS rows`,
          [tenantId, warehouseId.toLowerCase(), from, to, limit, offset, search.trim()]
        );
        return { warehouseId: warehouseId.toLowerCase(), from, to, limit, offset, total: data.total,
          summary: { periodSales: data.period_sales, periodCollected: data.period_collected, outstanding: data.outstanding, purchasingCustomers: data.purchasing_customers, repeatCustomers: data.repeat_customers },
          rows: (data.rows ?? []).map((row) => ({ id: row.id, name: row.name, email: row.email, mobile: row.mobile, status: row.status,
            invoiceCount: row.invoice_count, orderCount: row.order_count, sales: row.sales, collected: row.collected, outstanding: row.outstanding,
            averageInvoice: row.average_invoice, lastPurchase: row.last_purchase })) };
      });
      json(res, 200, report);
      return true;
    }

    const stockStatementMatch = new RegExp(`^${API}/tenants/(${UUID})/reports/stock-statement$`, "i").exec(path);
    if (method === "GET" && stockStatementMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const params = new URL(req.url, "http://localhost").searchParams;
      const warehouseId = params.get("warehouseId");
      const from = params.get("from");
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
      const to = params.get("to") ?? today;
      const search = params.get("search") ?? "";
      const view = params.get("view") ?? "all";
      const sort = params.get("sort") ?? "attention";
      const requestedLimit = params.get("limit") ?? "100";
      const requestedOffset = params.get("offset") ?? "0";
      const queryKeys = [...params.keys()];
      if (queryKeys.some((key) => !["warehouseId", "from", "to", "search", "view", "sort", "limit", "offset"].includes(key)) || new Set(queryKeys).size !== queryKeys.length ||
        !new RegExp(`^${UUID}$`, "i").test(warehouseId || "") || !validDate(from) || !validDate(to) || from > to || to > today ||
        Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 5 * 366 * 86400000 ||
        search.length > 100 || !["all", "attention", "out"].includes(view) || !["attention", "name", "stock"].includes(sort) ||
        !/^\d{1,3}$/.test(requestedLimit) || Number(requestedLimit) < 1 || Number(requestedLimit) > 100 ||
        !/^\d{1,7}$/.test(requestedOffset) || Number(requestedOffset) > 1000000) throw new HttpError(400, "validation_failed");
      const tenantId = stockStatementMatch[1].toLowerCase();
      const limit = Number(requestedLimit);
      const offset = Number(requestedOffset);
      const statement = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "reports.read");
        if (!actor.permissions.has("stock.read")) throw new HttpError(404, "not_found");
        await warehouseAccess(client, tenantId, actor, warehouseId.toLowerCase());
        const canReadCosts = actor.permissions.has("reports.cost.read");
        const { rows: [data] } = await client.query(
          `WITH movement_totals AS (
             SELECT m.product_id,
                    COALESCE(sum(m.quantity_delta) FILTER (WHERE m.business_date<$3::date),0)::numeric AS opening_quantity,
                     COALESCE(sum(m.quantity_delta) FILTER (WHERE m.business_date BETWEEN $3::date AND $4::date AND m.event_type='receipt'),0)::numeric AS received_quantity,
                     COALESCE(sum(m.quantity_delta) FILTER (WHERE m.business_date BETWEEN $3::date AND $4::date AND m.event_type='transfer_receive'),0)::numeric AS transfer_in_quantity,
                     COALESCE(-sum(m.quantity_delta) FILTER (WHERE m.business_date BETWEEN $3::date AND $4::date AND m.event_type='transfer_ship'),0)::numeric AS transfer_out_quantity,
                     COALESCE(-sum(m.quantity_delta) FILTER (WHERE m.business_date BETWEEN $3::date AND $4::date AND m.event_type='issue'),0)::numeric AS sales_quantity,
                     COALESCE(sum(m.quantity_delta) FILTER (WHERE m.business_date BETWEEN $3::date AND $4::date AND m.event_type IN ('adjustment','return','reversal')),0)::numeric AS other_quantity,
                     COALESCE(sum(m.quantity_delta) FILTER (WHERE m.business_date BETWEEN $3::date AND $4::date AND m.event_type IN ('adjustment','return','reversal') AND m.quantity_delta>0),0)::numeric AS positive_other_quantity,
                     COALESCE(-sum(m.quantity_delta) FILTER (WHERE m.business_date BETWEEN $3::date AND $4::date AND m.event_type IN ('adjustment','return','reversal') AND m.quantity_delta<0),0)::numeric AS negative_other_quantity
               FROM stockroom.stock_movements m
              WHERE m.tenant_id=$1 AND m.warehouse_id=$2 AND m.location_type='warehouse'
              GROUP BY m.product_id
            ), balance_totals AS (
              SELECT product_id,sum(quantity)::numeric AS closing_quantity FROM (
                SELECT product_id,quantity_on_hand AS quantity FROM stockroom.stock_balances WHERE tenant_id=$1 AND warehouse_id=$2
                UNION ALL
                SELECT product_id,quantity_on_hand AS quantity FROM stockroom.stock_condition_balances WHERE tenant_id=$1 AND warehouse_id=$2
              ) balances GROUP BY product_id
           ), product_rows AS (
              SELECT p.id AS product_id,p.sku,p.name,u.name AS unit,p.status='active' AS active,
                     s.reorder_point IS NOT NULL AS has_reorder_point,COALESCE(s.reorder_point,0)::numeric AS reorder_point,
                    COALESCE(mt.opening_quantity,0)::text AS opening_quantity,
                    COALESCE(mt.received_quantity,0)::text AS received_quantity,
                    COALESCE(mt.transfer_in_quantity,0)::text AS transfer_in_quantity,
                    COALESCE(mt.transfer_out_quantity,0)::text AS transfer_out_quantity,
                    COALESCE(mt.sales_quantity,0)::text AS sales_quantity,
                    COALESCE(mt.other_quantity,0)::text AS other_quantity,
                    COALESCE(mt.positive_other_quantity,0)::text AS positive_other_quantity,
                    COALESCE(mt.negative_other_quantity,0)::text AS negative_other_quantity,
                    COALESCE(bt.closing_quantity,0)::text AS closing_quantity,
                    ${canReadCosts ? "CASE WHEN COALESCE(bt.closing_quantity,0)=0 THEN '0'::text ELSE v.inventory_value::text END" : "NULL::text"} AS current_value
               FROM stockroom.products p JOIN stockroom.units u ON u.id=p.unit_id
               LEFT JOIN movement_totals mt ON mt.product_id=p.id
               LEFT JOIN balance_totals bt ON bt.product_id=p.id
                LEFT JOIN stockroom.product_warehouse_settings s ON s.tenant_id=p.tenant_id AND s.product_id=p.id AND s.warehouse_id=$2
               ${canReadCosts ? "LEFT JOIN stockroom.stock_valuations v ON v.tenant_id=p.tenant_id AND v.warehouse_id=$2 AND v.product_id=p.id" : ""}
              WHERE p.tenant_id=$1 AND (p.status='active' OR bt.product_id IS NOT NULL OR mt.product_id IS NOT NULL)
           ), statement_rows AS (
             SELECT * FROM product_rows
               WHERE active OR opening_quantity::numeric<>0 OR received_quantity::numeric<>0 OR transfer_in_quantity::numeric<>0 OR
                     transfer_out_quantity::numeric<>0 OR sales_quantity::numeric<>0 OR other_quantity::numeric<>0 OR closing_quantity::numeric<>0
            ), filtered_rows AS (
              SELECT * FROM statement_rows
                 WHERE ($7::text='' OR position(lower($7) in lower(name))>0 OR position(lower($7) in lower(sku))>0)
                  AND ($8::text='all' OR ($8='attention' AND active AND has_reorder_point AND closing_quantity::numeric<=reorder_point) OR ($8='out' AND active AND closing_quantity::numeric<=0))
           )
             SELECT (SELECT count(*)::int FROM filtered_rows) AS total,
                  ${canReadCosts ? "CASE WHEN count(*) FILTER (WHERE closing_quantity::numeric>0 AND current_value IS NULL)>0 THEN NULL ELSE COALESCE(sum(current_value::numeric),0)::text END" : "NULL::text"} AS current_value,
                  ${canReadCosts ? "count(*) FILTER (WHERE closing_quantity::numeric>0 AND current_value IS NULL)::int" : "0::int"} AS unvalued_count,
                   count(*) FILTER (WHERE active AND closing_quantity::numeric>0)::int AS stocked_product_count,
                   count(*) FILTER (WHERE active AND has_reorder_point AND closing_quantity::numeric<=reorder_point)::int AS low_stock_count,
                   count(*) FILTER (WHERE active AND closing_quantity::numeric<=0)::int AS out_of_stock_count,
                   (SELECT COALESCE(jsonb_agg(to_jsonb(unit_row) ORDER BY lower(unit_row.unit)), '[]'::jsonb) FROM (
                     SELECT unit,sum(opening_quantity::numeric)::text AS opening_quantity,sum(received_quantity::numeric)::text AS received_quantity,
                            sum(transfer_in_quantity::numeric)::text AS transfer_in_quantity,sum(transfer_out_quantity::numeric)::text AS transfer_out_quantity,
                            sum(sales_quantity::numeric)::text AS sales_quantity,sum(other_quantity::numeric)::text AS other_quantity,
                            sum(positive_other_quantity::numeric)::text AS positive_other_quantity,sum(negative_other_quantity::numeric)::text AS negative_other_quantity,
                            sum(closing_quantity::numeric)::text AS closing_quantity,count(*) FILTER (WHERE closing_quantity::numeric>0)::int AS stocked_products
                       FROM product_rows GROUP BY unit
                   ) unit_row) AS units,
                   ${canReadCosts ? `(SELECT COALESCE(jsonb_agg(to_jsonb(value_row)), '[]'::jsonb) FROM (
                     SELECT product_id,name,current_value FROM product_rows WHERE closing_quantity::numeric>0 AND current_value IS NOT NULL
                      ORDER BY current_value::numeric DESC,lower(name),product_id LIMIT 5
                   ) value_row)` : "'[]'::jsonb"} AS value_leaders,
                   (SELECT jsonb_agg(to_jsonb(page_row)) FROM (
                     SELECT * FROM filtered_rows ORDER BY
                        CASE WHEN $9='attention' AND active AND has_reorder_point AND closing_quantity::numeric<=reorder_point THEN 0 ELSE 1 END,
                        CASE WHEN $9='stock' THEN closing_quantity::numeric END ASC,
                        CASE WHEN $9='name' THEN lower(name) END ASC,
                        CASE WHEN $9='attention' THEN closing_quantity::numeric END ASC,
                        lower(name),lower(sku),product_id LIMIT $5 OFFSET $6
                   ) page_row) AS rows
              FROM product_rows`,
          [tenantId, warehouseId.toLowerCase(), from, to, limit, offset, search.trim(), view, sort]
        );
        return {
          warehouseId: warehouseId.toLowerCase(), from, to, limit, offset, total: data.total, canReadCosts,
           summary: { currentValue: data.current_value, unvaluedCount: data.unvalued_count, stockedProductCount: data.stocked_product_count,
             lowStockCount: data.low_stock_count, outOfStockCount: data.out_of_stock_count, units: (data.units ?? []).map((unit) => ({
               unit: unit.unit, openingQuantity: unit.opening_quantity, receivedQuantity: unit.received_quantity,
               transferInQuantity: unit.transfer_in_quantity, transferOutQuantity: unit.transfer_out_quantity,
               salesQuantity: unit.sales_quantity, otherQuantity: unit.other_quantity,
               positiveOtherQuantity: unit.positive_other_quantity, negativeOtherQuantity: unit.negative_other_quantity,
               closingQuantity: unit.closing_quantity, stockedProducts: unit.stocked_products,
             })),
             valueLeaders: (data.value_leaders ?? []).map((row) => ({ productId: row.product_id, name: row.name, currentValue: row.current_value })) },
          rows: (data.rows ?? []).map((row) => ({
            productId: row.product_id, sku: row.sku, name: row.name, unit: row.unit,
            openingQuantity: row.opening_quantity, receivedQuantity: row.received_quantity,
            transferInQuantity: row.transfer_in_quantity, transferOutQuantity: row.transfer_out_quantity,
             salesQuantity: row.sales_quantity, otherQuantity: row.other_quantity, closingQuantity: row.closing_quantity,
             reorderPoint: row.reorder_point.toString(), active: row.active,
            ...(canReadCosts && row.current_value !== null ? { currentValue: row.current_value } : {}),
          })),
        };
      });
      json(res, 200, statement);
      return true;
    }

    const reportsMatch = new RegExp(`^${API}/tenants/(${UUID})/reports$`, "i").exec(path);
    if (method === "GET" && reportsMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const params = new URL(req.url, "http://localhost").searchParams;
      const allowed = new Set(["type", "warehouseId", "from", "to", "categoryId", "limit", "offset"]);
      if ([...params.keys()].some((key) => !allowed.has(key)) || [...new Set(params.keys())].length !== [...params.keys()].length) throw new HttpError(400, "validation_failed");
      const type = params.get("type");
      const warehouseId = params.get("warehouseId");
      const from = params.get("from");
      const to = params.get("to");
      const categoryValue = params.get("categoryId") || "";
      const requestedLimit = params.get("limit") ?? "100";
      const requestedOffset = params.get("offset") ?? "0";
      if (!["stock", "sales", "purchases"].includes(type) || !new RegExp(`^${UUID}$`, "i").test(warehouseId || "") || !validDate(from) || !validDate(to) || to < from || Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 5 * 366 * 86400000 ||
        categoryValue && categoryValue !== "uncategorized" && !new RegExp(`^${UUID}$`, "i").test(categoryValue) || !/^\d{1,3}$/.test(requestedLimit) || Number(requestedLimit) < 1 || Number(requestedLimit) > 100 || !/^\d{1,7}$/.test(requestedOffset) || Number(requestedOffset) > 1000000) throw new HttpError(400, "validation_failed");
      const tenantId = reportsMatch[1].toLowerCase();
      const categoryId = categoryValue && categoryValue !== "uncategorized" ? categoryValue.toLowerCase() : null;
      const uncategorizedOnly = categoryValue === "uncategorized";
      const limit = Number(requestedLimit); const offset = Number(requestedOffset);
      const report = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "reports.read");
        const requiredRead = type === "stock" ? "stock.read" : type === "sales" ? "sales.read" : "purchases.read";
        if (!actor.permissions.has(requiredRead)) throw new HttpError(404, "not_found");
        await warehouseAccess(client, tenantId, actor, warehouseId.toLowerCase());
        const canReadCosts = actor.permissions.has("reports.cost.read");
        if (categoryId) {
          const { rowCount } = await client.query("SELECT 1 FROM stockroom.product_categories WHERE tenant_id=$1 AND id=$2", [tenantId, categoryId]);
          if (!rowCount) throw new HttpError(400, "validation_failed", { categoryId: "Choose a category from this workspace." });
        }
        const { rows: categoryRows } = await client.query("SELECT id,name,parent_id,status FROM stockroom.product_categories WHERE tenant_id=$1 ORDER BY lower(name),id", [tenantId]);
        const categoryJoin = `LEFT JOIN stockroom.product_categories c ON c.tenant_id=p.tenant_id AND c.id=p.category_id
                              LEFT JOIN stockroom.product_categories parent ON parent.tenant_id=c.tenant_id AND parent.id=c.parent_id`;
        const categoryScope = `($3::uuid IS NULL OR c.id=$3::uuid OR c.parent_id=$3::uuid) AND (NOT $4::boolean OR p.category_id IS NULL)`;
        let groupedSql;
        if (type === "stock") {
          groupedSql = `WITH product_rows AS (
            SELECT p.id,p.category_id,COALESCE(sum(b.quantity_on_hand),0)::numeric AS quantity,
                   ${canReadCosts ? "max(v.inventory_value)" : "NULL::numeric"} AS inventory_value,
                   max(s.reorder_point) AS reorder_point
              FROM stockroom.products p
              LEFT JOIN stockroom.stock_balances b ON b.tenant_id=p.tenant_id AND b.product_id=p.id AND b.warehouse_id=$2
              ${canReadCosts ? "LEFT JOIN stockroom.stock_valuations v ON v.tenant_id=p.tenant_id AND v.product_id=p.id AND v.warehouse_id=$2" : ""}
              LEFT JOIN stockroom.product_warehouse_settings s ON s.tenant_id=p.tenant_id AND s.product_id=p.id AND s.warehouse_id=$2
             WHERE p.tenant_id=$1 AND (p.status='active' OR b.id IS NOT NULL)
             GROUP BY p.id,p.category_id${canReadCosts ? ",v.inventory_value" : ""}
          )
          SELECT c.id AS category_id,COALESCE(parent.name || ' › ' || c.name,c.name,'Uncategorized') AS category_path,
                 count(*)::int AS product_count,coalesce(sum(pr.quantity),0)::text AS quantity,
                 ${canReadCosts ? "CASE WHEN count(*) FILTER(WHERE pr.quantity>0 AND pr.inventory_value IS NULL)>0 THEN NULL ELSE coalesce(sum(pr.inventory_value),0)::text END" : "NULL::text"} AS amount,
                 NULL::text AS tax_amount,count(*) FILTER(WHERE pr.reorder_point IS NOT NULL AND pr.quantity<=pr.reorder_point)::int AS low_stock_count,
                 ${canReadCosts ? "count(*) FILTER(WHERE pr.quantity>0 AND pr.inventory_value IS NULL)::int" : "0::int"} AS unvalued_count
            FROM product_rows pr JOIN stockroom.products p ON p.tenant_id=$1 AND p.id=pr.id
            ${categoryJoin}
           WHERE ${categoryScope}
           GROUP BY c.id,c.name,parent.name`;
        } else if (type === "sales") {
          groupedSql = `SELECT c.id AS category_id,COALESCE(parent.name || ' › ' || c.name,c.name,'Uncategorized') AS category_path,
                 count(DISTINCT p.id)::int AS product_count,coalesce(sum(il.quantity),0)::text AS quantity,
                 coalesce(sum(il.line_total),0)::text AS amount,
                  coalesce(sum(il.cgst_amount+il.sgst_amount+il.igst_amount+il.cess_amount),0)::text AS tax_amount,0::int AS low_stock_count,0::int AS unvalued_count
            FROM stockroom.sales_invoice_lines il
            JOIN stockroom.sales_invoices i ON i.tenant_id=il.tenant_id AND i.id=il.invoice_id AND i.status='issued'
            JOIN stockroom.sales_orders so ON so.tenant_id=i.tenant_id AND so.id=i.sales_order_id AND so.warehouse_id=$2
            JOIN stockroom.products p ON p.tenant_id=il.tenant_id AND p.id=il.product_id
            ${categoryJoin}
           WHERE il.tenant_id=$1 AND i.issued_on BETWEEN $5::date AND $6::date AND ${categoryScope}
           GROUP BY c.id,c.name,parent.name`;
        } else {
          groupedSql = `SELECT c.id AS category_id,COALESCE(parent.name || ' › ' || c.name,c.name,'Uncategorized') AS category_path,
                 count(DISTINCT p.id)::int AS product_count,coalesce(sum(l.quantity),0)::text AS quantity,
                 ${canReadCosts ? "CASE WHEN count(*) FILTER(WHERE l.acquisition_unit_cost IS NULL)>0 THEN NULL ELSE coalesce(sum(l.quantity*l.acquisition_unit_cost),0)::text END" : "NULL::text"} AS amount,
                 NULL::text AS tax_amount,0::int AS low_stock_count,
                 ${canReadCosts ? "count(*) FILTER(WHERE l.acquisition_unit_cost IS NULL)::int" : "0::int"} AS unvalued_count
            FROM stockroom.stock_documents d
            JOIN stockroom.purchase_receipts pr ON pr.tenant_id=d.tenant_id AND pr.stock_document_id=d.id
            JOIN stockroom.stock_document_lines l ON l.tenant_id=d.tenant_id AND l.document_id=d.id
            JOIN stockroom.products p ON p.tenant_id=l.tenant_id AND p.id=l.product_id
            ${categoryJoin}
           WHERE d.tenant_id=$1 AND d.warehouse_id=$2 AND d.document_type='purchase_receipt' AND d.status='posted'
             AND d.business_date BETWEEN $5::date AND $6::date AND ${categoryScope}
           GROUP BY c.id,c.name,parent.name`;
        }
        const { rows: [data] } = await client.query(
          `WITH grouped AS (${groupedSql})
           SELECT count(*)::int AS row_count,coalesce(sum(product_count),0)::int AS product_count,
                  coalesce(sum(quantity::numeric),0)::text AS quantity,
                  ${canReadCosts ? "CASE WHEN coalesce(sum(unvalued_count),0)>0 THEN NULL ELSE coalesce(sum(amount::numeric),0)::text END" : type === "sales" ? "coalesce(sum(amount::numeric),0)::text" : "NULL::text"} AS amount,
                  coalesce(sum(tax_amount::numeric),0)::text AS tax_amount,
                  coalesce(sum(low_stock_count),0)::int AS low_stock_count,
                  coalesce(sum(unvalued_count),0)::int AS unvalued_count,
                  (SELECT jsonb_agg(to_jsonb(page_row)) FROM (SELECT * FROM grouped ORDER BY category_path LIMIT $7 OFFSET $8) page_row) AS rows
             FROM grouped WHERE $5::date <= $6::date`, [tenantId, warehouseId.toLowerCase(), categoryId, uncategorizedOnly, from, to, limit, offset]
        );
        return {
          type, warehouseId: warehouseId.toLowerCase(), from, to,
          categories: categoryRows.map((category) => ({ id: category.id, name: category.name, parentId: category.parent_id, status: category.status })),
          rows: (data.rows ?? []).map((row) => ({ categoryId: row.category_id, categoryPath: row.category_path, productCount: row.product_count, quantity: row.quantity, amount: row.amount, taxAmount: row.tax_amount, lowStockCount: row.low_stock_count, unvaluedCount: row.unvalued_count })),
          total: data.row_count, limit, offset,
          summary: { productCount: data.product_count, quantity: data.quantity, amount: data.amount, taxAmount: data.tax_amount, lowStockCount: data.low_stock_count, unvaluedCount: data.unvalued_count },
          canReadCosts,
          availableReports: ["stock", ...(actor.permissions.has("sales.read") ? ["sales"] : []), ...(actor.permissions.has("purchases.read") ? ["purchases"] : [])],
        };
      });
      json(res, 200, report); return true;
    }

    const stockCountsMatch = new RegExp(`^${API}/tenants/(${UUID})/stock-counts$`, "i").exec(path);
    const stockCountActionMatch = new RegExp(`^${API}/tenants/(${UUID})/stock-counts/(${UUID})/(lines|submit|approve|reopen|cancel)$`, "i").exec(path);
    const stockCountDetailMatch = new RegExp(`^${API}/tenants/(${UUID})/stock-counts/(${UUID})$`, "i").exec(path);
    if ((method === "GET" && stockCountsMatch) || (method === "GET" && stockCountDetailMatch)) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const tenantId = (stockCountsMatch?.[1] || stockCountDetailMatch?.[1]).toLowerCase();
      const countId = stockCountDetailMatch?.[2]?.toLowerCase();
      const result = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "stock.read");
        let sql = `SELECT d.id,d.document_number,d.status,d.business_date::text,d.warehouse_id,w.name AS warehouse_name,
                          c.count_status,c.blind_count,c.started_at,c.submitted_at,c.approved_at,c.cancelled_at,d.version,
                          (SELECT count(*)::int FROM stockroom.stock_document_lines l WHERE l.tenant_id=d.tenant_id AND l.document_id=d.id) AS line_count,
                          (SELECT count(*)::int FROM stockroom.stock_count_lines cl JOIN stockroom.stock_document_lines l ON l.tenant_id=cl.tenant_id AND l.id=cl.stock_document_line_id WHERE l.tenant_id=d.tenant_id AND l.document_id=d.id AND cl.counted_quantity IS NOT NULL) AS counted_count,
                          (EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes s JOIN stockroom.warehouses sw ON sw.tenant_id=s.tenant_id AND sw.branch_id=s.branch_id WHERE s.membership_id=$2 AND sw.id=d.warehouse_id) OR EXISTS(SELECT 1 FROM stockroom.membership_warehouse_scopes s WHERE s.membership_id=$2 AND s.warehouse_id=d.warehouse_id)) AS scoped
                     FROM stockroom.stock_documents d JOIN stockroom.stock_counts c ON c.tenant_id=d.tenant_id AND c.stock_document_id=d.id
                     JOIN stockroom.warehouses w ON w.tenant_id=d.tenant_id AND w.id=d.warehouse_id
                    WHERE d.tenant_id=$1 AND d.document_type='count_adjustment'`;
        const args = [tenantId, actor.membership_id];
        if (!["tenant_owner", "administrator"].includes(actor.role)) sql += " AND (EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes s JOIN stockroom.warehouses sw ON sw.tenant_id=s.tenant_id AND sw.branch_id=s.branch_id WHERE s.membership_id=$2 AND sw.id=d.warehouse_id) OR EXISTS(SELECT 1 FROM stockroom.membership_warehouse_scopes s WHERE s.membership_id=$2 AND s.warehouse_id=d.warehouse_id))";
        if (countId) { sql += " AND d.id=$3"; args.push(countId); }
        sql += " ORDER BY d.created_at DESC,d.id DESC";
        if (!countId) sql += " LIMIT 201";
        const { rows } = await client.query(sql, args);
        const allowed = (row) => ["tenant_owner", "administrator"].includes(actor.role) || row.scoped;
        const visible = rows.filter(allowed);
        if (countId && !visible[0]) throw new HttpError(404, "not_found");
        const mapSummary = (row) => ({ id: row.id, number: row.document_number, status: row.count_status, businessDate: row.business_date, warehouseId: row.warehouse_id, warehouse: row.warehouse_name, blindCount: row.blind_count, startedAt: row.started_at, submittedAt: row.submitted_at, approvedAt: row.approved_at, cancelledAt: row.cancelled_at, version: row.version, lineCount: row.line_count, countedCount: row.counted_count });
        if (!countId) return { counts: visible.slice(0, 200).map(mapSummary), hasMore: visible.length > 200 };
        const count = visible[0];
        const { rows: lines } = await client.query(
          `SELECT l.id,l.product_id,p.name AS product,p.sku,u.name AS unit,u.allows_fraction,l.product_batch_id,pb.batch_number,
                  cl.expected_quantity::text,cl.counted_system_quantity::text,cl.counted_quantity::text,cl.note,cl.counted_at,
                  EXISTS(SELECT 1 FROM stockroom.stock_movements m WHERE m.tenant_id=l.tenant_id AND m.warehouse_id=$3 AND m.product_id=l.product_id AND m.product_batch_id IS NOT DISTINCT FROM l.product_batch_id AND m.location_type='warehouse' AND cl.counted_at IS NOT NULL AND m.posted_at>=$4 AND m.posted_at<=cl.counted_at) AS had_movement
             FROM stockroom.stock_document_lines l
             JOIN stockroom.stock_count_lines cl ON cl.tenant_id=l.tenant_id AND cl.stock_document_line_id=l.id
             JOIN stockroom.products p ON p.tenant_id=l.tenant_id AND p.id=l.product_id
             JOIN stockroom.units u ON u.id=p.unit_id
             LEFT JOIN stockroom.product_batches pb ON pb.tenant_id=l.tenant_id AND pb.id=l.product_batch_id
            WHERE l.tenant_id=$1 AND l.document_id=$2 ORDER BY p.name,l.product_batch_id NULLS FIRST,l.line_number`, [tenantId, countId, count.warehouse_id, count.started_at]
        );
        return { ...mapSummary(count), lines: lines.map((line) => ({ id: line.id, productId: line.product_id, product: line.product, sku: line.sku, unit: line.unit, allowsFraction: line.allows_fraction, batchId: line.product_batch_id, batch: line.batch_number, expectedQuantity: count.count_status === "in_progress" && count.blind_count ? null : (line.counted_system_quantity ?? line.expected_quantity), countedQuantity: line.counted_quantity, note: line.note, countedAt: line.counted_at, hadMovement: line.had_movement })) };
      });
      json(res, 200, result); return true;
    }
    if (method === "POST" && stockCountsMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req, false, 64 * 1024);
      requireKeys(body, ["idempotencyKey", "warehouseId", "businessDate", "productIds", "blindCount"]);
      const tenantId = stockCountsMatch[1].toLowerCase();
      const isUuid = (value) => typeof value === "string" && new RegExp(`^${UUID}$`, "i").test(value);
      if (!isUuid(body.idempotencyKey) || !isUuid(body.warehouseId) || !validDate(body.businessDate) || !Array.isArray(body.productIds) || body.productIds.length < 1 || body.productIds.length > 500 || body.productIds.some((id) => !isUuid(id)) || new Set(body.productIds.map((id) => id.toLowerCase())).size !== body.productIds.length || typeof body.blindCount !== "boolean") throw new HttpError(400, "validation_failed");
      const productIds = body.productIds.map((id) => id.toLowerCase()).sort();
      const warehouseId = body.warehouseId.toLowerCase();
      const fingerprint = createHash("sha256").update(JSON.stringify([warehouseId, body.businessDate, productIds, body.blindCount])).digest("hex");
      const result = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "counts.create");
        await warehouseAccess(client, tenantId, actor, warehouseId, true);
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", [tenantId, warehouseId]);
        const { rows: [existing] } = await client.query(`SELECT d.id,d.document_type,c.request_fingerprint FROM stockroom.stock_documents d LEFT JOIN stockroom.stock_counts c ON c.tenant_id=d.tenant_id AND c.stock_document_id=d.id WHERE d.tenant_id=$1 AND d.idempotency_key=$2`, [tenantId, body.idempotencyKey.toLowerCase()]);
        if (existing) {
          if (existing.document_type !== "count_adjustment" || existing.request_fingerprint !== fingerprint) throw new HttpError(409, "idempotency_conflict");
          return { id: existing.id, replay: true };
        }
        const { rows: products } = await client.query(`SELECT p.id,p.track_batches,u.allows_fraction FROM stockroom.products p JOIN stockroom.units u ON u.id=p.unit_id WHERE p.tenant_id=$1 AND p.status='active' AND p.id=ANY($2::uuid[]) ORDER BY p.id`, [tenantId, productIds]);
        if (products.length !== productIds.length) throw new HttpError(404, "not_found");
        const { rows: overlap } = await client.query(`SELECT 1 FROM stockroom.stock_documents d JOIN stockroom.stock_counts c ON c.tenant_id=d.tenant_id AND c.stock_document_id=d.id JOIN stockroom.stock_document_lines l ON l.tenant_id=d.tenant_id AND l.document_id=d.id WHERE d.tenant_id=$1 AND d.warehouse_id=$2 AND c.count_status IN ('in_progress','submitted') AND l.product_id=ANY($3::uuid[]) LIMIT 1`, [tenantId, warehouseId, productIds]);
        if (overlap.length) throw new HttpError(409, "count_scope_conflict");
        const { rows: [sequence] } = await client.query(`INSERT INTO stockroom.document_number_sequences(tenant_id,document_type,series,next_value,prefix) VALUES($1,'count_adjustment','default',2,'CNT-') ON CONFLICT(tenant_id,document_type,series) DO UPDATE SET next_value=stockroom.document_number_sequences.next_value+1,updated_at=now() RETURNING prefix,next_value-1 AS allocated`, [tenantId]);
        const number = `${sequence.prefix}${String(sequence.allocated).padStart(6, "0")}`;
        const { rows: [doc] } = await client.query(`INSERT INTO stockroom.stock_documents(tenant_id,document_type,document_number,status,business_date,warehouse_id,idempotency_key,created_by) VALUES($1,'count_adjustment',$2,'draft',$3,$4,$5,$6) RETURNING id`, [tenantId, number, body.businessDate, warehouseId, body.idempotencyKey.toLowerCase(), session.user_id]);
        await client.query(`INSERT INTO stockroom.stock_counts(stock_document_id,tenant_id,count_status,blind_count,request_fingerprint) VALUES($1,$2,'in_progress',$3,$4)`, [doc.id, tenantId, body.blindCount, fingerprint]);
        const { rows: slots } = await client.query(`SELECT p.id AS product_id,p.track_batches,s.batch_id,s.expected_quantity FROM stockroom.products p LEFT JOIN LATERAL (
          SELECT pb.id AS batch_id,COALESCE(b.quantity_on_hand,0)::text AS expected_quantity FROM stockroom.product_batches pb
          LEFT JOIN stockroom.stock_balances b ON b.tenant_id=pb.tenant_id AND b.warehouse_id=$2 AND b.product_id=pb.product_id AND b.product_batch_id=pb.id
          WHERE p.track_batches AND pb.tenant_id=p.tenant_id AND pb.product_id=p.id AND (pb.status='active' OR COALESCE(b.quantity_on_hand,0)>0)
          UNION ALL
          SELECT NULL::uuid AS batch_id,COALESCE(b.quantity_on_hand,0)::text AS expected_quantity FROM stockroom.stock_balances b
          WHERE NOT p.track_batches AND b.tenant_id=p.tenant_id AND b.warehouse_id=$2 AND b.product_id=p.id AND b.product_batch_id IS NULL
          UNION ALL
          SELECT NULL::uuid AS batch_id,'0'::text AS expected_quantity WHERE NOT p.track_batches AND NOT EXISTS(SELECT 1 FROM stockroom.stock_balances b WHERE b.tenant_id=p.tenant_id AND b.warehouse_id=$2 AND b.product_id=p.id AND b.product_batch_id IS NULL)
        ) s ON true WHERE p.tenant_id=$1 AND p.id=ANY($3::uuid[]) ORDER BY p.id,s.batch_id NULLS FIRST`, [tenantId, warehouseId, productIds]);
        if (slots.some((slot) => slot.track_batches && !slot.batch_id) || slots.length !== slots.filter((slot) => slot.product_id).length || slots.length > 1000) throw new HttpError(slots.length > 1000 ? 400 : 409, slots.length > 1000 ? "validation_failed" : "batch_setup_required", slots.length > 1000 ? { productIds: "This count exceeds 1,000 product or batch rows. Split it into smaller counts." } : undefined);
        const inputLines = slots.map((slot, index) => ({ lineNumber: index + 1, productId: slot.product_id, batchId: slot.batch_id, expectedQuantity: slot.expected_quantity }));
        await client.query(`WITH input AS MATERIALIZED (SELECT * FROM jsonb_to_recordset($3::jsonb) AS x(line_number integer,product_id uuid,product_batch_id uuid,expected_quantity numeric)),
          new_lines AS (INSERT INTO stockroom.stock_document_lines(tenant_id,document_id,line_number,product_id,product_batch_id,quantity)
            SELECT $1,$2,i.line_number,i.product_id,i.product_batch_id,0 FROM input i RETURNING id,line_number)
          INSERT INTO stockroom.stock_count_lines(stock_document_line_id,tenant_id,expected_quantity)
          SELECT n.id,$4,i.expected_quantity FROM new_lines n JOIN input i USING(line_number)`, [tenantId, doc.id, JSON.stringify(inputLines.map((line) => ({ line_number: line.lineNumber, product_id: line.productId, product_batch_id: line.batchId, expected_quantity: line.expectedQuantity }))), tenantId]);
        const lineNumber = inputLines.length;
        await auditLocation(client, req, tenantId, session.user_id, "stock.count_created", "stock_document", doc.id, { documentNumber: number, warehouseId, productCount: products.length, lineCount: lineNumber, blindCount: body.blindCount });
        return { id: doc.id, replay: false };
      });
      json(res, result.replay ? 200 : 201, { id: result.id, replay: result.replay }); return true;
    }
    if (stockCountActionMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const tenantId = stockCountActionMatch[1].toLowerCase();
      const countId = stockCountActionMatch[2].toLowerCase();
      const action = stockCountActionMatch[3].toLowerCase();
      const body = method === "PUT" ? await readJson(req, false, 128 * 1024) : method === "POST" ? await readJson(req, false, 16 * 1024) : null;
      if (action === "lines" && method !== "PUT" || action !== "lines" && method !== "POST") throw new HttpError(404, "not_found");
      if (action === "lines") {
        requireKeys(body, ["expectedVersion", "entries"]);
        if (!Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1 || !Array.isArray(body.entries) || body.entries.length < 1 || body.entries.length > 1000) throw new HttpError(400, "validation_failed");
      }
      const permission = action === "approve" || action === "reopen" ? "counts.approve" : action === "cancel" ? "counts.create" : "counts.enter";
      const output = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, permission);
        const { rows: [doc] } = await client.query(`SELECT d.id,d.document_number,d.status,d.business_date,d.warehouse_id,d.version,c.count_status,c.started_at,c.submitted_at FROM stockroom.stock_documents d JOIN stockroom.stock_counts c ON c.tenant_id=d.tenant_id AND c.stock_document_id=d.id WHERE d.tenant_id=$1 AND d.id=$2 AND d.document_type='count_adjustment' FOR UPDATE OF d,c`, [tenantId, countId]);
        if (!doc) throw new HttpError(404, "not_found");
        await warehouseAccess(client, tenantId, actor, doc.warehouse_id, true);
        if (action === "lines") {
          if (doc.count_status !== "in_progress") throw new HttpError(409, "count_not_editable");
          if (doc.version !== body.expectedVersion) throw new HttpError(409, "stale_count");
          if (body.entries.some((entry) => !entry || typeof entry !== "object" || typeof entry.lineId !== "string" || !new RegExp(`^${UUID}$`, "i").test(entry.lineId) || !Object.hasOwn(entry, "countedQuantity") || (entry.countedQuantity !== null && (typeof entry.countedQuantity !== "string" || !/^\d+(?:\.\d{1,3})?$/.test(entry.countedQuantity) || entry.countedQuantity.split(".")[0].length > 15)) || (entry.note !== null && entry.note !== undefined && (typeof entry.note !== "string" || entry.note.trim().length > 500)))) throw new HttpError(400, "validation_failed");
          const ids = body.entries.map((entry) => entry.lineId.toLowerCase());
          if (new Set(ids).size !== ids.length) throw new HttpError(400, "validation_failed");
          const { rows: current } = await client.query(`SELECT l.id,l.product_id,l.product_batch_id,u.allows_fraction,p.track_batches,cl.expected_quantity::text FROM stockroom.stock_document_lines l JOIN stockroom.stock_count_lines cl ON cl.tenant_id=l.tenant_id AND cl.stock_document_line_id=l.id JOIN stockroom.products p ON p.tenant_id=l.tenant_id AND p.id=l.product_id JOIN stockroom.units u ON u.id=p.unit_id WHERE l.tenant_id=$1 AND l.document_id=$2 AND l.id=ANY($3::uuid[]) ORDER BY l.id FOR UPDATE OF cl`, [tenantId, countId, ids]);
          if (current.length !== ids.length) throw new HttpError(404, "not_found");
          const byId = new Map(current.map((row) => [row.id, row]));
          for (const entry of body.entries) {
            const row = byId.get(entry.lineId.toLowerCase());
            if (entry.countedQuantity !== null && !row.allows_fraction && scaledDecimal(entry.countedQuantity, 3) % 1000n !== 0n) throw new HttpError(400, "whole_quantity_required");
          }
          const updates = body.entries.map((entry) => ({ line_id: entry.lineId.toLowerCase(), counted_quantity: entry.countedQuantity, note: entry.note?.trim() || null }));
          const saved = await client.query(`WITH input AS MATERIALIZED (SELECT * FROM jsonb_to_recordset($3::jsonb) AS x(line_id uuid,counted_quantity numeric,note text)),
            changed AS (UPDATE stockroom.stock_count_lines cl SET counted_quantity=i.counted_quantity,
              counted_at=CASE WHEN i.counted_quantity IS NULL THEN NULL ELSE now() END,
              counted_system_quantity=CASE WHEN i.counted_quantity IS NULL THEN NULL ELSE cl.expected_quantity+COALESCE((
                SELECT sum(m.quantity_delta) FROM stockroom.stock_movements m WHERE m.tenant_id=cl.tenant_id AND m.warehouse_id=$4 AND m.product_id=l.product_id AND m.product_batch_id IS NOT DISTINCT FROM l.product_batch_id AND m.location_type='warehouse' AND m.posted_at>$5 AND m.posted_at<=now()),0) END,
              note=NULLIF(btrim(i.note),'') FROM input i JOIN stockroom.stock_document_lines l ON l.tenant_id=$1 AND l.document_id=$2 AND l.id=i.line_id
              WHERE cl.tenant_id=$1 AND cl.stock_document_line_id=l.id RETURNING cl.stock_document_line_id,cl.counted_system_quantity)
            SELECT count(*)::int AS changed_count,count(*) FILTER(WHERE counted_system_quantity<0)::int AS invalid_expected FROM changed`, [tenantId, countId, JSON.stringify(updates), doc.warehouse_id, doc.started_at]);
          if (saved.rows[0].changed_count !== body.entries.length) throw new HttpError(404, "not_found");
          if (saved.rows[0].invalid_expected) throw new HttpError(409, "count_reconciliation_conflict");
          await client.query(`UPDATE stockroom.stock_documents SET version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2`, [tenantId, countId]);
          await auditLocation(client, req, tenantId, session.user_id, "stock.count_progress_saved", "stock_document", countId, { updatedLines: body.entries.length });
          return { id: countId, version: doc.version + 1 };
        }
        if (action === "submit") {
          if (doc.count_status === "submitted") return { id: countId, status: "submitted", replay: true };
          if (doc.count_status !== "in_progress") throw new HttpError(409, "count_not_submittable");
          const { rows: [progress] } = await client.query(`SELECT count(*)::int AS total,count(*) FILTER(WHERE counted_quantity IS NOT NULL)::int AS counted FROM stockroom.stock_count_lines cl JOIN stockroom.stock_document_lines l ON l.tenant_id=cl.tenant_id AND l.id=cl.stock_document_line_id WHERE l.tenant_id=$1 AND l.document_id=$2`, [tenantId, countId]);
          if (!progress.total || progress.total !== progress.counted) throw new HttpError(409, "count_incomplete");
          await client.query(`UPDATE stockroom.stock_counts SET count_status='submitted',submitted_at=now() WHERE tenant_id=$1 AND stock_document_id=$2`, [tenantId, countId]);
          await client.query(`UPDATE stockroom.stock_documents SET version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2`, [tenantId, countId]);
          await auditLocation(client, req, tenantId, session.user_id, "stock.count_submitted", "stock_document", countId, { documentNumber: doc.document_number, lines: progress.total });
          return { id: countId, status: "submitted", replay: false };
        }
        if (action === "cancel") {
          if (doc.count_status === "cancelled") return { id: countId, status: "cancelled", replay: true };
          if (doc.count_status !== "in_progress") throw new HttpError(409, "count_not_cancellable");
          await client.query(`UPDATE stockroom.stock_counts SET count_status='cancelled',cancelled_at=now() WHERE tenant_id=$1 AND stock_document_id=$2`, [tenantId, countId]);
          await client.query(`UPDATE stockroom.stock_documents SET status='cancelled',version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2`, [tenantId, countId]);
          await auditLocation(client, req, tenantId, session.user_id, "stock.count_cancelled", "stock_document", countId, { documentNumber: doc.document_number });
          return { id: countId, status: "cancelled", replay: false };
        }
        if (action === "reopen") {
          if (doc.count_status !== "submitted") throw new HttpError(409, "count_not_reopenable");
          await client.query(`UPDATE stockroom.stock_count_lines SET counted_quantity=NULL,counted_system_quantity=NULL,counted_at=NULL,note=NULL WHERE tenant_id=$1 AND stock_document_line_id IN (SELECT id FROM stockroom.stock_document_lines WHERE tenant_id=$1 AND document_id=$2)`, [tenantId, countId]);
          await client.query(`UPDATE stockroom.stock_counts SET count_status='in_progress',submitted_at=NULL WHERE tenant_id=$1 AND stock_document_id=$2`, [tenantId, countId]);
          await client.query(`UPDATE stockroom.stock_documents SET version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2`, [tenantId, countId]);
          await auditLocation(client, req, tenantId, session.user_id, "stock.count_reopened", "stock_document", countId, { documentNumber: doc.document_number });
          return { id: countId, status: "in_progress", replay: false };
        }
        if (doc.count_status === "approved") return { id: countId, status: "approved", documentNumber: doc.document_number, replay: true };
        if (doc.count_status !== "submitted") throw new HttpError(409, "count_not_approvable");
        const { rows: [posting] } = await client.query("SELECT current_date::text AS business_date");
        const { rows: lines } = await client.query(`SELECT l.id,p.name AS product_name,l.product_id,l.product_batch_id,l.quantity::text,cl.expected_quantity::text,cl.counted_system_quantity::text,cl.counted_quantity::text,cl.counted_at,p.track_batches,u.allows_fraction FROM stockroom.stock_document_lines l JOIN stockroom.stock_count_lines cl ON cl.tenant_id=l.tenant_id AND cl.stock_document_line_id=l.id JOIN stockroom.products p ON p.tenant_id=l.tenant_id AND p.id=l.product_id JOIN stockroom.units u ON u.id=p.unit_id WHERE l.tenant_id=$1 AND l.document_id=$2 ORDER BY l.product_id,l.product_batch_id NULLS FIRST,l.id FOR UPDATE OF l,cl`, [tenantId, countId]);
        let postedLines = 0;
        for (const line of lines) {
          if (!line.counted_system_quantity) throw new HttpError(409, "count_incomplete");
          const expectedAtCount = scaledDecimal(line.counted_system_quantity, 3);
          const delta = scaledDecimal(line.counted_quantity, 3) - expectedAtCount;
          if (delta < 0n && line.track_batches && !line.product_batch_id) throw new HttpError(409, "batch_selection_required");
          const quantity = `${(delta < 0n ? -delta : delta) / 1000n}.${String((delta < 0n ? -delta : delta) % 1000n).padStart(3, "0")}`;
          await client.query(`UPDATE stockroom.stock_document_lines SET quantity=$3::numeric WHERE tenant_id=$1 AND id=$2`, [tenantId, line.id, quantity]);
          if (delta === 0n) continue;
          const { rows: [balance] } = await client.query(`SELECT quantity_on_hand::text FROM stockroom.stock_balances WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid FOR UPDATE`, [tenantId, doc.warehouse_id, line.product_id, line.product_batch_id]);
          const current = balance ? scaledDecimal(balance.quantity_on_hand, 3) : 0n;
          const { rows: [reserved] } = delta < 0n ? await client.query(`SELECT COALESCE(sum(quantity),0)::text AS quantity FROM stockroom.stock_reservations WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND status='active'`, [tenantId, doc.warehouse_id, line.product_id, line.product_batch_id]) : { rows: [{ quantity: "0" }] };
          if (current + delta < 0n) throw new HttpError(409, "count_reconciliation_conflict");
          if (delta < 0n && current + delta < scaledDecimal(reserved.quantity, 3)) {
            const fields = { product: line.product_name, counted: line.counted_quantity, reserved: reserved.quantity };
            if (actor.permissions.has("sales.read")) {
              const { rows: orders } = await client.query(`SELECT DISTINCT so.id,so.order_number
                FROM stockroom.stock_reservations r
                JOIN stockroom.sales_order_lines sol ON sol.tenant_id=r.tenant_id AND sol.id=r.sales_order_line_id
                JOIN stockroom.sales_orders so ON so.tenant_id=sol.tenant_id AND so.id=sol.sales_order_id
                WHERE r.tenant_id=$1 AND r.warehouse_id=$2 AND r.product_id=$3
                  AND r.product_batch_id IS NOT DISTINCT FROM $4::uuid AND r.status='active'
                ORDER BY so.order_number,so.id LIMIT 11`, [tenantId, doc.warehouse_id, line.product_id, line.product_batch_id]);
              for (const order of orders.slice(0, 10)) fields[`order:\${order.id}`] = order.order_number;
              if (orders.length > 10) fields.moreOrders = "More orders also hold this stock.";
            }
            throw new HttpError(409, "stock_reserved", fields);
          }
          const { rows: [valuation] } = await client.query(`SELECT quantity_on_hand::text,inventory_value::text,average_unit_cost::text FROM stockroom.stock_valuations WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 FOR UPDATE`, [tenantId, doc.warehouse_id, line.product_id]);
          let cost = valuation ? scaledDecimal(valuation.average_unit_cost, 4) : 0n;
          const rawValue = delta * cost;
          let valueDelta = (rawValue + (rawValue < 0n ? -500n : 500n)) / 1000n;
          if (delta < 0n && valuation && scaledDecimal(valuation.quantity_on_hand, 3) === -delta) valueDelta = -scaledDecimal(valuation.inventory_value, 4);
          if (valuation && (scaledDecimal(valuation.quantity_on_hand, 3) + delta < 0n || scaledDecimal(valuation.inventory_value, 4) + valueDelta < 0n)) throw new HttpError(409, "stock_balance_conflict");
          if (valuation) {
            const qtyText = `${delta < 0n ? "-" : ""}${(delta < 0n ? -delta : delta) / 1000n}.${String((delta < 0n ? -delta : delta) % 1000n).padStart(3, "0")}`;
            const valueText = `${valueDelta < 0n ? "-" : ""}${(valueDelta < 0n ? -valueDelta : valueDelta) / 10000n}.${String((valueDelta < 0n ? -valueDelta : valueDelta) % 10000n).padStart(4, "0")}`;
            await client.query(`UPDATE stockroom.stock_valuations SET quantity_on_hand=quantity_on_hand+$4::numeric,inventory_value=inventory_value+$5::numeric,average_unit_cost=CASE WHEN quantity_on_hand+$4::numeric=0 THEN 0 ELSE round((inventory_value+$5::numeric)/(quantity_on_hand+$4::numeric),4) END,updated_at=now() WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3`, [tenantId, doc.warehouse_id, line.product_id, qtyText, valueText]);
          }
          const deltaText = `${delta < 0n ? "-" : ""}${(delta < 0n ? -delta : delta) / 1000n}.${String((delta < 0n ? -delta : delta) % 1000n).padStart(3, "0")}`;
          const costText = `${cost / 10000n}.${String(cost % 10000n).padStart(4, "0")}`;
          const valueText = `${valueDelta < 0n ? "-" : ""}${(valueDelta < 0n ? -valueDelta : valueDelta) / 10000n}.${String((valueDelta < 0n ? -valueDelta : valueDelta) % 10000n).padStart(4, "0")}`;
          if (!valuation && delta > 0n) await client.query(`INSERT INTO stockroom.stock_valuations(tenant_id,warehouse_id,product_id,quantity_on_hand,inventory_value,average_unit_cost) VALUES($1,$2,$3,$4,0,0) ON CONFLICT(tenant_id,warehouse_id,product_id) DO UPDATE SET quantity_on_hand=stockroom.stock_valuations.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`, [tenantId, doc.warehouse_id, line.product_id, quantity]);
          await client.query(`INSERT INTO stockroom.stock_movements(tenant_id,document_line_id,warehouse_id,product_id,product_batch_id,event_type,quantity_delta,unit_cost,value_delta,business_date,actor_id,posting_key) VALUES($1,$2,$3,$4,$5,'adjustment',$6,$7,$8,$9,$10,$11)`, [tenantId, line.id, doc.warehouse_id, line.product_id, line.product_batch_id, deltaText, valuation ? costText : null, valueText, posting.business_date, session.user_id, `count:${countId}:${line.id}`]);
          if (delta > 0n) {
            const upsert = line.product_batch_id
              ? `INSERT INTO stockroom.stock_balances(tenant_id,warehouse_id,product_id,product_batch_id,quantity_on_hand) VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,warehouse_id,product_id,product_batch_id) WHERE product_batch_id IS NOT NULL DO UPDATE SET quantity_on_hand=stockroom.stock_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`
              : `INSERT INTO stockroom.stock_balances(tenant_id,warehouse_id,product_id,product_batch_id,quantity_on_hand) VALUES($1,$2,$3,NULL,$5) ON CONFLICT(tenant_id,warehouse_id,product_id) WHERE product_batch_id IS NULL DO UPDATE SET quantity_on_hand=stockroom.stock_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`;
            await client.query(upsert, [tenantId, doc.warehouse_id, line.product_id, line.product_batch_id, quantity]);
          }
          else {
            const updated = await client.query(`UPDATE stockroom.stock_balances SET quantity_on_hand=quantity_on_hand+$5::numeric,updated_at=now() WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND quantity_on_hand+$5::numeric>=0`, [tenantId, doc.warehouse_id, line.product_id, line.product_batch_id, deltaText]);
            if (!updated.rowCount) throw new HttpError(409, "count_reconciliation_conflict");
          }
          postedLines++;
        }
        await client.query(`UPDATE stockroom.stock_counts SET count_status='approved',approved_at=now(),approved_by=$3 WHERE tenant_id=$1 AND stock_document_id=$2`, [tenantId, countId, session.user_id]);
        await client.query(`UPDATE stockroom.stock_documents SET status='posted',business_date=$4,posted_by=$3,posted_at=now(),version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2`, [tenantId, countId, session.user_id, posting.business_date]);
        await auditLocation(client, req, tenantId, session.user_id, "stock.count_approved", "stock_document", countId, { documentNumber: doc.document_number, adjustmentLines: postedLines, warehouseId: doc.warehouse_id });
        return { id: countId, status: "approved", documentNumber: doc.document_number, adjustmentLines: postedLines, replay: false };
      });
      json(res, output.replay ? 200 : 200, output); return true;
    }

    const transfersMatch = new RegExp(`^${API}/tenants/(${UUID})/transfers$`, "i").exec(path);
    const transferActionMatch = new RegExp(`^${API}/tenants/(${UUID})/transfers/(${UUID})/(ship|receive|cancel|discrepancy)$`, "i").exec(path);
    const transferDetailMatch = new RegExp(`^${API}/tenants/(${UUID})/transfers/(${UUID})$`, "i").exec(path);
    if ((method === "GET" && transfersMatch) || (method === "GET" && transferDetailMatch)) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const tenantId = (transfersMatch?.[1] || transferDetailMatch?.[1]).toLowerCase();
      const transferId = transferDetailMatch?.[2]?.toLowerCase();
      const result = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "stock.read");
        let query = `SELECT d.id,d.document_number,d.status,d.business_date::text,d.source_warehouse_id,destination_warehouse_id,
                            sw.name AS source_name,dw.name AS destination_name,d.created_at,
                            ((EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes s JOIN stockroom.warehouses w ON w.tenant_id=s.tenant_id AND w.branch_id=s.branch_id WHERE s.membership_id=$2 AND w.id=d.source_warehouse_id) OR EXISTS(SELECT 1 FROM stockroom.membership_warehouse_scopes s WHERE s.membership_id=$2 AND s.warehouse_id=d.source_warehouse_id)) AND
                             (EXISTS(SELECT 1 FROM stockroom.membership_branch_scopes s JOIN stockroom.warehouses w ON w.tenant_id=s.tenant_id AND w.branch_id=s.branch_id WHERE s.membership_id=$2 AND w.id=d.destination_warehouse_id) OR EXISTS(SELECT 1 FROM stockroom.membership_warehouse_scopes s WHERE s.membership_id=$2 AND s.warehouse_id=d.destination_warehouse_id))) AS scoped
                       FROM stockroom.stock_documents d JOIN stockroom.warehouses sw ON sw.tenant_id=d.tenant_id AND sw.id=d.source_warehouse_id
                       JOIN stockroom.warehouses dw ON dw.tenant_id=d.tenant_id AND dw.id=d.destination_warehouse_id
                      WHERE d.tenant_id=$1 AND d.document_type='transfer'`;
        const args = [tenantId, actor.membership_id];
        if (transferId) { query += " AND d.id=$3"; args.push(transferId); }
        query += " ORDER BY d.created_at DESC LIMIT 201";
        const { rows } = await client.query(query, args);
        const visible = rows.filter((row) => ["tenant_owner", "administrator"].includes(actor.role) || row.scoped);
        if (transferId && !visible[0]) throw new HttpError(404, "not_found");
        const documents = transferId ? visible : visible.slice(0, 200);
        const mapped = [];
        for (const doc of documents) {
           const { rows: lines } = await client.query(`SELECT l.id AS line_id,l.product_id,p.name AS product_name,p.sku,u.name AS unit,u.allows_fraction,l.product_batch_id,pb.batch_number,l.quantity::text,tl.shipped_quantity::text,tl.received_quantity::text,tl.cancelled_quantity::text,tl.lost_quantity::text,COALESCE(t.quantity,0)::text AS in_transit
             FROM stockroom.stock_document_lines l JOIN stockroom.products p ON p.tenant_id=l.tenant_id AND p.id=l.product_id JOIN stockroom.units u ON u.id=p.unit_id
             LEFT JOIN stockroom.product_batches pb ON pb.tenant_id=l.tenant_id AND pb.id=l.product_batch_id JOIN stockroom.stock_transfer_lines tl ON tl.tenant_id=l.tenant_id AND tl.stock_document_line_id=l.id LEFT JOIN stockroom.transfer_in_transit_balances t ON t.tenant_id=l.tenant_id AND t.stock_document_line_id=l.id
            WHERE l.tenant_id=$1 AND l.document_id=$2 ORDER BY l.line_number`, [tenantId, doc.id]);
           const transfer = { id: doc.id, number: doc.document_number, status: doc.status, businessDate: doc.business_date, sourceWarehouseId: doc.source_warehouse_id, sourceWarehouse: doc.source_name, destinationWarehouseId: doc.destination_warehouse_id, destinationWarehouse: doc.destination_name, createdAt: doc.created_at, lines: lines.map((line) => ({ id: line.line_id, productId: line.product_id, product: line.product_name, sku: line.sku, unit: line.unit, allowsFraction: line.allows_fraction, batchId: line.product_batch_id, batch: line.batch_number, quantity: Number(line.quantity), shipped: Number(line.shipped_quantity), received: Number(line.received_quantity), cancelled: Number(line.cancelled_quantity), lost: Number(line.lost_quantity), inTransit: Number(line.in_transit) })) };
           if (transferId) {
             const { rows: events } = await client.query(`SELECT e.id,e.action,e.occurred_at,u.email AS actor,e.summary
               FROM stockroom.audit_events e LEFT JOIN stockroom.users u ON u.id=e.actor_id
              WHERE e.tenant_id=$1 AND e.entity_type='stock_document' AND e.entity_id=$2 AND e.action LIKE 'transfer.%'
              ORDER BY e.occurred_at DESC,e.id DESC`, [tenantId, doc.id]);
             transfer.events = events.map((event) => ({ id: event.id, action: event.action, occurredAt: event.occurred_at, actor: event.actor || null, summary: event.summary || {} }));
           }
           mapped.push(transfer);
        }
        return transferId ? mapped[0] : { transfers: mapped, hasMore: visible.length > 200 };
      });
      json(res, 200, result); return true;
    }
    if (method === "POST" && transfersMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req, false, 128 * 1024);
      requireKeys(body, ["sourceWarehouseId", "destinationWarehouseId", "businessDate", "lines", "idempotencyKey"]);
      const idOk = (value) => typeof value === "string" && new RegExp(`^${UUID}$`, "i").test(value);
      if (!idOk(body.sourceWarehouseId) || !idOk(body.destinationWarehouseId) || body.sourceWarehouseId === body.destinationWarehouseId || !validDate(body.businessDate) || !idOk(body.idempotencyKey) || !Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 100) throw new HttpError(400, "validation_failed");
      const lines = body.lines.map((line) => {
        if (!line || Object.keys(line).some((key) => !["productId", "batchId", "quantity"].includes(key)) || !idOk(line.productId) || line.batchId != null && !idOk(line.batchId)) throw new HttpError(400, "validation_failed");
        const quantity = decimalText(line.quantity, 3, 12);
        if (!quantity || scaledDecimal(quantity, 3) <= 0n) throw new HttpError(400, "validation_failed");
        return { productId: line.productId.toLowerCase(), batchId: line.batchId?.toLowerCase() || null, quantity };
      });
      const result = await transaction(async (client) => {
        const tenantId = transfersMatch[1].toLowerCase(); const actor = await tenantAccess(client, session, tenantId, "transfers.create");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`stock-transfer:${tenantId}:${body.idempotencyKey}`]);
        const { rows: [prior] } = await client.query("SELECT id,document_type,source_warehouse_id,destination_warehouse_id,business_date::text FROM stockroom.stock_documents WHERE tenant_id=$1 AND idempotency_key=$2 FOR UPDATE", [tenantId, body.idempotencyKey]);
        if (prior) {
          if (prior.document_type !== "transfer") throw new HttpError(409, "idempotency_conflict");
          const { rows: saved } = await client.query("SELECT product_id,product_batch_id,quantity::text FROM stockroom.stock_document_lines WHERE tenant_id=$1 AND document_id=$2 ORDER BY line_number", [tenantId, prior.id]);
          const same = prior.source_warehouse_id === body.sourceWarehouseId.toLowerCase() && prior.destination_warehouse_id === body.destinationWarehouseId.toLowerCase() && prior.business_date === body.businessDate && saved.length === lines.length && saved.every((line, index) => line.product_id === lines[index].productId && line.product_batch_id === lines[index].batchId && decimalText(line.quantity, 3, 12) === lines[index].quantity);
          if (!same) throw new HttpError(409, "idempotency_conflict");
          return { id: prior.id, replay: true };
        }
        await warehouseAccess(client, tenantId, actor, body.sourceWarehouseId.toLowerCase(), true);
        await warehouseAccess(client, tenantId, actor, body.destinationWarehouseId.toLowerCase(), true);
        const productIds = [...new Set(lines.map((line) => line.productId))];
        const { rows: products } = await client.query(`SELECT p.id,p.track_batches,u.allows_fraction FROM stockroom.products p JOIN stockroom.units u ON u.id=p.unit_id WHERE p.tenant_id=$1 AND p.id=ANY($2::uuid[]) AND p.status='active' ORDER BY p.id FOR UPDATE OF p`, [tenantId, productIds]);
        if (products.length !== productIds.length) throw new HttpError(400, "invalid_transfer_product");
        const productMap = new Map(products.map((row) => [row.id, row]));
        for (const line of lines) {
          const product = productMap.get(line.productId);
          if (!product.allows_fraction && scaledDecimal(line.quantity, 3) % 1000n !== 0n) throw new HttpError(400, "whole_quantity_required");
          if (product.track_batches !== Boolean(line.batchId)) throw new HttpError(400, "batch_selection_required");
          if (line.batchId) { const { rowCount } = await client.query("SELECT id FROM stockroom.product_batches WHERE tenant_id=$1 AND product_id=$2 AND id=$3 AND status='active'", [tenantId, line.productId, line.batchId]); if (!rowCount) throw new HttpError(400, "invalid_transfer_batch"); }
        }
        const { rows: [seq] } = await client.query(`INSERT INTO stockroom.document_number_sequences(tenant_id,document_type,series,next_value,prefix) VALUES($1,'transfer','default',2,'TR-') ON CONFLICT(tenant_id,document_type,series) DO UPDATE SET next_value=stockroom.document_number_sequences.next_value+1,updated_at=now() RETURNING prefix,next_value-1 AS allocated`, [tenantId]);
        const number = `${seq.prefix}${String(seq.allocated).padStart(6, "0")}`;
        const { rows: [doc] } = await client.query(`INSERT INTO stockroom.stock_documents(tenant_id,document_type,document_number,status,business_date,source_warehouse_id,destination_warehouse_id,idempotency_key,created_by) VALUES($1,'transfer',$2,'draft',$3,$4,$5,$6,$7) RETURNING id`, [tenantId, number, body.businessDate, body.sourceWarehouseId.toLowerCase(), body.destinationWarehouseId.toLowerCase(), body.idempotencyKey, session.user_id]);
        await client.query("INSERT INTO stockroom.stock_transfers(stock_document_id,tenant_id) VALUES($1,$2)", [doc.id, tenantId]);
        for (const [index, line] of lines.entries()) {
          const { rows: [docLine] } = await client.query("INSERT INTO stockroom.stock_document_lines(tenant_id,document_id,line_number,product_id,product_batch_id,quantity) VALUES($1,$2,$3,$4,$5,$6) RETURNING id", [tenantId, doc.id, index + 1, line.productId, line.batchId, line.quantity]);
          await client.query("INSERT INTO stockroom.stock_transfer_lines(tenant_id,stock_document_line_id) VALUES($1,$2)", [tenantId, docLine.id]);
        }
        await auditLocation(client, req, tenantId, session.user_id, "transfer.created", "stock_document", doc.id, { number, lines: lines.length });
        return { id: doc.id, replay: false };
      });
      json(res, result.replay ? 200 : 201, result); return true;
    }
    if (transferActionMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const action = transferActionMatch[3]; const body = await readJson(req, false, 128 * 1024);
      if (action === "cancel") requireKeys(body, ["idempotencyKey", "reason"]);
      else requireKeys(body, action === "discrepancy" ? ["idempotencyKey", "lines", "reason"] : ["idempotencyKey", "lines"]);
      if (typeof body.idempotencyKey !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.idempotencyKey) || action !== "cancel" && (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 100) || ["cancel", "discrepancy"].includes(action) && (typeof body.reason !== "string" || !body.reason.trim() || body.reason.trim().length > 500)) throw new HttpError(400, "validation_failed");
      const tenantId = transferActionMatch[1].toLowerCase(); const transferId = transferActionMatch[2].toLowerCase();
      const inputLines = action === "cancel" ? [] : body.lines.map((line) => {
        if (!line || Object.keys(line).some((field) => !["lineId", "quantity"].includes(field)) || typeof line.lineId !== "string" || !new RegExp(`^${UUID}$`, "i").test(line.lineId)) throw new HttpError(400, "validation_failed");
        const quantity = decimalText(line.quantity, 3, 12); if (!quantity || scaledDecimal(quantity, 3) <= 0n) throw new HttpError(400, "validation_failed"); return { lineId: line.lineId.toLowerCase(), quantity };
      });
      if (new Set(inputLines.map((line) => line.lineId)).size !== inputLines.length || action === "cancel" && (typeof body.reason !== "string" || !body.reason.trim() || body.reason.trim().length > 500)) throw new HttpError(400, "validation_failed");
      const result = await transaction(async (client) => {
        const permission = action === "ship" || action === "cancel" ? "transfers.ship" : "transfers.receive";
        const actor = await tenantAccess(client, session, tenantId, permission);
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`stock-transfer-action:${tenantId}:${body.idempotencyKey}`]);
        const { rows: [priorAction] } = await client.query("SELECT stock_document_id,action,request_hash,response FROM stockroom.stock_transfer_actions WHERE tenant_id=$1 AND idempotency_key=$2", [tenantId, body.idempotencyKey]);
        const requestHash = createHash("sha256").update(JSON.stringify({ transferId, action, lines: inputLines, reason: body.reason?.trim() || null })).digest("hex");
        if (priorAction) { if (priorAction.stock_document_id !== transferId || priorAction.action !== action || priorAction.request_hash !== requestHash) throw new HttpError(409, "idempotency_conflict"); return priorAction.response; }
        const { rows: [doc] } = await client.query("SELECT * FROM stockroom.stock_documents WHERE tenant_id=$1 AND id=$2 AND document_type='transfer' FOR UPDATE", [tenantId, transferId]);
        if (!doc) throw new HttpError(404, "not_found");
        await warehouseAccess(client, tenantId, actor, doc.source_warehouse_id, true);
        await warehouseAccess(client, tenantId, actor, doc.destination_warehouse_id, true);
        const { rows: lines } = await client.query(`SELECT l.id,l.product_id,l.product_batch_id,l.quantity::text,p.name,p.track_batches,u.allows_fraction,tl.shipped_quantity::text,tl.received_quantity::text,tl.cancelled_quantity::text,tl.lost_quantity::text,t.quantity::text AS transit_quantity,t.inventory_value::text AS transit_value
          FROM stockroom.stock_document_lines l JOIN stockroom.products p ON p.tenant_id=l.tenant_id AND p.id=l.product_id JOIN stockroom.units u ON u.id=p.unit_id JOIN stockroom.stock_transfer_lines tl ON tl.tenant_id=l.tenant_id AND tl.stock_document_line_id=l.id LEFT JOIN stockroom.transfer_in_transit_balances t ON t.tenant_id=l.tenant_id AND t.stock_document_line_id=l.id WHERE l.tenant_id=$1 AND l.document_id=$2 ORDER BY l.id FOR UPDATE OF tl`, [tenantId, transferId]);
        if (action === "cancel") {
          if (["cancelled", "received"].includes(doc.status)) throw new HttpError(409, "transfer_not_cancellable");
          for (const line of lines) await client.query("UPDATE stockroom.stock_transfer_lines SET cancelled_quantity=cancelled_quantity+GREATEST(0,$3::numeric-shipped_quantity-cancelled_quantity) WHERE tenant_id=$1 AND stock_document_line_id=$2", [tenantId, line.id, line.quantity]);
          const transit = await client.query("SELECT 1 FROM stockroom.transfer_in_transit_balances t JOIN stockroom.stock_document_lines l ON l.tenant_id=t.tenant_id AND l.id=t.stock_document_line_id WHERE t.tenant_id=$1 AND l.document_id=$2 AND t.quantity>0 LIMIT 1", [tenantId, transferId]);
          await client.query("UPDATE stockroom.stock_documents SET status=$3,version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2", [tenantId, transferId, doc.status === "draft" ? "cancelled" : transit.rowCount ? doc.status : "received"]);
          await auditLocation(client, req, tenantId, session.user_id, "transfer.cancelled", "stock_document", transferId, { reason: body.reason.trim() });
        } else {
          if (doc.status === "draft" && action !== "ship" || doc.status === "cancelled" || doc.status === "received") throw new HttpError(409, "transfer_not_actionable");
          if (inputLines.some((item) => !lines.some((line) => line.id === item.lineId))) throw new HttpError(400, "invalid_transfer_line");
          for (const input of inputLines) {
            const line = lines.find((item) => item.id === input.lineId); const q = input.quantity;
            if (!line.allows_fraction && scaledDecimal(q, 3) % 1000n !== 0n) throw new HttpError(400, "whole_quantity_required");
            if (action === "ship") {
              if (scaledDecimal(line.shipped_quantity, 3) + scaledDecimal(line.cancelled_quantity, 3) + scaledDecimal(q, 3) > scaledDecimal(line.quantity, 3)) throw new HttpError(400, "ship_quantity_exceeds_remaining");
              const { rows: [balance] } = await client.query("SELECT quantity_on_hand::text FROM stockroom.stock_balances WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid FOR UPDATE", [tenantId, doc.source_warehouse_id, line.product_id, line.product_batch_id]);
              const { rows: [reserved] } = await client.query("SELECT COALESCE(sum(quantity),0)::text AS quantity FROM stockroom.stock_reservations WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND status='active'", [tenantId, doc.source_warehouse_id, line.product_id, line.product_batch_id]);
              const available = BigInt((balance?.quantity_on_hand || "0.000").replace(".", "").padEnd((balance?.quantity_on_hand || "0.000").split(".")[0].length + 3, "0")) - scaledDecimal(reserved.quantity, 3);
              if (scaledDecimal(q, 3) > available) throw new HttpError(409, "insufficient_stock");
              const { rows: [valuation] } = await client.query("SELECT average_unit_cost::text,inventory_value::text,quantity_on_hand::text FROM stockroom.stock_valuations WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 FOR UPDATE", [tenantId, doc.source_warehouse_id, line.product_id]);
              if (!valuation || scaledDecimal(valuation.quantity_on_hand, 3) < scaledDecimal(q, 3)) throw new HttpError(409, "stock_valuation_unavailable");
              const value = scaledDecimal(q, 3) === scaledDecimal(valuation.quantity_on_hand, 3) ? scaledDecimal(valuation.inventory_value, 4) : scaledDecimal(valuation.inventory_value, 4) * scaledDecimal(q, 3) / scaledDecimal(valuation.quantity_on_hand, 3);
              const cost = formatScaledDecimal(value * 1000n / scaledDecimal(q, 3), 4);
              const valueText = formatScaledDecimal(value, 4);
              await client.query(`UPDATE stockroom.stock_balances SET quantity_on_hand=quantity_on_hand-$5::numeric,updated_at=now() WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid`, [tenantId, doc.source_warehouse_id, line.product_id, line.product_batch_id, q]);
              await client.query("UPDATE stockroom.stock_valuations SET quantity_on_hand=quantity_on_hand-$4::numeric,inventory_value=GREATEST(0,inventory_value-$5::numeric),average_unit_cost=CASE WHEN quantity_on_hand-$4::numeric=0 THEN 0 ELSE GREATEST(0,inventory_value-$5::numeric)/(quantity_on_hand-$4::numeric) END,updated_at=now() WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3", [tenantId, doc.source_warehouse_id, line.product_id, q, valueText]);
              await client.query("INSERT INTO stockroom.transfer_in_transit_balances(tenant_id,stock_document_line_id,quantity,inventory_value) VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id,stock_document_line_id) DO UPDATE SET quantity=stockroom.transfer_in_transit_balances.quantity+EXCLUDED.quantity,inventory_value=stockroom.transfer_in_transit_balances.inventory_value+EXCLUDED.inventory_value,updated_at=now()", [tenantId, line.id, q, valueText]);
              for (const [loc, warehouseId, delta, val] of [["warehouse", doc.source_warehouse_id, `-${q}`, `-${valueText}`], ["in_transit", null, q, valueText]]) await client.query("INSERT INTO stockroom.stock_movements(tenant_id,document_line_id,warehouse_id,product_id,product_batch_id,transfer_line_id,location_type,event_type,quantity_delta,unit_cost,value_delta,business_date,actor_id,posting_key) VALUES($1,$2,$3,$4,$5,$6,$7,'transfer_ship',$8::numeric,$9,$10::numeric,$11,$12,$13)", [tenantId, line.id, warehouseId, line.product_id, line.product_batch_id, line.id, loc, delta, cost, val, doc.business_date, session.user_id, `${body.idempotencyKey}:${line.id}:${loc}`]);
              await client.query("UPDATE stockroom.stock_transfer_lines SET shipped_quantity=shipped_quantity+$3::numeric WHERE tenant_id=$1 AND stock_document_line_id=$2", [tenantId, line.id, q]);
            } else {
              const transitQty = line.transit_quantity || "0.000"; const transitValue = line.transit_value || "0.0000";
              if (scaledDecimal(q, 3) > scaledDecimal(transitQty, 3)) throw new HttpError(400, "receive_quantity_exceeds_transit");
              const value = scaledDecimal(q, 3) === scaledDecimal(transitQty, 3) ? scaledDecimal(transitValue, 4) : scaledDecimal(transitValue, 4) * scaledDecimal(q, 3) / scaledDecimal(transitQty, 3);
              const valueText = formatScaledDecimal(value, 4); const cost = scaledDecimal(q, 3) ? formatScaledDecimal(value * 1000n / scaledDecimal(q, 3), 4) : "0.0000";
              if (action === "discrepancy") {
                await client.query("UPDATE stockroom.transfer_in_transit_balances SET quantity=quantity-$3::numeric,inventory_value=inventory_value-$4::numeric,updated_at=now() WHERE tenant_id=$1 AND stock_document_line_id=$2", [tenantId, line.id, q, valueText]);
                await client.query("INSERT INTO stockroom.stock_movements(tenant_id,document_line_id,product_id,product_batch_id,transfer_line_id,location_type,event_type,quantity_delta,unit_cost,value_delta,business_date,actor_id,posting_key) VALUES($1,$2,$3,$4,$5,'in_transit','transfer_discrepancy',-$6::numeric,$7,-$8::numeric,$9,$10,$11)", [tenantId, line.id, line.product_id, line.product_batch_id, line.id, q, cost, valueText, doc.business_date, session.user_id, `${body.idempotencyKey}:${line.id}:discrepancy`]);
                await client.query("UPDATE stockroom.stock_transfer_lines SET lost_quantity=lost_quantity+$3::numeric,discrepancy_note=$4 WHERE tenant_id=$1 AND stock_document_line_id=$2", [tenantId, line.id, q, body.reason.trim()]);
                continue;
              }
              await client.query("UPDATE stockroom.transfer_in_transit_balances SET quantity=quantity-$3::numeric,inventory_value=inventory_value-$4::numeric,updated_at=now() WHERE tenant_id=$1 AND stock_document_line_id=$2", [tenantId, line.id, q, valueText]);
              if (line.product_batch_id) await client.query("INSERT INTO stockroom.stock_balances(tenant_id,warehouse_id,product_id,product_batch_id,quantity_on_hand) VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,warehouse_id,product_id,product_batch_id) WHERE product_batch_id IS NOT NULL DO UPDATE SET quantity_on_hand=stockroom.stock_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()", [tenantId, doc.destination_warehouse_id, line.product_id, line.product_batch_id, q]);
              else await client.query("INSERT INTO stockroom.stock_balances(tenant_id,warehouse_id,product_id,quantity_on_hand) VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id,warehouse_id,product_id) WHERE product_batch_id IS NULL DO UPDATE SET quantity_on_hand=stockroom.stock_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()", [tenantId, doc.destination_warehouse_id, line.product_id, q]);
              await client.query("INSERT INTO stockroom.stock_valuations(tenant_id,warehouse_id,product_id,quantity_on_hand,inventory_value,average_unit_cost) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,warehouse_id,product_id) DO UPDATE SET quantity_on_hand=stockroom.stock_valuations.quantity_on_hand+EXCLUDED.quantity_on_hand,inventory_value=stockroom.stock_valuations.inventory_value+EXCLUDED.inventory_value,average_unit_cost=(stockroom.stock_valuations.inventory_value+EXCLUDED.inventory_value)/(stockroom.stock_valuations.quantity_on_hand+EXCLUDED.quantity_on_hand),updated_at=now()", [tenantId, doc.destination_warehouse_id, line.product_id, q, valueText, cost]);
              for (const [loc, warehouseId, delta, val] of [["in_transit", null, `-${q}`, `-${valueText}`], ["warehouse", doc.destination_warehouse_id, q, valueText]]) await client.query("INSERT INTO stockroom.stock_movements(tenant_id,document_line_id,warehouse_id,product_id,product_batch_id,transfer_line_id,location_type,event_type,quantity_delta,unit_cost,value_delta,business_date,actor_id,posting_key) VALUES($1,$2,$3,$4,$5,$6,$7,'transfer_receive',$8::numeric,$9,$10::numeric,$11,$12,$13)", [tenantId, line.id, warehouseId, line.product_id, line.product_batch_id, line.id, loc, delta, cost, val, doc.business_date, session.user_id, `${body.idempotencyKey}:${line.id}:${loc}`]);
              await client.query("UPDATE stockroom.stock_transfer_lines SET received_quantity=received_quantity+$3::numeric WHERE tenant_id=$1 AND stock_document_line_id=$2", [tenantId, line.id, q]);
            }
          }
          const { rows: [totals] } = await client.query(`SELECT COALESCE(sum(shipped_quantity),0)::text shipped,COALESCE(sum(received_quantity),0)::text received,COALESCE(sum(cancelled_quantity),0)::text cancelled,COALESCE(sum(lost_quantity),0)::text lost,COALESCE(sum(t.quantity),0)::text transit,COALESCE(sum(l.quantity),0)::text requested FROM stockroom.stock_document_lines l JOIN stockroom.stock_transfer_lines tl ON tl.tenant_id=l.tenant_id AND tl.stock_document_line_id=l.id LEFT JOIN stockroom.transfer_in_transit_balances t ON t.tenant_id=l.tenant_id AND t.stock_document_line_id=l.id WHERE l.tenant_id=$1 AND l.document_id=$2`, [tenantId, transferId]);
          let status = "draft";
          if (scaledDecimal(totals.transit, 3) > 0n) status = scaledDecimal(totals.received, 3) > 0n ? "partially_received" : scaledDecimal(totals.shipped, 3) < scaledDecimal(totals.requested, 3) ? "partially_shipped" : "in_transit";
          else if (scaledDecimal(totals.shipped, 3) > 0n || scaledDecimal(totals.cancelled, 3) > 0n) status = scaledDecimal(totals.received, 3) + scaledDecimal(totals.lost, 3) + scaledDecimal(totals.cancelled, 3) >= scaledDecimal(totals.requested, 3) ? "received" : scaledDecimal(totals.received, 3) > 0n ? "partially_received" : "partially_shipped";
          await client.query("UPDATE stockroom.stock_documents SET status=$3,posted_by=COALESCE(posted_by,$4),posted_at=COALESCE(posted_at,now()),version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2", [tenantId, transferId, status, session.user_id]);
          await client.query("UPDATE stockroom.stock_transfers SET shipped_at=CASE WHEN $3 IN('in_transit','partially_shipped','partially_received','received') THEN COALESCE(shipped_at,now()) ELSE shipped_at END,received_at=CASE WHEN $3 IN('received','partially_received') AND NOT EXISTS(SELECT 1 FROM stockroom.transfer_in_transit_balances WHERE tenant_id=$1 AND stock_document_line_id IN(SELECT id FROM stockroom.stock_document_lines WHERE tenant_id=$1 AND document_id=$2) AND quantity>0) THEN now() ELSE received_at END WHERE tenant_id=$1 AND stock_document_id=$2", [tenantId, transferId, status]);
          await auditLocation(client, req, tenantId, session.user_id, `transfer.${action}`, "stock_document", transferId, { lines: inputLines, ...(body.reason ? { reason: body.reason.trim() } : {}) });
        }
        const response = { id: transferId, status: action === "cancel" ? "cancelled" : "updated" };
        await client.query("INSERT INTO stockroom.stock_transfer_actions(tenant_id,idempotency_key,stock_document_id,action,request_hash,response) VALUES($1,$2,$3,$4,$5,$6::jsonb)", [tenantId, body.idempotencyKey, transferId, action, requestHash, JSON.stringify(response)]);
        return response;
      });
      json(res, 200, result); return true;
    }

    const stockMatch = new RegExp(`^${API}/tenants/(${UUID})/warehouses/(${UUID})/stock$`, "i").exec(path);
    if (method === "GET" && stockMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const tenantId = stockMatch[1].toLowerCase();
      const warehouseId = stockMatch[2].toLowerCase();
      const snapshot = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "stock.read");
        await warehouseAccess(client, tenantId, actor, warehouseId);
        const canReadCosts = actor.permissions.has("reports.cost.read");
        const { rows } = await client.query(
          `SELECT p.id AS product_id,p.sku,p.name,p.status AS product_status,u.name AS unit,u.allows_fraction,p.track_batches,
                  COALESCE(b.quantity_on_hand,0)::text AS quantity,COALESCE(cb.quarantine_quantity,0)::text AS quarantine_quantity,COALESCE(cb.damaged_quantity,0)::text AS damaged_quantity,
                  pb.id AS batch_id,pb.batch_number,pb.status AS batch_status,
                  COALESCE((SELECT sum(sr.quantity) FROM stockroom.stock_reservations sr WHERE sr.tenant_id=b.tenant_id AND sr.warehouse_id=b.warehouse_id AND sr.product_id=b.product_id AND sr.product_batch_id IS NOT DISTINCT FROM b.product_batch_id AND sr.status='active'),0)::text AS reserved_quantity,
                  pb.manufactured_on::text AS manufactured_on,pb.expires_on::text AS expires_on,pb.mrp::text,
                  ${canReadCosts ? "v.average_unit_cost::text" : "NULL::text"} AS unit_cost
             FROM stockroom.products p JOIN stockroom.units u ON u.id=p.unit_id
             LEFT JOIN stockroom.product_batches pb ON pb.tenant_id=p.tenant_id AND pb.product_id=p.id
                AND (EXISTS (SELECT 1 FROM stockroom.stock_balances sb WHERE sb.tenant_id=pb.tenant_id AND sb.warehouse_id=$2 AND sb.product_batch_id=pb.id)
                  OR EXISTS (SELECT 1 FROM stockroom.stock_condition_balances scb WHERE scb.tenant_id=pb.tenant_id AND scb.warehouse_id=$2 AND scb.product_batch_id=pb.id))
             LEFT JOIN stockroom.stock_balances b ON b.tenant_id=p.tenant_id AND b.product_id=p.id AND b.warehouse_id=$2
               AND b.product_batch_id IS NOT DISTINCT FROM pb.id
              LEFT JOIN (SELECT tenant_id,warehouse_id,product_id,product_batch_id,
                                sum(quantity_on_hand) FILTER (WHERE disposition='quarantine') AS quarantine_quantity,
                                sum(quantity_on_hand) FILTER (WHERE disposition='damaged') AS damaged_quantity
                           FROM stockroom.stock_condition_balances WHERE tenant_id=$1 AND warehouse_id=$2
                          GROUP BY tenant_id,warehouse_id,product_id,product_batch_id) cb
                ON cb.tenant_id=p.tenant_id AND cb.product_id=p.id AND cb.warehouse_id=$2 AND cb.product_batch_id IS NOT DISTINCT FROM pb.id
             LEFT JOIN stockroom.stock_valuations v ON v.tenant_id=p.tenant_id AND v.product_id=p.id AND v.warehouse_id=$2
            WHERE p.tenant_id=$1 AND (p.status='active' OR EXISTS
               (SELECT 1 FROM stockroom.stock_balances archived_stock WHERE archived_stock.tenant_id=p.tenant_id AND archived_stock.product_id=p.id AND archived_stock.warehouse_id=$2)
               OR EXISTS (SELECT 1 FROM stockroom.stock_condition_balances held_stock WHERE held_stock.tenant_id=p.tenant_id AND held_stock.product_id=p.id AND held_stock.warehouse_id=$2))
            ORDER BY p.name,p.id,pb.batch_number NULLS FIRST,pb.id`, [tenantId, warehouseId]
        );
        return { rows: rows.map((row) => ({
          productId: row.product_id, sku: row.sku, name: row.name, unit: row.unit, allowsFraction: row.allows_fraction, trackBatches: row.track_batches, productActive: row.product_status === "active",
          quantity: Number(row.quantity), quarantineQuantity: Number(row.quarantine_quantity), damagedQuantity: Number(row.damaged_quantity), reservedQuantity: Number(row.reserved_quantity), availableQuantity: Math.max(0, Number(row.quantity) - Number(row.reserved_quantity)), ...(row.batch_id ? { batchId: row.batch_id, batchNumber: row.batch_number, batchActive: row.batch_status === "active" } : {}),
          ...(row.manufactured_on ? { manufacturedAt: row.manufactured_on } : {}), ...(row.expires_on ? { expiresAt: row.expires_on } : {}),
          ...(row.mrp !== null ? { mrp: Number(row.mrp) } : {}),
          ...(canReadCosts && row.unit_cost !== null ? { unitCost: Number(row.unit_cost) } : {}),
        })), canReadCosts, canAdjust: actor.permissions.has("adjustments.post") };
      });
      json(res, 200, snapshot);
      return true;
    }

    if (method === "GET" && path === `${API}/platform-admin/session`) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const admin = await transaction((client) => platformAdminAccess(client, session));
      json(res, 200, { id: admin.id, email: admin.email }); return true;
    }

    if (method === "GET" && path === `${API}/platform-admin/plans`) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const plans = await transaction(async (client) => { await platformAdminAccess(client, session); return Object.values(PLAN_CATALOG); });
      json(res, 200, { plans }); return true;
    }

    if (method === "GET" && path === `${API}/platform-admin/overview`) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const overview = await transaction(async (client) => {
        await platformAdminAccess(client, session);
        const { rows: [row] } = await client.query(
          `SELECT (SELECT count(*)::int FROM stockroom.tenants) AS workspaces,
                  (SELECT count(*)::int FROM stockroom.tenants WHERE status='active') AS active_workspaces,
                  (SELECT count(*)::int FROM stockroom.users WHERE status='active') AS active_users,
                  (SELECT count(*)::int FROM stockroom.upgrade_requests WHERE status IN ('new','contacted','offer_sent')) AS open_requests,
                  (SELECT count(*)::int FROM stockroom.upgrade_requests WHERE status='new') AS new_requests,
                  (SELECT count(*)::int FROM stockroom.tenants t CROSS JOIN LATERAL stockroom.current_billing(t) b WHERE b.plan_key='free') AS free_workspaces,
                  (SELECT count(*)::int FROM stockroom.tenants t CROSS JOIN LATERAL stockroom.current_billing(t) b WHERE b.plan_key='starter') AS starter_workspaces,
                  (SELECT count(*)::int FROM stockroom.tenants t CROSS JOIN LATERAL stockroom.current_billing(t) b WHERE b.plan_key='business') AS business_workspaces`
        );
        return row;
      });
      json(res, 200, overview); return true;
    }

    if (method === "GET" && path === `${API}/platform-admin/report`) {
      const session = await currentSession(req,false);
      if (!session) throw new HttpError(401,"unauthenticated");
      const params = new URL(req.url,"http://localhost").searchParams;
      const id=params.get("workspace"), offset=params.get("offset") || "0";
      if (!/^\d{1,6}$/.test(offset) || id && !new RegExp(`^${UUID}$`,"i").test(id)) throw new HttpError(400,"validation_failed");
      const rows = await transaction(async client => {
        await platformAdminAccess(client,session);
        const { adminReport } = await import("./admin-reports.mjs");
        return adminReport(client,params.get("name"),Number(offset),id);
      });
      if (!rows) throw new HttpError(400,"validation_failed");
      json(res,200,{rows}); return true;
    }

    const revokeMatch = new RegExp(`^${API}/platform-admin/users/(${UUID})/revoke-sessions$`,"i").exec(path);
    if (method==="POST" && revokeMatch) {
      const session=await currentSession(req,false);
      if (!session) throw new HttpError(401,"unauthenticated");
      await requireCsrf(req,session);
      const id=revokeMatch[1].toLowerCase();
      if (!await rateLimit(req,keyedHash(config.rateSecret,`admin-revoke:${session.user_id}`),20,900,{includeIp:false})) throw new HttpError(429,"rate_limited");
      await transaction(async client=>{
        const admin=await platformAdminAccess(client,session);
        const {rowCount}=await client.query("SELECT id FROM stockroom.users WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM stockroom.platform_admins WHERE user_id=$1 AND status='active') FOR UPDATE",[id]);
        if (!rowCount) throw new HttpError(404,"not_found");
        const result=await client.query("UPDATE stockroom.sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>now() AND idle_expires_at>now()",[id]);
        if(result.rowCount) await logPlatformAdminEvent(client,admin.id,"user.sessions_revoked","user",id,null,{count:result.rowCount});
      });
      json(res,200,{revoked:true}); return true;
    }

    const platformListMatch = new RegExp(`^${API}/platform-admin/(workspaces|users|upgrade-requests|activity|payments)$`, "i").exec(path);
    if (method === "GET" && platformListMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const params = new URL(req.url, "http://localhost").searchParams;
      const keys = [...params.keys()];
      const listType = platformListMatch[1].toLowerCase();
      const allowed = listType==="workspaces" ? ["q","limit","offset","status","plan","sort","from","to","payment","idle","usage"] : listType === "upgrade-requests" ? ["status", "q", "limit", "offset"] : listType === "payments" ? ["status", "q", "from", "to", "limit", "offset"] : listType === "activity" ? ["limit", "offset"] : ["q", "limit", "offset"];
      const limitText = params.get("limit") ?? "50"; const offsetText = params.get("offset") ?? "0";
      const q = params.get("q")?.trim() || null; const status = params.get("status") || null;
      const from = params.get("from") || null; const to = params.get("to") || null;
      const allowedStatuses = listType==="workspaces" ? ["active","suspended","closed"] : listType === "upgrade-requests" ? ["new","contacted","offer_sent","upgraded","closed"] : ["created","paid","refunded"];
      if (new Set(keys).size !== keys.length || keys.some((key) => !allowed.includes(key)) || !/^\d{1,3}$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 100 || !/^\d{1,6}$/.test(offsetText) || Number(offsetText) > 100000 || q && q.length > 100 || status && !allowedStatuses.includes(status) || listType === "payments" && (from && !validDate(from) || to && !validDate(to) || from && to && from > to)) throw new HttpError(400, "validation_failed");
      const data = await transaction(async (client) => {
        const admin = await platformAdminAccess(client, session);
        const limit = Number(limitText); const offset = Number(offsetText); const search = q ? `%${q}%` : null;
        if (listType === "payments") {
          // shortcut: payment status is webhook-backed, add provider refresh when admins need manual reconciliation.
          const [{ rows: payments }, { rows: [summary] }] = await Promise.all([
            client.query(
              `SELECT p.id,p.tenant_id,t.name AS workspace,owner.email AS owner_email,p.plan_key,p.amount,p.currency,p.status,p.created_at,p.paid_at,p.period_start,p.period_end,p.razorpay_order_id,p.razorpay_payment_id
                 FROM stockroom.plan_payments p JOIN stockroom.tenants t ON t.id=p.tenant_id
                 LEFT JOIN LATERAL (
                   SELECT u.email FROM stockroom.memberships m JOIN stockroom.roles r ON r.id=m.role_id JOIN stockroom.users u ON u.id=m.user_id
                    WHERE m.tenant_id=p.tenant_id AND m.status='active' AND r.key='tenant_owner' ORDER BY u.email LIMIT 1
                 ) owner ON true
                WHERE ($1::text IS NULL OR p.status=$1) AND ($2::text IS NULL OR t.name ILIKE $2 OR owner.email ILIKE $2 OR p.plan_key ILIKE $2 OR p.razorpay_order_id ILIKE $2 OR COALESCE(p.razorpay_payment_id,'') ILIKE $2)
                  AND ($3::date IS NULL OR p.created_at >= ($3::date::timestamp AT TIME ZONE 'UTC'))
                  AND ($4::date IS NULL OR p.created_at < (($4::date + 1)::timestamp AT TIME ZONE 'UTC'))
                ORDER BY p.created_at DESC,p.id LIMIT $5 OFFSET $6`, [status, search, from, to, limit + 1, offset]
            ),
            client.query(
              `SELECT COALESCE(sum(amount) FILTER (WHERE status IN ('paid','refunded')),0)::text AS captured_amount,
                      count(*) FILTER (WHERE status='paid')::int AS paid_count,
                      count(*) FILTER (WHERE status='created')::int AS pending_count,
                      count(*) FILTER (WHERE status='refunded')::int AS refunded_count
                 FROM stockroom.plan_payments`
            ),
          ]);
          return { payments, summary };
        }
        if (listType === "upgrade-requests") {
          const { rows } = await client.query(
            `SELECT r.id,r.tenant_id,t.name AS workspace,(SELECT plan_key FROM stockroom.current_billing(t)) AS current_plan,r.current_plan_key,r.requested_plan_key,r.status,
                    r.message,r.admin_notes,r.created_at,r.updated_at,requester.email AS requester,
                    ${quotaUsage.teamMembers} AS active_members,
                    ${quotaUsage.activeProducts} AS active_products,
                     ${quotaUsage.monthlyInvoices} AS invoices_this_month,
                    ${quotaUsage.branches} AS active_branches,
                    ${quotaUsage.warehouses} AS active_warehouses
               FROM stockroom.upgrade_requests r JOIN stockroom.tenants t ON t.id=r.tenant_id
               JOIN stockroom.users requester ON requester.id=r.requested_by
              WHERE ($1::text IS NULL OR r.status=$1) AND ($2::text IS NULL OR t.name ILIKE $2 OR requester.email ILIKE $2)
              ORDER BY CASE r.status WHEN 'new' THEN 0 WHEN 'contacted' THEN 1 WHEN 'offer_sent' THEN 2 ELSE 3 END,r.created_at DESC,r.id DESC
              LIMIT $3 OFFSET $4`, [status, search, limit, offset]
          );
          return { requests: rows.map((row) => ({ id: row.id, tenantId: row.tenant_id, workspace: row.workspace, currentPlan: row.current_plan, requestedPlan: row.requested_plan_key, status: row.status, message: row.message, adminNotes: row.admin_notes, requester: row.requester, createdAt: row.created_at, updatedAt: row.updated_at, usage: { activeMembers: row.active_members, activeProducts: row.active_products, invoicesThisMonth: row.invoices_this_month, activeBranches: row.active_branches, activeWarehouses: row.active_warehouses } })) };
        }
        if (listType === "workspaces") {
          const plan=params.get("plan") || null, payment=params.get("payment") || null, idle=params.get("idle") || null;
          const sort=params.get("sort") || "newest", usage=params.get("usage");
          const order={newest:"t.created_at DESC",oldest:"t.created_at",name:"lower(t.name)"};
          if (!Object.hasOwn(order,sort) || plan && !Object.hasOwn(PLAN_CATALOG,plan) || payment && !["created","paid","refunded"].includes(payment) ||
              idle && !["30","90"].includes(idle) || usage && usage!=="full" || from && !validDate(from) || to && !validDate(to) || from && to && from>to) throw new HttpError(400,"validation_failed");
          const {rows}=await client.query(
            `SELECT t.id,t.name,t.status,t.archived_from,b.plan_key,t.created_at,owner.email AS owner_email,
                    ${quotaUsage.teamMembers} AS active_members,${quotaUsage.activeProducts} AS active_products,
                    ${quotaUsage.monthlyInvoices} AS invoices_this_month,${quotaUsage.branches} AS active_branches,${quotaUsage.warehouses} AS active_warehouses
               FROM stockroom.tenants t CROSS JOIN LATERAL stockroom.current_billing(t) b
               LEFT JOIN LATERAL (SELECT u.email,u.display_name FROM stockroom.memberships m JOIN stockroom.roles r ON r.id=m.role_id
                 JOIN stockroom.users u ON u.id=m.user_id WHERE m.tenant_id=t.id AND m.status='active' AND r.key='tenant_owner' ORDER BY u.email LIMIT 1) owner ON true
              WHERE ($1::text IS NULL OR t.name ILIKE $1 OR owner.email ILIKE $1 OR owner.display_name ILIKE $1 OR t.id::text ILIKE $1)
                AND ($4::text IS NULL OR t.status=$4) AND ($5::text IS NULL OR b.plan_key=$5)
                AND ($6::date IS NULL OR t.created_at>=($6::date::timestamp AT TIME ZONE 'UTC'))
                AND ($7::date IS NULL OR t.created_at<(($7::date+1)::timestamp AT TIME ZONE 'UTC'))
                AND ($8::text IS NULL OR EXISTS(SELECT 1 FROM stockroom.plan_payments p WHERE p.tenant_id=t.id AND p.status=$8))
                AND ($9::int IS NULL OR (t.created_at<now()-$9*interval '1 day' AND NOT EXISTS(SELECT 1 FROM stockroom.audit_events e WHERE e.tenant_id=t.id AND e.occurred_at>=now()-$9*interval '1 day')))
                AND ($10::jsonb IS NULL OR ${quotaUsage.teamMembers} >= ($10->>b.plan_key)::int)
              ORDER BY ${order[sort]},t.id LIMIT $2 OFFSET $3`,[search,limit,offset,status,plan,from,to,payment,idle,usage ? JSON.stringify(Object.fromEntries(Object.entries(PLAN_CATALOG).map(([key,p])=>[key,p.teamMembers]))) : null]);
          return { workspaces: rows.map((row) => ({ archivedFrom:row.archived_from,id:row.id,name:row.name,status:row.status,plan:row.plan_key,ownerEmail:row.owner_email, createdAt: row.created_at, usage: { activeMembers: row.active_members, activeProducts: row.active_products, invoicesThisMonth: row.invoices_this_month, activeBranches: row.active_branches, activeWarehouses: row.active_warehouses } })) };
        }
        if (listType === "users") {
          const { rows } = await client.query(
            `SELECT u.id,u.email,u.status,u.created_at,u.display_name,
                    EXISTS(SELECT 1 FROM stockroom.platform_admins WHERE user_id=u.id AND status='active') AS privileged,
                    (SELECT max(e.occurred_at) FROM stockroom.security_events e WHERE e.user_id=u.id AND e.action IN ('login_succeeded','google_login_succeeded')) AS last_login,
                    (SELECT count(*)::int FROM stockroom.security_events e WHERE e.user_id=u.id AND e.action='login_failed' AND e.occurred_at>=now()-interval '30 days') AS failed_logins_30d,
                    (SELECT count(*)::int FROM stockroom.sessions s WHERE s.user_id=u.id AND s.revoked_at IS NULL AND s.expires_at>now() AND s.idle_expires_at>now()) AS active_sessions,
                    EXISTS(SELECT 1 FROM stockroom.oauth_identities g WHERE g.user_id=u.id AND g.provider='google') AS google_connected,
                    (SELECT COALESCE(json_agg(json_build_object('tenantId',t.id,'workspace',t.name,'role',role.key) ORDER BY t.name),'[]'::json)
                       FROM stockroom.memberships m JOIN stockroom.tenants t ON t.id=m.tenant_id JOIN stockroom.roles role ON role.id=m.role_id
                      WHERE m.user_id=u.id AND m.status='active' AND t.status='active') AS memberships
               FROM stockroom.users u WHERE ($1::text IS NULL OR u.email ILIKE $1 OR u.display_name ILIKE $1 OR u.id::text ILIKE $1)
              ORDER BY u.created_at DESC,u.id LIMIT $2 OFFSET $3`, [search, limit, offset]
          );
          return { users: rows.map((row) => ({ name:row.display_name, privileged:row.privileged,id: row.id, email: row.email, status: row.status, createdAt: row.created_at, lastLogin: row.last_login, failedLogins30d: row.failed_logins_30d, activeSessions: row.active_sessions, googleConnected: row.google_connected, memberships: row.memberships })) };
        }
        const { rows } = await client.query(
          `SELECT e.id,e.admin_user_id,u.email AS admin_email,e.tenant_id,t.name AS workspace,e.action,e.entity_type,e.entity_id,e.details,e.occurred_at
             FROM stockroom.platform_admin_events e LEFT JOIN stockroom.users u ON u.id=e.admin_user_id
             LEFT JOIN stockroom.tenants t ON t.id=e.tenant_id
            ORDER BY e.occurred_at DESC,e.id DESC LIMIT $1 OFFSET $2`, [Math.min(limit, 100), offset]
        );
        return { events: rows };
      });
      json(res, 200, data); return true;
    }

    const platformPlanMatch = new RegExp(`^${API}/platform-admin/workspaces/(${UUID})/plan$`, "i").exec(path);
    if (method === "PATCH" && platformPlanMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req, false, 8192); requireKeys(body, ["planKey"]);
      if (!Object.hasOwn(PLAN_CATALOG, body.planKey)) throw new HttpError(400, "validation_failed");
      const tenantId = platformPlanMatch[1].toLowerCase();
      const output = await transaction(async (client) => {
        const admin = await platformAdminAccess(client, session);
        const { rows: [tenant] } = await client.query("SELECT plan_key FROM stockroom.tenants WHERE id=$1 FOR UPDATE", [tenantId]);
        if (!tenant) throw new HttpError(404, "not_found");
        await client.query("UPDATE stockroom.tenants SET plan_key=$2,billing_reset_at=clock_timestamp(),updated_at=now() WHERE id=$1", [tenantId, body.planKey]);
        await client.query("UPDATE stockroom.plan_payments SET superseded_at=now() WHERE tenant_id=$1 AND status='created' AND superseded_at IS NULL", [tenantId]);
        await logPlatformAdminEvent(client, admin.id, "workspace.plan_assigned", "tenant", tenantId, tenantId, { fromPlan: tenant.plan_key, toPlan: body.planKey });
        return { plan: body.planKey };
      });
      json(res, 200, output); return true;
    }

    const platformWorkspaceStatusMatch = new RegExp(`^${API}/platform-admin/workspaces/(${UUID})/status$`, "i").exec(path);
    if (method === "PATCH" && platformWorkspaceStatusMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req,false,8192); requireKeys(body,["status","reason"]);
      if (!["active","suspended","archive","restore"].includes(body.status) || typeof body.reason !== "string" || !body.reason.trim() || body.reason.length>500) throw new HttpError(400,"validation_failed");
      const tenantId = platformWorkspaceStatusMatch[1].toLowerCase();
      if (!await rateLimit(req,keyedHash(config.rateSecret,`admin-status:${session.user_id}`),30,900,{includeIp:false})) throw new HttpError(429,"rate_limited");
      const output = await transaction(async client => {
        const admin = await platformAdminAccess(client,session);
        const { rows:[tenant] } = await client.query("SELECT status,archived_from FROM stockroom.tenants WHERE id=$1 FOR UPDATE",[tenantId]);
        if (!tenant) throw new HttpError(404,"not_found");
        const restore = body.status==="restore", archive = body.status==="archive";
        if (restore ? !tenant.archived_from : tenant.status==="closed") throw new HttpError(409,"invalid_status_transition");
        const status = restore ? tenant.archived_from : archive ? "closed" : body.status;
        if (tenant.status !== status) {
          await client.query("UPDATE stockroom.tenants SET status=$2,archived_from=$3,updated_at=now() WHERE id=$1",[tenantId,status,archive ? tenant.status : null]);
          const action = restore ? "restored" : archive ? "archived" : status==="active" ? "reactivated" : "suspended";
          await logPlatformAdminEvent(client,admin.id,`workspace.${action}`,"tenant",tenantId,tenantId,{fromStatus:tenant.status,toStatus:status,reason:body.reason.trim()});
        }
        return {status};
      });
      json(res, 200, output); return true;
    }

    const platformRequestMatch = new RegExp(`^${API}/platform-admin/upgrade-requests/(${UUID})$`, "i").exec(path);
    if (method === "PATCH" && platformRequestMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req, false, 8192); requireKeys(body, ["status"], ["adminNotes"]);
      const statuses = ["new","contacted","offer_sent","upgraded","closed"];
      if (!statuses.includes(body.status) || body.adminNotes !== undefined && (typeof body.adminNotes !== "string" || body.adminNotes.length > 2000)) throw new HttpError(400, "validation_failed");
      const id = platformRequestMatch[1].toLowerCase();
      const output = await transaction(async (client) => {
        const admin = await platformAdminAccess(client, session);
        const { rows: [request] } = await client.query("SELECT id,tenant_id,status,current_plan_key,requested_plan_key,admin_notes FROM stockroom.upgrade_requests WHERE id=$1 FOR UPDATE", [id]);
        if (!request) throw new HttpError(404, "not_found");
        const transitions = { new: ["contacted","closed"], contacted: ["offer_sent","upgraded","closed"], offer_sent: ["upgraded","closed"], upgraded: [], closed: [] };
        if (body.status !== request.status && !transitions[request.status].includes(body.status)) throw new HttpError(409, "invalid_status_transition");
        const notes = body.adminNotes === undefined ? request.admin_notes : body.adminNotes.trim();
        await client.query("UPDATE stockroom.upgrade_requests SET status=$2,admin_notes=$3,assigned_to=COALESCE(assigned_to,$4),updated_at=now() WHERE id=$1", [id, body.status, notes, admin.id]);
        if (body.status === "upgraded" && request.status !== "upgraded") {
          const { rows: [tenant] } = await client.query("SELECT plan_key FROM stockroom.tenants WHERE id=$1 FOR UPDATE", [request.tenant_id]);
          if (PLAN_RANK[request.requested_plan_key] > PLAN_RANK[tenant.plan_key]) {
            await client.query("UPDATE stockroom.tenants SET plan_key=$2,updated_at=now() WHERE id=$1", [request.tenant_id, request.requested_plan_key]);
          }
        }
        await logPlatformAdminEvent(client, admin.id, "upgrade_request.updated", "upgrade_request", id, request.tenant_id, { fromStatus: request.status, toStatus: body.status, plan: body.status === "upgraded" ? request.requested_plan_key : undefined });
        return { id, status: body.status, adminNotes: notes };
      });
      json(res, 200, output); return true;
    }

    const tenantPlanMatch = new RegExp(`^${API}/tenants/(${UUID})/plan$`, "i").exec(path);
    if (tenantPlanMatch && method === "GET") {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const tenantId = tenantPlanMatch[1].toLowerCase();
      const output = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId);
        const { rows: [row] } = await client.query(
          `SELECT b.*, t.timezone, (date_trunc('month', now() AT TIME ZONE t.timezone) + interval '1 month')::date::text AS resets_on,
                  ${quotaUsage.teamMembers} AS active_members,
                  ${quotaUsage.activeProducts} AS active_products,
                   ${quotaUsage.monthlyInvoices} AS invoices_this_month,
                  ${quotaUsage.branches} AS active_branches,
                  ${quotaUsage.warehouses} AS active_warehouses
             FROM stockroom.tenants t CROSS JOIN LATERAL stockroom.billing_details(t) b WHERE t.id=$1`, [tenantId]
        );
        const { rows: [request] } = await client.query("SELECT id,requested_plan_key,status,created_at FROM stockroom.upgrade_requests WHERE tenant_id=$1 AND status IN ('new','contacted','offer_sent') AND requested_plan_key=ANY($2::text[])", [tenantId, Object.keys(PLAN_RANK).filter((key) => PLAN_RANK[key] > PLAN_RANK[row.plan_key])]);
        const plans = plansForEmail(session.email_normalized, env);
        const canRequest = actor.role === "tenant_owner";
        const history = canRequest ? (await client.query(
          `SELECT id, plan_key, amount, status, created_at, paid_at, period_start, period_end, razorpay_order_id, razorpay_payment_id,
                  superseded_at IS NOT NULL AS replaced,
                  status='paid' AND (superseded_at IS NOT NULL OR (monthly AND period_end IS NULL)) AS refund_review
             FROM stockroom.plan_payments WHERE tenant_id=$1 ORDER BY created_at DESC, id DESC LIMIT 20`, [tenantId]
        )).rows : [];
        return { invoiceResetOn: row.resets_on, plans, plan: plans.find((plan) => plan.key === row.plan_key), paidThrough: row.paid_through, billingTimezone: row.timezone, renewalQueued: row.renewal_queued, nextPlan: row.next_plan, billingState: row.billing_state, graceEndsAt: row.grace_ends_at, lastPaidPlan: row.last_paid_plan, renewalEnd: row.renewal_end, history, usage: { activeMembers: row.active_members, activeProducts: row.active_products, invoicesThisMonth: row.invoices_this_month, activeBranches: row.active_branches, activeWarehouses: row.active_warehouses }, canRequest, checkoutAvailable: Boolean(razorpayCredentials(env)), request: request ? { id: request.id, plan: request.requested_plan_key, status: request.status, createdAt: request.created_at } : null };
      });
      json(res, 200, output); return true;
    }

    const notificationsMatch = new RegExp(`^${API}/tenants/(${UUID})/notifications(?:/(read|read-all))?$`, "i").exec(path);
    if (notificationsMatch && method === "GET" && !notificationsMatch[2]) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const tenantId = notificationsMatch[1].toLowerCase();
      const output = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId);
        return workspaceNotifications(client, tenantId, actor, session.user_id);
      });
      json(res, 200, output); return true;
    }
    if (notificationsMatch && method === "POST" && notificationsMatch[2]) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const mode = notificationsMatch[2].toLowerCase();
      const body = await readJson(req, false, 8192);
      if (mode === "read-all") requireKeys(body, []);
      else {
        requireKeys(body, ["ids"]);
        if (!Array.isArray(body.ids) || body.ids.length > 9 || body.ids.some((id) => typeof id !== "string" || !/^(?:plan:(?:branches|warehouses|activeProducts|monthlyInvoices|teamMembers|renewal[059])|stock:low|sales:(?:dispatch|unpaid))$/.test(id)) || new Set(body.ids).size !== body.ids.length) throw new HttpError(400, "validation_failed");
      }
      const tenantId = notificationsMatch[1].toLowerCase();
      const output = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId);
        const current = await workspaceNotifications(client, tenantId, actor, session.user_id);
        const ids = mode === "read-all" ? current.notifications.map((item) => item.id) : body.ids.filter((id) => current.notifications.some((item) => item.id === id));
        if (ids.length) await client.query(
          `INSERT INTO stockroom.notification_reads(tenant_id,user_id,notification_key)
           SELECT $1,$2,notification_key FROM unnest($3::text[]) AS items(notification_key)
           ON CONFLICT(tenant_id,user_id,notification_key) DO UPDATE SET read_at=now()`, [tenantId, session.user_id, ids]
        );
        return workspaceNotifications(client, tenantId, actor, session.user_id);
      });
      json(res, 200, output); return true;
    }

    const tenantUpgradeRequestMatch = new RegExp(`^${API}/tenants/(${UUID})/upgrade-requests$`, "i").exec(path);
    if (method === "POST" && tenantUpgradeRequestMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const body = await readJson(req, false, 8192); requireKeys(body, ["planKey"], ["message"]);
      if (!["starter","business"].includes(body.planKey) || body.message !== undefined && (typeof body.message !== "string" || body.message.length > 500)) throw new HttpError(400, "validation_failed");
      const tenantId = tenantUpgradeRequestMatch[1].toLowerCase(); const message = (body.message || "").trim();
      try {
        const output = await transaction(async (client) => {
          const actor = await tenantAccess(client, session, tenantId);
          if (actor.role !== "tenant_owner") throw new HttpError(404, "not_found");
          const { rows: [tenant] } = await client.query("SELECT (SELECT plan_key FROM stockroom.current_billing(t)) AS plan_key FROM stockroom.tenants t WHERE t.id=$1 FOR UPDATE", [tenantId]);
          if (!tenant || PLAN_RANK[body.planKey] <= PLAN_RANK[tenant.plan_key]) throw new HttpError(400, "upgrade_plan_not_higher");
          const { rows: [pendingPayment] } = await client.query("SELECT id FROM stockroom.plan_payments WHERE tenant_id=$1 AND status='created' AND superseded_at IS NULL LIMIT 1", [tenantId]);
          if (pendingPayment) throw new HttpError(409, "payment_order_pending");
          const { rows: [request] } = await client.query("INSERT INTO stockroom.upgrade_requests(tenant_id,requested_by,current_plan_key,requested_plan_key,message) VALUES ($1,$2,$3,$4,$5) RETURNING id,status,requested_plan_key,created_at", [tenantId, session.user_id, tenant.plan_key, body.planKey, message]);
          await client.query("INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,summary) VALUES ($1,$2,'subscription.upgrade_requested','upgrade_request',$3,$4::jsonb)", [tenantId, session.user_id, request.id, JSON.stringify({ fromPlan: tenant.plan_key, toPlan: body.planKey })]);
          return { request: { id: request.id, plan: request.requested_plan_key, status: request.status, createdAt: request.created_at } };
        });
        json(res, 201, output); return true;
      } catch (error) {
        if (error?.code === "23505" && error.constraint === "upgrade_requests_one_open_per_tenant_idx") throw new HttpError(409, "upgrade_request_exists");
        throw error;
      }
    }

    const planPaymentMatch = new RegExp(`^${API}/tenants/(${UUID})/plan-payments/(orders|verify|reconcile)$`, "i").exec(path);
    if (planPaymentMatch && method === "POST") {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const tenantId = planPaymentMatch[1].toLowerCase();
      const mode = planPaymentMatch[2].toLowerCase();
      const credentials = razorpayCredentials(env);

      if (mode === "reconcile") {
        const body = await readJson(req, false, 8192);
        requireKeys(body, [], ["orderId"]);
        if (body.orderId !== undefined && (typeof body.orderId !== "string" || !/^order_[a-z0-9]{1,58}$/i.test(body.orderId))) throw new HttpError(400, "validation_failed");
        await transaction(async (client) => {
          const actor = await tenantAccess(client, session, tenantId);
          if (actor.role !== "tenant_owner") throw new HttpError(404, "not_found");
        });
        const { rows: payments } = await pool.query(
          `SELECT * FROM stockroom.plan_payments WHERE tenant_id=$1 AND
              (($2::text IS NOT NULL AND razorpay_order_id=$2) OR
               ($2 IS NULL AND superseded_at IS NULL AND status IN ('created','paid')))
            ORDER BY CASE WHEN status='created' THEN 0 ELSE 1 END,created_at DESC LIMIT 2`, [tenantId, body.orderId ?? null]
        );
        if (!payments.length) { json(res, 200, { status: "none", activated: false }); return true; }
        if (!credentials) throw new HttpError(503, "payments_unavailable");
        let status = "none";
        let activated = false;
        for (const stored of payments) {
          const result = await reconcilePlanPayment(pool, credentials, stored, queuePlanPaymentEmail);
          if (result === "unavailable") throw new HttpError(502, "payment_status_unavailable");
          if (result === "mismatch") throw new HttpError(409, "payment_mismatch");
          const nextStatus = result === "verified" ? "paid" : result;
          if (stored.status === "created" || status === "none") status = nextStatus;
          if (result === "verified") {
            if (stored.status === "created") activated = true;
          }
        }
        json(res, 200, { status, activated }); return true;
      }

      if (!credentials) throw new HttpError(503, "payments_unavailable");
      const { keyId, secret, authorization } = credentials;

      if (mode === "orders") {
        const body = await readJson(req, false, 8192);
        requireKeys(body, ["planKey"], ["message", "expectedAmount", "expectedStart"]);
        if (!["starter", "business"].includes(body.planKey)) throw new HttpError(400, "validation_failed");
        const output = await transaction(async (client) => {
          const actor = await tenantAccess(client, session, tenantId);
          if (actor.role !== "tenant_owner") throw new HttpError(404, "not_found");
          const { rowCount } = await client.query("SELECT id FROM stockroom.tenants WHERE id=$1 FOR UPDATE", [tenantId]);
          if (!rowCount) throw new HttpError(404, "not_found");
          const { rows: [tenant] } = await client.query(
            `SELECT b.* FROM stockroom.tenants t CROSS JOIN LATERAL stockroom.billing_details(t) b WHERE t.id=$1`, [tenantId]
          );
          const takesNextPeriod = Boolean(tenant.renewal_end);
          if (!takesNextPeriod && PLAN_RANK[body.planKey] <= PLAN_RANK[tenant.plan_key]) throw new HttpError(400, "upgrade_plan_not_higher");
          if (tenant.renewal_queued) throw new HttpError(409, "renewal_already_paid");
          if (body.message !== undefined && (typeof body.message !== "string" || body.message.length > 500)) throw new HttpError(400, "validation_failed");
          const message = (body.message || "").trim();
          const plans = plansForEmail(session.email_normalized, env);
          const amount = plans.find((plan) => plan.key === body.planKey).monthlyPrice * 100;
          if (!Number.isSafeInteger(amount) || amount < 100) throw new HttpError(400, "invalid_amount");
          const periodStart = takesNextPeriod ? tenant.paid_through : null;
          if ((body.expectedAmount !== undefined && body.expectedAmount !== amount)
            || (body.expectedStart !== undefined && body.expectedStart !== (periodStart?.toISOString() ?? null))) {
            throw new HttpError(409, "billing_quote_changed");
          }
          const { rows: open } = await client.query(
            "SELECT * FROM stockroom.plan_payments WHERE tenant_id=$1 AND status='created' AND superseded_at IS NULL ORDER BY created_at DESC FOR UPDATE", [tenantId]
          );
          const existing = open[0];
          if (open.length === 1 && existing.monthly && existing.razorpay_key_id === keyId && existing.plan_key === body.planKey && existing.amount === amount
            && (existing.quoted_period_start?.toISOString() ?? null) === (periodStart?.toISOString() ?? null)) {
            return { key_id: keyId, order_id: existing.razorpay_order_id, amount, currency: "INR" };
          }
          for (const pending of open) {
            const state = await inspectOpenCheckout(credentials, pending);
            if (state === "unavailable") throw new HttpError(502, "payment_status_unavailable");
            if (state === "pending") throw new HttpError(409, "payment_in_progress");
            if (state === "reconcile") return { reconcile: pending };
          }
          const receipt = `ss_${randomBytes(12).toString("hex")}`;
          let response;
          try {
            response = await fetch("https://api.razorpay.com/v1/orders", {
              method: "POST",
              headers: {
                Authorization: authorization,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ amount, currency: "INR", receipt, notes: { tenant_id: tenantId, plan_key: body.planKey } }),
              signal: AbortSignal.timeout(10000),
            });
          } catch { throw new HttpError(502, "payment_provider_unavailable"); }
          const order = await response.json().catch(() => null);
          if (!response.ok) {
            const providerError = order?.error;
            const authenticationFailed = response.status === 401 ||
              (response.status === 400 && typeof providerError?.description === "string" &&
                /^authentication failed\.?$/i.test(providerError.description.trim()));
            console.warn("[razorpay] order rejected", {
              requestId: req.requestId,
              status: response.status,
              code: typeof providerError?.code === "string" && /^[A-Z_]{1,60}$/.test(providerError.code) ? providerError.code : null,
              reason: typeof providerError?.reason === "string" && /^[a-z_]{1,80}$/.test(providerError.reason) ? providerError.reason : null,
              authenticationFailed,
            });
            throw new HttpError(502, authenticationFailed ? "payment_provider_auth_failed" : "payment_order_failed");
          }
          if (typeof order?.id !== "string" || !/^order_[a-z0-9]+$/i.test(order.id) ||
              order.amount !== amount || order.currency !== "INR") {
            console.warn("[razorpay] invalid order response", { requestId: req.requestId, status: response.status });
            throw new HttpError(502, "payment_order_invalid_response");
          }
          await client.query("UPDATE stockroom.plan_payments SET superseded_at=now() WHERE tenant_id=$1 AND status='created' AND superseded_at IS NULL", [tenantId]);
          await client.query("INSERT INTO stockroom.plan_payments(tenant_id,initiated_by,plan_key,previous_plan_key,message,amount,currency,razorpay_order_id,monthly,razorpay_key_id,quoted_period_start) VALUES ($1,$2,$3,$4,$5,$6,'INR',$7,true,$8,$9)", [tenantId, session.user_id, body.planKey, tenant.plan_key, message, amount, order.id, keyId, periodStart]);
          return { key_id: keyId, order_id: order.id, amount, currency: "INR" };
        });
        if (output.reconcile) {
          const result = await reconcilePlanPayment(pool, credentials, output.reconcile, queuePlanPaymentEmail);
          if (result === "unavailable") throw new HttpError(502, "payment_status_unavailable");
          if (result === "pending" || result === "checking" || result === "failed" || result === "mismatch") throw new HttpError(409, "payment_in_progress");
          if (result === "review") throw new HttpError(409, "payment_refund_review");
          throw new HttpError(409, "payment_status_updated");
        }
        json(res, 201, output); return true;
      }

      const body = await readJson(req, false, 8192);
      requireKeys(body, ["razorpay_payment_id", "razorpay_order_id", "razorpay_signature"]);
      if (![body.razorpay_payment_id, body.razorpay_order_id].every((value) => typeof value === "string" && /^[A-Za-z0-9_]{5,64}$/.test(value)) || typeof body.razorpay_signature !== "string" || !/^[a-f0-9]{64}$/i.test(body.razorpay_signature)) throw new HttpError(400, "validation_failed");
      const actor = await transaction(async (client) => tenantAccess(client, session, tenantId));
      if (actor.role !== "tenant_owner") throw new HttpError(404, "not_found");
      const { rows: [stored] } = await pool.query("SELECT id,tenant_id,initiated_by,plan_key,previous_plan_key,previous_plan_payment_id,amount,currency,status,razorpay_order_id,razorpay_payment_id,monthly FROM stockroom.plan_payments WHERE tenant_id=$1 AND razorpay_order_id=$2", [tenantId, body.razorpay_order_id]);
      if (!stored) throw new HttpError(400, "payment_order_not_found");
      const expected = createHmac("sha256", secret).update(`${stored.razorpay_order_id}|${body.razorpay_payment_id}`).digest();
      const supplied = Buffer.from(body.razorpay_signature, "hex");
      if (!timingSafeEqual(expected, supplied)) throw new HttpError(400, "payment_signature_invalid");
      const result = await confirmPlanPayment(pool, credentials, stored, body.razorpay_payment_id, queuePlanPaymentEmail);
      if (result === "unavailable") throw new HttpError(502, "payment_status_unavailable");
      if (result === "pending") throw new HttpError(409, "payment_not_captured");
      if (result === "mismatch") throw new HttpError(400, "payment_mismatch");
      if (result === "refunded") throw new HttpError(409, "payment_refunded");
      if (result === "review") throw new HttpError(409, "payment_refund_review");
      if (result === "failed") throw new HttpError(409, "payment_failed");
      json(res, 200, { verified: true }); return true;
    }

    const auditEventsMatch = new RegExp(`^${API}/tenants/(${UUID})/audit-events$`, "i").exec(path);
    if (method === "GET" && auditEventsMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const tenantId = auditEventsMatch[1].toLowerCase();
      const params = new URL(req.url, "http://localhost").searchParams;
      const limitText = params.get("limit") ?? "50";
      const allowed = ["limit", "cursor", "from", "to", "action", "entityType", "actor", "q"];
      const keys = [...params.keys()];
      if (new Set(keys).size !== keys.length || keys.some((key) => !allowed.includes(key)) || !/^\d{1,3}$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 100) throw new HttpError(400, "validation_failed");
      const from = params.get("from") || null; const to = params.get("to") || null;
      const action = params.get("action") || null; const entityType = params.get("entityType") || null;
      const actor = params.get("actor")?.trim() || null; const search = params.get("q")?.trim() || null;
      if (from && !validDate(from) || to && !validDate(to) || from && to && to < from || action && !/^[a-z][a-z0-9_.-]{0,99}$/.test(action) || entityType && !/^[a-z][a-z0-9_]{0,59}$/.test(entityType) || actor && actor.length > 100 || search && search.length > 120) throw new HttpError(400, "validation_failed");
      let cursorAt = null; let cursorId = null;
      if (params.has("cursor")) {
        try {
          const cursor = JSON.parse(Buffer.from(params.get("cursor"), "base64url").toString("utf8"));
          if (!cursor || typeof cursor.at !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(cursor.at) || !new RegExp(`^${UUID}$`, "i").test(cursor.id)) throw new Error("invalid cursor");
          cursorAt = cursor.at; cursorId = cursor.id;
        } catch { throw new HttpError(400, "validation_failed"); }
      }
      const result = await transaction(async (client) => {
        await tenantAccess(client, session, tenantId, "audit.read");
        const args = [tenantId, from, to, action, entityType, actor ? `%${actor}%` : null, search ? `%${search}%` : null, cursorAt, cursorId, Number(limitText) + 1];
        const { rows } = await client.query(
          `SELECT e.id,e.action,e.entity_type,e.entity_id,e.occurred_at,
                  to_char(e.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_timestamp,
                  COALESCE(u.email,'System') AS actor,e.summary
             FROM stockroom.audit_events e LEFT JOIN stockroom.users u ON u.id=e.actor_id
             WHERE e.tenant_id=$1 AND ($2::date IS NULL OR e.occurred_at >= ($2::date::timestamp AT TIME ZONE 'UTC'))
               AND ($3::date IS NULL OR e.occurred_at < (($3::date + interval '1 day')::timestamp AT TIME ZONE 'UTC'))
              AND ($4::text IS NULL OR e.action=$4) AND ($5::text IS NULL OR e.entity_type=$5)
              AND ($6::text IS NULL OR u.email ILIKE $6)
              AND ($7::text IS NULL OR e.action ILIKE $7 OR e.entity_type ILIKE $7 OR e.summary::text ILIKE $7 OR e.entity_id::text ILIKE $7)
              AND ($8::timestamptz IS NULL OR (e.occurred_at,e.id)<($8::timestamptz,$9::uuid))
            ORDER BY e.occurred_at DESC,e.id DESC LIMIT $10`, args
        );
        const hasMore = rows.length > Number(limitText);
        const pageRows = hasMore ? rows.slice(0, Number(limitText)) : rows;
        const last = pageRows.at(-1);
        return { events: pageRows.map((row) => ({ id: row.id, action: row.action, entityType: row.entity_type, entityId: row.entity_id, occurredAt: row.occurred_at.toISOString(), actor: row.actor, summary: row.summary || {} })), nextCursor: hasMore && last ? Buffer.from(JSON.stringify({ at: last.cursor_timestamp, id: last.id })).toString("base64url") : null };
      });
      json(res, 200, result); return true;
    }

    const movementMatch = new RegExp(`^${API}/tenants/(${UUID})/warehouses/(${UUID})/stock-movements$`, "i").exec(path);
    if (method === "GET" && movementMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const tenantId = movementMatch[1].toLowerCase();
      const warehouseId = movementMatch[2].toLowerCase();
      const params = new URL(req.url, "http://localhost").searchParams;
      const requestedLimit = params.get("limit") ?? "50";
      const queryKeys = [...params.keys()];
      if (!/^\d{1,3}$/.test(requestedLimit) || Number(requestedLimit) < 1 || Number(requestedLimit) > 100 || queryKeys.some((key) => !["limit", "cursor"].includes(key)) || new Set(queryKeys).size !== queryKeys.length) throw new HttpError(400, "validation_failed");
      const limit = Number(requestedLimit);
      let cursorDate = null; let cursorId = null;
      if (params.has("cursor")) {
        try {
          const decoded = Buffer.from(params.get("cursor"), "base64url").toString("utf8");
          const cursor = JSON.parse(decoded);
          if (!cursor || typeof cursor !== "object" || typeof cursor.date !== "string" || !validDate(cursor.date.slice(0, 10)) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(cursor.date) || !new RegExp(`^${UUID}$`, "i").test(cursor.id)) throw new Error("invalid cursor");
          cursorDate = cursor.date; cursorId = cursor.id;
        } catch { throw new HttpError(400, "validation_failed"); }
      }
      const result = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "stock.read");
        await warehouseAccess(client, tenantId, actor, warehouseId);
        const canReadCosts = actor.permissions.has("reports.cost.read");
        const { rows } = await client.query(
          `SELECT m.id,m.product_id,p.sku,p.name,u.name AS unit,m.product_batch_id,pb.batch_number,
                  m.quantity_delta::text,${canReadCosts ? "m.unit_cost::text" : "NULL::text"} AS unit_cost,m.business_date::text,m.posted_at,
                  to_char(m.posted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_timestamp,
                  d.document_number,d.document_type,d.reason,m.event_type
             FROM stockroom.stock_movements m
             JOIN stockroom.products p ON p.tenant_id=m.tenant_id AND p.id=m.product_id
             JOIN stockroom.units u ON u.id=p.unit_id
             JOIN stockroom.stock_document_lines l ON l.tenant_id=m.tenant_id AND l.id=m.document_line_id
             JOIN stockroom.stock_documents d ON d.tenant_id=l.tenant_id AND d.id=l.document_id
             LEFT JOIN stockroom.product_batches pb ON pb.tenant_id=m.tenant_id AND pb.id=m.product_batch_id
            WHERE m.tenant_id=$1 AND m.warehouse_id=$2 AND ($3::timestamptz IS NULL OR (m.posted_at,m.id)<($3::timestamptz,$4::uuid))
              AND ($5::boolean OR EXISTS (SELECT 1 FROM stockroom.membership_branch_scopes s JOIN stockroom.warehouses w ON w.tenant_id=s.tenant_id AND w.branch_id=s.branch_id WHERE s.membership_id=$6 AND w.id=m.warehouse_id)
                OR EXISTS (SELECT 1 FROM stockroom.membership_warehouse_scopes s WHERE s.membership_id=$6 AND s.warehouse_id=m.warehouse_id))
            ORDER BY m.posted_at DESC,m.id DESC LIMIT $7`,
          [tenantId, warehouseId, cursorDate, cursorId, ["tenant_owner", "administrator"].includes(actor.role), actor.membership_id, limit + 1]
        );
        const hasMore = rows.length > limit;
        const pageRows = hasMore ? rows.slice(0, limit) : rows;
        const last = pageRows.at(-1);
        const nextCursor = hasMore && last ? Buffer.from(JSON.stringify({ date: last.cursor_timestamp, id: last.id })).toString("base64url") : null;
        return { movements: pageRows.map((row) => ({
          id: row.id, productId: row.product_id, sku: row.sku, name: row.name, unit: row.unit,
          ...(row.product_batch_id ? { batchId: row.product_batch_id, batchNumber: row.batch_number } : {}),
          quantityDelta: Number(row.quantity_delta), businessDate: row.business_date,
          postedAt: row.posted_at.toISOString(), documentNumber: row.document_number,
          documentType: row.document_type, eventType: row.event_type, ...(row.reason ? { reason: row.reason } : {}),
          ...(canReadCosts && row.unit_cost !== null ? { unitCost: Number(row.unit_cost) } : {}),
        })), nextCursor, canReadCosts };
      });
      json(res, 200, result);
      return true;
    }

    const adjustmentMatch = new RegExp(`^${API}/tenants/(${UUID})/warehouses/(${UUID})/stock-adjustments$`, "i").exec(path);
    if (method === "POST" && adjustmentMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      const tenantId = adjustmentMatch[1].toLowerCase();
      const warehouseId = adjustmentMatch[2].toLowerCase();
      const body = await readJson(req, false, 64 * 1024);
      requireKeys(body, ["idempotencyKey", "reason", "entries"]);
      if (typeof body.idempotencyKey !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.idempotencyKey)) throw new HttpError(400, "validation_failed", { idempotencyKey: "Refresh and try again." });
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (!reason || [...reason].length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(reason)) throw new HttpError(400, "validation_failed", { reason: "Enter a reason from 1 to 500 printable characters." });
      if (!Array.isArray(body.entries) || body.entries.length < 1 || body.entries.length > 100) throw new HttpError(400, "validation_failed", { entries: "Enter between 1 and 100 stock adjustment lines." });
      const lines = []; const seen = new Set(); const productIds = new Set(); const fields = {};
      for (const entry of body.entries) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) { fields.entries = "Each adjustment line must be an object."; break; }
        try { requireKeys(entry, ["productId", "quantityDelta"], ["batchId"]); } catch { fields.entries = "Adjustment lines contain unsupported fields."; break; }
        if (typeof entry.productId !== "string" || !new RegExp(`^${UUID}$`, "i").test(entry.productId) || (entry.batchId !== undefined && (typeof entry.batchId !== "string" || !new RegExp(`^${UUID}$`, "i").test(entry.batchId)))) { fields.entries = "Each line needs valid product and optional batch IDs."; break; }
        const quantityDelta = signedDecimalText(entry.quantityDelta, 3, 12);
        if (!quantityDelta) { fields.entries = "Adjustment quantity must be nonzero, signed decimal text, with at most 12 integer and 3 fractional digits."; break; }
        const productId = entry.productId.toLowerCase(); const batchId = entry.batchId?.toLowerCase() ?? null;
        const key = `${productId}:${batchId ?? ""}`;
        if (seen.has(key)) { fields.entries = "A product and batch can appear only once in one adjustment."; break; }
        seen.add(key); productIds.add(productId);
        lines.push({ productId, batchId, quantityDelta, absolute: quantityDelta.startsWith("-") ? quantityDelta.slice(1) : quantityDelta });
      }
      if (Object.keys(fields).length) throw new HttpError(400, "validation_failed", fields);
      lines.sort((a, b) => a.productId.localeCompare(b.productId) || (a.batchId || "").localeCompare(b.batchId || ""));
      const payloadMatches = (saved) => saved.length === lines.length && saved.every((row, index) => row.product_id === lines[index].productId && (row.product_batch_id || null) === lines[index].batchId && signedDecimalText(row.quantity_delta, 3, 12) === lines[index].quantityDelta);
      let result;
      try {
        result = await transaction(async (client) => {
          const actor = await tenantAccess(client, session, tenantId, "adjustments.post");
          await warehouseAccess(client, tenantId, actor, warehouseId, true);
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`stock-adjustment:${tenantId}:${body.idempotencyKey.toLowerCase()}`]);
          const { rows: [prior] } = await client.query("SELECT id,document_number,document_type,status,warehouse_id,reason FROM stockroom.stock_documents WHERE tenant_id=$1 AND idempotency_key=$2", [tenantId, body.idempotencyKey.toLowerCase()]);
          if (prior) {
            const { rows: saved } = await client.query(
              `SELECT l.product_id,l.product_batch_id,m.quantity_delta::text FROM stockroom.stock_document_lines l
               JOIN stockroom.stock_movements m ON m.tenant_id=l.tenant_id AND m.document_line_id=l.id
              WHERE l.tenant_id=$1 AND l.document_id=$2 ORDER BY l.line_number`, [tenantId, prior.id]
            );
            if (prior.document_type === "adjustment" && prior.status === "posted" && prior.warehouse_id === warehouseId && prior.reason === reason && payloadMatches(saved)) return { replay: true, documentId: prior.id, documentNumber: prior.document_number, reason };
            throw new HttpError(409, "idempotency_conflict");
          }
          const { rows: products } = await client.query(
            `SELECT p.id,p.track_batches,u.allows_fraction FROM stockroom.products p JOIN stockroom.units u ON u.id=p.unit_id
              WHERE p.tenant_id=$1 AND p.status='active' AND p.id=ANY($2::uuid[]) ORDER BY p.id FOR UPDATE OF p`, [tenantId, [...productIds]]
          );
          if (products.length !== productIds.size) throw new HttpError(404, "not_found");
          const productMap = new Map(products.map((product) => [product.id, product]));
          const batchIds = lines.filter((line) => line.batchId).map((line) => line.batchId);
          const { rows: batches } = batchIds.length ? await client.query(
            `SELECT id,product_id FROM stockroom.product_batches WHERE tenant_id=$1 AND status='active' AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE`, [tenantId, batchIds]
          ) : { rows: [] };
          const batchMap = new Map(batches.map((batch) => [batch.id, batch]));
          for (const line of lines) {
            const product = productMap.get(line.productId);
            if (product.track_batches !== Boolean(line.batchId)) throw new HttpError(400, "validation_failed", { entries: "Batch-tracked products need an active batch; untracked products cannot use one." });
            if (line.batchId && batchMap.get(line.batchId)?.product_id !== line.productId) throw new HttpError(400, "batch_invalid");
            if (!product.allows_fraction && scaledDecimal(line.absolute, 3) % 1000n !== 0n) throw new HttpError(400, "validation_failed", { entries: "This product uses whole units; enter a whole adjustment." });
          }
          const { rows: [sequence] } = await client.query(
            `INSERT INTO stockroom.document_number_sequences(tenant_id,document_type,series,next_value,prefix)
             VALUES ($1,'adjustment','default',2,'ADJ-')
             ON CONFLICT (tenant_id,document_type,series) DO UPDATE SET next_value=stockroom.document_number_sequences.next_value+1,updated_at=now()
             RETURNING prefix,next_value-1 AS allocated`, [tenantId]
          );
          const documentNumber = `${sequence.prefix}${String(sequence.allocated).padStart(6, "0")}`;
          const { rows: [document] } = await client.query(
            `INSERT INTO stockroom.stock_documents(tenant_id,document_type,document_number,status,business_date,warehouse_id,idempotency_key,reason,created_by,posted_by,posted_at)
             VALUES ($1,'adjustment',$2,'posted',current_date,$3,$4,$5,$6,$6,now()) RETURNING id`,
            [tenantId, documentNumber, warehouseId, body.idempotencyKey.toLowerCase(), reason, session.user_id]
          );
          let lineNumber = 0;
          for (const line of lines) {
            const { rows: [balance] } = await client.query(
              `SELECT quantity_on_hand::text FROM stockroom.stock_balances WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid FOR UPDATE`,
              [tenantId, warehouseId, line.productId, line.batchId]
            );
            const deltaScaled = (line.quantityDelta.startsWith("-") ? -1n : 1n) * scaledDecimal(line.absolute, 3);
            const currentScaled = balance ? scaledDecimal(balance.quantity_on_hand, 3) : 0n;
            if (currentScaled + deltaScaled < 0n) throw new HttpError(409, "insufficient_stock");
            if (deltaScaled < 0n) {
              const { rows: [reserved] } = await client.query(`SELECT COALESCE(sum(quantity),0)::text AS quantity FROM stockroom.stock_reservations
                WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND status='active'`, [tenantId, warehouseId, line.productId, line.batchId]);
              if (currentScaled + deltaScaled < scaledDecimal(reserved.quantity, 3)) throw new HttpError(409, "stock_reserved");
            }
            const { rows: [valuation] } = await client.query(
              "SELECT quantity_on_hand::text,inventory_value::text,average_unit_cost::text FROM stockroom.stock_valuations WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 FOR UPDATE",
              [tenantId, warehouseId, line.productId]
            );
            let costScaled = valuation ? scaledDecimal(valuation.average_unit_cost, 4) : null;
            let valueDeltaScaled = 0n;
            if (valuation && costScaled !== null) {
              const valuationQty = scaledDecimal(valuation.quantity_on_hand, 3);
              const valuationValue = scaledDecimal(valuation.inventory_value, 4);
              if (deltaScaled < 0n && valuationQty < -deltaScaled) throw new HttpError(409, "stock_balance_conflict");
              valueDeltaScaled = (deltaScaled * costScaled + (deltaScaled < 0n ? -500n : 500n)) / 1000n;
              if (deltaScaled < 0n && valuationQty === -deltaScaled) valueDeltaScaled = -valuationValue;
              if (valuationValue + valueDeltaScaled < 0n) throw new HttpError(409, "stock_balance_conflict");
              const absDeltaScaled = deltaScaled < 0n ? -deltaScaled : deltaScaled;
              const deltaQuantity = `${deltaScaled < 0n ? "-" : ""}${absDeltaScaled / 1000n}.${String(absDeltaScaled % 1000n).padStart(3, "0")}`;
              const deltaValue = `${valueDeltaScaled < 0n ? "-" : ""}${(valueDeltaScaled < 0n ? -valueDeltaScaled : valueDeltaScaled) / 10000n}.${String((valueDeltaScaled < 0n ? -valueDeltaScaled : valueDeltaScaled) % 10000n).padStart(4, "0")}`;
              await client.query(
                `UPDATE stockroom.stock_valuations SET quantity_on_hand=quantity_on_hand+$4::numeric,inventory_value=inventory_value+$5::numeric,
                   average_unit_cost=CASE WHEN quantity_on_hand+$4::numeric=0 THEN 0 ELSE round((inventory_value+$5::numeric)/(quantity_on_hand+$4::numeric),4) END,updated_at=now()
                  WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3`, [tenantId, warehouseId, line.productId, deltaQuantity, deltaValue]
              );
            }
            const { rows: [documentLine] } = await client.query(
              `INSERT INTO stockroom.stock_document_lines(tenant_id,document_id,line_number,product_id,product_batch_id,quantity,acquisition_unit_cost)
               VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
              [tenantId, document.id, ++lineNumber, line.productId, line.batchId, line.absolute, costScaled === null ? null : `${costScaled / 10000n}.${String(costScaled % 10000n).padStart(4, "0")}`]
            );
            await client.query(
              `INSERT INTO stockroom.stock_movements(tenant_id,document_line_id,warehouse_id,product_id,product_batch_id,event_type,quantity_delta,unit_cost,value_delta,business_date,actor_id,posting_key)
               VALUES ($1,$2,$3,$4,$5,'adjustment',$6,$7,$8,current_date,$9,($2::uuid)::text)`,
              [tenantId, documentLine.id, warehouseId, line.productId, line.batchId, line.quantityDelta, costScaled === null ? null : `${costScaled / 10000n}.${String(costScaled % 10000n).padStart(4, "0")}`, `${valueDeltaScaled < 0n ? "-" : ""}${(valueDeltaScaled < 0n ? -valueDeltaScaled : valueDeltaScaled) / 10000n}.${String((valueDeltaScaled < 0n ? -valueDeltaScaled : valueDeltaScaled) % 10000n).padStart(4, "0")}`, session.user_id]
            );
            if (deltaScaled > 0n && line.batchId) await client.query(
              `INSERT INTO stockroom.stock_balances(tenant_id,warehouse_id,product_id,product_batch_id,quantity_on_hand) VALUES ($1,$2,$3,$4,$5)
               ON CONFLICT (tenant_id,warehouse_id,product_id,product_batch_id) WHERE product_batch_id IS NOT NULL DO UPDATE SET quantity_on_hand=stockroom.stock_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`,
              [tenantId, warehouseId, line.productId, line.batchId, line.absolute]
            );
            else if (deltaScaled > 0n) await client.query(
              `INSERT INTO stockroom.stock_balances(tenant_id,warehouse_id,product_id,product_batch_id,quantity_on_hand) VALUES ($1,$2,$3,NULL,$4)
               ON CONFLICT (tenant_id,warehouse_id,product_id) WHERE product_batch_id IS NULL DO UPDATE SET quantity_on_hand=stockroom.stock_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`,
              [tenantId, warehouseId, line.productId, line.absolute]
            );
            else {
              const updated = await client.query(
                `UPDATE stockroom.stock_balances SET quantity_on_hand=quantity_on_hand+$5::numeric,updated_at=now()
                  WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3 AND product_batch_id IS NOT DISTINCT FROM $4::uuid AND quantity_on_hand+$5::numeric>=0`,
                [tenantId, warehouseId, line.productId, line.batchId, line.quantityDelta]
              );
              if (!updated.rowCount) throw new HttpError(409, "insufficient_stock");
            }
          }
          await client.query(
            `INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,request_id,summary)
             VALUES ($1,$2,'stock.adjustment_posted','stock_document',$3,$4,$5::jsonb)`,
            [tenantId, session.user_id, document.id, req.requestId || null, JSON.stringify({ warehouseId, documentNumber, reason, lines: lines.length })]
          );
          return { replay: false, documentId: document.id, documentNumber, reason };
        });
      } catch (error) {
        if (error.code === "23505" && error.constraint === "stock_documents_tenant_id_idempotency_key_key") throw new HttpError(409, "idempotency_conflict");
        if (error.code === "22003") throw new HttpError(400, "validation_failed", { entries: "Quantity or value exceeds the supported limit." });
        throw error;
      }
      json(res, result.replay ? 200 : 201, result);
      return true;
    }

    const openingStockMatch = new RegExp(`^${API}/tenants/(${UUID})/warehouses/(${UUID})/opening-stock$`, "i").exec(path);
    if ((method === "GET" || method === "POST") && openingStockMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const tenantId = openingStockMatch[1].toLowerCase();
      const warehouseId = openingStockMatch[2].toLowerCase();
      if (method === "GET") {
        const snapshot = await transaction(async (client) => {
          const actor = await tenantAccess(client, session, tenantId, "stock.read");
          await warehouseAccess(client, tenantId, actor, warehouseId);
          const canReadCosts = actor.permissions.has("reports.cost.read");
          const [{ rows: stocks }, { rows: locked }] = await Promise.all([
            client.query(
              `SELECT l.id AS stock_id,l.product_id,l.quantity::text,l.acquisition_unit_cost::text AS unit_cost,
                      l.mrp::text,pb.batch_number,pb.manufactured_on::text AS manufactured_on,pb.expires_on::text AS expires_on
                 FROM stockroom.stock_documents d
                 JOIN stockroom.stock_document_lines l ON l.tenant_id=d.tenant_id AND l.document_id=d.id
                 LEFT JOIN stockroom.product_batches pb ON pb.tenant_id=l.tenant_id AND pb.id=l.product_batch_id
                WHERE d.tenant_id=$1 AND d.warehouse_id=$2 AND d.document_type='opening_stock' AND d.status='posted'
                ORDER BY l.product_id,l.line_number`, [tenantId, warehouseId]
            ),
            client.query(
              `SELECT product_id FROM stockroom.stock_balances WHERE tenant_id=$1 AND warehouse_id=$2
               UNION SELECT product_id FROM stockroom.stock_movements WHERE tenant_id=$1 AND warehouse_id=$2`, [tenantId, warehouseId]
            ),
          ]);
          return {
            stocks: stocks.map((row) => stockResponse(row, warehouseId, canReadCosts)),
            lockedProductIds: [...new Set(locked.map((row) => row.product_id))],
            canReadCosts,
          };
        });
        json(res, 200, snapshot);
        return true;
      }

      await requireCsrf(req, session);
      const body = await readJson(req, false, 256 * 1024);
      requireKeys(body, ["idempotencyKey", "entries"]);
      if (typeof body.idempotencyKey !== "string" || !new RegExp(`^${UUID}$`, "i").test(body.idempotencyKey)) throw new HttpError(400, "validation_failed", { idempotencyKey: "Refresh the form and try again." });
      if (!Array.isArray(body.entries) || body.entries.length < 1 || body.entries.length > 500) throw new HttpError(400, "validation_failed", { entries: "Enter between 1 and 500 product entries." });
      const inputLines = [];
      const productIds = new Set();
      const productTotals = new Map();
      const errors = {};
      for (const entry of body.entries) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) { errors.entries = "Each entry must contain a product and stock rows."; break; }
        try { requireKeys(entry, ["productId", "stocks"]); } catch { errors.entries = "Each entry must contain only a product ID and stock rows."; break; }
        if (typeof entry.productId !== "string" || !new RegExp(`^${UUID}$`, "i").test(entry.productId) || productIds.has(entry.productId.toLowerCase())) { errors.entries = "Products must be valid and appear only once."; break; }
        productIds.add(entry.productId.toLowerCase());
        if (!Array.isArray(entry.stocks) || !entry.stocks.length || entry.stocks.length > 500 || inputLines.length + entry.stocks.length > 500) { errors.entries = "Each product needs stock rows; a request may contain at most 500 rows."; break; }
        const batchNames = new Set();
        for (const row of entry.stocks) {
          if (!row || typeof row !== "object" || Array.isArray(row)) { errors.entries = "Each stock row must be an object."; break; }
          try { requireKeys(row, ["quantity"], ["unitCost", "mrp", "batchNumber", "manufacturedAt", "expiresAt"]); } catch { errors.entries = "Stock rows contain an unsupported field."; break; }
          const quantity = decimalText(row.quantity, 3, 12);
          const unitCost = row.unitCost === undefined ? null : decimalText(row.unitCost, 4, 10);
          const mrp = row.mrp === undefined ? null : decimalText(row.mrp, 4, 10);
          if (!quantity || scaledDecimal(quantity, 3) <= 0n) { errors.entries = "Quantity must be greater than zero, at most 12 integer digits, and up to 3 decimal places."; break; }
          if (row.unitCost !== undefined && !unitCost) { errors.entries = "Unit cost must be zero or more, at most 10 integer digits, and up to 4 decimal places."; break; }
          if (row.mrp !== undefined && !mrp) { errors.entries = "MRP must be zero or more, at most 10 integer digits, and up to 4 decimal places."; break; }
          if (row.manufacturedAt !== undefined && !validDate(row.manufacturedAt)) { errors.entries = "Manufacturing date must be a real YYYY-MM-DD date."; break; }
          if (row.expiresAt !== undefined && !validDate(row.expiresAt)) { errors.entries = "Expiry date must be a real YYYY-MM-DD date."; break; }
          const manufacturedAt = row.manufacturedAt || null;
          const expiresAt = row.expiresAt || null;
          if (manufacturedAt && expiresAt && expiresAt < manufacturedAt) { errors.entries = "Expiry date cannot be before the manufacturing date."; break; }
          let batchNumber = null;
          if (row.batchNumber !== undefined) {
            if (typeof row.batchNumber !== "string" || !row.batchNumber.trim() || [...row.batchNumber.trim()].length > 80 || /[\u0000-\u001f\u007f]/u.test(row.batchNumber)) { errors.entries = "Batch number must contain 1 to 80 printable characters."; break; }
            batchNumber = row.batchNumber.trim();
            const normalizedBatch = batchNumber.toLowerCase();
            if (batchNames.has(normalizedBatch)) { errors.entries = "A product cannot repeat a batch number in one opening stock request."; break; }
            batchNames.add(normalizedBatch);
          }
          const qtyScaled = scaledDecimal(quantity, 3);
          const costScaled = unitCost === null ? null : scaledDecimal(unitCost, 4);
          const valueScaled = costScaled === null ? 0n : (qtyScaled * costScaled + 500n) / 1000n;
          const totals = productTotals.get(entry.productId.toLowerCase()) || { quantity: 0n, value: 0n, allCostsKnown: true };
          totals.quantity += qtyScaled;
          totals.value += valueScaled;
          totals.allCostsKnown &&= costScaled !== null;
          productTotals.set(entry.productId.toLowerCase(), totals);
          inputLines.push({ productId: entry.productId.toLowerCase(), quantity, unitCost, mrp, batchNumber, manufacturedAt, expiresAt });
        }
        if (errors.entries) break;
        if (entry.stocks.length > 1 && entry.stocks.some((row) => row && typeof row === "object" && typeof row.batchNumber !== "string")) { errors.entries = "Each tracked batch needs a batch number."; break; }
      }
      const maxQuantity = 999999999999999n;
      const maxValue = 999999999999999999n;
      for (const totals of productTotals.values()) if (totals.quantity > maxQuantity || totals.value > maxValue) errors.entries = "Total quantity or inventory value exceeds the supported limit.";
      if (Object.keys(errors).length) throw new HttpError(400, "validation_failed", errors);

      const normalizeLines = (lines) => JSON.stringify(lines.map((line) => ({
        productId: line.productId.toLowerCase(), quantity: decimalText(String(line.quantity), 3, 12),
        unitCost: line.unitCost == null ? null : decimalText(String(line.unitCost), 4, 10),
        mrp: line.mrp == null ? null : decimalText(String(line.mrp), 4, 10),
        batchNumber: line.batchNumber ? String(line.batchNumber).toLowerCase() : null,
        manufacturedAt: line.manufacturedAt || null, expiresAt: line.expiresAt || null,
      })).sort((a, b) => a.productId.localeCompare(b.productId) || String(a.batchNumber).localeCompare(String(b.batchNumber))));

      let result;
      try {
        result = await transaction(async (client) => {
          const actor = await tenantAccess(client, session, tenantId, "adjustments.post");
          await warehouseAccess(client, tenantId, actor, warehouseId, true);
          if (inputLines.some((line) => line.unitCost !== null) && !actor.permissions.has("reports.cost.read")) throw new HttpError(404, "not_found");
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`opening-stock:${tenantId}:${body.idempotencyKey.toLowerCase()}`]);
          const { rows: [prior] } = await client.query(
            `SELECT id,document_number,document_type,status,warehouse_id FROM stockroom.stock_documents
              WHERE tenant_id=$1 AND idempotency_key=$2 FOR UPDATE`, [tenantId, body.idempotencyKey.toLowerCase()]
          );
          if (prior) {
            if (prior.document_type !== "opening_stock" || prior.status !== "posted" || prior.warehouse_id !== warehouseId) throw new HttpError(409, "idempotency_conflict");
            const { rows } = await client.query(
              `SELECT l.id AS stock_id,l.product_id,l.quantity::text,l.acquisition_unit_cost::text AS unit_cost,l.mrp::text,
                      pb.batch_number,pb.manufactured_on::text AS manufactured_on,pb.expires_on::text AS expires_on
                 FROM stockroom.stock_document_lines l
                 LEFT JOIN stockroom.product_batches pb ON pb.tenant_id=l.tenant_id AND pb.id=l.product_batch_id
                WHERE l.tenant_id=$1 AND l.document_id=$2 ORDER BY l.line_number`, [tenantId, prior.id]
            );
            const existingLines = rows.map((row) => ({ productId: row.product_id, quantity: row.quantity, unitCost: row.unit_cost, mrp: row.mrp, batchNumber: row.batch_number, manufacturedAt: row.manufactured_on, expiresAt: row.expires_on }));
            if (normalizeLines(existingLines) !== normalizeLines(inputLines)) throw new HttpError(409, "idempotency_conflict");
            return { replay: true, documentId: prior.id, documentNumber: prior.document_number, stocks: rows.map((row) => stockResponse(row, warehouseId, actor.permissions.has("reports.cost.read"))), lockedProductIds: [...productIds], canReadCosts: actor.permissions.has("reports.cost.read") };
          }

          const { rows: productRows } = await client.query(
            `SELECT p.id,p.track_batches,u.allows_fraction
               FROM stockroom.products p JOIN stockroom.units u ON u.id=p.unit_id
              WHERE p.tenant_id=$1 AND p.status='active' AND p.id=ANY($2::uuid[])
              ORDER BY p.id FOR UPDATE OF p`, [tenantId, [...productIds]]
          );
          if (productRows.length !== productIds.size) throw new HttpError(404, "not_found");
          const productsById = new Map(productRows.map((product) => [product.id, product]));
          for (const line of inputLines) {
            const product = productsById.get(line.productId);
            if (!product.track_batches && (line.batchNumber || line.manufacturedAt || line.expiresAt)) throw new HttpError(400, "validation_failed", { entries: "Batch details are only allowed for batch-tracked products." });
            if (product.track_batches && !line.batchNumber) throw new HttpError(400, "validation_failed", { entries: "Every batch-tracked stock row needs a batch number." });
            if (!product.allows_fraction && scaledDecimal(line.quantity, 3) % 1000n !== 0n) throw new HttpError(400, "validation_failed", { entries: "This product uses whole units; enter a whole quantity." });
          }
          const { rows: existingStock } = await client.query(
            `SELECT product_id FROM stockroom.stock_balances WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=ANY($3::uuid[])
             UNION SELECT product_id FROM stockroom.stock_movements WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=ANY($3::uuid[])
             UNION SELECT product_id FROM stockroom.stock_valuations WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=ANY($3::uuid[]) AND (quantity_on_hand>0 OR inventory_value>0)`,
            [tenantId, warehouseId, [...productIds]]
          );
          if (existingStock.length) throw new HttpError(409, "opening_stock_exists");

          const batchIds = new Map();
          for (const line of inputLines.filter((item) => item.batchNumber)) {
            const product = productsById.get(line.productId);
            const { rows: [batch] } = await client.query(
              `INSERT INTO stockroom.product_batches(tenant_id,product_id,batch_number,manufactured_on,expires_on,mrp)
               VALUES ($1,$2,$3,$4,$5,$6)
               ON CONFLICT (tenant_id,product_id,lower(batch_number)) DO NOTHING
               RETURNING id,status,manufactured_on::text,expires_on::text,mrp::text`,
              [tenantId, product.id, line.batchNumber, line.manufacturedAt, line.expiresAt, line.mrp]
            );
            let savedBatch = batch;
            if (!savedBatch) {
              const { rows: [existing] } = await client.query(
                `SELECT id,status,manufactured_on::text,expires_on::text,mrp::text FROM stockroom.product_batches
                  WHERE tenant_id=$1 AND product_id=$2 AND lower(batch_number)=lower($3)`, [tenantId, product.id, line.batchNumber]
              );
              const existingMrp = existing?.mrp == null ? null : decimalText(String(existing.mrp), 4, 10);
              if (!existing || existing.status !== "active" || existing.manufactured_on !== line.manufacturedAt || existing.expires_on !== line.expiresAt || existingMrp !== line.mrp) throw new HttpError(409, "batch_conflict");
              savedBatch = existing;
            }
            batchIds.set(`${line.productId}:${line.batchNumber.toLowerCase()}`, savedBatch.id);
          }

          const { rows: [sequence] } = await client.query(
            `INSERT INTO stockroom.document_number_sequences(tenant_id,document_type,series,next_value,prefix)
             VALUES ($1,'opening_stock','default',2,'OS-')
             ON CONFLICT (tenant_id,document_type,series) DO UPDATE
               SET next_value=stockroom.document_number_sequences.next_value+1,updated_at=now()
             RETURNING prefix,next_value-1 AS allocated`, [tenantId]
          );
          const documentNumber = `${sequence.prefix}${String(sequence.allocated).padStart(6, "0")}`;
          const { rows: [document] } = await client.query(
            `INSERT INTO stockroom.stock_documents(tenant_id,document_type,document_number,status,business_date,warehouse_id,idempotency_key,created_by,posted_by,posted_at)
             VALUES ($1,'opening_stock',$2,'posted',current_date,$3,$4,$5,$5,now()) RETURNING id`,
            [tenantId, documentNumber, warehouseId, body.idempotencyKey.toLowerCase(), session.user_id]
          );

          const responseRows = [];
          let lineNumber = 0;
          for (const line of inputLines) {
            lineNumber += 1;
            const productBatchId = line.batchNumber ? batchIds.get(`${line.productId}:${line.batchNumber.toLowerCase()}`) : null;
            const { rows: [documentLine] } = await client.query(
              `INSERT INTO stockroom.stock_document_lines(tenant_id,document_id,line_number,product_id,product_batch_id,quantity,acquisition_unit_cost,mrp)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
              [tenantId, document.id, lineNumber, line.productId, productBatchId, line.quantity, line.unitCost, line.mrp]
            );
            await client.query(
              `INSERT INTO stockroom.stock_movements(tenant_id,document_line_id,warehouse_id,product_id,product_batch_id,event_type,quantity_delta,unit_cost,value_delta,business_date,actor_id,posting_key)
                 VALUES ($1,$2,$3,$4,$5,'adjustment',$6,$7,CASE WHEN $7::numeric IS NULL THEN 0 ELSE round($6::numeric*$7::numeric,4) END,current_date,$8,($2::uuid)::text)`,
              [tenantId, documentLine.id, warehouseId, line.productId, productBatchId, line.quantity, line.unitCost, session.user_id]
            );
            if (productBatchId) {
              await client.query(
                `INSERT INTO stockroom.stock_balances(tenant_id,warehouse_id,product_id,product_batch_id,quantity_on_hand)
                 VALUES ($1,$2,$3,$4,$5)
                 ON CONFLICT (tenant_id,warehouse_id,product_id,product_batch_id) WHERE product_batch_id IS NOT NULL
                 DO UPDATE SET quantity_on_hand=stockroom.stock_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`,
                [tenantId, warehouseId, line.productId, productBatchId, line.quantity]
              );
            } else {
              await client.query(
                `INSERT INTO stockroom.stock_balances(tenant_id,warehouse_id,product_id,product_batch_id,quantity_on_hand)
                 VALUES ($1,$2,$3,NULL,$4)
                 ON CONFLICT (tenant_id,warehouse_id,product_id) WHERE product_batch_id IS NULL
                 DO UPDATE SET quantity_on_hand=stockroom.stock_balances.quantity_on_hand+EXCLUDED.quantity_on_hand,updated_at=now()`,
                [tenantId, warehouseId, line.productId, line.quantity]
              );
            }
            responseRows.push(stockResponse({ stock_id: documentLine.id, product_id: line.productId, quantity: line.quantity, unit_cost: line.unitCost, mrp: line.mrp, batch_number: line.batchNumber, manufactured_on: line.manufacturedAt, expires_on: line.expiresAt }, warehouseId, actor.permissions.has("reports.cost.read")));
          }

          for (const [productId, totals] of productTotals) {
            if (!totals.allCostsKnown) continue;
            const quantity = `${totals.quantity / 1000n}.${String(totals.quantity % 1000n).padStart(3, "0")}`;
            const value = `${totals.value / 10000n}.${String(totals.value % 10000n).padStart(4, "0")}`;
            await client.query(
              `INSERT INTO stockroom.stock_valuations(tenant_id,warehouse_id,product_id,quantity_on_hand,inventory_value,average_unit_cost)
               VALUES ($1,$2,$3,$4,$5,CASE WHEN $4::numeric=0 THEN 0 ELSE round($5::numeric/$4::numeric,4) END)
               ON CONFLICT (tenant_id,warehouse_id,product_id) DO UPDATE SET
                 quantity_on_hand=stockroom.stock_valuations.quantity_on_hand+EXCLUDED.quantity_on_hand,
                 inventory_value=stockroom.stock_valuations.inventory_value+EXCLUDED.inventory_value,
                 average_unit_cost=CASE WHEN stockroom.stock_valuations.quantity_on_hand+EXCLUDED.quantity_on_hand=0 THEN 0
                   ELSE round((stockroom.stock_valuations.inventory_value+EXCLUDED.inventory_value)/(stockroom.stock_valuations.quantity_on_hand+EXCLUDED.quantity_on_hand),4) END,
                 updated_at=now()`, [tenantId, warehouseId, productId, quantity, value]
            );
          }
          await client.query(
            `UPDATE stockroom.stock_documents SET updated_at=now() WHERE tenant_id=$1 AND id=$2`, [tenantId, document.id]
          );
          await client.query(
            `INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,request_id,summary)
             VALUES ($1,$2,'stock.opening_posted','stock_document',$3,$4,$5::jsonb)`,
            [tenantId, session.user_id, document.id, req.requestId || null, JSON.stringify({ warehouseId, documentNumber, products: productIds.size, lines: inputLines.length })]
          );
          return { replay: false, documentId: document.id, documentNumber, stocks: responseRows, lockedProductIds: [...productIds], canReadCosts: actor.permissions.has("reports.cost.read") };
        });
      } catch (error) {
        if (error.code === "23505" && error.constraint === "stock_documents_tenant_id_idempotency_key_key") throw new HttpError(409, "idempotency_conflict");
        if (error.code === "22003") throw new HttpError(400, "validation_failed", { entries: "Quantity or inventory value exceeds the supported limit." });
        throw error;
      }
      json(res, result.replay ? 200 : 201, { documentId: result.documentId, documentNumber: result.documentNumber, stocks: result.stocks, lockedProductIds: result.lockedProductIds, canReadCosts: result.canReadCosts });
      return true;
    }

    if (method === "POST" && path === `${API}/auth/logout`) {
      const session = await currentSession(req, false, true);
      await requireCsrf(req, session);
      if (session) await pool.query("UPDATE stockroom.sessions SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL", [session.session_id]);
      setCookies(res, clearCookies(config, secure));
      json(res, 204, null);
      return true;
    }

    if (method === "POST" && path === `${API}/auth/logout-all`) {
      const session = await currentSession(req, false, true);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      if (!await rateLimit(req, keyedHash(config.rateSecret, `logout-all:${session.user_id}`), 5, 15 * 60)) throw new HttpError(429, "rate_limited");
      const body = await readJson(req);
      requireKeys(body, ["password"]);
      if (typeof body.password !== "string" || Buffer.byteLength(body.password) > 1024) throw new HttpError(400, "validation_failed");
      if (!await doVerify(body.password, (await pool.query("SELECT password_hash FROM stockroom.users WHERE id=$1", [session.user_id])).rows[0]?.password_hash)) throw new HttpError(401, "invalid_credentials");
      await pool.query("UPDATE stockroom.sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [session.user_id]);
      setCookies(res, clearCookies(config, secure));
      json(res, 204, null);
      return true;
    }

    if (method === "POST" && path === `${API}/auth/password/change`) {
      const session = await currentSession(req, false, true);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      if (!await rateLimit(req, keyedHash(config.rateSecret, `password-change:${session.user_id}`), 10, 60 * 60)) throw new HttpError(429, "rate_limited");
      const body = await readJson(req);
      requireKeys(body, ["currentPassword", "newPassword"]);
      if (typeof body.currentPassword !== "string" || Buffer.byteLength(body.currentPassword) > 1024) throw new HttpError(400, "validation_failed");
      const passwordError = validatePassword(body.newPassword);
      if (passwordError) throw new HttpError(400, "validation_failed", { password: passwordError });
      let passwordHash;
      try { passwordHash = await doHash(body.newPassword); }
      catch (error) { if (error instanceof BusyError) throw new HttpError(503, "authentication_busy"); throw error; }
      await transaction(async (client) => {
        const { rows: [user] } = await client.query("SELECT password_hash,status FROM stockroom.users WHERE id=$1 FOR UPDATE", [session.user_id]);
        if (!user || user.status !== "active") throw new HttpError(401, "unauthenticated");
        let currentValid; let newIsSame;
        try {
          currentValid = await doVerify(body.currentPassword, user.password_hash);
          newIsSame = await doVerify(body.newPassword, user.password_hash);
        } catch (error) { if (error instanceof BusyError) throw new HttpError(503, "authentication_busy"); throw error; }
        if (!currentValid) throw new HttpError(401, "invalid_credentials");
        if (newIsSame) throw new HttpError(400, "password_unchanged");
        await client.query("UPDATE stockroom.users SET password_hash=$2,password_login_enabled=true,must_change_password=false,updated_at=now() WHERE id=$1", [session.user_id, passwordHash]);
        await client.query("UPDATE stockroom.sessions SET revoked_at=now() WHERE user_id=$1 AND id<>$2 AND revoked_at IS NULL", [session.user_id, session.session_id]);
        await client.query("UPDATE stockroom.password_reset_tokens SET revoked_at=now() WHERE user_id=$1 AND used_at IS NULL AND revoked_at IS NULL", [session.user_id]);
        await client.query("INSERT INTO stockroom.security_events(user_id,action,ip_hash,request_id) VALUES ($1,'password_changed',$2,$3)", [session.user_id, keyedHash(config.rateSecret, `ip:${clientIp(req, config)}`), req.requestId || null]);
      });
      json(res, 204, null);
      return true;
    }

    if (method === "POST" && path === `${API}/auth/password-resets`) {
      await requireCsrf(req);
      if (!await rateLimit(req, null, 60, 60 * 60)) throw new HttpError(429, "rate_limited");
      const body = await readJson(req);
      requireKeys(body, ["email"]);
      const email = normalizeEmail(body.email);
      if (!email) throw new HttpError(400, "validation_failed");
      if (!await rateLimit(req, keyedHash(config.rateSecret, `reset:${email}`), 5, 60 * 60, { includeIp: false })) throw new HttpError(429, "rate_limited");
      if (!config.emailEnabled) throw new HttpError(503, "email_delivery_unavailable");
      const { rows: [user] } = await pool.query("SELECT id,email,display_name FROM stockroom.users WHERE email_normalized=$1 AND status='active'", [email]);
      if (user) {
        const token = createToken();
        const resetUrl = `${config.origin}/?screen=reset#${token}`;
        const emailId = await transaction(async (client) => {
          await client.query("UPDATE stockroom.password_reset_tokens SET revoked_at=now() WHERE user_id=$1 AND used_at IS NULL AND revoked_at IS NULL", [user.id]);
          await client.query("INSERT INTO stockroom.password_reset_tokens(user_id,token_hash,expires_at) VALUES ($1,$2,now()+($3*interval '1 second'))", [user.id, hashToken(token), RESET_SECONDS]);
          return queueEmail(client, templateEmail({
            to: user.email,
            id: EMAIL_TEMPLATES.passwordReset,
            variables: {
              ACTION_URL: resetUrl,
              EXPIRY_TIME: "in 30 minutes",
              SUPPORT_EMAIL: config.supportEmail,
              USER_NAME: safeEmailVariable(user.display_name || "there"),
              YEAR: String(new Date().getUTCFullYear()),
            },
          }), `password-reset:${user.id}:${hashToken(token)}`);
        });
        if (emailId) {
          try { await deliverOutboxBatch(pool, env, emailId); }
          catch (error) { console.error("Password reset email delivery deferred", error.code || "delivery_error"); }
        }
      }
      json(res, 202, { message: "If the account is eligible, password reset instructions will be sent." });
      return true;
    }

    if (method === "POST" && path === `${API}/auth/password-resets/confirm`) {
      await requireCsrf(req);
      if (!await rateLimit(req, null, 20, 60 * 60)) throw new HttpError(429, "rate_limited");
      const body = await readJson(req);
      requireKeys(body, ["token", "newPassword"]);
      if (!publicToken(body.token)) throw new HttpError(400, "invalid_or_expired_token");
      const passwordError = validatePassword(body.newPassword);
      if (passwordError) throw new HttpError(400, "validation_failed", { password: passwordError });
      const { rowCount: validToken } = await pool.query("SELECT 1 FROM stockroom.password_reset_tokens WHERE token_hash=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at>now()", [hashToken(body.token)]);
      if (!validToken) throw new HttpError(400, "invalid_or_expired_token");
      let passwordHash;
      try { passwordHash = await doHash(body.newPassword); }
      catch (error) { if (error instanceof BusyError) throw new HttpError(503, "authentication_busy"); throw error; }
      const result = await transaction(async (client) => {
        const { rows: [reset] } = await client.query(
          `SELECT id,user_id FROM stockroom.password_reset_tokens
            WHERE token_hash=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at>now() FOR UPDATE`, [hashToken(body.token)]
        );
        if (!reset) throw new HttpError(400, "invalid_or_expired_token");
        await client.query("UPDATE stockroom.users SET password_hash=$2,password_login_enabled=true,must_change_password=false,updated_at=now() WHERE id=$1", [reset.user_id, passwordHash]);
        await client.query("UPDATE stockroom.password_reset_tokens SET used_at=now() WHERE id=$1", [reset.id]);
        await client.query("UPDATE stockroom.password_reset_tokens SET revoked_at=now() WHERE user_id=$1 AND id<>$2 AND used_at IS NULL AND revoked_at IS NULL", [reset.user_id, reset.id]);
        await client.query("UPDATE stockroom.sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [reset.user_id]);
        await client.query("INSERT INTO stockroom.security_events(user_id,action,request_id) VALUES ($1,'password_reset',$2)", [reset.user_id, req.requestId || null]);
        return reset.user_id;
      });
      setCookies(res, clearCookies(config, secure));
      json(res, 204, null);
      await saveSecurityEvent(req, "password_reset_completed", result);
      return true;
    }

    const teamMatch = new RegExp(`^${API}/tenants/(${UUID})/team$`, "i").exec(path);
    if (method === "GET" && teamMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const tenantId = teamMatch[1].toLowerCase();
      const team = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "members.read");
        const scopeFilter = ["tenant_owner", "administrator"].includes(actor.role) ? "" : `
          AND (EXISTS (SELECT 1 FROM stockroom.membership_branch_scopes ts JOIN stockroom.membership_branch_scopes xs ON xs.tenant_id=ts.tenant_id AND xs.branch_id=ts.branch_id WHERE ts.tenant_id=m.tenant_id AND ts.membership_id=m.id AND xs.membership_id=$2)
            OR EXISTS (SELECT 1 FROM stockroom.membership_warehouse_scopes ts JOIN stockroom.membership_warehouse_scopes xs ON xs.tenant_id=ts.tenant_id AND xs.warehouse_id=ts.warehouse_id WHERE ts.tenant_id=m.tenant_id AND ts.membership_id=m.id AND xs.membership_id=$2)
            OR EXISTS (SELECT 1 FROM stockroom.membership_warehouse_scopes ts JOIN stockroom.warehouses w ON w.tenant_id=ts.tenant_id AND w.id=ts.warehouse_id JOIN stockroom.membership_branch_scopes xs ON xs.tenant_id=ts.tenant_id AND xs.branch_id=w.branch_id WHERE ts.tenant_id=m.tenant_id AND ts.membership_id=m.id AND xs.membership_id=$2))
          AND NOT EXISTS (SELECT 1 FROM stockroom.membership_branch_scopes ts WHERE ts.membership_id=m.id AND NOT EXISTS (SELECT 1 FROM stockroom.membership_branch_scopes xs WHERE xs.membership_id=$2 AND xs.branch_id=ts.branch_id))
          AND NOT EXISTS (SELECT 1 FROM stockroom.membership_warehouse_scopes ts JOIN stockroom.warehouses w ON w.tenant_id=ts.tenant_id AND w.id=ts.warehouse_id WHERE ts.tenant_id=m.tenant_id AND ts.membership_id=m.id AND NOT (EXISTS (SELECT 1 FROM stockroom.membership_warehouse_scopes xs WHERE xs.membership_id=$2 AND xs.warehouse_id=ts.warehouse_id) OR EXISTS (SELECT 1 FROM stockroom.membership_branch_scopes xs WHERE xs.membership_id=$2 AND xs.branch_id=w.branch_id)))`;
        const params = scopeFilter ? [tenantId, actor.membership_id] : [tenantId];
        const { rows } = await client.query(
          `SELECT m.id,m.user_id,u.email,u.display_name,u.mobile,m.status,m.created_at,r.id AS role_id,r.key AS role,r.name AS role_name
             FROM stockroom.memberships m
             JOIN stockroom.users u ON u.id=m.user_id
             JOIN stockroom.roles r ON r.id=m.role_id
             WHERE m.tenant_id=$1 AND m.status IN ('active','suspended','removed') ${scopeFilter}
            ORDER BY CASE m.status WHEN 'active' THEN 0 ELSE 1 END,u.display_name NULLS LAST,u.email,m.id`, params
        );
        const ids = rows.map((member) => member.id);
        const [{ rows: branchRows }, { rows: warehouseRows }] = await Promise.all([
          ids.length ? client.query("SELECT membership_id,branch_id FROM stockroom.membership_branch_scopes WHERE tenant_id=$1 AND membership_id=ANY($2::uuid[])", [tenantId, ids]) : { rows: [] },
          ids.length ? client.query("SELECT membership_id,warehouse_id FROM stockroom.membership_warehouse_scopes WHERE tenant_id=$1 AND membership_id=ANY($2::uuid[])", [tenantId, ids]) : { rows: [] },
        ]);
        const members = rows.map((member) => ({
           id: member.id, userId: member.user_id, canEdit: member.user_id !== session.user_id && TEAM_ASSIGNABLE_ROLES.has(member.role), name: member.display_name || member.email, email: member.email,
          mobile: member.mobile || null, role: member.role, roleName: member.role_name, status: member.status, createdAt: member.created_at,
          branches: branchRows.filter((scope) => scope.membership_id === member.id).map((scope) => scope.branch_id),
          warehouses: warehouseRows.filter((scope) => scope.membership_id === member.id).map((scope) => scope.warehouse_id),
        }));
        const canManage = actor.permissions.has("members.manage") && ["tenant_owner", "administrator"].includes(actor.role);
        const roles = [];
        if (canManage) {
          const { rows: roleRows } = await client.query("SELECT id,key,name FROM stockroom.roles WHERE key <> ALL($1::text[]) ORDER BY name,key", [["tenant_owner", "administrator"]]);
          for (const role of roleRows.filter((item) => TEAM_ASSIGNABLE_ROLES.has(item.key))) {
            const { rowCount: configured } = await client.query("SELECT 1 FROM stockroom.tenant_role_permission_sets WHERE tenant_id=$1 AND role_id=$2", [tenantId, role.id]);
            const { rows: permissions } = configured
              ? await client.query("SELECT p.key FROM stockroom.tenant_role_permissions trp JOIN stockroom.permissions p ON p.id=trp.permission_id WHERE trp.tenant_id=$1 AND trp.role_id=$2 ORDER BY p.key", [tenantId, role.id])
              : await client.query("SELECT p.key FROM stockroom.role_permissions rp JOIN stockroom.permissions p ON p.id=rp.permission_id WHERE rp.role_id=$1 ORDER BY p.key", [role.id]);
            roles.push({ key: role.key, name: role.name, permissions: permissions.map((item) => item.key) });
          }
        }
        const { rows: permissionRows } = canManage
          ? await client.query("SELECT key,description FROM stockroom.permissions WHERE key <> ALL($1::text[]) ORDER BY key", [[...TEAM_RESERVED_PERMISSIONS]])
          : { rows: [] };
        return { members, roles, permissions: permissionRows, canManage };
      });
      json(res, 200, team);
      return true;
    }

    const memberCollection = new RegExp(`^${API}/tenants/(${UUID})/members$`, "i").exec(path);
    if (method === "POST" && memberCollection) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      if (!await rateLimit(req, keyedHash(config.rateSecret, `team-create:${session.user_id}`), 10, 60 * 60)) throw new HttpError(429, "rate_limited");
      const input = teamMemberInput(await readJson(req));
      if (!TEAM_ASSIGNABLE_ROLES.has(input.role)) throw new HttpError(403, "forbidden");
      let passwordHash;
      try { passwordHash = await doHash(input.password); }
      catch (error) { if (error instanceof BusyError) throw new HttpError(503, "authentication_busy"); throw error; }
      const tenantId = memberCollection[1].toLowerCase();
      let member;
      try {
        member = await transaction(async (client) => {
          await lockLocationTenant(client, tenantId);
          const actor = await getUserPermissions(client, session, tenantId);
          if (!["tenant_owner", "administrator"].includes(actor.role)) throw new HttpError(403, "forbidden");
          const { rows: [role] } = await client.query("SELECT id,key,name FROM stockroom.roles WHERE key=$1", [input.role]);
          if (!role || !TEAM_ASSIGNABLE_ROLES.has(role.key)) throw new HttpError(400, "invalid_role");
          await validateInviteScopes(client, tenantId, actor, role, input.branches, input.warehouses);
          await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${tenantId}:${input.email}`]);
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [keyedHash(config.rateSecret, `signup-lock:${input.email}`)]);
          const { rows: [existingUser] } = await client.query("SELECT id FROM stockroom.users WHERE email_normalized=$1 FOR UPDATE", [input.email]);
          if (existingUser) {
            const { rows: [membership] } = await client.query("SELECT status FROM stockroom.memberships WHERE tenant_id=$1 AND user_id=$2", [tenantId, existingUser.id]);
            if (membership) throw new HttpError(409, membership.status === "removed" ? "membership_removed" : "membership_exists");
            throw new HttpError(409, "account_exists");
          }
          const { rowCount: existingInvite } = await client.query("SELECT 1 FROM stockroom.invitations WHERE tenant_id=$1 AND email_normalized=$2 AND accepted_at IS NULL AND revoked_at IS NULL", [tenantId, input.email]);
          if (existingInvite) throw new HttpError(409, "invitation_exists");
          await requireCapacity(client, tenantId, "teamMembers");
          const { rows: [user] } = await client.query(
            `INSERT INTO stockroom.users(email,email_normalized,password_hash,display_name,mobile,password_login_enabled,must_change_password)
             VALUES ($1,$2,$3,$4,$5,true,true) RETURNING id,email,display_name,mobile`,
            [input.email, input.email, passwordHash, input.name, input.mobile]
          );
          const { rows: [membership] } = await client.query("INSERT INTO stockroom.memberships(tenant_id,user_id,role_id,status) VALUES ($1,$2,$3,'active') RETURNING id,status,created_at", [tenantId, user.id, role.id]);
          for (const branchId of input.branches) await client.query("INSERT INTO stockroom.membership_branch_scopes(tenant_id,membership_id,branch_id) VALUES ($1,$2,$3)", [tenantId, membership.id, branchId]);
          for (const warehouseId of input.warehouses) await client.query("INSERT INTO stockroom.membership_warehouse_scopes(tenant_id,membership_id,warehouse_id) VALUES ($1,$2,$3)", [tenantId, membership.id, warehouseId]);
          await auditLocation(client, req, tenantId, session.user_id, "team.member_created", "membership", membership.id, { role: role.key, branches: input.branches, warehouses: input.warehouses });
          return { id: membership.id, userId: user.id, name: user.display_name, email: user.email, mobile: user.mobile, role: role.key, roleName: role.name, status: membership.status, createdAt: membership.created_at, branches: input.branches, warehouses: input.warehouses, mustChangePassword: true };
        });
      } catch (error) {
        if (error.code === "23505") throw new HttpError(409, "account_exists");
        throw error;
      }
      json(res, 201, { member });
      return true;
    }

    const memberAction = new RegExp(`^${API}/tenants/(${UUID})/members/(${UUID})$`, "i").exec(path);
    if (method === "PATCH" && memberAction) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      if (!await rateLimit(req, keyedHash(config.rateSecret, `team-update:${session.user_id}`), 30, 60 * 60)) throw new HttpError(429, "rate_limited");
      const body = await readJson(req);
      requireKeys(body, ["role", "branches", "warehouses", "status"]);
      if (!TEAM_ASSIGNABLE_ROLES.has(body.role) || !["active", "suspended"].includes(body.status)) throw new HttpError(400, "validation_failed");
      const [, tenantId, membershipId] = memberAction.map((value) => value.toLowerCase());
      const result = await transaction(async (client) => {
        await lockLocationTenant(client, tenantId);
        const actor = await getUserPermissions(client, session, tenantId);
        if (!["tenant_owner", "administrator"].includes(actor.role)) throw new HttpError(403, "forbidden");
        const { rows: [current] } = await client.query(
          `SELECT m.id,m.user_id,m.status,r.key AS current_role FROM stockroom.memberships m
            JOIN stockroom.roles r ON r.id=m.role_id WHERE m.tenant_id=$1 AND m.id=$2 FOR UPDATE OF m`,
          [tenantId, membershipId]
        );
        if (!current) throw new HttpError(404, "not_found");
        if (current.user_id === session.user_id || !TEAM_ASSIGNABLE_ROLES.has(current.current_role)) throw new HttpError(409, "protected_member");
        const { rows: [role] } = await client.query("SELECT id,key,name FROM stockroom.roles WHERE key=$1", [body.role]);
        if (!role || !TEAM_ASSIGNABLE_ROLES.has(role.key)) throw new HttpError(400, "invalid_role");
        await validateInviteScopes(client, tenantId, actor, role, body.branches, body.warehouses);
        if (body.status === "active" && current.status !== "active") await requireCapacity(client, tenantId, "teamMembers");
        await client.query("UPDATE stockroom.memberships SET role_id=$3,status=$4,updated_at=now() WHERE tenant_id=$1 AND id=$2", [tenantId, membershipId, role.id, body.status]);
        await client.query("DELETE FROM stockroom.membership_branch_scopes WHERE tenant_id=$1 AND membership_id=$2", [tenantId, membershipId]);
        await client.query("DELETE FROM stockroom.membership_warehouse_scopes WHERE tenant_id=$1 AND membership_id=$2", [tenantId, membershipId]);
        for (const branchId of body.branches) await client.query("INSERT INTO stockroom.membership_branch_scopes(tenant_id,membership_id,branch_id) VALUES ($1,$2,$3)", [tenantId, membershipId, branchId]);
        for (const warehouseId of body.warehouses) await client.query("INSERT INTO stockroom.membership_warehouse_scopes(tenant_id,membership_id,warehouse_id) VALUES ($1,$2,$3)", [tenantId, membershipId, warehouseId]);
        await auditLocation(client, req, tenantId, session.user_id, "team.member_updated", "membership", membershipId, { fromRole: current.current_role, role: role.key, status: body.status, branches: body.branches, warehouses: body.warehouses });
        return { id: membershipId, role: role.key, roleName: role.name, status: body.status, branches: body.branches, warehouses: body.warehouses };
      });
      json(res, 200, { member: result });
      return true;
    }

    if (method === "DELETE" && memberAction) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      if (!await rateLimit(req, keyedHash(config.rateSecret, `team-remove:${session.user_id}`), 10, 60 * 60)) throw new HttpError(429, "rate_limited");
      const [, tenantId, membershipId] = memberAction.map((value) => value.toLowerCase());
      await transaction(async (client) => {
        await lockLocationTenant(client, tenantId);
        const actor = await getUserPermissions(client, session, tenantId);
        if (!['tenant_owner', 'administrator'].includes(actor.role)) throw new HttpError(403, "forbidden");
        const { rows: [member] } = await client.query(
          `SELECT m.id,m.user_id,m.status,r.key AS role
             FROM stockroom.memberships m JOIN stockroom.roles r ON r.id=m.role_id
            WHERE m.tenant_id=$1 AND m.id=$2 FOR UPDATE OF m`, [tenantId, membershipId]
        );
        if (!member) throw new HttpError(404, "not_found");
        if (member.user_id === session.user_id || !TEAM_ASSIGNABLE_ROLES.has(member.role)) throw new HttpError(409, "protected_member");
        if (member.status === "removed") return;
        await client.query("UPDATE stockroom.memberships SET status='removed',updated_at=now() WHERE tenant_id=$1 AND id=$2", [tenantId, membershipId]);
        await auditLocation(client, req, tenantId, session.user_id, "team.member_removed", "membership", membershipId, { role: member.role });
        const { rowCount: activeMemberships } = await client.query(
          `SELECT 1 FROM stockroom.memberships m JOIN stockroom.tenants t ON t.id=m.tenant_id
            WHERE m.user_id=$1 AND m.status='active' AND t.status='active' LIMIT 1`, [member.user_id]
        );
        if (!activeMemberships) await client.query("UPDATE stockroom.sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [member.user_id]);
      });
      json(res, 204, null);
      return true;
    }

    const rolePermissionsMatch = new RegExp(`^${API}/tenants/(${UUID})/roles/([a-z_]{1,50})/permissions$`, "i").exec(path);
    if (method === "PUT" && rolePermissionsMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      if (!await rateLimit(req, keyedHash(config.rateSecret, `role-permissions:${session.user_id}`), 30, 60 * 60)) throw new HttpError(429, "rate_limited");
      const body = await readJson(req);
      requireKeys(body, ["permissions"]);
      if (!Array.isArray(body.permissions) || body.permissions.length > 100 || new Set(body.permissions).size !== body.permissions.length || body.permissions.some((key) => typeof key !== "string" || TEAM_RESERVED_PERMISSIONS.has(key))) throw new HttpError(400, "validation_failed");
      const selected = new Set(body.permissions);
      for (const [permission, required] of Object.entries(TEAM_PERMISSION_REQUIREMENTS)) if (selected.has(permission) && !selected.has(required)) throw new HttpError(400, "permission_dependency", { [permission]: `Also enable ${required}.` });
      const [, tenantId, rawRoleKey] = rolePermissionsMatch;
      const roleKey = rawRoleKey.toLowerCase();
      const updated = await transaction(async (client) => {
        await lockLocationTenant(client, tenantId.toLowerCase());
        const actor = await getUserPermissions(client, session, tenantId.toLowerCase());
        if (!["tenant_owner", "administrator"].includes(actor.role)) throw new HttpError(403, "forbidden");
        if (!TEAM_ASSIGNABLE_ROLES.has(roleKey)) throw new HttpError(403, "forbidden");
        const { rows: [role] } = await client.query("SELECT id,key,name FROM stockroom.roles WHERE key=$1", [roleKey]);
        if (!role) throw new HttpError(404, "not_found");
        const { rows: permissionRows } = await client.query("SELECT id,key FROM stockroom.permissions WHERE key=ANY($1::text[])", [body.permissions]);
        if (permissionRows.length !== selected.size) throw new HttpError(400, "invalid_permission");
        await client.query(
          `INSERT INTO stockroom.tenant_role_permission_sets(tenant_id,role_id,updated_by) VALUES ($1,$2,$3)
           ON CONFLICT (tenant_id,role_id) DO UPDATE SET updated_by=EXCLUDED.updated_by,updated_at=now()`,
          [tenantId.toLowerCase(), role.id, session.user_id]
        );
        await client.query("DELETE FROM stockroom.tenant_role_permissions WHERE tenant_id=$1 AND role_id=$2", [tenantId.toLowerCase(), role.id]);
        for (const permission of permissionRows) await client.query("INSERT INTO stockroom.tenant_role_permissions(tenant_id,role_id,permission_id) VALUES ($1,$2,$3)", [tenantId.toLowerCase(), role.id, permission.id]);
        await auditLocation(client, req, tenantId.toLowerCase(), session.user_id, "team.role_permissions_updated", "role", role.id, { role: role.key, permissions: [...selected].sort() });
        return { key: role.key, name: role.name, permissions: [...selected].sort() };
      });
      json(res, 200, { role: updated });
      return true;
    }

    const invitationMatch = new RegExp(`^${API}/tenants/(${UUID})/invitations$`, "i").exec(path);
    if (method === "GET" && invitationMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      const tenantId = invitationMatch[1];
      const result = await transaction(async (client) => {
        const actor = await tenantAccess(client, session, tenantId, "members.read");
        const scopeFilter = ["tenant_owner", "administrator"].includes(actor.role) ? "" : `AND (
          EXISTS (SELECT 1 FROM stockroom.invitation_branch_scopes i JOIN stockroom.membership_branch_scopes m ON m.tenant_id=i.tenant_id AND m.branch_id=i.branch_id WHERE i.invitation_id=v.id AND m.membership_id=$2)
          OR EXISTS (SELECT 1 FROM stockroom.invitation_warehouse_scopes i JOIN stockroom.warehouses w ON w.tenant_id=i.tenant_id AND w.id=i.warehouse_id JOIN stockroom.membership_warehouse_scopes m ON m.tenant_id=i.tenant_id AND m.warehouse_id=i.warehouse_id WHERE i.invitation_id=v.id AND m.membership_id=$2)
          OR EXISTS (SELECT 1 FROM stockroom.invitation_warehouse_scopes i JOIN stockroom.warehouses w ON w.tenant_id=i.tenant_id AND w.id=i.warehouse_id JOIN stockroom.membership_branch_scopes m ON m.tenant_id=i.tenant_id AND m.branch_id=w.branch_id WHERE i.invitation_id=v.id AND m.membership_id=$2)
        )
        AND NOT EXISTS (
          SELECT 1 FROM stockroom.invitation_branch_scopes i
           WHERE i.invitation_id=v.id AND NOT EXISTS (SELECT 1 FROM stockroom.membership_branch_scopes m WHERE m.membership_id=$2 AND m.branch_id=i.branch_id)
        )
        AND NOT EXISTS (
          SELECT 1 FROM stockroom.invitation_warehouse_scopes i JOIN stockroom.warehouses w ON w.tenant_id=i.tenant_id AND w.id=i.warehouse_id
           WHERE i.invitation_id=v.id AND NOT (
             EXISTS (SELECT 1 FROM stockroom.membership_warehouse_scopes m WHERE m.membership_id=$2 AND m.warehouse_id=i.warehouse_id)
             OR EXISTS (SELECT 1 FROM stockroom.membership_branch_scopes m WHERE m.membership_id=$2 AND m.branch_id=w.branch_id)
           )
        )`;
        const params = scopeFilter ? [tenantId, actor.membership_id] : [tenantId];
        const { rows } = await client.query(
          `SELECT v.id,v.email,v.created_at,v.expires_at,v.accepted_at,v.revoked_at,r.key AS role
             FROM stockroom.invitations v JOIN stockroom.roles r ON r.id=v.role_id
            WHERE v.tenant_id=$1 ${scopeFilter} ORDER BY v.created_at DESC LIMIT 200`,
          params
        );
        return rows.map((invite) => ({ id: invite.id, email: invite.email, role: invite.role, createdAt: invite.created_at, expiresAt: invite.expires_at, status: invite.accepted_at ? "accepted" : invite.revoked_at ? "revoked" : new Date(invite.expires_at) <= new Date() ? "expired" : "pending" }));
      });
      json(res, 200, { invitations: result });
      return true;
    }
    if (method === "POST" && invitationMatch) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      if (!await rateLimit(req, keyedHash(config.rateSecret, `invite:${session.user_id}`), 30, 60 * 60)) throw new HttpError(429, "rate_limited");
      if (!config.emailEnabled) throw new HttpError(503, "email_delivery_unavailable");
      const body = await readJson(req);
      requireKeys(body, ["email", "role", "branches", "warehouses"]);
      const email = normalizeEmail(body.email);
      if (!email || typeof body.role !== "string" || body.role.length > 50) throw new HttpError(400, "validation_failed");
      const tenantId = invitationMatch[1];
      const token = createToken();
      const inviteUrl = `${config.origin}/accept-invitation#${token}`;
      await transaction(async (client) => {
        const actor = await getUserPermissions(client, session, tenantId);
        await lockLocationTenant(client, tenantId);
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${tenantId}:${email}`]);
        const { rows: [role] } = await client.query("SELECT id,key,name FROM stockroom.roles WHERE key=$1", [body.role]);
        if (!role) throw new HttpError(400, "invalid_role");
        const allowedRoles = actor.role === "tenant_owner" || actor.role === "administrator"
          ? new Set(["tenant_owner", "administrator", "branch_manager", "warehouse_operator", "sales_staff", "purchasing_staff", "viewer"])
          : new Set(["warehouse_operator", "sales_staff", "purchasing_staff", "viewer"]);
        if (!allowedRoles.has(role.key)) throw new HttpError(403, "forbidden");
        await validateInviteScopes(client, tenantId, actor, role, body.branches, body.warehouses);
        const { rowCount: existingMember } = await client.query(
          "SELECT 1 FROM stockroom.memberships WHERE tenant_id=$1 AND user_id=(SELECT id FROM stockroom.users WHERE email_normalized=$2)",
          [tenantId, email]
        );
        if (existingMember) throw new HttpError(409, "membership_exists");
        const { rows: [pending] } = await client.query("SELECT id,expires_at>now() AS reserved FROM stockroom.invitations WHERE tenant_id=$1 AND email_normalized=$2 AND accepted_at IS NULL AND revoked_at IS NULL FOR UPDATE", [tenantId, email]);
        if (!pending?.reserved) await requireCapacity(client, tenantId, "teamMembers");
        let inviteId;
        let expiresAt;
        if (pending) {
          inviteId = pending.id;
          const { rows: [updated] } = await client.query("UPDATE stockroom.invitations SET role_id=$2,token_hash=$3,invited_by=$4,expires_at=now()+($5*interval '1 second'),created_at=now() WHERE id=$1 RETURNING expires_at", [inviteId, role.id, hashToken(token), session.user_id, INVITATION_SECONDS]);
          expiresAt = updated.expires_at;
          await client.query("DELETE FROM stockroom.invitation_branch_scopes WHERE invitation_id=$1", [inviteId]);
          await client.query("DELETE FROM stockroom.invitation_warehouse_scopes WHERE invitation_id=$1", [inviteId]);
        } else {
          const { rows: [created] } = await client.query("INSERT INTO stockroom.invitations(tenant_id,email,email_normalized,role_id,token_hash,invited_by,expires_at) VALUES ($1,$2,$3,$4,$5,$6,now()+($7*interval '1 second')) RETURNING id,expires_at", [tenantId,email,email,role.id,hashToken(token),session.user_id,INVITATION_SECONDS]);
          inviteId = created.id;
          expiresAt = created.expires_at;
        }
        for (const branchId of body.branches) await client.query("INSERT INTO stockroom.invitation_branch_scopes(tenant_id,invitation_id,branch_id) VALUES ($1,$2,$3)", [tenantId,inviteId,branchId]);
        for (const warehouseId of body.warehouses) await client.query("INSERT INTO stockroom.invitation_warehouse_scopes(tenant_id,invitation_id,warehouse_id) VALUES ($1,$2,$3)", [tenantId,inviteId,warehouseId]);
        await client.query("INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,request_id,summary) VALUES ($1,$2,'invitation.created','invitation',$3,$4,$5)", [tenantId,session.user_id,inviteId,req.requestId || null,JSON.stringify({ role: role.key })]);
        const { rows: [workspace] } = await client.query("SELECT name,timezone FROM stockroom.tenants WHERE id=$1", [tenantId]);
        await queueEmail(client, templateEmail({
          to: email,
          id: EMAIL_TEMPLATES.teamInvitation,
          variables: {
            ACTION_URL: inviteUrl,
            EXPIRY_TIME: emailDate(expiresAt, workspace?.timezone),
            INVITER_NAME: safeEmailVariable(session.email),
            ROLE_NAME: safeEmailVariable(role.name),
            SUPPORT_EMAIL: config.supportEmail,
            USER_NAME: "there",
            WORKSPACE_NAME: safeEmailVariable(workspace?.name),
            YEAR: String(new Date().getUTCFullYear()),
          },
        }), `invitation:${inviteId}:${hashToken(token)}`);
      });
      json(res, 202, { status: "invitation_queued" });
      return true;
    }

    if (method === "POST" && path === `${API}/auth/invitations/accept`) {
      await requireCsrf(req);
      if (!await rateLimit(req, null, 20, 60 * 60)) throw new HttpError(429, "rate_limited");
      const body = await readJson(req, true);
      requireKeys(body, ["token"], ["password"]);
      if (!publicToken(body.token)) throw new HttpError(400, "invalid_or_expired_token");
      const { rows: [preview] } = await pool.query(
        `SELECT i.email_normalized,i.tenant_id FROM stockroom.invitations i JOIN stockroom.tenants t ON t.id=i.tenant_id
          WHERE i.token_hash=$1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>now() AND t.status='active'`, [hashToken(body.token)]
      );
      if (!preview) throw new HttpError(400, "invalid_or_expired_token");
      const session = await currentSession(req, false);
      if (session) await requireCsrf(req, session);
      const { rows: [existing] } = await pool.query("SELECT id,email,status FROM stockroom.users WHERE email_normalized=$1", [preview.email_normalized]);
      if (existing && (!session || session.email_normalized !== preview.email_normalized)) throw new HttpError(409, "sign_in_to_accept");
      let passwordHash = null;
      if (!existing) {
        const passwordError = validatePassword(body.password);
        if (passwordError) throw new HttpError(400, "validation_failed", { password: passwordError });
        try { passwordHash = await doHash(body.password); }
        catch (error) { if (error instanceof BusyError) throw new HttpError(503, "authentication_busy"); throw error; }
      }
      const sessionToken = existing ? null : createToken();
      const csrf = existing ? null : createToken();
      const accepted = await transaction(async (client) => {
        await lockLocationTenant(client, preview.tenant_id);
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${preview.tenant_id}:${preview.email_normalized}`]);
        const { rows: [invite] } = await client.query(
          `SELECT i.*,t.status AS tenant_status FROM stockroom.invitations i
            JOIN stockroom.tenants t ON t.id=i.tenant_id
           WHERE i.token_hash=$1 FOR UPDATE`, [hashToken(body.token)]
        );
        if (!invite || invite.accepted_at || invite.revoked_at || new Date(invite.expires_at) <= new Date() || invite.tenant_status !== "active") throw new HttpError(400, "invalid_or_expired_token");
        const { rows: [user] } = await client.query("SELECT id,email,status FROM stockroom.users WHERE email_normalized=$1 FOR UPDATE", [invite.email_normalized]);
        if (user && (!session || session.email_normalized !== invite.email_normalized || user.status !== "active")) throw new HttpError(409, "sign_in_to_accept");
        const userId = user?.id || (await client.query("INSERT INTO stockroom.users(email,email_normalized,password_hash) VALUES ($1,$2,$3) RETURNING id,email,status", [invite.email,invite.email_normalized,passwordHash])).rows[0].id;
        const { rowCount: priorMembership } = await client.query("SELECT 1 FROM stockroom.memberships WHERE tenant_id=$1 AND user_id=$2 FOR UPDATE", [invite.tenant_id,userId]);
        if (priorMembership) throw new HttpError(409, "membership_exists");
        const { rows: [scopeCounts] } = await client.query(
          `SELECT
             (SELECT count(*) FROM stockroom.invitation_branch_scopes s JOIN stockroom.branches b ON b.tenant_id=s.tenant_id AND b.id=s.branch_id WHERE s.invitation_id=$1 AND b.status='active') AS active_branches,
             (SELECT count(*) FROM stockroom.invitation_warehouse_scopes s JOIN stockroom.warehouses w ON w.tenant_id=s.tenant_id AND w.id=s.warehouse_id JOIN stockroom.branches b ON b.tenant_id=w.tenant_id AND b.id=w.branch_id WHERE s.invitation_id=$1 AND w.status='active' AND b.status='active') AS active_warehouses`, [invite.id]
        );
        const [{ rowCount: branchScopes }, { rowCount: warehouseScopes }] = await Promise.all([
          client.query("SELECT 1 FROM stockroom.invitation_branch_scopes WHERE invitation_id=$1", [invite.id]),
          client.query("SELECT 1 FROM stockroom.invitation_warehouse_scopes WHERE invitation_id=$1", [invite.id]),
        ]);
        if (Number(scopeCounts.active_branches) !== branchScopes || Number(scopeCounts.active_warehouses) !== warehouseScopes) throw new HttpError(409, "invitation_scope_unavailable");
        await requireCapacity(client, invite.tenant_id, "teamMembers", 0);
        const member = await client.query("INSERT INTO stockroom.memberships(tenant_id,user_id,role_id,status) VALUES ($1,$2,$3,'active') RETURNING id", [invite.tenant_id,userId,invite.role_id]);
        await client.query("INSERT INTO stockroom.membership_branch_scopes(tenant_id,membership_id,branch_id) SELECT tenant_id,$2,branch_id FROM stockroom.invitation_branch_scopes WHERE tenant_id=$1 AND invitation_id=$3 ON CONFLICT DO NOTHING", [invite.tenant_id,member.rows[0].id,invite.id]);
        await client.query("INSERT INTO stockroom.membership_warehouse_scopes(tenant_id,membership_id,warehouse_id) SELECT tenant_id,$2,warehouse_id FROM stockroom.invitation_warehouse_scopes WHERE tenant_id=$1 AND invitation_id=$3 ON CONFLICT DO NOTHING", [invite.tenant_id,member.rows[0].id,invite.id]);
        await client.query("UPDATE stockroom.invitations SET accepted_at=now() WHERE id=$1", [invite.id]);
        await client.query("INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,request_id) VALUES ($1,$2,'invitation.accepted','membership',$3,$4)", [invite.tenant_id,userId,member.rows[0].id,req.requestId || null]);
        if (!user) await createSession(client,userId,sessionToken,csrf);
        return { userId, email: user?.email || invite.email, tenantId: invite.tenant_id };
      });
      if (sessionToken) setCookies(res, authCookies(sessionToken, csrf));
      json(res, 200, { status: "accepted", user: { id: accepted.userId, email: accepted.email }, memberships: await membershipsFor(pool, accepted.userId) });
      await saveSecurityEvent(req, "invitation_accepted", accepted.userId);
      return true;
    }

    const invitationAction = new RegExp(`^${API}/tenants/(${UUID})/invitations/(${UUID})/(resend|revoke)$`, "i").exec(path);
    if (method === "POST" && invitationAction) {
      const session = await currentSession(req, false);
      if (!session) throw new HttpError(401, "unauthenticated");
      await requireCsrf(req, session);
      if (!await rateLimit(req, keyedHash(config.rateSecret, `invite:${session.user_id}`), 30, 60 * 60)) throw new HttpError(429, "rate_limited");
      if (!config.emailEnabled) throw new HttpError(503, "email_delivery_unavailable");
      const [, tenantId, invitationId, action] = invitationAction;
      await transaction(async (client) => {
        const actor = await getUserPermissions(client, session, tenantId);
        await lockLocationTenant(client, tenantId);
        const { rows: [invite] } = await client.query("SELECT i.*,i.expires_at>now() AS reserved,r.key AS role,r.name AS role_name FROM stockroom.invitations i JOIN stockroom.roles r ON r.id=i.role_id WHERE i.tenant_id=$1 AND i.id=$2 FOR UPDATE", [tenantId,invitationId]);
        if (!invite) throw new HttpError(404, "not_found");
        if (!["tenant_owner", "administrator"].includes(actor.role)) {
          if (!["warehouse_operator", "sales_staff", "purchasing_staff", "viewer"].includes(invite.role)) throw new HttpError(404, "not_found");
          const { rows: [scope] } = await client.query(
            `SELECT
               (EXISTS (SELECT 1 FROM stockroom.invitation_branch_scopes i JOIN stockroom.membership_branch_scopes m ON m.tenant_id=i.tenant_id AND m.branch_id=i.branch_id WHERE i.invitation_id=$1 AND m.membership_id=$2)
                OR EXISTS (SELECT 1 FROM stockroom.invitation_warehouse_scopes i JOIN stockroom.warehouses w ON w.tenant_id=i.tenant_id AND w.id=i.warehouse_id JOIN stockroom.membership_warehouse_scopes m ON m.tenant_id=i.tenant_id AND m.warehouse_id=i.warehouse_id WHERE i.invitation_id=$1 AND m.membership_id=$2)
                OR EXISTS (SELECT 1 FROM stockroom.invitation_warehouse_scopes i JOIN stockroom.warehouses w ON w.tenant_id=i.tenant_id AND w.id=i.warehouse_id JOIN stockroom.membership_branch_scopes m ON m.tenant_id=i.tenant_id AND m.branch_id=w.branch_id WHERE i.invitation_id=$1 AND m.membership_id=$2)) AS visible,
               NOT EXISTS (SELECT 1 FROM stockroom.invitation_branch_scopes i WHERE i.invitation_id=$1 AND NOT EXISTS (SELECT 1 FROM stockroom.membership_branch_scopes m WHERE m.membership_id=$2 AND m.branch_id=i.branch_id))
               AND NOT EXISTS (SELECT 1 FROM stockroom.invitation_warehouse_scopes i JOIN stockroom.warehouses w ON w.tenant_id=i.tenant_id AND w.id=i.warehouse_id WHERE i.invitation_id=$1 AND NOT (EXISTS (SELECT 1 FROM stockroom.membership_warehouse_scopes m WHERE m.membership_id=$2 AND m.warehouse_id=i.warehouse_id) OR EXISTS (SELECT 1 FROM stockroom.membership_branch_scopes m WHERE m.membership_id=$2 AND m.branch_id=w.branch_id))) AS fully_authorized`,
            [invite.id,actor.membership_id]
          );
          if (!scope?.visible || !scope.fully_authorized) throw new HttpError(404, "not_found");
        }
        if (action === "revoke") {
          if (!invite.accepted_at && !invite.revoked_at) {
            await client.query("UPDATE stockroom.invitations SET revoked_at=now() WHERE id=$1", [invite.id]);
            await client.query("INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,request_id) VALUES ($1,$2,'invitation.revoked','invitation',$3,$4)", [tenantId,session.user_id,invite.id,req.requestId || null]);
          }
          return;
        }
        if (invite.accepted_at || invite.revoked_at) throw new HttpError(409, "invitation_not_pending");
        const token = createToken();
        if (!invite.reserved) await requireCapacity(client, tenantId, "teamMembers");
        const { rows: [updated] } = await client.query("UPDATE stockroom.invitations SET token_hash=$2,expires_at=now()+($3*interval '1 second'),invited_by=$4,created_at=now() WHERE id=$1 RETURNING expires_at", [invite.id,hashToken(token),INVITATION_SECONDS,session.user_id]);
        const { rows: [workspace] } = await client.query("SELECT name,timezone FROM stockroom.tenants WHERE id=$1", [tenantId]);
        await queueEmail(client, templateEmail({
          to: invite.email,
          id: EMAIL_TEMPLATES.teamInvitation,
          variables: {
            ACTION_URL: `${config.origin}/accept-invitation#${token}`,
            EXPIRY_TIME: emailDate(updated.expires_at, workspace?.timezone),
            INVITER_NAME: safeEmailVariable(session.email),
            ROLE_NAME: safeEmailVariable(invite.role_name),
            SUPPORT_EMAIL: config.supportEmail,
            USER_NAME: "there",
            WORKSPACE_NAME: safeEmailVariable(workspace?.name),
            YEAR: String(new Date().getUTCFullYear()),
          },
        }), `invitation:${invite.id}:${hashToken(token)}`);
        await client.query("INSERT INTO stockroom.audit_events(tenant_id,actor_id,action,entity_type,entity_id,request_id) VALUES ($1,$2,'invitation.resent','invitation',$3,$4)", [tenantId,session.user_id,invite.id,req.requestId || null]);
      });
      json(res, 204, null);
      return true;
    }
    return false;
  }

  return {
    handle,
    notifyPlanPayment: queuePlanPaymentEmail,
    async onError(error, req, res) {
      if (error instanceof HttpError) {
        const headers = error.status === 429 ? { "Retry-After": String(req.retryAfter || 60) } : {};
        json(res, error.status, { error: error.code, ...(error.fields ? { fields: error.fields } : {}) }, headers);
        return;
      }
      if (error.code === "23505") { json(res, 409, { error: "conflict" }); return; }
      if (error.code === "23503" || error.code === "23514") { json(res, 400, { error: "validation_failed" }); return; }
      console.error("[api] request failed", {
        requestId: req.requestId || null,
        method: req.method || null,
        route: String(req.url || "").split("?", 1)[0].replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id"),
        code: typeof error.code === "string" ? error.code : null,
        name: typeof error.name === "string" ? error.name : "Error",
        message: typeof error.message === "string" ? error.message.slice(0, 300) : "Unknown error",
      });
      json(res, 503, { error: "service_unavailable" });
    },
  };
}

export async function deliverOutboxBatch(pool, env = process.env, onlyId = null) {
  const key = Buffer.from(env.OUTBOX_ENCRYPTION_KEY || "", "base64");
  if (key.length !== 32 || !env.RESEND_API_KEY || !env.EMAIL_FROM) throw new Error("Email worker configuration is incomplete");
  const client = await pool.connect();
  let messages;
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(onlyId
      ? `SELECT id,encrypted_payload,payload_iv,payload_tag,attempts FROM stockroom.email_outbox
          WHERE id=$1 AND delivered_at IS NULL AND failed_at IS NULL AND available_at<=now() AND (locked_until IS NULL OR locked_until<now())
          FOR UPDATE SKIP LOCKED`
      : `SELECT id,encrypted_payload,payload_iv,payload_tag,attempts FROM stockroom.email_outbox
          WHERE delivered_at IS NULL AND failed_at IS NULL AND available_at<=now() AND (locked_until IS NULL OR locked_until<now())
          ORDER BY created_at LIMIT 10 FOR UPDATE SKIP LOCKED`, onlyId ? [onlyId] : []);
    messages = rows;
    if (rows.length) await client.query("UPDATE stockroom.email_outbox SET locked_until=now()+interval '60 seconds',attempts=attempts+1 WHERE id=ANY($1::uuid[])", [rows.map((row) => row.id)]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }

  for (const row of messages) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, row.payload_iv);
      decipher.setAuthTag(row.payload_tag);
      const payload = JSON.parse(Buffer.concat([decipher.update(row.encrypted_payload), decipher.final()]).toString("utf8"));
      if (typeof payload?.to !== "string" || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(payload.to)) throw new Error("invalid_email_payload");
      const body = payload.template
        ? { from: env.EMAIL_FROM, to: [payload.to], template: payload.template }
        : { from: env.EMAIL_FROM, to: [payload.to], subject: payload.subject, html: payload.html, text: payload.text };
      if (payload.template && (typeof payload.template.id !== "string" || !payload.template.variables || typeof payload.template.variables !== "object" || Array.isArray(payload.template.variables))) {
        throw new Error("invalid_email_template_payload");
      }
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST", signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json",
          "Idempotency-Key": `stockspace-outbox-${row.id}`,
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`mail_provider_${response.status}`);
      await pool.query("UPDATE stockroom.email_outbox SET delivered_at=now(),locked_until=NULL,last_error_code=NULL WHERE id=$1", [row.id]);
    } catch (error) {
      const failed = row.attempts + 1 >= 10;
      const delay = Math.min(60 * 60, 30 * (2 ** Math.min(row.attempts, 7)));
      await pool.query("UPDATE stockroom.email_outbox SET locked_until=NULL,failed_at=CASE WHEN $2 THEN now() ELSE NULL END,available_at=now()+($3*interval '1 second'),last_error_code=$4 WHERE id=$1", [row.id,failed,delay,String(error.message || "delivery_failed").slice(0,80)]);
    }
  }
  return messages.length;
}

export async function pruneAuthData(pool) {
  await pool.query("DELETE FROM stockroom.auth_rate_limits WHERE expires_at < now() - interval '1 day'");
  await pool.query("DELETE FROM stockroom.google_oauth_attempts WHERE expires_at < now() - interval '1 day'");
  await pool.query("DELETE FROM stockroom.google_signup_attempts WHERE expires_at < now() - interval '1 day'");
  await pool.query("DELETE FROM stockroom.password_reset_tokens WHERE expires_at < now() - interval '30 days' OR (revoked_at < now() - interval '30 days')");
  await pool.query("DELETE FROM stockroom.sessions WHERE (expires_at < now() - interval '30 days') OR (revoked_at < now() - interval '30 days')");
  await pool.query("DELETE FROM stockroom.email_outbox WHERE (delivered_at < now() - interval '30 days') OR (failed_at < now() - interval '90 days')");
  await pool.query("DELETE FROM stockroom.security_events WHERE occurred_at < now() - interval '90 days'");
}
