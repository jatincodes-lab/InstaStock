import assert from "node:assert/strict";
import test from "node:test";
import { AuthError, createAuthClient } from "../../web/src/lib/auth.mjs";

const token = "a".repeat(43);
const sessionBody = {
  user: { id: "user-1", email: "person@example.com" },
  memberships: [{ tenantId: "tenant-1", name: "Northstar", role: "tenant_owner", tenantWide: true, branches: [], warehouses: [] }],
};

function response(status, body, retryAfter) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => name === "Retry-After" ? retryAfter || null : null },
    async json() { if (body === undefined) throw new Error("empty response"); return body; },
  };
}

test("overview metrics accepts all-location totals and signed stock movements", async () => {
  const metrics = {
    salesThisMonth: "1200.00", paymentsThisMonth: "900.00", outstandingInvoices: "300.00", stockValue: "5000.00",
    productsCount: 8, lowStockCount: 2, toReceiveCount: 1, toDispatchCount: 3,
    salesTrend: [{ date: "2026-12-04", sales: "1200.00", payments: "900.00" }],
    branches: [{ id: "branch-1", name: "Main", sales: "1200.00", lowStock: 2, toReceive: 1, toDispatch: 3 }],
    recentActivity: [{ id: "movement-1", event: "issue", quantity: "-2.000", product: "Tea", warehouse: "Main", branch: "Main", actor: "Owner", at: "2026-12-04T10:00:00.000Z" }],
    attention: {
      lowStock: [{ id: "product-1", name: "Tea", warehouse: "Main", branch: "Main", quantity: "0.000", reorderPoint: "5.000" }],
      toReceive: [{ id: "purchase-1", number: "PO-1", party: "Supplier", warehouse: "Main", date: null }],
      toDispatch: [{ id: "sales-1", number: "SO-1", party: "Customer", warehouse: "Main", date: "2026-12-04" }],
      unpaidInvoices: [{ id: "invoice-1", number: "INV-1", party: "Customer", balanceDue: "35.00", date: null, overdue: false }],
    },
  };
  let requestUrl;
  const client = createAuthClient({ fetchImpl: async (url) => { requestUrl = url; return response(200, { metrics }); } });

  assert.deepEqual(await client.overviewMetrics("tenant-1"), metrics);
  assert.match(requestUrl, /scope=all&trendDays=14$/);
  const malformed = createAuthClient({ fetchImpl: async () => response(200, { metrics: { ...metrics, attention: { ...metrics.attention, unpaidInvoices: [{ id: "invoice-1", number: "INV-1", party: "Customer", balanceDue: "10.00", date: null, overdue: null }] } } }) });
  await assert.rejects(malformed.overviewMetrics("tenant-1"), (error) => error instanceof AuthError && error.code === "invalid_response");
});

test("overview chart range fetches and validates only the sales trend", async () => {
  const salesTrend = [{ date: "2026-12-04", sales: "1200.00", payments: "900.00" }];
  let requestUrl;
  const client = createAuthClient({ fetchImpl: async (url) => { requestUrl = url; return response(200, { salesTrend }); } });
  assert.deepEqual(await client.overviewTrend("tenant-1", undefined, 30), salesTrend);
  assert.match(requestUrl, /overview\/trend\?scope=all&trendDays=30$/);
  const malformed = createAuthClient({ fetchImpl: async () => response(200, { salesTrend: [{ date: "bad", sales: "0", payments: "0" }] }) });
  await assert.rejects(malformed.overviewTrend("tenant-1", "warehouse-1", 14), (error) => error instanceof AuthError && error.code === "invalid_response");
});

test("session restore treats an expired or absent session as signed out", async () => {
  let options;
  const client = createAuthClient({ fetchImpl: async (_url, init) => { options = init; return response(401, { error: "unauthenticated" }); } });

  assert.equal(await client.session(), null);
  assert.equal(options.credentials, "same-origin");
});

