const API = "/api/v1/auth";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class AuthError extends Error {
  constructor(status, code, retryAfter, fields = {}) {
    super(code);
    this.name = "AuthError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.fields = fields;
  }
}

function browserCsrfCookie() {
  const cookies = document.cookie.split(";");
  for (const cookie of cookies) {
    const [name, ...parts] = cookie.trim().split("=");
    if (name === "stockroom_csrf" || name === "__Host-stockroom_csrf") return parts.join("=");
  }
  return "";
}

function isSession(value) {
  return value && typeof value === "object" &&
    value.user && typeof value.user.id === "string" && typeof value.user.email === "string" &&
    (value.user.mustChangePassword === undefined || typeof value.user.mustChangePassword === "boolean") &&
    Array.isArray(value.memberships) && value.memberships.every((membership) =>
      typeof membership.tenantId === "string" && typeof membership.name === "string" && typeof membership.role === "string" &&
      typeof membership.tenantWide === "boolean" && Array.isArray(membership.branches) && Array.isArray(membership.warehouses));
}

function isWorkspace(value) {
  const branch = value && Array.isArray(value.branches) && value.branches.find((item) => item.id === value.activeBranchId && item.active);
  return value && typeof value === "object" && typeof value.businessName === "string" &&
    typeof value.activeBranchId === "string" && typeof value.activeWarehouseId === "string" &&
    Array.isArray(value.branches) && value.branches.every((item) => typeof item.id === "string" && typeof item.name === "string" && typeof item.active === "boolean" && Array.isArray(item.warehouses) && item.warehouses.every((warehouse) => typeof warehouse.id === "string" && typeof warehouse.name === "string" && typeof warehouse.active === "boolean")) &&
    branch?.warehouses.some((warehouse) => warehouse.id === value.activeWarehouseId && warehouse.active);
}

function isLocation(value) {
  return value && UUID.test(value.id) && typeof value.name === "string" && typeof value.active === "boolean" &&
    (value.code === undefined || typeof value.code === "string") && (value.address === undefined || typeof value.address === "string");
}

function isBranchLocation(value) {
  return isLocation(value) && Array.isArray(value.warehouses) && value.warehouses.every(isLocation);
}

function isContact(value) {
  return value && UUID.test(value.id) && typeof value.name === "string" && value.name.length > 0 &&
    Array.isArray(value.roles) && value.roles.length > 0 && value.roles.length <= 2 && new Set(value.roles).size === value.roles.length && value.roles.every((role) => ["supplier", "customer"].includes(role)) &&
    typeof value.active === "boolean" && ["email", "mobile", "gstin"].every((key) => value[key] === undefined || typeof value[key] === "string") &&
    (value.customerDiscountPercent === undefined || value.customerDiscountPercent === null || typeof value.customerDiscountPercent === "string" && /^\d+(?:\.\d{1,2})?$/.test(value.customerDiscountPercent) && Number(value.customerDiscountPercent) <= 100) &&
    (value.address === undefined || (value.address && typeof value.address === "object" && !Array.isArray(value.address) && ["label", "address", "city", "state", "stateCode", "postalCode", "countryCode"].every((key) => value.address[key] === undefined || typeof value.address[key] === "string")));
}

const PURCHASE_STATUSES = ["draft", "confirmed", "partially_received", "closed", "cancelled"];
function isPurchaseSummary(value) {
  return value && UUID.test(value.id) && typeof value.orderNumber === "string" && PURCHASE_STATUSES.includes(value.status) &&
    value.supplier && UUID.test(value.supplier.id) && typeof value.supplier.name === "string" && value.warehouse && UUID.test(value.warehouse.id) && typeof value.warehouse.name === "string" &&
    typeof value.orderedOn === "string" && /^\d{4}-\d\d-\d\d$/.test(value.orderedOn) && (value.expectedOn === undefined || /^\d{4}-\d\d-\d\d$/.test(value.expectedOn)) &&
    Number.isInteger(value.lineCount) && value.lineCount >= 1;
}
function isPurchaseOrder(value) {
  return isPurchaseSummary(value && { ...value, lineCount: Array.isArray(value.lines) ? value.lines.length : -1 }) &&
    typeof value.canManageCosts === "boolean" && Array.isArray(value.lines) && value.lines.every((line) => line && UUID.test(line.id) && UUID.test(line.productId) &&
      typeof line.sku === "string" && typeof line.name === "string" && typeof line.unit === "string" && typeof line.trackBatches === "boolean" &&
      [line.orderedQuantity, line.receivedQuantity, line.remainingQuantity].every((quantity) => typeof quantity === "string" && /^\d+(?:\.\d+)?$/.test(quantity)) &&
      (line.unitCostEstimate === undefined || typeof line.unitCostEstimate === "string" && /^\d+(?:\.\d+)?$/.test(line.unitCostEstimate)));
}

const SALES_STATUSES = ["draft", "confirmed", "partially_dispatched", "closed", "cancelled"];
function isSalesSummary(value) {
  return value && UUID.test(value.id) && typeof value.orderNumber === "string" && SALES_STATUSES.includes(value.status) &&
    value.customer && UUID.test(value.customer.id) && typeof value.customer.name === "string" && value.warehouse && UUID.test(value.warehouse.id) && typeof value.warehouse.name === "string" &&
    typeof value.orderedOn === "string" && /^\d{4}-\d\d-\d\d$/.test(value.orderedOn) && Number.isInteger(value.lineCount) && value.lineCount >= 1;
}
function isSalesOrder(value) {
  return isSalesSummary(value && { ...value, lineCount: Array.isArray(value.lines) ? value.lines.length : -1 }) &&
    typeof value.canReadPrices === "boolean" && Array.isArray(value.lines) && value.lines.every((line) => line && UUID.test(line.id) && UUID.test(line.productId) &&
      typeof line.sku === "string" && typeof line.name === "string" && typeof line.unit === "string" && typeof line.trackBatches === "boolean" &&
      (line.batchId === undefined || UUID.test(line.batchId)) && (line.batchNumber === undefined || typeof line.batchNumber === "string") &&
      [line.orderedQuantity, line.dispatchedQuantity, line.remainingQuantity, line.reservedQuantity].every((quantity) => typeof quantity === "string" && /^\d+(?:\.\d+)?$/.test(quantity)) &&
      (line.unitPrice === undefined || typeof line.unitPrice === "string" && /^\d+(?:\.\d+)?$/.test(line.unitPrice)) &&
      (line.discountAmount === undefined || typeof line.discountAmount === "string" && /^\d+(?:\.\d+)?$/.test(line.discountAmount)) &&
      (line.lineNetAmount === undefined || typeof line.lineNetAmount === "string" && /^\d+(?:\.\d+)?$/.test(line.lineNetAmount))) &&
    (value.discountPercent === undefined || typeof value.discountPercent === "string" && /^\d+(?:\.\d{1,2})?$/.test(value.discountPercent) && Number(value.discountPercent) <= 100) &&
    (value.discountSource === undefined || ["customer", "workspace", "none"].includes(value.discountSource)) &&
    Array.isArray(value.dispatches) && value.dispatches.every((dispatch) => dispatch && UUID.test(dispatch.id) && typeof dispatch.documentNumber === "string" &&
      typeof dispatch.businessDate === "string" && Number.isInteger(dispatch.lineCount) && dispatch.lineCount >= 1 && typeof dispatch.totalQuantity === "string");
}

function isSalesInvoice(value) {
  return value && UUID.test(value.id) && typeof value.invoiceNumber === "string" && typeof value.financialYear === "string" &&
    ["tax_invoice", "bill_of_supply", "invoice"].includes(value.invoiceType) && ["issued", "voided"].includes(value.status) &&
    ["unpaid", "partially_paid", "paid", "overdue", "voided"].includes(value.paymentStatus) && typeof value.issuedOn === "string" &&
    value.seller && typeof value.seller.name === "string" && value.customer && typeof value.customer.name === "string" &&
    value.totals && ["subtotal", "discount", "taxable", "cgst", "sgst", "igst", "cess", "total", "paid", "balanceDue"].every((key) => typeof value.totals[key] === "string" && /^\d+(?:\.\d+)?$/.test(value.totals[key])) &&
    Array.isArray(value.lines) && value.lines.length > 0 && value.lines.every((line) => line && typeof line.description === "string" && typeof line.quantity === "string" && typeof line.unitPrice === "string" && typeof line.total === "string") &&
    Array.isArray(value.payments) && value.payments.every((payment) => payment && UUID.test(payment.id) && typeof payment.amount === "string" && ["posted", "reversed"].includes(payment.status));
}

