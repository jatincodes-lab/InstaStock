import type { Workspace } from "./Workspace";
import type { Contact } from "./Contacts";
import type { SalesOrder, SalesOrderInput, SalesDispatchInput, SalesInvoice } from "./Sales";
import type { StockMovement } from "./StockOnHand";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const warehouse = { id: id(3), name: "Main Warehouse", active: true };
const branch = { id: id(2), name: "Main Branch", active: true, warehouses: [warehouse] };
export const demoWorkspace: Workspace = { tenantId: id(1), businessName: "Harbor Pantry", branches: [branch], activeBranchId: branch.id, activeWarehouseId: warehouse.id };
const catalog = [
  { name: "Masala banana chips", sku: "PAN-101", opening: 96, cost: 28, price: 45 },
  { name: "Sea salt banana chips", sku: "PAN-102", opening: 54, cost: 25, price: 40 },
  { name: "Roasted cashews", sku: "PAN-103", opening: 38, cost: 82, price: 120 },
  { name: "Millet crackers", sku: "PAN-104", opening: 8, cost: 42, price: 65 },
].map((product, index) => ({ ...product, id: id(10 + index), unit: "Pack", trackBatches: false, taxTreatment: "non-gst" as const }));
const customers: Contact[] = ["Northside Market", "Cedar Pantry", "Fern Corner Store"].map((name, index) => ({ id: id(20 + index), name, roles: ["customer"], active: true }));
const profile = { legalName: "Harbor Pantry (Demo)", address: "1 Sample Lane", city: "Pune", state: "Maharashtra", stateCode: "27", postalCode: "411001", taxRegime: "unregistered" as const, invoicePrefix: "DEMO", footerNote: "Sample invoice for demonstration only.", email: "", phone: "", gstin: "" };
const today = () => new Date().toLocaleDateString("sv-SE");
const money = (amount: number) => amount.toFixed(2);
const total = <T>(rows: T[], value: (row: T) => number) => rows.reduce((sum, row) => sum + value(row), 0);
const permissions = ["catalog.read", "stock.read", "sales.read", "sales.create", "sales.confirm", "invoices.read", "reports.read", "payments.record"];
const reply = (payload: unknown, status = 200) => Response.json(payload, { status });
const fail = (error: string, status = 409) => reply({ error }, status);
let orders: SalesOrder[] = [];
let invoices: SalesInvoice[] = [];
let movements: StockMovement[] = [];
let sequence = 0;
const replays = new Map<string, { payload: string; result: unknown }>();

function makeOrder(number: number, input: SalesOrderInput): SalesOrder | null {
  const customer = customers.find((entry) => entry.id === input.customerId);
  if (!customer || input.warehouseId !== warehouse.id || !input.lines?.length || input.lines.length > 20) return null;
  const lines: SalesOrder["lines"] = [];
  for (const item of input.lines) {
    const product = catalog.find((entry) => entry.id === item.productId);
    const quantity = Number(item.quantity);
    const unitPrice = item.unitPrice || undefined;
    if (!product || !Number.isInteger(quantity) || quantity < 1 || quantity > 10000 || lines.some((entry) => entry.productId === item.productId) ||
      (unitPrice !== undefined && (!/^\d{1,6}(?:\.\d{1,4})?$/.test(unitPrice)))) return null;
    lines.push({ id: crypto.randomUUID(), productId: product.id, sku: product.sku, name: product.name, unit: product.unit, trackBatches: false, orderedQuantity: String(quantity), dispatchedQuantity: "0", reservedQuantity: "0", remainingQuantity: String(quantity), unitPrice });
  }
  return { id: crypto.randomUUID(), orderNumber: `SO-${number}`, status: "draft", customer, warehouse, orderedOn: input.orderedOn, createdAt: new Date().toISOString(), canReadPrices: true, discountPercent: "0", discountSource: "none", lines, dispatches: [] };
}

function stockRows() {
  return catalog.map((product) => {
    const quantity = product.opening + total(movements.filter((row) => row.productId === product.id), (row) => row.quantityDelta);
    const reservedQuantity = total(orders.flatMap((order) => order.lines).filter((line) => line.productId === product.id), (line) => Number(line.reservedQuantity));
    return { productId: product.id, sku: product.sku, name: product.name, unit: product.unit, trackBatches: false, allowsFraction: false, productActive: true, quantity, reservedQuantity, availableQuantity: quantity - reservedQuantity, unitCost: product.cost };
  });
}