test("session restore rejects malformed success payloads and keeps service errors visible", async () => {
  const malformed = createAuthClient({ fetchImpl: async () => response(200, { user: {}, memberships: [] }) });
  await assert.rejects(malformed.session(), (error) => error instanceof AuthError && error.code === "invalid_response");

  const unavailable = createAuthClient({ fetchImpl: async () => response(503, { error: "service_unavailable" }) });
  await assert.rejects(unavailable.session(), (error) => error instanceof AuthError && error.status === 503);
});

test("login bootstraps CSRF, preserves password bytes, and returns server memberships", async () => {
  const calls = [];
  const client = createAuthClient({
    readCsrf: () => token,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith("/csrf")) return response(200, { csrfToken: token });
      return response(200, sessionBody);
    },
  });

  assert.deepEqual(await client.login("person@example.com", "  exact password  "), sessionBody);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.credentials, "same-origin");
  assert.equal(calls[1].options.headers["X-CSRF-Token"], token);
  assert.deepEqual(JSON.parse(calls[1].options.body), { email: "person@example.com", password: "  exact password  " });
});

test("login maps generic rejection and rate limiting without exposing server details", async () => {
  const invalid = createAuthClient({ fetchImpl: async (url) => url.endsWith("/csrf") ? response(200, { csrfToken: token }) : response(401, { error: "invalid_credentials", private: "secret" }) });
  await assert.rejects(invalid.login("person@example.com", "wrong password"), (error) => error instanceof AuthError && error.code === "invalid_credentials");

  const limited = createAuthClient({ fetchImpl: async (url) => url.endsWith("/csrf") ? response(200, { csrfToken: token }) : response(429, { error: "rate_limited" }, "45") });
  await assert.rejects(limited.login("person@example.com", "password"), (error) => error instanceof AuthError && error.retryAfter === "45");
});

test("signup sends the five form values after CSRF bootstrap and returns the new session", async () => {
  const calls = [];
  const client = createAuthClient({
    readCsrf: () => token,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith("/csrf")) return response(200, { csrfToken: token });
      return response(201, sessionBody);
    },
  });
  const input = { email: "new@example.com", password: "long unique test password", companyName: "Company", branchName: "Branch", warehouseName: "Warehouse" };

  assert.deepEqual(await client.signup(input), sessionBody);
  assert.equal(calls[1].url, "/api/v1/auth/signup");
  assert.equal(calls[1].options.method, "POST");
  assert.equal(calls[1].options.headers["X-CSRF-Token"], token);
  assert.deepEqual(JSON.parse(calls[1].options.body), { email: input.email, password: input.password, companyName: input.companyName });
});

test("Google signup reads pending identity and completes with CSRF-protected workspace details", async () => {
  const calls = [];
  const client = createAuthClient({
    readCsrf: () => token,
    fetchImpl: async (url, options = {}) => {
      calls.push({ url, options });
      if (url.endsWith("/csrf")) return response(200, { csrfToken: token });
      if (options.method === "POST") return response(201, sessionBody);
      return response(200, { pending: true, email: "verified@example.com" });
    },
  });

  assert.deepEqual(await client.googleSignupPending(), { pending: true, email: "verified@example.com" });
  assert.deepEqual(await client.completeGoogleSignup({ companyName: "Company", branchName: "Branch", warehouseName: "Warehouse" }), sessionBody);
  assert.equal(calls[0].url, "/api/v1/auth/google/signup");
  assert.equal(calls[1].url, "/api/v1/auth/csrf");
  assert.equal(calls[2].url, "/api/v1/auth/google/signup");
  assert.equal(calls[2].options.headers["X-CSRF-Token"], token);
  assert.deepEqual(JSON.parse(calls[2].options.body), { companyName: "Company" });
});