function isInvoiceProfileResult(value) {
  return value && typeof value.configured === "boolean" && typeof value.canManage === "boolean" &&
    (value.profile === null || value.profile && typeof value.profile.legalName === "string" && typeof value.profile.stateCode === "string" && ["regular", "composition", "unregistered"].includes(value.profile.taxRegime));
}

function isProduct(value) {
  return value && typeof value.id === "string" && typeof value.sku === "string" && typeof value.name === "string" &&
    typeof value.unit === "string" && value.unit.trim().length > 0 && [...value.unit].length <= 40 && !/[\u0000-\u001f\u007f]/u.test(value.unit) && typeof value.trackBatches === "boolean" &&
    (value.categoryId === undefined || value.categoryId === null || UUID.test(value.categoryId)) &&
    (value.categoryName === undefined || value.categoryName === null || typeof value.categoryName === "string") &&
    (value.parentCategoryName === undefined || value.parentCategoryName === null || typeof value.parentCategoryName === "string") &&
    Array.isArray(value.stockByLocation) && value.stockByLocation.every((stock) => stock && typeof stock.id === "string" &&
      typeof stock.productId === "string" && typeof stock.warehouseId === "string" && typeof stock.quantity === "number" && Number.isFinite(stock.quantity)) &&
    (value.taxTreatment === undefined || ["taxable", "exempt", "nil-rated", "non-gst"].includes(value.taxTreatment)) &&
    (value.hsnCode === undefined || typeof value.hsnCode === "string") &&
    (value.gstRate === undefined || (typeof value.gstRate === "number" && Number.isFinite(value.gstRate))) &&
    (value.cess === undefined || (typeof value.cess === "number" && Number.isFinite(value.cess))) &&
    (value.reorderPointsByLocation === undefined || Array.isArray(value.reorderPointsByLocation) && value.reorderPointsByLocation.every((setting) => setting && typeof setting.warehouseId === "string" && typeof setting.reorderPoint === "number" && Number.isFinite(setting.reorderPoint) && setting.reorderPoint >= 0));
}

function isProductCategory(value) {
  return value && UUID.test(value.id) && typeof value.name === "string" && value.name.trim().length > 0 &&
    (value.parentId === null || UUID.test(value.parentId)) && ["active", "archived"].includes(value.status) &&
    Number.isSafeInteger(value.productCount) && value.productCount >= 0 &&
    Number.isSafeInteger(value.subcategoryCount) && value.subcategoryCount >= 0 &&
    Number.isSafeInteger(value.activeSubcategoryCount) && value.activeSubcategoryCount >= 0 && value.activeSubcategoryCount <= value.subcategoryCount;
}

function isCategoryReport(value) {
  const decimal = (item) => typeof item === "string" && /^\d+(?:\.\d+)?$/.test(item);
  return value && ["stock", "sales", "purchases"].includes(value.type) && UUID.test(value.warehouseId) &&
    Array.isArray(value.availableReports) && value.availableReports.includes(value.type) && value.availableReports.every((report) => ["stock", "sales", "purchases"].includes(report)) &&
    Array.isArray(value.categories) && value.categories.every((category) => UUID.test(category.id) && typeof category.name === "string" && (category.parentId === null || UUID.test(category.parentId)) && ["active", "archived"].includes(category.status)) &&
    Array.isArray(value.rows) && value.rows.every((row) => (row.categoryId === null || UUID.test(row.categoryId)) && typeof row.categoryPath === "string" && Number.isSafeInteger(row.productCount) && row.productCount >= 0 && decimal(row.quantity) &&
      (row.amount === null || decimal(row.amount)) && (row.taxAmount === null || decimal(row.taxAmount)) && Number.isSafeInteger(row.lowStockCount) && row.lowStockCount >= 0 && Number.isSafeInteger(row.unvaluedCount) && row.unvaluedCount >= 0) &&
    Number.isSafeInteger(value.total) && value.total >= 0 && Number.isSafeInteger(value.limit) && value.limit >= 1 && value.limit <= 100 && Number.isSafeInteger(value.offset) && value.offset >= 0 &&
    typeof value.canReadCosts === "boolean" && value.summary && Number.isSafeInteger(value.summary.productCount) && value.summary.productCount >= 0 && decimal(value.summary.quantity) &&
    (value.summary.amount === null || decimal(value.summary.amount)) && (value.summary.taxAmount === null || decimal(value.summary.taxAmount)) && Number.isSafeInteger(value.summary.lowStockCount) && value.summary.lowStockCount >= 0 && Number.isSafeInteger(value.summary.unvaluedCount) && value.summary.unvaluedCount >= 0;
}

function isStockStatementReport(value) {
  const decimal = (item) => typeof item === "string" && /^-?\d+(?:\.\d+)?$/.test(item);
  const unitSummary = (unit) => typeof unit?.unit === "string" && ["openingQuantity", "receivedQuantity", "transferInQuantity", "transferOutQuantity", "salesQuantity", "otherQuantity", "positiveOtherQuantity", "negativeOtherQuantity", "closingQuantity"].every((field) => decimal(unit[field])) && Number.isSafeInteger(unit.stockedProducts) && unit.stockedProducts >= 0;
  return value && UUID.test(value.warehouseId) && typeof value.from === "string" && /^\d{4}-\d\d-\d\d$/.test(value.from) && typeof value.to === "string" && /^\d{4}-\d\d-\d\d$/.test(value.to) && value.to >= value.from &&
    Number.isSafeInteger(value.total) && value.total >= 0 && Number.isSafeInteger(value.limit) && value.limit >= 1 && value.limit <= 100 &&
    Number.isSafeInteger(value.offset) && value.offset >= 0 && typeof value.canReadCosts === "boolean" && value.summary &&
    (value.summary.currentValue === null || decimal(value.summary.currentValue)) &&
    ["unvaluedCount", "stockedProductCount", "lowStockCount", "outOfStockCount"].every((field) => Number.isSafeInteger(value.summary[field]) && value.summary[field] >= 0) &&
    Array.isArray(value.summary.units) && value.summary.units.every(unitSummary) && Array.isArray(value.summary.valueLeaders) &&
    value.summary.valueLeaders.every((row) => UUID.test(row.productId) && typeof row.name === "string" && decimal(row.currentValue)) &&
    Array.isArray(value.rows) && value.rows.length <= value.limit &&
    value.rows.every((row) => UUID.test(row.productId) && typeof row.sku === "string" && typeof row.name === "string" && typeof row.unit === "string" &&
      ["openingQuantity", "receivedQuantity", "transferInQuantity", "transferOutQuantity", "salesQuantity", "otherQuantity", "closingQuantity", "reorderPoint"].every((field) => decimal(row[field])) && typeof row.active === "boolean" && (row.currentValue === undefined || decimal(row.currentValue)));
}

function isCustomerAnalysisReport(value) {
  const decimal = (item) => typeof item === "string" && /^\d+(?:\.\d+)?$/.test(item);
  return value && UUID.test(value.warehouseId) && /^\d{4}-\d\d-\d\d$/.test(value.from) && /^\d{4}-\d\d-\d\d$/.test(value.to) && value.to >= value.from &&
    Number.isSafeInteger(value.total) && value.total >= 0 && Number.isSafeInteger(value.limit) && value.limit >= 1 && value.limit <= 100 && Number.isSafeInteger(value.offset) && value.offset >= 0 &&
    value.summary && ["periodSales", "periodCollected", "outstanding"].every((field) => decimal(value.summary[field])) &&
    ["purchasingCustomers", "repeatCustomers"].every((field) => Number.isSafeInteger(value.summary[field]) && value.summary[field] >= 0) && Array.isArray(value.rows) && value.rows.length <= value.limit &&
    value.rows.every((row) => UUID.test(row.id) && typeof row.name === "string" && (row.email === null || typeof row.email === "string") && (row.mobile === null || typeof row.mobile === "string") &&
      ["active", "archived"].includes(row.status) && ["invoiceCount", "orderCount"].every((field) => Number.isSafeInteger(row[field]) && row[field] >= 0) &&
      ["sales", "collected", "outstanding", "averageInvoice"].every((field) => decimal(row[field])) && (row.lastPurchase === null || /^\d{4}-\d\d-\d\d$/.test(row.lastPurchase)));
}