function dispatch(order: SalesOrder, input: SalesDispatchInput) {
  const dispatchId = crypto.randomUUID();
  const businessDate = input.businessDate;
  const postedAt = new Date().toISOString();
  const documentNumber = `DSP-${order.orderNumber.slice(3)}-${order.dispatches.length + 1}`;
  const lines = input.lines.map((requested) => ({ line: order.lines.find((line) => line.id === requested.salesOrderLineId), quantity: Number(requested.quantity) }));
  if (!["confirmed", "partially_dispatched"].includes(order.status) || !lines.length ||
    new Set(input.lines.map((line) => line.salesOrderLineId)).size !== lines.length ||
    lines.some(({ line, quantity }) => !line || !Number.isInteger(quantity) || quantity < 1 || quantity > Number(line.reservedQuantity))) return null;
  for (const { line, quantity } of lines) {
    if (!line) continue;
    line.dispatchedQuantity = String(Number(line.dispatchedQuantity) + quantity);
    line.reservedQuantity = String(Number(line.reservedQuantity) - quantity);
    line.remainingQuantity = line.reservedQuantity;
    movements.unshift({ id: crypto.randomUUID(), productId: line.productId, sku: line.sku, name: line.name, unit: line.unit, quantityDelta: -quantity, postedAt, businessDate, documentType: "dispatch", documentNumber });
  }
  order.dispatches.push({ id: dispatchId, documentNumber, businessDate, postedAt, lineCount: lines.length, totalQuantity: String(total(lines, (line) => line.quantity)) });
  order.status = order.lines.some((line) => Number(line.remainingQuantity) > 0) ? "partially_dispatched" : "closed";
  return { id: dispatchId, documentNumber, replay: false };
}

function makeInvoice(order: SalesOrder, dispatchId: string, issuedOn: string, dueOn?: string): SalesInvoice | null {
  const shipment = order.dispatches.find((entry) => entry.id === dispatchId);
  if (!shipment || invoices.some((invoice) => invoice.dispatch.id === dispatchId)) return null;
  const lines: SalesInvoice["lines"] = [];
  for (const row of movements.filter((entry) => entry.documentNumber === shipment.documentNumber)) {
    const line = order.lines.find((entry) => entry.productId === row.productId);
    if (!line?.unitPrice) return null;
    const quantity = Math.abs(row.quantityDelta);
    const amount = money(quantity * Number(line.unitPrice));
    lines.push({ id: row.id, number: lines.length + 1, productId: row.productId, sku: row.sku, description: row.name, unit: row.unit, quantity: String(quantity), unitPrice: line.unitPrice, subtotal: amount, discountPercent: "0", discount: "0", taxableValue: amount, taxTreatment: "non-gst", gstRate: "0", cessRate: "0", cgst: "0", sgst: "0", igst: "0", cess: "0", total: amount });
  }
  if (!lines.length) return null;
  const invoiceTotal = money(total(lines, (line) => Number(line.total)));
  const invoice: SalesInvoice = {
    id: crypto.randomUUID(), invoiceNumber: `DEMO-${invoices.length + 1}`, financialYear: issuedOn.slice(0, 4), invoiceType: "invoice", status: "issued", paymentStatus: "unpaid", issuedOn, dueOn,
    order: { id: order.id, number: order.orderNumber }, dispatch: { id: shipment.id, number: shipment.documentNumber, date: shipment.businessDate },
    seller: { ...profile, name: profile.legalName }, customer: { name: order.customer.name },
    totals: { subtotal: invoiceTotal, discount: "0", taxable: invoiceTotal, cgst: "0", sgst: "0", igst: "0", cess: "0", total: invoiceTotal, paid: "0", balanceDue: invoiceTotal }, lines, payments: [],
  };
  invoices.unshift(invoice);
  return invoice;
}

function refreshPayment(invoice: SalesInvoice) {
  const paid = total(invoice.payments.filter((entry) => entry.status === "posted"), (entry) => Math.round(Number(entry.amount) * 100));
  const due = Math.round(Number(invoice.totals.total) * 100) - paid;
  invoice.totals.paid = money(paid / 100);
  invoice.totals.balanceDue = money(due / 100);
  invoice.paymentStatus = due === 0 ? "paid" : paid ? "partially_paid" : "unpaid";
}