test("signup preserves safe field errors and duplicate-account response", async () => {
  const invalid = createAuthClient({ fetchImpl: async (url) => url.endsWith("/csrf") ? response(200, { csrfToken: token }) : response(400, { error: "validation_failed", fields: { companyName: "Enter a name." } }) });
  await assert.rejects(invalid.signup({ email: "new@example.com", password: "long unique test password", companyName: "", branchName: "Branch", warehouseName: "Warehouse" }), (error) => error instanceof AuthError && error.fields.companyName === "Enter a name.");

  const duplicate = createAuthClient({ fetchImpl: async (url) => url.endsWith("/csrf") ? response(200, { csrfToken: token }) : response(409, { error: "account_exists" }) });
  await assert.rejects(duplicate.signup({ email: "used@example.com", password: "long unique test password", companyName: "Company", branchName: "Branch", warehouseName: "Warehouse" }), (error) => error instanceof AuthError && error.status === 409 && error.code === "account_exists");
});

test("workspace loader requests the selected tenant and rejects malformed locations", async () => {
  const workspace = {
    businessName: "Northstar",
    branches: [{ id: "branch-1", name: "Main", active: true, warehouses: [{ id: "warehouse-1", name: "Store", active: true }] }],
    activeBranchId: "branch-1",
    activeWarehouseId: "warehouse-1",
  };
  let call;
  const client = createAuthClient({ fetchImpl: async (url, options) => { call = { url, options }; return response(200, workspace); } });
  assert.deepEqual(await client.workspace("tenant-1"), { ...workspace, tenantId: "tenant-1" });
  assert.equal(call.url, "/api/v1/tenants/tenant-1/workspace");
  assert.equal(call.options.credentials, "same-origin");

  const invalid = createAuthClient({ fetchImpl: async () => response(200, { ...workspace, activeWarehouseId: "missing" }) });
  await assert.rejects(invalid.workspace("tenant-1"), (error) => error instanceof AuthError && error.code === "invalid_response");
});

test("contacts client supports filtered pages and CSRF-protected create, edit, and status updates", async () => {
  const contact = { id: "33333333-3333-4333-8333-333333333333", name: "Northstar", roles: ["supplier", "customer"], email: "team@example.com", active: true };
  const calls = [];
  const client = createAuthClient({ readCsrf: () => token, fetchImpl: async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/csrf")) return response(200, { csrfToken: token });
    if (options.method === "POST" || (options.method === "PATCH" && !url.endsWith("/status"))) return response(options.method === "POST" ? 201 : 200, { contact });
    if (url.endsWith("/status")) return response(200, { contact: { ...contact, active: false } });
    return response(200, { contacts: [contact], total: 1, limit: 25, offset: 0 });
  } });
  const page = await client.contacts("tenant-1", { q: "North", role: "supplier", status: "all", limit: 25, offset: 0 });
  assert.deepEqual(page.contacts, [contact]);
  await client.createContact("tenant-1", { name: contact.name, roles: contact.roles, email: contact.email, mobile: "", gstin: "", address: null });
  await client.updateContact("tenant-1", contact.id, { name: contact.name, roles: contact.roles, email: contact.email, mobile: "", gstin: "", address: null });
  assert.equal((await client.setContactActive("tenant-1", contact.id, false)).active, false);
  const mutations = calls.filter(({ options }) => ["POST", "PATCH"].includes(options.method));
  assert.equal(mutations.length, 3);
  assert.ok(mutations.every(({ options }) => options.headers["X-CSRF-Token"] === token));
  assert.ok(calls.some(({ url }) => url.includes("role=supplier") && url.includes("status=all") && url.includes("q=North")));
});