function isSalesReport(value) {
  const decimal = (item) => typeof item === "string" && /^\d+(?:\.\d+)?$/.test(item);
  return value && UUID.test(value.warehouseId) && /^\d{4}-\d\d-\d\d$/.test(value.from) && /^\d{4}-\d\d-\d\d$/.test(value.to) && value.to >= value.from &&
    Number.isSafeInteger(value.total) && value.total >= 0 && Number.isSafeInteger(value.limit) && value.limit >= 1 && value.limit <= 100 &&
    Number.isSafeInteger(value.offset) && value.offset >= 0 && Array.isArray(value.rows) && value.rows.length <= value.limit &&
    value.summary && Number.isSafeInteger(value.summary.invoices) && value.summary.invoices >= 0 && ["invoiced", "average", "unpaidBalance"].every((field) => decimal(value.summary[field])) &&
    Number.isSafeInteger(value.summary.unpaidInvoices) && value.summary.unpaidInvoices >= 0 && value.rows.every((row) => UUID.test(row.id) && typeof row.invoiceNumber === "string" && typeof row.orderNumber === "string" && /^\d{4}-\d\d-\d\d$/.test(row.issuedOn) && typeof row.customerName === "string" && ["total", "paid", "balanceDue"].every((field) => decimal(row[field])));
}

function isCustomerAnalysisDetail(value) {
  const decimal = (item) => typeof item === "string" && /^\d+(?:\.\d+)?$/.test(item);
  return value && UUID.test(value.warehouseId) && /^\d{4}-\d\d-\d\d$/.test(value.from) && /^\d{4}-\d\d-\d\d$/.test(value.to) &&
    value.customer && UUID.test(value.customer.id) && typeof value.customer.name === "string" && (value.customer.email === null || typeof value.customer.email === "string") &&
    (value.customer.mobile === null || typeof value.customer.mobile === "string") && ["active", "archived"].includes(value.customer.status) && Array.isArray(value.invoices) && value.invoices.length <= 100 &&
    value.invoices.every((invoice) => UUID.test(invoice.id) && (invoice.orderId === undefined || UUID.test(invoice.orderId)) && typeof invoice.number === "string" && /^\d{4}-\d\d-\d\d$/.test(invoice.issuedOn) && [invoice.total, invoice.paidAsOf, invoice.outstanding].every(decimal)) &&
    Array.isArray(value.products) && value.products.length <= 20 && value.products.every((product) => typeof product.sku === "string" && typeof product.name === "string" && typeof product.unit === "string" && decimal(product.quantity) && decimal(product.sales)) &&
    (value.hasMorePayments === undefined || typeof value.hasMorePayments === "boolean") && Array.isArray(value.payments) && value.payments.length <= 100 && value.payments.every((payment) => UUID.test(payment.id) && UUID.test(payment.invoiceId) && (payment.orderId === undefined || UUID.test(payment.orderId)) && (payment.counted === undefined || typeof payment.counted === "boolean") && typeof payment.invoiceNumber === "string" && decimal(payment.amount) &&
      ["cash", "bank_transfer", "upi", "card", "cheque", "other"].includes(payment.method) && /^\d{4}-\d\d-\d\d$/.test(payment.paidOn) && (payment.reference === null || typeof payment.reference === "string") && ["posted", "reversed"].includes(payment.status));
}

function isStock(value) {
  return value && typeof value.id === "string" && typeof value.productId === "string" && typeof value.warehouseId === "string" &&
    typeof value.quantity === "number" && Number.isFinite(value.quantity) && value.quantity > 0 &&
    (value.unitCost === undefined || (typeof value.unitCost === "number" && Number.isFinite(value.unitCost))) &&
    (value.mrp === undefined || (typeof value.mrp === "number" && Number.isFinite(value.mrp))) &&
    ["batchNumber", "manufacturedAt", "expiresAt"].every((key) => value[key] === undefined || typeof value[key] === "string");
}

function isOnHandRow(value) {
  return value && UUID.test(value.productId) && typeof value.sku === "string" && typeof value.name === "string" &&
    typeof value.unit === "string" && typeof value.trackBatches === "boolean" && typeof value.productActive === "boolean" && typeof value.quantity === "number" &&
    Number.isFinite(value.quantity) && value.quantity >= 0 && (value.batchId === undefined || UUID.test(value.batchId)) &&
    (value.reservedQuantity === undefined || typeof value.reservedQuantity === "number" && Number.isFinite(value.reservedQuantity) && value.reservedQuantity >= 0) &&
    (value.availableQuantity === undefined || typeof value.availableQuantity === "number" && Number.isFinite(value.availableQuantity) && value.availableQuantity >= 0) &&
    (value.quarantineQuantity === undefined || typeof value.quarantineQuantity === "number" && Number.isFinite(value.quarantineQuantity) && value.quarantineQuantity >= 0) &&
    (value.damagedQuantity === undefined || typeof value.damagedQuantity === "number" && Number.isFinite(value.damagedQuantity) && value.damagedQuantity >= 0) &&
    (value.batchNumber === undefined || typeof value.batchNumber === "string") && (value.batchActive === undefined || typeof value.batchActive === "boolean") &&
    (value.mrp === undefined || (typeof value.mrp === "number" && Number.isFinite(value.mrp))) &&
    (value.expiresAt === undefined || typeof value.expiresAt === "string") &&
    (value.unitCost === undefined || (typeof value.unitCost === "number" && Number.isFinite(value.unitCost)));
}

function isMovement(value) {
  return value && UUID.test(value.id) && UUID.test(value.productId) && typeof value.sku === "string" &&
    typeof value.name === "string" && typeof value.unit === "string" && typeof value.quantityDelta === "number" &&
    Number.isFinite(value.quantityDelta) && value.quantityDelta !== 0 && typeof value.businessDate === "string" &&
    /^\d{4}-\d\d-\d\d$/.test(value.businessDate) && typeof value.postedAt === "string" && Number.isFinite(Date.parse(value.postedAt)) &&
    typeof value.documentNumber === "string" && typeof value.documentType === "string" &&
    (value.reason === undefined || typeof value.reason === "string") &&
    (value.batchNumber === undefined || typeof value.batchNumber === "string") &&
    (value.unitCost === undefined || (typeof value.unitCost === "number" && Number.isFinite(value.unitCost) && value.unitCost >= 0));
}

function isAuditEvent(value) {
  return value && UUID.test(value.id) && typeof value.action === "string" && typeof value.entityType === "string" &&
    (value.entityId === null || UUID.test(value.entityId)) && typeof value.occurredAt === "string" && Number.isFinite(Date.parse(value.occurredAt)) &&
    typeof value.actor === "string" && value.summary && typeof value.summary === "object" && !Array.isArray(value.summary);
}

const notificationIds = /^(?:plan:(?:branches|warehouses|activeProducts|monthlyInvoices|teamMembers|renewal[059])|stock:low|sales:(?:dispatch|unpaid))$/;
function isNotification(value) {
  if (!value || typeof value.id !== "string" || !notificationIds.test(value.id) ||
    !["plan_usage", "stock_sales"].includes(value.category) || typeof value.title !== "string" || typeof value.description !== "string" ||
    typeof value.actionLabel !== "string" || !["info", "warning"].includes(value.severity) || !Number.isFinite(Date.parse(value.createdAt)) ||
    !(value.readAt === null || Number.isFinite(Date.parse(value.readAt)))) return false;
  if (value.action?.type === "renewal") return value.category === "plan_usage" && /^plan:renewal[059]$/.test(value.id);
  if (value.action?.type === "plan") return value.category === "plan_usage" && !value.id.startsWith("plan:renewal") && value.action.resource === value.id.slice(5);
  if (value.action?.type === "stock") return value.id === "stock:low" && UUID.test(value.action.warehouseId);
  if (value.action?.type === "dispatch") return value.id === "sales:dispatch" && UUID.test(value.action.orderId) && UUID.test(value.action.warehouseId);
  return value.action?.type === "sales" && value.id === "sales:unpaid";
}
function isNotificationFeed(value) {
  return value && Array.isArray(value.notifications) && value.notifications.length <= 9 && value.notifications.every(isNotification) &&
    new Set(value.notifications.map((item) => item.id)).size === value.notifications.length && Number.isInteger(value.unreadCount) &&
    value.unreadCount === value.notifications.filter((item) => !item.readAt).length;
}