export function resetDemoData() {
  orders = [];
  invoices = [];
  movements = [];
  sequence = 100;
  replays.clear();
  for (const [index, quantity] of [24, 12, 16].entries()) {
    const product = catalog[index % 2];
    const order = makeOrder(++sequence, { customerId: customers[index].id, warehouseId: warehouse.id, orderedOn: today(), lines: [{ productId: product.id, quantity: String(quantity), unitPrice: String(product.price) }] });
    if (!order) continue;
    order.status = "confirmed";
    order.lines[0].reservedQuantity = String(quantity);
    orders.unshift(order);
    if (index === 2) continue;
    const shipment = dispatch(order, { idempotencyKey: "", businessDate: today(), lines: [{ salesOrderLineId: order.lines[0].id, quantity: String(quantity) }] });
    const invoice = shipment && makeInvoice(order, shipment.id, today());
    if (invoice && index === 0) {
      invoice.payments.push({ id: crypto.randomUUID(), amount: invoice.totals.total, method: "upi", paidOn: today(), status: "posted", createdAt: new Date().toISOString() });
      refreshPayment(invoice);
    }
  }
}
resetDemoData();

export async function demoFetch(input: string, init: RequestInit = {}) {
  const url = new URL(input, window.location.origin);
  const method = init.method ?? "GET";
  if (url.pathname === "/api/v1/auth/csrf" && method === "GET") return reply({ csrfToken: "a".repeat(43) });
  const prefix = `/api/v1/tenants/${demoWorkspace.tenantId}/`;
  if (url.origin !== window.location.origin || !url.pathname.startsWith(prefix)) return fail("not_found", 404);
  const path = url.pathname.slice(prefix.length);
  const [resource, record, action, child, operation] = path.split("/");
  const order = orders.find((entry) => entry.id === record);
  const invoice = invoices.find((entry) => entry.id === record);
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const limit = Number(url.searchParams.get("limit") ?? 50);
  const search = (url.searchParams.get("q") ?? url.searchParams.get("search") ?? "").toLowerCase();
  const matches = (...values: string[]) => values.some((value) => value.toLowerCase().includes(search));
  if (method === "GET") {
    const rows = stockRows();
    if (path === "permissions") return reply({ permissions });
    if (path === "categories") return reply({ categories: [], canManage: false });
    if (path === "products") return reply({ units: [{ name: "Pack", allowsFraction: false }], products: catalog.map((entry, index) => ({
      ...entry, stockByLocation: [{ id: entry.id, productId: entry.id, warehouseId: warehouse.id, quantity: rows[index].quantity }],
    })) });
    if (path === "settings/sales-discounts") return reply({ defaultDiscountPercent: "0", canManage: false, canReadPrices: true });
    if (path === "settings/invoice-profile") return reply({ profile, canManage: false, configured: true });
    if (path === `warehouses/${warehouse.id}/stock`) return reply({ rows, canReadCosts: true, canAdjust: false });
    if (path === `warehouses/${warehouse.id}/stock-movements`) return reply({ movements, canReadCosts: true, nextCursor: null });
    if (path === "contacts") {
      const list = customers.filter((entry) => matches(entry.name));
      return reply({ contacts: list.slice(offset, offset + limit), total: list.length, offset, limit });
    }
    if (path === "sales") {
      const status = url.searchParams.get("status");
      const list = orders.filter((entry) => matches(entry.orderNumber, entry.customer.name) && (status === "all" || status === entry.status || status === "open" && ["draft", "confirmed", "partially_dispatched"].includes(entry.status)));
      return reply({ orders: list.slice(offset, offset + limit).map((entry) => ({ ...entry, lineCount: entry.lines.length })), total: list.length, offset, limit, canCreate: true, canConfirm: true, canDispatch: true, canReadPrices: true });
    }
    if (resource === "sales" && order && !action) return reply({ order });
    if (resource === "sales" && order && action === "invoices") return reply({
      canIssue: true, canRecordPayments: true,
      dispatches: order.dispatches.map((shipment) => {
        const issued = invoices.find((entry) => entry.dispatch.id === shipment.id);
        const missingPriceLines = order.lines.filter((line) => !line.unitPrice).flatMap((line) =>
          movements.filter((row) => row.documentNumber === shipment.documentNumber && row.productId === line.productId)
            .map((row) => ({ salesOrderLineId: line.id, sku: line.sku, name: line.name, unit: line.unit, quantity: String(-row.quantityDelta) })));
        return { id: shipment.id, number: shipment.documentNumber, date: shipment.businessDate, lineCount: shipment.lineCount, quantity: shipment.totalQuantity, missingPriceLines,
          invoice: issued && { id: issued.id, number: issued.invoiceNumber, type: issued.invoiceType, status: issued.status, total: issued.totals.total, balanceDue: issued.totals.balanceDue, paymentStatus: issued.paymentStatus, dueOn: issued.dueOn } };
      }),
    });
    if (resource === "invoices" && invoice && !action) return reply({ invoice });
    if (path === "reports/sales") {
      const from = url.searchParams.get("from") ?? today();
      const to = url.searchParams.get("to") ?? today();
      const payment = url.searchParams.get("payment");
      const list = invoices.filter((entry) => entry.issuedOn >= from && entry.issuedOn <= to && matches(entry.invoiceNumber, entry.order.number, entry.customer.name) &&
        (payment === "all" || (payment === "paid" ? entry.paymentStatus === "paid" : entry.paymentStatus !== "paid")));
      const invoiced = total(list, (entry) => Number(entry.totals.total));
      return reply({ warehouseId: warehouse.id, from, to, offset, limit, total: list.length,
        summary: { invoices: list.length, invoiced: money(invoiced), average: money(list.length ? invoiced / list.length : 0), unpaidInvoices: list.filter((entry) => entry.paymentStatus !== "paid").length, unpaidBalance: money(total(list, (entry) => Number(entry.totals.balanceDue))) },
        rows: list.slice(offset, offset + limit).map((entry) => ({ id: entry.id, invoiceNumber: entry.invoiceNumber, orderNumber: entry.order.number, issuedOn: entry.issuedOn, customerName: entry.customer.name, total: entry.totals.total, paid: entry.totals.paid, balanceDue: entry.totals.balanceDue })),
      });
    }
    if (path === "overview" || path === "overview/trend") {
      const days = Number(url.searchParams.get("trendDays") ?? 14);
      const salesTrend = Array.from({ length: days }, (_, index) => {
        const day = new Date();
        day.setDate(day.getDate() - days + index + 1);
        const date = day.toLocaleDateString("sv-SE");
        return { date, sales: money(total(invoices.filter((entry) => entry.issuedOn === date), (entry) => Number(entry.totals.total))),
          payments: money(total(invoices.flatMap((entry) => entry.payments).filter((entry) => entry.status === "posted" && entry.paidOn === date), (entry) => Number(entry.amount))) };
      });
      if (path.endsWith("/trend")) return reply({ salesTrend });
      const lowStock = rows.filter((row) => row.availableQuantity <= 12).map((row) => ({ id: row.productId, name: row.name, warehouseId: warehouse.id, warehouse: warehouse.name, branch: branch.name, quantity: String(row.availableQuantity), reorderPoint: "12" }));
      const toDispatch = orders.filter((entry) => ["confirmed", "partially_dispatched"].includes(entry.status)).map((entry) => ({ id: entry.id, number: entry.orderNumber, party: entry.customer.name, warehouse: warehouse.name, date: entry.orderedOn }));
      const unpaidInvoices = invoices.filter((entry) => entry.paymentStatus !== "paid").map((entry) => ({ id: entry.id, orderId: entry.order.id, number: entry.invoiceNumber, party: entry.customer.name, balanceDue: entry.totals.balanceDue, date: entry.dueOn ?? null, overdue: false }));
      return reply({ metrics: { salesTrend, branches: [], productsCount: rows.length, lowStockCount: lowStock.length, toReceiveCount: null, toDispatchCount: toDispatch.length,
        salesThisMonth: money(total(invoices.filter((entry) => entry.issuedOn.startsWith(today().slice(0, 7))), (entry) => Number(entry.totals.total))),
        paymentsThisMonth: money(total(invoices.flatMap((entry) => entry.payments).filter((entry) => entry.status === "posted" && entry.paidOn.startsWith(today().slice(0, 7))), (entry) => Number(entry.amount))),
        outstandingInvoices: money(total(invoices, (entry) => Number(entry.totals.balanceDue))), stockValue: money(total(rows, (row) => row.quantity * row.unitCost)),
        recentActivity: movements.slice(0, 6).map((row) => ({ id: row.id, event: "issue", quantity: String(row.quantityDelta), product: row.name, warehouse: warehouse.name, branch: branch.name, actor: "Demo operator", at: row.postedAt })),
        attention: { lowStock, toDispatch, unpaidInvoices, toReceive: [] },
      } });
    }
    return fail("not_found", 404);
  }

  const raw = typeof init.body === "string" ? init.body : "{}";
  const body = JSON.parse(raw);
  const replayKey = body.idempotencyKey && `${path}:${body.idempotencyKey}`;
  const saved = replayKey ? replays.get(replayKey) : undefined;
  if (saved) return saved.payload === raw ? reply(saved.result) : fail("idempotency_conflict");
  function complete(result: unknown) {
    if (replayKey) replays.set(replayKey, { payload: raw, result: structuredClone(result) });
    return reply(result);
  }
  if (resource === "sales" && !action && (method === "POST" && !record || method === "PATCH" && order?.status === "draft")) {
    if (!order && orders.length >= 100) return fail("validation_failed");
    const next = makeOrder(order ? Number(order.orderNumber.slice(3)) : sequence + 1, body);
    if (!next) return fail("validation_failed", 400);
    if (order) Object.assign(order, { ...next, id: order.id, createdAt: order.createdAt });
    else { sequence++; orders.unshift(next); }
    return complete({ order: order ?? next, replay: false });
  }
  if (resource === "sales" && order && action === "status" && method === "PATCH") {
    if (body.status === "confirmed" && order.status === "draft") {
      const availability = stockRows();
      if (order.lines.some((line) => Number(line.orderedQuantity) > (availability.find((row) => row.productId === line.productId)?.availableQuantity ?? 0))) return fail("insufficient_stock");
      for (const line of order.lines) line.reservedQuantity = line.orderedQuantity;
    } else if (body.status === "cancelled" && ["draft", "confirmed"].includes(order.status) || body.status === "closed" && order.status === "partially_dispatched") {
      for (const line of order.lines) line.reservedQuantity = "0";
    } else return fail("sales_order_invalid_status");
    order.status = body.status;
    return complete({ order });
  }
  if (resource === "sales" && order && action === "dispatches" && method === "POST") {
    const posted = dispatch(order, body);
    return posted ? complete({ dispatch: posted, replay: false }) : fail("dispatch_quantity_exceeded");
  }
  if (resource === "sales" && order && action === "prices" && method === "PUT") {
    const updates = (body.lines as { salesOrderLineId: string; unitPrice: string }[]).map((input) => ({ input, line: order.lines.find((entry) => entry.id === input.salesOrderLineId) }));
    if (updates.some(({ input, line }) => !line || line.unitPrice || !Number(line.dispatchedQuantity) || !/^\d{1,6}(?:\.\d{1,4})?$/.test(input.unitPrice))) return fail("validation_failed", 400);
    for (const { input, line } of updates) if (line) line.unitPrice = input.unitPrice;
    return complete({ order });
  }
  if (resource === "sales" && order && action === "invoices" && method === "POST") {
    const issued = makeInvoice(order, body.dispatchId, body.issuedOn, body.dueOn);
    return issued ? complete({ invoice: issued }) : fail("invoice_price_required");
  }
  if (resource === "invoices" && invoice && action === "payments" && method === "POST") {
    if (operation === "reversal") {
      const payment = invoice.payments.find((entry) => entry.id === child && entry.status === "posted");
      if (!payment || !body.reason?.trim()) return fail("validation_failed", 400);
      payment.status = "reversed";
      payment.reversalReason = body.reason;
      payment.reversedAt = new Date().toISOString();
    } else if (!child) {
      if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(body.amount) || Number(body.amount) <= 0 || Number(body.amount) > Number(invoice.totals.balanceDue)) return fail("payment_exceeds_balance");
      invoice.payments.push({ id: crypto.randomUUID(), amount: money(Number(body.amount)), method: body.method, paidOn: body.paidOn, reference: body.reference, status: "posted", createdAt: new Date().toISOString() });
    } else return fail("not_found", 404);
    refreshPayment(invoice);
    return complete({ invoice });
  }
  return fail("forbidden", 403);
}