test("purchase client validates responses and sends CSRF-protected order and receipt mutations", async () => {
  const tenantId = "11111111-1111-4111-8111-111111111111";
  const orderId = "22222222-2222-4222-8222-222222222222";
  const lineId = "33333333-3333-4333-8333-333333333333";
  const order = {
    id: orderId, orderNumber: "PO-000001", status: "confirmed", supplier: { id: "44444444-4444-4444-8444-444444444444", name: "Supplier" },
    warehouse: { id: "55555555-5555-4555-8555-555555555555", name: "Main" }, orderedOn: "2026-11-30", expectedOn: "2026-12-04", createdAt: "2026-11-30T10:00:00.000Z", canManageCosts: true,
    lines: [{ id: lineId, productId: "66666666-6666-4666-8666-666666666666", sku: "SKU-1", name: "Rice", unit: "Kg", trackBatches: true, orderedQuantity: "10", receivedQuantity: "0", remainingQuantity: "10", unitCostEstimate: "30" }],
  };
  const page = { orders: [{ ...order, lines: undefined, lineCount: 1 }], total: 1, limit: 50, offset: 0, canManageCosts: true };
  const calls = [];
  const client = createAuthClient({ readCsrf: () => token, fetchImpl: async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/csrf")) return response(200, { csrfToken: token });
    if (url.endsWith("/receipts")) return response(201, { receipt: { id: "77777777-7777-4777-8777-777777777777", documentNumber: "PR-000001", replay: false } });
    if (url.endsWith("/status")) return response(200, { order: { ...order, status: JSON.parse(options.body).status } });
    if (options.method === "POST" || options.method === "PATCH") return response(options.method === "POST" ? 201 : 200, { order });
    if (url.endsWith(orderId)) return response(200, { order });
    return response(200, page);
  } });
  assert.equal((await client.purchases(tenantId, { status: "confirmed", limit: 50, offset: 0 })).orders[0].orderNumber, "PO-000001");
  assert.equal((await client.purchaseOrder(tenantId, orderId)).lines[0].remainingQuantity, "10");
  const input = { idempotencyKey: "88888888-8888-4888-8888-888888888888", supplierId: order.supplier.id, warehouseId: order.warehouse.id, orderedOn: order.orderedOn, expectedOn: order.expectedOn, lines: [{ productId: order.lines[0].productId, quantity: "10", unitCostEstimate: "30" }] };
  await client.createPurchaseOrder(tenantId, input);
  await client.updatePurchaseOrder(tenantId, orderId, input);
  assert.equal((await client.setPurchaseOrderStatus(tenantId, orderId, "confirmed")).status, "confirmed");
  await client.receivePurchaseOrder(tenantId, orderId, { idempotencyKey: "99999999-9999-4999-8999-999999999999", businessDate: "2026-11-30", lines: [{ purchaseOrderLineId: lineId, quantity: "10", unitCost: "30", batchNumber: "B-1" }] });
  const writes = calls.filter(({ options }) => ["POST", "PATCH"].includes(options.method));
  assert.equal(writes.length, 4);
  assert.ok(writes.every(({ options }) => options.headers["X-CSRF-Token"] === token));
  assert.ok(calls.some(({ url }) => url.includes("status=confirmed")));
  const invalid = createAuthClient({ fetchImpl: async () => response(200, { orders: [{}], total: 1, limit: 50, offset: 0, canManageCosts: false }) });
  await assert.rejects(invalid.purchases(tenantId), (error) => error instanceof AuthError && error.code === "invalid_response");
});