export function createAuthClient({ fetchImpl, readCsrf = browserCsrfCookie } = {}) {
  async function request(path, { method = "GET", body, csrfToken, signal, root = API } = {}) {
    let response;
    try {
      const transport = fetchImpl ?? (typeof window !== "undefined" && /^\/demo\/?$/.test(window.location.pathname)
        ? (await import("../demo-data")).demoFetch
        : fetch);
      response = await transport(`${root}${path}`, {
        method,
        credentials: "same-origin", ...(signal ? { signal } : {}),
        headers: {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new AuthError(0, "network_error");
    }

    if (response.ok && method !== "GET" && typeof window !== "undefined") {
      const changed = /^\/tenants\/([^/]+)\/(?:products|branches|members|invitations|upgrade-requests|plan-payments\/(?:verify|reconcile))(?:\/|$)/.exec(path)
        || /^\/tenants\/([^/]+)\/sales\/[^/]+\/invoices$/.exec(path);
      if (changed) window.dispatchEvent(new CustomEvent("stockroom:usage-changed", { detail: changed[1] }));
    }
    if (response.status === 204) return null;
    let data;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) {
      const fields = data?.fields && typeof data.fields === "object" && !Array.isArray(data.fields)
        ? Object.fromEntries(Object.entries(data.fields).filter(([, value]) => typeof value === "string"))
        : {};
      if (data?.error === "plan_limit_reached" && typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("stockroom:limit", { detail: fields }));
      }
      throw new AuthError(response.status, typeof data?.error === "string" ? data.error : "service_unavailable", response.headers.get("Retry-After"), fields);
    }
    return data;
  }

  async function csrfToken() {
    const result = await request("/csrf");
    if (typeof result?.csrfToken !== "string" || !TOKEN.test(result.csrfToken)) throw new AuthError(0, "invalid_response");
    return result.csrfToken;
  }

  return {
    async session() {
      try {
        const result = await request("/session");
        if (!isSession(result)) throw new AuthError(0, "invalid_response");
        return result;
      } catch (error) {
        if (error instanceof AuthError && error.status === 401) return null;
        throw error;
      }
    },

    async permissions(tenantId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/permissions`, { root: "/api/v1" });
      if (!Array.isArray(result?.permissions) || !result.permissions.every((key) => typeof key === "string")) throw new AuthError(0, "invalid_response");
      return result.permissions;
    },

    async team(tenantId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/team`, { root: "/api/v1" });
      if (!Array.isArray(result?.members) || typeof result.canManage !== "boolean" || !Array.isArray(result.roles) || !Array.isArray(result.permissions)) throw new AuthError(0, "invalid_response");
      return result;
    },

    async createTeamMember(tenantId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/members`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
      if (!result?.member || typeof result.member.id !== "string") throw new AuthError(0, "invalid_response");
      return result.member;
    },

    async updateTeamMember(tenantId, membershipId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/members/${encodeURIComponent(membershipId)}`, { root: "/api/v1", method: "PATCH", body: input, csrfToken: await csrfToken() });
      if (!result?.member || typeof result.member.id !== "string") throw new AuthError(0, "invalid_response");
      return result.member;
    },

    async removeTeamMember(tenantId, membershipId) {
      await request(`/tenants/${encodeURIComponent(tenantId)}/members/${encodeURIComponent(membershipId)}`, { root: "/api/v1", method: "DELETE", csrfToken: await csrfToken() });
    },

    async updateRolePermissions(tenantId, role, permissions) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/roles/${encodeURIComponent(role)}/permissions`, { root: "/api/v1", method: "PUT", body: { permissions }, csrfToken: await csrfToken() });
      if (!result?.role || result.role.key !== role || !Array.isArray(result.role.permissions)) throw new AuthError(0, "invalid_response");
      return result.role;
    },

    async invitations(tenantId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/invitations`, { root: "/api/v1" });
      if (!Array.isArray(result?.invitations)) throw new AuthError(0, "invalid_response");
      return result.invitations;
    },

    async createInvitation(tenantId, input) {
      await request(`/tenants/${encodeURIComponent(tenantId)}/invitations`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
    },

    async invitationAction(tenantId, invitationId, action) {
      await request(`/tenants/${encodeURIComponent(tenantId)}/invitations/${encodeURIComponent(invitationId)}/${action}`, { root: "/api/v1", method: "POST", csrfToken: await csrfToken() });
    },

    async changePassword(currentPassword, newPassword) {
      await request("/password/change", { method: "POST", body: { currentPassword, newPassword }, csrfToken: await csrfToken() });
    },

    async accountSecurity() {
      const result = await request("/security");
      if (typeof result?.email !== "string" || typeof result?.passwordEnabled !== "boolean" || typeof result?.googleConnected !== "boolean" || !(result?.googleEmail === null || typeof result?.googleEmail === "string")) throw new AuthError(0, "invalid_response");
      return result;
    },

    async startGoogleLink() {
      const result = await request("/google/link/start", { method: "POST", csrfToken: await csrfToken() });
      let url;
      try { url = new URL(result?.url); } catch { throw new AuthError(0, "invalid_response"); }
      if (url.protocol !== "https:" || url.hostname !== "accounts.google.com") throw new AuthError(0, "invalid_response");
      return url.toString();
    },

    async unlinkGoogle() {
      await request("/google/identity", { method: "DELETE", csrfToken: await csrfToken() });
    },

    async login(email, password, rememberMe) {
      const result = await request("/login", { method: "POST", body: { email, password, ...(rememberMe === undefined ? {} : { rememberMe }) }, csrfToken: await csrfToken() });
      const token = readCsrf();
      if (!token || !TOKEN.test(token)) throw new AuthError(0, "invalid_response");
      if (!isSession(result)) throw new AuthError(0, "invalid_response");
      return result;
    },

    async signup({ email, password, companyName }) {
      const result = await request("/signup", {
        method: "POST",
        body: { email, password, companyName },
        csrfToken: await csrfToken(),
      });
      const token = readCsrf();
      if (!token || !TOKEN.test(token)) throw new AuthError(0, "invalid_response");
      if (!isSession(result)) throw new AuthError(0, "invalid_response");
      return result;
    },

    async googleSignupPending() {
      const result = await request("/google/signup");
      if (typeof result?.pending !== "boolean" || (result.pending && typeof result.email !== "string")) throw new AuthError(0, "invalid_response");
      return result;
    },

    async completeGoogleSignup({ companyName } = {}) {
      const result = await request("/google/signup", {
        method: "POST",
        body: { companyName },
        csrfToken: await csrfToken(),
      });
      const token = readCsrf();
      if (!token || !TOKEN.test(token)) throw new AuthError(0, "invalid_response");
      if (!isSession(result)) throw new AuthError(0, "invalid_response");
      return result;
    },

    async workspace(tenantId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/workspace`, { root: "/api/v1" });
      if (!isWorkspace(result)) throw new AuthError(0, "invalid_response");
      return { ...result, tenantId };
    },

    async renameWorkspace(tenantId, businessName) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/workspace`, { root: "/api/v1", method: "PATCH", body: { businessName }, csrfToken: await csrfToken() });
      if (typeof result?.businessName !== "string" || !result.businessName) throw new AuthError(0, "invalid_response");
      return result.businessName;
    },

    async salesDiscountSettings(tenantId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/settings/sales-discounts`, { root: "/api/v1" });
      if (!result || typeof result.defaultDiscountPercent !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(result.defaultDiscountPercent) || Number(result.defaultDiscountPercent) > 100 || typeof result.canManage !== "boolean" || typeof result.canReadPrices !== "boolean") throw new AuthError(0, "invalid_response");
      return result;
    },

    async updateSalesDiscountSettings(tenantId, defaultDiscountPercent) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/settings/sales-discounts`, { root: "/api/v1", method: "PUT", body: { defaultDiscountPercent }, csrfToken: await csrfToken() });
      if (!result || typeof result.defaultDiscountPercent !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(result.defaultDiscountPercent) || Number(result.defaultDiscountPercent) > 100 || typeof result.canManage !== "boolean" || typeof result.canReadPrices !== "boolean") throw new AuthError(0, "invalid_response");
      return result;
    },

    async createBranch(tenantId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/branches`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
      if (!isBranchLocation(result?.branch)) throw new AuthError(0, "invalid_response");
      return result.branch;
    },

    async createWarehouse(tenantId, branchId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/branches/${encodeURIComponent(branchId)}/warehouses`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
      if (!isLocation(result?.warehouse)) throw new AuthError(0, "invalid_response");
      return result.warehouse;
    },

    async setBranchActive(tenantId, branchId, active) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/branches/${encodeURIComponent(branchId)}`, { root: "/api/v1", method: "PATCH", body: { status: active ? "active" : "archived" }, csrfToken: await csrfToken() });
      if (!isBranchLocation(result?.branch)) throw new AuthError(0, "invalid_response");
      return result.branch;
    },

    async setWarehouseActive(tenantId, branchId, warehouseId, active) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/branches/${encodeURIComponent(branchId)}/warehouses/${encodeURIComponent(warehouseId)}`, { root: "/api/v1", method: "PATCH", body: { status: active ? "active" : "archived" }, csrfToken: await csrfToken() });
      if (!isLocation(result?.warehouse)) throw new AuthError(0, "invalid_response");
      return result.warehouse;
    },

    async contacts(tenantId, filters = {}) {
      const query = new URLSearchParams({ status: filters.status || "active", role: filters.role || "all", limit: String(filters.limit || 50), offset: String(filters.offset || 0), ...(filters.q?.trim() ? { q: filters.q.trim() } : {}) });
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/contacts?${query}`, { root: "/api/v1" });
      if (!Array.isArray(result?.contacts) || !result.contacts.every(isContact) || !Number.isInteger(result.total) || result.total < 0 || !Number.isInteger(result.limit) || !Number.isInteger(result.offset)) throw new AuthError(0, "invalid_response");
      return result;
    },

    async importContacts(tenantId, csv, idempotencyKey) {
      const result = await request("/tenants/" + encodeURIComponent(tenantId) + "/contacts/import", {
        root: "/api/v1", method: "POST", body: { csv, ...(idempotencyKey ? { idempotencyKey } : {}) }, csrfToken: await csrfToken(),
      });
      if (!Number.isInteger(result?.rowCount) || !Number.isInteger(result.importedCount) ||
          typeof result.replayed !== "boolean" || !Array.isArray(result.errors) ||
          !result.errors.every((error) => Number.isInteger(error?.line) && typeof error.message === "string")) {
        throw new AuthError(0, "invalid_response");
      }
      return result;
    },

    async createContact(tenantId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/contacts`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
      if (!isContact(result?.contact)) throw new AuthError(0, "invalid_response");
      return result.contact;
    },

    async updateCustomerInvoiceState(tenantId, contactId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/contacts/${encodeURIComponent(contactId)}/invoice-state`, {
        root: "/api/v1", method: "PUT", body: input, csrfToken: await csrfToken()
      });
      if (result?.contactId !== contactId) throw new AuthError(0, "invalid_response");
    },

    async updateContact(tenantId, contactId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/contacts/${encodeURIComponent(contactId)}`, { root: "/api/v1", method: "PATCH", body: input, csrfToken: await csrfToken() });
      if (!isContact(result?.contact)) throw new AuthError(0, "invalid_response");
      return result.contact;
    },

    async setContactActive(tenantId, contactId, active) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/contacts/${encodeURIComponent(contactId)}/status`, { root: "/api/v1", method: "PATCH", body: { status: active ? "active" : "archived" }, csrfToken: await csrfToken() });
      if (!isContact(result?.contact)) throw new AuthError(0, "invalid_response");
      return result.contact;
    },

    async purchases(tenantId, filters = {}) {
      const query = new URLSearchParams({ status: filters.status || "all", limit: String(filters.limit || 50), offset: String(filters.offset || 0) });
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/purchases?${query}`, { root: "/api/v1" });
      if (!Array.isArray(result?.orders) || !result.orders.every(isPurchaseSummary) || !Number.isInteger(result.total) || result.total < 0 || !Number.isInteger(result.limit) || !Number.isInteger(result.offset) || typeof result.canManageCosts !== "boolean") throw new AuthError(0, "invalid_response");
      return result;
    },

    async purchaseOrder(tenantId, orderId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/purchases/${encodeURIComponent(orderId)}`, { root: "/api/v1" });
      if (!isPurchaseOrder(result?.order)) throw new AuthError(0, "invalid_response");
      return result.order;
    },

    async createPurchaseOrder(tenantId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/purchases`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
      if (!isPurchaseOrder(result?.order)) throw new AuthError(0, "invalid_response");
      return result.order;
    },

    async updatePurchaseOrder(tenantId, orderId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/purchases/${encodeURIComponent(orderId)}`, { root: "/api/v1", method: "PATCH", body: input, csrfToken: await csrfToken() });
      if (!isPurchaseOrder(result?.order)) throw new AuthError(0, "invalid_response");
      return result.order;
    },

    async setPurchaseOrderStatus(tenantId, orderId, status) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/purchases/${encodeURIComponent(orderId)}/status`, { root: "/api/v1", method: "PATCH", body: { status }, csrfToken: await csrfToken() });
      if (!isPurchaseOrder(result?.order)) throw new AuthError(0, "invalid_response");
      return result.order;
    },

    async receivePurchaseOrder(tenantId, orderId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/purchases/${encodeURIComponent(orderId)}/receipts`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
      if (!result?.receipt || !UUID.test(result.receipt.id) || typeof result.receipt.documentNumber !== "string" || typeof result.receipt.replay !== "boolean") throw new AuthError(0, "invalid_response");
      return result.receipt;
    },

    async returnSources(tenantId, kind) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/returns/sources?kind=${encodeURIComponent(kind)}`, { root: "/api/v1" });
      if (!Array.isArray(result?.sources) || !result.sources.every((source) => UUID.test(source.id) && Array.isArray(source.lines) && source.lines.every((line) => UUID.test(line.id) && typeof line.remainingQuantity === "string"))) throw new AuthError(0, "invalid_response");
      return result.sources;
    },

    async returns(tenantId, kind) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/returns?kind=${encodeURIComponent(kind)}`, { root: "/api/v1" });
      if (!Array.isArray(result?.returns) || !result.returns.every((item) => UUID.test(item.id) && typeof item.documentNumber === "string" && typeof item.reversed === "boolean" && typeof item.canReverse === "boolean" && Array.isArray(item.lines) && item.lines.every((line) => typeof line.product === "string" && typeof line.unit === "string" && typeof line.quantity === "string" && ["sellable","quarantine","damaged"].includes(line.disposition)))) throw new AuthError(0, "invalid_response");
      return result.returns;
    },

    async createReturn(tenantId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/returns`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
      if (!UUID.test(result?.id) || typeof result.documentNumber !== "string" || typeof result.replay !== "boolean") throw new AuthError(0, "invalid_response");
      return result;
    },

    async reverseReturn(tenantId, returnId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/returns/${encodeURIComponent(returnId)}/reversal`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
      if (!UUID.test(result?.id) || typeof result.documentNumber !== "string" || typeof result.replay !== "boolean") throw new AuthError(0, "invalid_response");
      return result;
    },

    async sales(tenantId, filters = {}) {
      const query = new URLSearchParams({ status: filters.status || "all", limit: String(filters.limit || 50), offset: String(filters.offset || 0), ...(filters.q?.trim() ? { q: filters.q.trim() } : {}) });
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/sales?${query}`, { root: "/api/v1" });
      if (!Array.isArray(result?.orders) || !result.orders.every(isSalesSummary) || !Number.isInteger(result.total) || result.total < 0 || !Number.isInteger(result.limit) || !Number.isInteger(result.offset) ||
        typeof result.canReadPrices !== "boolean" || typeof result.canCreate !== "boolean" || typeof result.canConfirm !== "boolean" || typeof result.canDispatch !== "boolean") throw new AuthError(0, "invalid_response");
      return result;
    },

    async salesOrder(tenantId, orderId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/sales/${encodeURIComponent(orderId)}`, { root: "/api/v1" });
      if (!isSalesOrder(result?.order) || !Number.isFinite(Date.parse(result.order.createdAt))) throw new AuthError(0, "invalid_response");
      return result.order;
    },

    async createSalesOrder(tenantId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/sales`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
      if (!isSalesOrder(result?.order) || typeof result.replay !== "boolean") throw new AuthError(0, "invalid_response");
      return result.order;
    },

    async updateSalesOrder(tenantId, orderId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/sales/${encodeURIComponent(orderId)}`, { root: "/api/v1", method: "PATCH", body: input, csrfToken: await csrfToken() });
      if (!isSalesOrder(result?.order)) throw new AuthError(0, "invalid_response");
      return result.order;
    },

    async setSalesOrderStatus(tenantId, orderId, status) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/sales/${encodeURIComponent(orderId)}/status`, { root: "/api/v1", method: "PATCH", body: { status }, csrfToken: await csrfToken() });
      if (!isSalesOrder(result?.order)) throw new AuthError(0, "invalid_response");
      return result.order;
    },

    async dispatchSalesOrder(tenantId, orderId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/sales/${encodeURIComponent(orderId)}/dispatches`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
      if (!result?.dispatch || !UUID.test(result.dispatch.id) || typeof result.dispatch.documentNumber !== "string" || typeof result.dispatch.replay !== "boolean" || typeof result.replay !== "boolean") throw new AuthError(0, "invalid_response");
      return result.dispatch;
    },

    async invoiceProfile(tenantId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/settings/invoice-profile`, { root: "/api/v1" });
      if (!isInvoiceProfileResult(result)) throw new AuthError(0, "invalid_response");
      return result;
    },

    async updateInvoiceProfile(tenantId, profile) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/settings/invoice-profile`, { root: "/api/v1", method: "PUT", body: profile, csrfToken: await csrfToken() });
      if (!isInvoiceProfileResult(result)) throw new AuthError(0, "invalid_response");
      return result;
    },

    async salesInvoices(tenantId, orderId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/sales/${encodeURIComponent(orderId)}/invoices`, { root: "/api/v1" });
      if (!Array.isArray(result?.dispatches) || typeof result.canIssue !== "boolean" || typeof result.canRecordPayments !== "boolean" || !result.dispatches.every((dispatch) => UUID.test(dispatch.id) && typeof dispatch.number === "string" && typeof dispatch.date === "string" && Array.isArray(dispatch.missingPriceLines) && dispatch.missingPriceLines.every((line) => UUID.test(line.salesOrderLineId) && typeof line.sku === "string" && typeof line.name === "string" && typeof line.unit === "string" && typeof line.quantity === "string") && (dispatch.invoice === undefined || UUID.test(dispatch.invoice.id)))) throw new AuthError(0, "invalid_response");
      return result;
    },

    async setSalesLinePrices(tenantId, orderId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/sales/${encodeURIComponent(orderId)}/prices`, { root: "/api/v1", method: "PUT", body: input, csrfToken: await csrfToken() });
      if (!Number.isInteger(result?.updated) || result.updated < 0 || result.updated > input.lines.length) throw new AuthError(0, "invalid_response");
      return result;
    },

    async previewSalesInvoice(tenantId, orderId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/sales/${encodeURIComponent(orderId)}/invoices`, {
        root: "/api/v1", method: "POST", body: { ...input, preview: true }, csrfToken: await csrfToken()
      });
      if (typeof result?.total !== "string" || !/^\d+\.\d{2}$/.test(result.total)) throw new AuthError(0, "invalid_response");
      return result.total;
    },

    async issueSalesInvoice(tenantId, orderId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/sales/${encodeURIComponent(orderId)}/invoices`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
      if (!isSalesInvoice(result?.invoice)) throw new AuthError(0, "invalid_response");
      return result.invoice;
    },

    async salesInvoice(tenantId, invoiceId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/invoices/${encodeURIComponent(invoiceId)}`, { root: "/api/v1" });
      if (!isSalesInvoice(result?.invoice)) throw new AuthError(0, "invalid_response");
      return result.invoice;
    },

    async recordInvoicePayment(tenantId, invoiceId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/invoices/${encodeURIComponent(invoiceId)}/payments`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
      if (!isSalesInvoice(result?.invoice)) throw new AuthError(0, "invalid_response");
      return result.invoice;
    },

    async reverseInvoicePayment(tenantId, invoiceId, paymentId, reason) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/invoices/${encodeURIComponent(invoiceId)}/payments/${encodeURIComponent(paymentId)}/reversal`, { root: "/api/v1", method: "POST", body: { reason }, csrfToken: await csrfToken() });
      if (!isSalesInvoice(result?.invoice)) throw new AuthError(0, "invalid_response");
      return result.invoice;
    },

    async products(tenantId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/products`, { root: "/api/v1" });
      if (!Array.isArray(result?.products) || !result.products.every(isProduct) || !Array.isArray(result.units) || !result.units.every((unit) => unit && typeof unit.name === "string" && unit.name.trim().length > 0 && [...unit.name].length <= 40 && typeof unit.allowsFraction === "boolean")) throw new AuthError(0, "invalid_response");
      return { products: result.products, units: result.units };
    },

    async importProducts(tenantId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/products/import`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
      if (!Number.isSafeInteger(result?.importedCount) || result.importedCount < 0 || !Array.isArray(result.products) || result.products.length !== result.importedCount || !result.products.every(isProduct) || typeof result.replayed !== "boolean") throw new AuthError(0, "invalid_response");
      return result;
    },

    async categoryReport(tenantId, input) {
      const query = new URLSearchParams({ type: input.type, warehouseId: input.warehouseId, from: input.from, to: input.to, limit: String(input.limit), offset: String(input.offset) });
      if (input.categoryId !== "all") query.set("categoryId", input.categoryId);
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/reports?${query}`, { root: "/api/v1" });
      if (!isCategoryReport(result) || result.type !== input.type || result.warehouseId !== input.warehouseId) throw new AuthError(0, "invalid_response");
      return result;
    },

    async stockStatementReport(tenantId, input) {
      const query = new URLSearchParams({ warehouseId: input.warehouseId, from: input.from, to: input.to, limit: String(input.limit), offset: String(input.offset), search: input.search ?? "", view: input.view ?? "all", sort: input.sort ?? "attention" });
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/reports/stock-statement?${query}`, { root: "/api/v1" });
      if (!isStockStatementReport(result) || result.warehouseId !== input.warehouseId || result.from !== input.from || result.to !== input.to) throw new AuthError(0, "invalid_response");
      return result;
    },

    async customerAnalysisReport(tenantId, input) {
      const query = new URLSearchParams({ warehouseId: input.warehouseId, from: input.from, to: input.to, search: input.search ?? "", limit: String(input.limit), offset: String(input.offset) });
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/reports/customer-analysis?${query}`, { root: "/api/v1" });
      if (!isCustomerAnalysisReport(result) || result.warehouseId !== input.warehouseId || result.from !== input.from || result.to !== input.to || result.offset !== input.offset) throw new AuthError(0, "invalid_response");
      return result;
    },

    async salesReport(tenantId, input) {
      const query = new URLSearchParams({ warehouseId: input.warehouseId, from: input.from, to: input.to, search: input.search ?? "", payment: input.payment ?? "all", limit: String(input.limit), offset: String(input.offset) });
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/reports/sales?${query}`, { root: "/api/v1" });
      if (!isSalesReport(result) || result.warehouseId !== input.warehouseId || result.from !== input.from || result.to !== input.to || result.offset !== input.offset) throw new AuthError(0, "invalid_response");
      return result;
    },

    async customerAnalysisDetail(tenantId, customerId, input) {
      const query = new URLSearchParams({ warehouseId: input.warehouseId, from: input.from, to: input.to });
      if (input.paymentOffset) query.set("paymentOffset", String(input.paymentOffset));
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/reports/customer-analysis/${encodeURIComponent(customerId)}?${query}`, { root: "/api/v1" });
      if (!isCustomerAnalysisDetail(result) || result.customer.id !== customerId || result.warehouseId !== input.warehouseId || result.from !== input.from || result.to !== input.to) throw new AuthError(0, "invalid_response");
      return result;
    },

    async productCategories(tenantId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/categories`, { root: "/api/v1" });
      const categories = Array.isArray(result?.categories) ? result.categories : [];
      const categoryIds = new Set(categories.map((category) => category.id));
      const rootIds = new Set(categories.filter((category) => category.parentId === null).map((category) => category.id));
      if (typeof result?.canManage !== "boolean" || !Array.isArray(result.categories) || !result.categories.every(isProductCategory) || categoryIds.size !== result.categories.length ||
        result.categories.some((category) => category.parentId && !rootIds.has(category.parentId))) throw new AuthError(0, "invalid_response");
      return result;
    },

    async createProductCategory(tenantId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/categories`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
      if (!isProductCategory(result?.category)) throw new AuthError(0, "invalid_response");
      return result.category;
    },

    async updateProductCategory(tenantId, categoryId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/categories/${encodeURIComponent(categoryId)}`, { root: "/api/v1", method: "PATCH", body: input, csrfToken: await csrfToken() });
      if (!isProductCategory(result?.category) || result.category.id !== categoryId) throw new AuthError(0, "invalid_response");
      return result.category;
    },

    async createProduct(tenantId, product) {
      const csrf = await csrfToken();
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/products`, { root: "/api/v1", method: "POST", body: product, csrfToken: csrf });
      if (!isProduct(result?.product)) throw new AuthError(0, "invalid_response");
      return result.product;
    },

    async updateProduct(tenantId, productId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/products/${encodeURIComponent(productId)}`, { root: "/api/v1", method: "PUT", body: input, csrfToken: await csrfToken() });
      if (!isProduct(result?.product) || result.product.id !== productId) throw new AuthError(0, "invalid_response");
      return result.product;
    },

    async overviewMetrics(tenantId, warehouseId, trendDays = 14) {
      const query = warehouseId ? new URLSearchParams({ warehouseId }) : new URLSearchParams({ scope: "all" });
      query.set("trendDays", String(trendDays));
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/overview?${query}`, { root: "/api/v1" });
      const metrics = result?.metrics;
      const amount = (value) => typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value);
      const quantity = (value) => typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value);
      const validCount = (value) => value === null || Number.isInteger(value) && value >= 0;
      const validAmount = (value) => value === null || amount(value);
      const attention = metrics?.attention;
      const validAttention = attention &&
        Array.isArray(attention.lowStock) && attention.lowStock.every((row) => row && typeof row.id === "string" && typeof row.name === "string" && (row.warehouseId === undefined || typeof row.warehouseId === "string") && typeof row.warehouse === "string" && typeof row.branch === "string" && quantity(row.quantity) && amount(row.reorderPoint)) &&
        [attention.toReceive, attention.toDispatch].every((items) => Array.isArray(items) && items.every((row) => row && typeof row.id === "string" && typeof row.number === "string" && typeof row.party === "string" && (row.pendingLines === undefined || Number.isSafeInteger(row.pendingLines) && row.pendingLines > 0) && typeof row.warehouse === "string" && (row.date === null || /^\d{4}-\d{2}-\d{2}$/.test(row.date)))) &&
        Array.isArray(attention.unpaidInvoices) && attention.unpaidInvoices.every((row) => row && typeof row.id === "string" && typeof row.number === "string" && typeof row.party === "string" && (row.orderId === undefined || typeof row.orderId === "string") && amount(row.balanceDue) && (row.date === null || /^\d{4}-\d{2}-\d{2}$/.test(row.date)) && typeof row.overdue === "boolean");
      if (!metrics || !validAmount(metrics.salesThisMonth) || !validAmount(metrics.paymentsThisMonth) || !validAmount(metrics.outstandingInvoices) || !validAmount(metrics.stockValue) || !validCount(metrics.productsCount) || !validCount(metrics.lowStockCount) || !validCount(metrics.toReceiveCount) || !validCount(metrics.toDispatchCount) ||
        !Array.isArray(metrics.salesTrend) || !metrics.salesTrend.every((row) => row && /^\d{4}-\d{2}-\d{2}$/.test(row.date) && amount(row.sales) && amount(row.payments)) ||
        !Array.isArray(metrics.branches) || !metrics.branches.every((row) => row && typeof row.id === "string" && typeof row.name === "string" && amount(row.sales) && Number.isSafeInteger(row.lowStock) && row.lowStock >= 0 && Number.isSafeInteger(row.toReceive) && row.toReceive >= 0 && Number.isSafeInteger(row.toDispatch) && row.toDispatch >= 0) ||
        !Array.isArray(metrics.recentActivity) || !metrics.recentActivity.every((row) => row && typeof row.id === "string" && typeof row.event === "string" && quantity(row.quantity) && typeof row.product === "string" && typeof row.warehouse === "string" && typeof row.branch === "string" && typeof row.actor === "string" && typeof row.at === "string" && Number.isFinite(Date.parse(row.at))) || !validAttention) throw new AuthError(0, "invalid_response");
      return metrics;
    },

    async overviewDay(tenantId, warehouseId, date) {
      const query = warehouseId ? new URLSearchParams({ warehouseId, date }) : new URLSearchParams({ scope: "all", date });
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/overview/trend?${query}`, { root: "/api/v1" });
      if (!Array.isArray(result?.rows) || !result.rows.every(row => row && ["sales", "payments"].includes(row.kind)
        && ["id", "invoiceId", "orderId", "customer", "warehouse", "invoiceNumber", "issuedOn", "amount"].every(key => typeof row[key] === "string")
        && /^\d+(?:\.\d+)?$/.test(row.amount) && (row.kind === "sales" || typeof row.method === "string")
        && (row.reference === null || typeof row.reference === "string"))) throw new AuthError(0, "invalid_response");
      return result.rows;
    },

    async overviewTrend(tenantId, warehouseId, trendDays = 14) {
      const query = warehouseId ? new URLSearchParams({ warehouseId }) : new URLSearchParams({ scope: "all" });
      query.set("trendDays", String(trendDays));
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/overview/trend?${query}`, { root: "/api/v1" });
      if (!Array.isArray(result?.salesTrend) || !result.salesTrend.every((row) => row && /^\d{4}-\d{2}-\d{2}$/.test(row.date) && typeof row.sales === "string" && /^\d+(?:\.\d+)?$/.test(row.sales) && typeof row.payments === "string" && /^\d+(?:\.\d+)?$/.test(row.payments))) throw new AuthError(0, "invalid_response");
      return result.salesTrend;
    },

    async deleteProduct(tenantId, productId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/products/${encodeURIComponent(productId)}`, { root: "/api/v1", method: "DELETE", csrfToken: await csrfToken() });
      if (result?.productId !== productId || result?.archived !== true) throw new AuthError(0, "invalid_response");
    },

    async updateProductTax(tenantId, productId, input) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/products/${encodeURIComponent(productId)}/tax`, { root: "/api/v1", method: "PUT", body: input, csrfToken: await csrfToken() });
      if (!UUID.test(result?.product?.id) || result.product.id !== productId || result.product.taxTreatment !== input.taxTreatment) throw new AuthError(0, "invalid_response");
      return result.product;
    },

    async openingStock(tenantId, warehouseId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/warehouses/${encodeURIComponent(warehouseId)}/opening-stock`, { root: "/api/v1" });
      if (!Array.isArray(result?.stocks) || !result.stocks.every((stock) => isStock(stock) && stock.warehouseId === warehouseId && (result.canReadCosts || stock.unitCost === undefined)) ||
        new Set(result.stocks.map((stock) => stock.id)).size !== result.stocks.length || !Array.isArray(result.lockedProductIds) ||
        !result.lockedProductIds.every((id) => UUID.test(id)) || typeof result.canReadCosts !== "boolean") throw new AuthError(0, "invalid_response");
      return result;
    },

    async postOpeningStock(tenantId, warehouseId, openingStock) {
      const csrf = await csrfToken();
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/warehouses/${encodeURIComponent(warehouseId)}/opening-stock`, { root: "/api/v1", method: "POST", body: openingStock, csrfToken: csrf });
      const expected = openingStock.entries.flatMap((entry) => entry.stocks.map(() => entry.productId.toLowerCase()));
      if (typeof result?.documentId !== "string" || !UUID.test(result.documentId) || typeof result.documentNumber !== "string" ||
        !Array.isArray(result.stocks) || result.stocks.length !== expected.length || !result.stocks.every((stock, index) => isStock(stock) &&
          stock.warehouseId === warehouseId && stock.productId.toLowerCase() === expected[index] && (result.canReadCosts || stock.unitCost === undefined)) ||
        new Set(result.stocks.map((stock) => stock.id)).size !== result.stocks.length || !Array.isArray(result.lockedProductIds) ||
        !result.lockedProductIds.every((id) => UUID.test(id)) || typeof result.canReadCosts !== "boolean") throw new AuthError(0, "invalid_response");
      return result;
    },

    async stockOnHand(tenantId, warehouseId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/warehouses/${encodeURIComponent(warehouseId)}/stock`, { root: "/api/v1" });
      if (!Array.isArray(result?.rows) || !result.rows.every((row) => isOnHandRow(row) && (result.canReadCosts || row.unitCost === undefined)) || typeof result.canReadCosts !== "boolean" || typeof result.canAdjust !== "boolean") throw new AuthError(0, "invalid_response");
      return result;
    },

    async stockMovements(tenantId, warehouseId, cursor) {
      const query = new URLSearchParams({ limit: "50", ...(cursor ? { cursor } : {}) });
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/warehouses/${encodeURIComponent(warehouseId)}/stock-movements?${query}`, { root: "/api/v1" });
      if (!Array.isArray(result?.movements) || !result.movements.every((movement) => isMovement(movement) && (result.canReadCosts || movement.unitCost === undefined)) ||
        (result.nextCursor !== null && typeof result.nextCursor !== "string") || typeof result.canReadCosts !== "boolean") throw new AuthError(0, "invalid_response");
      return result;
    },

    async auditEvents(tenantId, filters = {}) {
      const query = new URLSearchParams({ limit: "50", ...Object.fromEntries(Object.entries(filters).filter(([, value]) => Boolean(value))) });
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/audit-events?${query}`, { root: "/api/v1" });
      if (!Array.isArray(result?.events) || !result.events.every(isAuditEvent) || (result.nextCursor !== null && typeof result.nextCursor !== "string")) throw new AuthError(0, "invalid_response");
      return result;
    },

    async tenantPlan(tenantId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/plan`, { root: "/api/v1" });
      if (!result?.plan || typeof result.plan.key !== "string" || !Array.isArray(result.plans) || typeof result.invoiceResetOn !== "string" || !result.usage || typeof result.canRequest !== "boolean" || !(result.request === null || typeof result.request?.id === "string")) throw new AuthError(0, "invalid_response");
      return result;
    },

    async notifications(tenantId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/notifications`, { root: "/api/v1" });
      if (!isNotificationFeed(result)) throw new AuthError(0, "invalid_response");
      return result;
    },

    async markNotificationsRead(tenantId, ids) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/notifications/read`, { root: "/api/v1", method: "POST", body: { ids }, csrfToken: await csrfToken() });
      if (!isNotificationFeed(result)) throw new AuthError(0, "invalid_response");
      return result;
    },

    async markAllNotificationsRead(tenantId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/notifications/read-all`, { root: "/api/v1", method: "POST", body: {}, csrfToken: await csrfToken() });
      if (!isNotificationFeed(result)) throw new AuthError(0, "invalid_response");
      return result;
    },

    async requestUpgrade(tenantId, planKey, message = "") {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/upgrade-requests`, { root: "/api/v1", method: "POST", body: { planKey, message }, csrfToken: await csrfToken() });
      if (typeof result?.request?.id !== "string" || typeof result.request.status !== "string") throw new AuthError(0, "invalid_response");
      return result;
    },

    async createPlanPaymentOrder(tenantId, planKey, message = "", quote) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/plan-payments/orders`, { root: "/api/v1", method: "POST", body: { planKey, message, ...quote }, csrfToken: await csrfToken() });
      if (typeof result?.key_id !== "string" || typeof result.order_id !== "string" || !Number.isInteger(result.amount) || result.amount < 100 || result.currency !== "INR") throw new AuthError(0, "invalid_response");
      return result;
    },

    async verifyPlanPayment(tenantId, payment) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/plan-payments/verify`, { root: "/api/v1", method: "POST", body: payment, csrfToken: await csrfToken() });
      if (result?.verified !== true) throw new AuthError(0, "invalid_response");
      return result;
    },

    async reconcilePlanPayments(tenantId, orderId) {
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/plan-payments/reconcile`, { root: "/api/v1", method: "POST", body: orderId ? { orderId } : {}, csrfToken: await csrfToken() });
      if (!result || !["none", "pending", "checking", "failed", "paid", "refunded", "review"].includes(result.status) || typeof result.activated !== "boolean") throw new AuthError(0, "invalid_response");
      return result;
    },

    async platformAdminSession() {
      const result = await request("/platform-admin/session", { root: "/api/v1" });
      if (!UUID.test(result?.id) || typeof result.email !== "string") throw new AuthError(0, "invalid_response");
      return result;
    },

    async platformAdminOverview() {
      const result = await request("/platform-admin/overview", { root: "/api/v1" });
      if (!result || !["workspaces", "active_workspaces", "active_users", "open_requests", "new_requests", "free_workspaces", "starter_workspaces", "business_workspaces"].every((key) => Number.isInteger(result[key]))) throw new AuthError(0, "invalid_response");
      return result;
    },

    async platformAdminPlans() {
      const result = await request("/platform-admin/plans", { root: "/api/v1" });
      if (!Array.isArray(result?.plans) || !result.plans.every((plan) => ["free", "starter", "business"].includes(plan.key))) throw new AuthError(0, "invalid_response");
      return result.plans;
    },

    async platformReport(name,offset,workspace="",signal) {
      const query = new URLSearchParams({name,offset:String(offset),workspace});
      return (await request(`/platform-admin/report?${query}`,{root:"/api/v1",signal})).rows;
    },

    async platformAdminWorkspaces(filters = {}, signal) {
      const query = new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, value]) => Boolean(value))));
      const result = await request(`/platform-admin/workspaces?${query}`, { signal, root: "/api/v1" });
      if (!Array.isArray(result?.workspaces)) throw new AuthError(0, "invalid_response");
      return result.workspaces;
    },

    async revokeUserSessions(id) {
      return request(`/platform-admin/users/${encodeURIComponent(id)}/revoke-sessions`,{root:"/api/v1",method:"POST",csrfToken:await csrfToken()});
    },

    async platformAdminUsers(filters = {}) {
      const query = new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, value]) => Boolean(value))));
      const result = await request(`/platform-admin/users?${query}`, { root: "/api/v1" });
      if (!Array.isArray(result?.users)) throw new AuthError(0, "invalid_response");
      return result.users;
    },

    async platformAdminUpgradeRequests(filters = {}) {
      const query = new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, value]) => Boolean(value))));
      const result = await request(`/platform-admin/upgrade-requests?${query}`, { root: "/api/v1" });
      if (!Array.isArray(result?.requests)) throw new AuthError(0, "invalid_response");
      return result.requests;
    },

    async platformAdminActivity(filters = {}) {
      const query = new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, value]) => Boolean(value))));
      const result = await request(`/platform-admin/activity?${query}`, { root: "/api/v1" });
      if (!Array.isArray(result?.events)) throw new AuthError(0, "invalid_response");
      return result.events;
    },

    async platformAdminPayments(filters = {}) {
      const query = new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, value]) => Boolean(value))));
      const result = await request(`/platform-admin/payments?${query}`, { root: "/api/v1" });
      if (!Array.isArray(result?.payments) || !result.summary || !result.payments.every((payment) =>
        typeof payment.id === "string" && typeof payment.workspace === "string" && ["created", "paid", "refunded"].includes(payment.status) &&
        Number.isInteger(payment.amount) && typeof payment.currency === "string" && typeof payment.created_at === "string") ||
        !/^\d+$/.test(result.summary.captured_amount) || ![result.summary.paid_count, result.summary.pending_count, result.summary.refunded_count].every(Number.isInteger)) {
        throw new AuthError(0, "invalid_response");
      }
      return result;
    },

    async platformAdminSetPlan(tenantId, planKey) {
      const csrf = await csrfToken();
      return request(`/platform-admin/workspaces/${encodeURIComponent(tenantId)}/plan`, { root: "/api/v1", method: "PATCH", body: { planKey }, csrfToken: csrf });
    },

    async platformAdminSetWorkspaceStatus(tenantId, status, reason) {
      const csrf = await csrfToken();
      return request(`/platform-admin/workspaces/${encodeURIComponent(tenantId)}/status`, { root: "/api/v1", method: "PATCH", body: { status, reason }, csrfToken: csrf });
    },

    async platformAdminUpdateUpgradeRequest(requestId, status, adminNotes) {
      const csrf = await csrfToken();
      return request(`/platform-admin/upgrade-requests/${encodeURIComponent(requestId)}`, { root: "/api/v1", method: "PATCH", body: { status, ...(adminNotes === undefined ? {} : { adminNotes }) }, csrfToken: csrf });
    },

    async transfers(tenantId) {
      return request(`/tenants/${encodeURIComponent(tenantId)}/transfers`, { root: "/api/v1" });
    },

    async transfer(tenantId, transferId) {
      return request(`/tenants/${encodeURIComponent(tenantId)}/transfers/${encodeURIComponent(transferId)}`, { root: "/api/v1" });
    },

    async createTransfer(tenantId, input) {
      return request(`/tenants/${encodeURIComponent(tenantId)}/transfers`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
    },

    async transferAction(tenantId, transferId, action, input) {
      return request(`/tenants/${encodeURIComponent(tenantId)}/transfers/${encodeURIComponent(transferId)}/${action}`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
    },

    async stockCounts(tenantId) {
      return request(`/tenants/${encodeURIComponent(tenantId)}/stock-counts`, { root: "/api/v1" });
    },

    async stockCount(tenantId, countId) {
      return request(`/tenants/${encodeURIComponent(tenantId)}/stock-counts/${encodeURIComponent(countId)}`, { root: "/api/v1" });
    },

    async createStockCount(tenantId, input) {
      return request(`/tenants/${encodeURIComponent(tenantId)}/stock-counts`, { root: "/api/v1", method: "POST", body: input, csrfToken: await csrfToken() });
    },

    async saveStockCount(tenantId, countId, input) {
      return request(`/tenants/${encodeURIComponent(tenantId)}/stock-counts/${encodeURIComponent(countId)}/lines`, { root: "/api/v1", method: "PUT", body: input, csrfToken: await csrfToken() });
    },

    async stockCountAction(tenantId, countId, action) {
      return request(`/tenants/${encodeURIComponent(tenantId)}/stock-counts/${encodeURIComponent(countId)}/${action}`, { root: "/api/v1", method: "POST", body: {}, csrfToken: await csrfToken() });
    },

    async postStockAdjustment(tenantId, warehouseId, input) {
      const csrf = await csrfToken();
      const result = await request(`/tenants/${encodeURIComponent(tenantId)}/warehouses/${encodeURIComponent(warehouseId)}/stock-adjustments`, { root: "/api/v1", method: "POST", body: input, csrfToken: csrf });
      if (typeof result?.documentId !== "string" || !UUID.test(result.documentId) || typeof result.documentNumber !== "string" || typeof result.reason !== "string") throw new AuthError(0, "invalid_response");
      return result;
    },

    async logout() {
      await request("/logout", { method: "POST", csrfToken: await csrfToken() });
    },

    async requestPasswordReset(email) {
      await request("/password-resets", { method: "POST", body: { email }, csrfToken: await csrfToken() });
    },

    async confirmPasswordReset(token, newPassword) {
      if (!TOKEN.test(token)) throw new AuthError(400, "invalid_or_expired_token");
      await request("/password-resets/confirm", { method: "POST", body: { token, newPassword }, csrfToken: await csrfToken() });
    },
  };
}