test("sales client validates orders and sends CSRF-protected confirmation and dispatch requests", async () => {
  const tenantId = "11111111-1111-4111-8111-111111111111"; const orderId = "22222222-2222-4222-8222-222222222222"; const lineId = "33333333-3333-4333-8333-333333333333";
  const order = { id: orderId, orderNumber: "SO-000001", status: "confirmed", customer: { id: "44444444-4444-4444-8444-444444444444", name: "Customer" }, warehouse: { id: "55555555-5555-4555-8555-555555555555", name: "Main" }, orderedOn: "2026-11-30", createdAt: "2026-11-30T10:00:00.000Z", canReadPrices: true,
    lines: [{ id: lineId, productId: "66666666-6666-4666-8666-666666666666", sku: "SKU-1", name: "Rice", unit: "Kg", trackBatches: true, orderedQuantity: "10", dispatchedQuantity: "0", remainingQuantity: "10", reservedQuantity: "10", unitPrice: "45" }], dispatches: [] };
  const page = { orders: [{ id: order.id, orderNumber: order.orderNumber, status: order.status, customer: order.customer, warehouse: order.warehouse, orderedOn: order.orderedOn, lineCount: 1 }], total: 1, limit: 50, offset: 0, canReadPrices: true, canCreate: true, canConfirm: true, canDispatch: true };
  const calls = []; const token = "a".repeat(43);
  const client = createAuthClient({ readCsrf: () => token, fetchImpl: async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/csrf")) return response(200, { csrfToken: token });
    if (url.endsWith("/dispatches")) return response(201, { dispatch: { id: "77777777-7777-4777-8777-777777777777", documentNumber: "DSP-000001", replay: false }, replay: false });
    if (url.endsWith("/status")) return response(200, { order: { ...order, status: JSON.parse(options.body).status } });
    if (options.method === "POST") return response(201, { order, replay: false });
    if (options.method === "PATCH") return response(200, { order });
    if (url.endsWith(orderId)) return response(200, { order });
    return response(200, page);
  } });
  assert.equal((await client.sales(tenantId, { status: "open" })).orders[0].orderNumber, "SO-000001");
  assert.equal((await client.salesOrder(tenantId, orderId)).lines[0].reservedQuantity, "10");
  const input = { idempotencyKey: "88888888-8888-4888-8888-888888888888", customerId: order.customer.id, warehouseId: order.warehouse.id, orderedOn: order.orderedOn, lines: [{ productId: order.lines[0].productId, quantity: "10", unitPrice: "45" }] };
  await client.createSalesOrder(tenantId, input); await client.updateSalesOrder(tenantId, orderId, input);
  assert.equal((await client.setSalesOrderStatus(tenantId, orderId, "confirmed")).status, "confirmed");
  await client.dispatchSalesOrder(tenantId, orderId, { idempotencyKey: "99999999-9999-4999-8999-999999999999", businessDate: "2026-11-30", lines: [{ salesOrderLineId: lineId, quantity: "4" }] });
  const writes = calls.filter(({ options }) => ["POST", "PATCH"].includes(options.method));
  assert.equal(writes.length, 4); assert.ok(writes.every(({ options }) => options.headers["X-CSRF-Token"] === token));
  assert.ok(calls.some(({ url }) => url.includes("status=open")));
  const invalid = createAuthClient({ fetchImpl: async () => response(200, { orders: [{}], total: 1, limit: 50, offset: 0, canReadPrices: false, canCreate: false, canConfirm: false, canDispatch: false }) });
  await assert.rejects(invalid.sales(tenantId), (error) => error instanceof AuthError && error.code === "invalid_response");
});

test("location client persists create and status changes with CSRF and validates saved responses", async () => {
  const branchId = "11111111-1111-4111-8111-111111111111";
  const warehouseId = "22222222-2222-4222-8222-222222222222";
  const branch = { id: branchId, name: "West", active: true, warehouses: [] };
  const warehouse = { id: warehouseId, name: "Back room", active: true };
  const calls = [];
  const client = createAuthClient({ readCsrf: () => token, fetchImpl: async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/csrf")) return response(200, { csrfToken: token });
    if (url.endsWith("/branches") && options.method === "POST") return response(201, { branch });
    if (url.endsWith("/warehouses") && options.method === "POST") return response(201, { warehouse });
    if (url.endsWith(`/branches/${branchId}`)) return response(200, { branch: { ...branch, active: false } });
    return response(200, { warehouse: { ...warehouse, active: false } });
  } });

  assert.deepEqual(await client.createBranch("tenant-1", { name: "West" }), branch);
  assert.deepEqual(await client.createWarehouse("tenant-1", branchId, { name: "Back room" }), warehouse);
  assert.equal((await client.setBranchActive("tenant-1", branchId, false)).active, false);
  assert.equal((await client.setWarehouseActive("tenant-1", branchId, warehouseId, false)).active, false);
  const mutations = calls.filter(({ url }) => !url.endsWith("/csrf"));
  assert.deepEqual(mutations.map(({ options }) => options.method), ["POST", "POST", "PATCH", "PATCH"]);
  assert.ok(mutations.every(({ options }) => options.headers["X-CSRF-Token"] === token));
  assert.deepEqual(JSON.parse(mutations[0].options.body), { name: "West" });
  assert.deepEqual(JSON.parse(mutations[2].options.body), { status: "archived" });
});

test("product client loads tenant products and creates with CSRF", async () => {
  const product = { id: "product-1", sku: "SKU-0123456789ABCDEF", name: "Tape", unit: "Piece", trackBatches: false, stockByLocation: [] };
  const units = [{ name: "Piece", allowsFraction: false }, { name: "Kg", allowsFraction: true }];
  const calls = [];
  const client = createAuthClient({ readCsrf: () => token, fetchImpl: async (url, options = {}) => {
    calls.push({ url, options });
    return url.endsWith("/csrf") ? response(200, { csrfToken: token }) : url.endsWith("/products") && options.method === "POST" ? response(201, { product }) : response(200, { products: [product], units });
  } });
  assert.deepEqual(await client.products("tenant/1"), { products: [product], units });
  assert.equal(calls[0].url, "/api/v1/tenants/tenant%2F1/products");
  assert.deepEqual(await client.createProduct("tenant-1", { sku: product.sku, name: "Tape", unit: "Piece", trackBatches: false }), product);
  const write = calls.find((call) => call.options.method === "POST");
  assert.equal(write.options.headers["X-CSRF-Token"], token);
  assert.equal(JSON.parse(write.options.body).sku, product.sku);
});

test("product client exposes a real SKU collision without masking it", async () => {
  const product = { id: "product-1", sku: "SKU-0123456789ABCDEF", name: "Tape", unit: "Piece", trackBatches: false, stockByLocation: [] };
  const input = { sku: product.sku, name: "Tape", unit: "Piece", trackBatches: false };
  const client = createAuthClient({ readCsrf: () => token, fetchImpl: async (url) => {
    if (url.endsWith("/csrf")) return response(200, { csrfToken: token });
    return response(409, { error: "sku_conflict" });
  } });
  await assert.rejects(client.createProduct("tenant-1", input), (error) => error instanceof AuthError && error.code === "sku_conflict");
});

test("product client rejects malformed product responses", async () => {
  const client = createAuthClient({ fetchImpl: async () => response(200, { products: [{ id: "p", stockByLocation: [] }], units: [{ name: "Piece", allowsFraction: "no" }] }) });
  await assert.rejects(client.products("tenant-1"), (error) => error instanceof AuthError && error.code === "invalid_response");
});

test("opening stock client loads the authorized location and posts a CSRF-protected idempotent document", async () => {
  const tenantId = "11111111-1111-1111-1111-111111111111";
  const warehouseId = "22222222-2222-2222-2222-222222222222";
  const productId = "33333333-3333-3333-3333-333333333333";
  const snapshot = { stocks: [{ id: "55555555-5555-5555-5555-555555555555", productId, warehouseId, quantity: 2 }], lockedProductIds: [productId], canReadCosts: false };
  const calls = [];
  const client = createAuthClient({ readCsrf: () => token, fetchImpl: async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/csrf")) return response(200, { csrfToken: token });
    if (options.method === "POST") return response(201, { ...snapshot, documentId: "44444444-4444-4444-8444-444444444444", documentNumber: "OS-000001" });
    return response(200, snapshot);
  } });
  assert.deepEqual(await client.openingStock(tenantId, warehouseId), snapshot);
  const input = { idempotencyKey: "77777777-7777-4777-8777-777777777777", entries: [{ productId, stocks: [{ quantity: "2" }] }] };
  assert.deepEqual(await client.postOpeningStock(tenantId, warehouseId, input), { ...snapshot, documentId: "44444444-4444-4444-8444-444444444444", documentNumber: "OS-000001" });
  const write = calls.find((call) => call.options.method === "POST");
  assert.equal(write.url, `/api/v1/tenants/${tenantId}/warehouses/${warehouseId}/opening-stock`);
  assert.equal(write.options.headers["X-CSRF-Token"], token);
  assert.deepEqual(JSON.parse(write.options.body), input);
});

test("opening stock client rejects malformed snapshots and preserves conflict errors", async () => {
  const client = createAuthClient({ fetchImpl: async () => response(200, { stocks: [], lockedProductIds: "bad", canReadCosts: false }) });
  await assert.rejects(client.openingStock("tenant-1", "warehouse-1"), (error) => error instanceof AuthError && error.code === "invalid_response");

  const tokenClient = createAuthClient({ readCsrf: () => token, fetchImpl: async (url) => url.endsWith("/csrf") ? response(200, { csrfToken: token }) : response(409, { error: "opening_stock_exists" }) });
  await assert.rejects(tokenClient.postOpeningStock("tenant-1", "warehouse-1", { idempotencyKey: "key", entries: [] }), (error) => error instanceof AuthError && error.code === "opening_stock_exists");
});

test("stock on hand client loads scoped rows and posts a CSRF-protected adjustment", async () => {
  const tenantId = "11111111-1111-1111-1111-111111111111";
  const warehouseId = "22222222-2222-2222-2222-222222222222";
  const productId = "33333333-3333-3333-3333-333333333333";
  const snapshot = { rows: [{ productId, sku: "SKU-1", name: "Tape", unit: "Piece", trackBatches: false, productActive: true, quantity: 0 }], canReadCosts: false, canAdjust: true };
  const calls = [];
  const client = createAuthClient({ readCsrf: () => token, fetchImpl: async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/csrf")) return response(200, { csrfToken: token });
    if (options.method === "POST") return response(201, { documentId: "44444444-4444-4444-8444-444444444444", documentNumber: "ADJ-000001", reason: "Count" });
    return response(200, snapshot);
  } });
  assert.deepEqual(await client.stockOnHand(tenantId, warehouseId), snapshot);
  const input = { idempotencyKey: "77777777-7777-4777-8777-777777777777", reason: "Count", entries: [{ productId, quantityDelta: "1" }] };
  assert.deepEqual(await client.postStockAdjustment(tenantId, warehouseId, input), { documentId: "44444444-4444-4444-8444-444444444444", documentNumber: "ADJ-000001", reason: "Count" });
  const write = calls.find((call) => call.options.method === "POST");
  assert.equal(write.url, `/api/v1/tenants/${tenantId}/warehouses/${warehouseId}/stock-adjustments`);
  assert.equal(write.options.headers["X-CSRF-Token"], token);
  assert.deepEqual(JSON.parse(write.options.body), input);
});

test("stock client rejects malformed snapshots, movement pages, and adjustment responses", async () => {
  const badStock = createAuthClient({ fetchImpl: async () => response(200, { rows: [{ productId: "p" }], canReadCosts: false, canAdjust: false }) });
  await assert.rejects(badStock.stockOnHand("t", "w"), (error) => error instanceof AuthError && error.code === "invalid_response");
  const badMovements = createAuthClient({ fetchImpl: async () => response(200, { movements: [{ id: "bad" }], nextCursor: null, canReadCosts: false }) });
  await assert.rejects(badMovements.stockMovements("t", "w"), (error) => error instanceof AuthError && error.code === "invalid_response");
  const badAdjustment = createAuthClient({ readCsrf: () => token, fetchImpl: async (url) => url.endsWith("/csrf") ? response(200, { csrfToken: token }) : response(201, { documentId: "bad" }) });
  await assert.rejects(badAdjustment.postStockAdjustment("t", "w", { idempotencyKey: "x", reason: "x", entries: [] }), (error) => error instanceof AuthError && error.code === "invalid_response");
});

test("audit history client sends filters and rejects malformed event pages", async () => {
  const tenantId = "11111111-1111-1111-1111-111111111111";
  const event = { id: "22222222-2222-4222-8222-222222222222", action: "transfer.received", entityType: "stock_document", entityId: null, occurredAt: "2026-12-08T10:00:00.000Z", actor: "owner@example.com", summary: { documentNumber: "TR-000001" } };
  let requestUrl;
  const client = createAuthClient({ fetchImpl: async (url) => { requestUrl = url; return response(200, { events: [event], nextCursor: "next-page" }); } });
  assert.deepEqual(await client.auditEvents(tenantId, { from: "2026-12-01", to: "2026-12-08", action: event.action, entityType: event.entityType, actor: "owner@example.com", q: "TR-000001" }), { events: [event], nextCursor: "next-page" });
  const query = new URL(requestUrl, "http://localhost").searchParams;
  assert.equal(query.get("limit"), "50");
  assert.equal(query.get("action"), event.action);
  assert.equal(query.get("entityType"), event.entityType);
  assert.equal(query.get("q"), "TR-000001");
  const malformed = createAuthClient({ fetchImpl: async () => response(200, { events: [{ ...event, id: "bad" }], nextCursor: null }) });
  await assert.rejects(malformed.auditEvents(tenantId), (error) => error instanceof AuthError && error.code === "invalid_response");
});

test("network failures and malformed CSRF responses become safe client errors", async () => {
  const offline = createAuthClient({ fetchImpl: async () => { throw new Error("private network detail"); } });
  await assert.rejects(offline.session(), (error) => error instanceof AuthError && error.code === "network_error");

  const invalidCsrf = createAuthClient({ fetchImpl: async () => response(200, { csrfToken: "short" }) });
  await assert.rejects(invalidCsrf.login("person@example.com", "password"), (error) => error instanceof AuthError && error.code === "invalid_response");
});

test("logout fetches the session-bound CSRF token and treats no-content as success", async () => {
  const calls = [];
  const client = createAuthClient({ fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return url.endsWith("/csrf") ? response(200, { csrfToken: token }) : response(204);
  } });

  await client.logout();
  assert.deepEqual(calls.map(({ url }) => url), ["/api/v1/auth/csrf", "/api/v1/auth/logout"]);
  const call = calls[1];
  assert.equal(call.url, "/api/v1/auth/logout");
  assert.equal(call.options.method, "POST");
  assert.equal(call.options.headers["X-CSRF-Token"], token);

  const missingToken = createAuthClient({ fetchImpl: async (url) => {
    assert.equal(url, "/api/v1/auth/csrf");
    return response(200, {});
  } });
  await assert.rejects(missingToken.logout(), (error) => error instanceof AuthError && error.code === "invalid_response");
});

test("password reset request keeps the response generic and confirms a valid reset token", async () => {
  const calls = [];
  const client = createAuthClient({ readCsrf: () => token, fetchImpl: async (url, options) => { calls.push({ url, options }); return url.endsWith("/csrf") ? response(200, { csrfToken: token }) : response(url.endsWith("/confirm") ? 204 : 202, { message: "If eligible, instructions will be sent." }); } });

  await client.requestPasswordReset("person@example.com");
  await client.confirmPasswordReset(token, "a sufficiently long password");
  assert.equal(calls.filter((call) => call.url.endsWith("/csrf")).length, 2);
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { token, newPassword: "a sufficiently long password" });

  const invalidToken = createAuthClient({ fetchImpl: async () => assert.fail("must reject malformed token locally") });
  await assert.rejects(invalidToken.confirmPasswordReset("expired", "a sufficiently long password"), (error) => error instanceof AuthError && error.code === "invalid_or_expired_token");
});

test("reset request reports provider or CSRF failures for retry", async () => {
  const unavailable = createAuthClient({ fetchImpl: async (url) => url.endsWith("/csrf") ? response(200, { csrfToken: token }) : response(503, { error: "email_delivery_unavailable" }) });
  await assert.rejects(unavailable.requestPasswordReset("person@example.com"), (error) => error instanceof AuthError && error.code === "email_delivery_unavailable");
});
