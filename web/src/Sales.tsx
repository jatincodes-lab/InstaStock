import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Eye, Package, Pencil, Plus, Printer, Truck } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import type { Contact, ContactFilters } from "./Contacts";
import type { Product } from "./ProductCatalog";
import { AuthError } from "./lib/auth.mjs";
import "./sales.css";

export type SalesStatus = "draft" | "confirmed" | "partially_dispatched" | "closed" | "cancelled";
export type SalesFilters = { status: "all" | "open" | SalesStatus; limit: number; offset: number };
export type SalesLineInput = { productId: string; quantity: string; unitPrice?: string | null };
export type SalesOrderInput = { idempotencyKey?: string; customerId: string; warehouseId: string; orderedOn: string; lines: SalesLineInput[] };
export type SalesDispatchInput = { idempotencyKey: string; businessDate: string; lines: { salesOrderLineId: string; quantity: string }[] };
export type SalesLine = { id: string; productId: string; sku: string; name: string; unit: string; trackBatches: boolean; orderedQuantity: string; dispatchedQuantity: string; remainingQuantity: string; reservedQuantity: string; unitPrice?: string; discountAmount?: string; lineNetAmount?: string };
export type SalesOrder = { id: string; orderNumber: string; status: SalesStatus; customer: { id: string; name: string }; warehouse: { id: string; name: string }; orderedOn: string; createdAt: string; canReadPrices: boolean; discountPercent?: string; discountSource?: "customer" | "workspace" | "none"; lines: SalesLine[]; dispatches: { id: string; documentNumber: string; businessDate: string; postedAt: string; lineCount: number; totalQuantity: string }[] };
export type SalesSummary = Omit<SalesOrder, "lines" | "dispatches" | "canReadPrices" | "createdAt"> & { lineCount: number };
type InvoiceSummary = { id: string; number: string; type: "tax_invoice" | "bill_of_supply" | "invoice"; status: "issued" | "voided"; total: string; balanceDue: string; dueOn?: string; paymentStatus: string };
export type InvoicePriceLine = { salesOrderLineId: string; sku: string; name: string; unit: string; quantity: string };
export type DispatchInvoiceRow = { id: string; number: string; date: string; lineCount: number; quantity: string; missingPriceLines: InvoicePriceLine[]; invoice?: InvoiceSummary };
export type SalesLinePriceInput = { lines: { salesOrderLineId: string; unitPrice: string }[] };
type InvoicePayment = { id: string; amount: string; method: string; paidOn: string; reference?: string; status: "posted" | "reversed"; createdAt: string; reversalReason?: string; reversedAt?: string };
export type SalesInvoice = {
  id: string; invoiceNumber: string; financialYear: string; invoiceType: "tax_invoice" | "bill_of_supply" | "invoice"; status: "issued" | "voided"; paymentStatus: string; issuedOn: string; dueOn?: string;
  order: { id: string; number: string }; dispatch: { id: string; number: string; date: string };
  seller: { name: string; address: string; city: string; state: string; postalCode: string; stateCode: string; email?: string; phone?: string; gstin?: string; taxRegime: string; footerNote?: string };
  customer: { name: string; email?: string; phone?: string; gstin?: string; address?: string; city?: string; state?: string; postalCode?: string; stateCode?: string };
  placeOfSupplyStateCode?: string; totals: { subtotal: string; discount: string; taxable: string; cgst: string; sgst: string; igst: string; cess: string; total: string; paid: string; balanceDue: string };
  lines: { id: string; number: number; productId: string; sku: string; description: string; hsnCode?: string; unit: string; quantity: string; unitPrice: string; subtotal: string; discountPercent: string; discount: string; taxableValue: string; taxTreatment: string; gstRate: string; cessRate: string; cgst: string; sgst: string; igst: string; cess: string; total: string }[];
  payments: InvoicePayment[];
};
export type SalesPage = { orders: SalesSummary[]; total: number; limit: number; offset: number; canReadPrices: boolean; canCreate: boolean; canConfirm: boolean; canDispatch: boolean };
type WarehouseOption = { id: string; name: string; branchName: string };

const emptyLine = (): SalesLineInput => ({ productId: "", quantity: "", unitPrice: "" });
const today = () => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };
const displayStatus = (status: SalesStatus) => status.replaceAll("_", " ");
const money = (value: string | number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value) || 0);
const invoiceTypeLabel = (type: SalesInvoice["invoiceType"]) => type === "tax_invoice" ? "Tax invoice" : type === "bill_of_supply" ? "Bill of supply" : "Invoice";
const formatInvoiceDate = (value: string) => new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(`${value}T12:00:00`));
function errorMessage(error: unknown) {
  const code = error instanceof AuthError ? error.code : "";
  if (code === "unauthenticated") return "Your session expired. Sign in again to manage sales.";
  if (code === "forbidden" || code === "not_found") return "You do not have permission to perform this sales action.";
  if (code === "insufficient_stock") return "There is not enough unreserved stock to confirm this order.";
  if (code === "reserved_stock_unavailable") return "Reserved stock is no longer available. Reload the order and check the batch or stock status.";
  if (code === "stock_reserved") return "This adjustment would use stock reserved for a confirmed sales order.";
  if (code === "idempotency_conflict") return "This request key was already used for different details. Reload and try again.";
  if (code.includes("quantity_exceeded")) return "The dispatch quantity exceeds the remaining order quantity.";
  if (code.startsWith("sales_order_") || code.startsWith("sales_customer_") || code.startsWith("sales_products_")) return "The order changed or is no longer available for this action. Reload it and try again.";
  if (code === "validation_failed") return "Check the sales order details and try again.";
  return "The sales action could not be completed. Check your connection and try again.";
}
function invoiceErrorMessage(error: unknown) {
  const code = error instanceof AuthError ? error.code : "";
  if (code === "invoice_profile_incomplete") return "Complete the invoice profile in Settings before issuing an invoice.";
  if (code === "invoice_price_required") return "Set the missing sale price for the dispatched item, then issue the invoice again.";
  if (code === "invoice_price_line_not_dispatched") return "A price can only be set for an item that has been dispatched.";
  if (code === "sales_price_already_set") return "This sale price is already saved and cannot be changed after dispatch.";
  if (code === "invoice_tax_setup_required") return "Set the product tax treatment and GST rate before issuing this invoice.";
  if (code === "invoice_hsn_required") return "Add an HSN code to each product before issuing an invoice for a GST-registered business.";
  if (code === "invoice_customer_state_required") return "Add the customer's state and state code in Contacts before issuing this invoice.";
  if (code === "dispatch_already_invoiced") return "This dispatch already has an invoice. Reload the order to view it.";
  if (code === "payment_exceeds_balance") return "That payment is above the current balance. Reload the invoice and enter the remaining amount.";
  if (code === "invoice_not_payable") return "This invoice cannot accept payments in its current status.";
  return errorMessage(error).replace("sales action", "invoice action");
}

export default function Sales({ orders, total, filters, loading, loadError, products, warehouses, defaultDiscountPercent = "0", canReadPrices, canCreate, canConfirm, canDispatch, onFilter, onReload, onLoadOrder, onLoadInvoices, onSetLinePrices, onIssueInvoice, onLoadInvoice, onRecordPayment, onReversePayment, onSearchCustomers, onSaveOrder, onSetStatus, onDispatch }: {
  orders: SalesSummary[]; total: number; filters: SalesFilters; loading: boolean; loadError: string; products: Product[]; warehouses: WarehouseOption[];
  defaultDiscountPercent?: string;
  canReadPrices: boolean; canCreate: boolean; canConfirm: boolean; canDispatch: boolean;
  onFilter: (filters: SalesFilters) => void; onReload: () => void; onLoadOrder: (id: string) => Promise<SalesOrder>;
  onLoadInvoices: (orderId: string) => Promise<{ dispatches: DispatchInvoiceRow[]; canIssue: boolean; canRecordPayments: boolean }>;
  onSetLinePrices: (orderId: string, input: SalesLinePriceInput) => Promise<{ updated: number }>;
  onIssueInvoice: (orderId: string, input: { idempotencyKey: string; dispatchId: string; issuedOn: string; dueOn?: string }) => Promise<SalesInvoice>;
  onLoadInvoice: (invoiceId: string) => Promise<SalesInvoice>;
  onRecordPayment: (invoiceId: string, input: { idempotencyKey: string; amount: string; method: string; paidOn: string; reference?: string }) => Promise<SalesInvoice>;
  onReversePayment: (invoiceId: string, paymentId: string, reason: string) => Promise<SalesInvoice>;
  onSearchCustomers: (filters: Partial<ContactFilters>) => Promise<Contact[]>; onSaveOrder: (input: SalesOrderInput, orderId?: string) => Promise<void>;
  onSetStatus: (orderId: string, status: "confirmed" | "cancelled" | "closed") => Promise<SalesOrder>;
  onDispatch: (orderId: string, input: SalesDispatchInput) => Promise<void>;
}) {
  const [dialogMode, setDialogMode] = useState<"edit" | "detail" | "dispatch" | "invoice-prices" | "invoice" | null>(null);
  const [editingId, setEditingId] = useState<string>(); const [selectedId, setSelectedId] = useState<string>(); const [selectedOrder, setSelectedOrder] = useState<SalesOrder>();
  const [detailLoading, setDetailLoading] = useState(false); const [customerSearch, setCustomerSearch] = useState(""); const [customers, setCustomers] = useState<Contact[]>([]); const [customerError, setCustomerError] = useState("");
  const [customerLoading, setCustomerLoading] = useState(false); const [customerListOpen, setCustomerListOpen] = useState(false); const [customerActiveIndex, setCustomerActiveIndex] = useState(-1); const [customerRetry, setCustomerRetry] = useState(0);
  const [orderInput, setOrderInput] = useState<SalesOrderInput>({ idempotencyKey: crypto.randomUUID(), customerId: "", warehouseId: "", orderedOn: today(), lines: [emptyLine()] });
  const [dispatchInput, setDispatchInput] = useState<SalesDispatchInput>({ idempotencyKey: "", businessDate: today(), lines: [] });
  const [discountPreview, setDiscountPreview] = useState<{ percent: string; source: "customer" | "workspace" | "none" } | null>(null);
  const [dispatchInvoices, setDispatchInvoices] = useState<DispatchInvoiceRow[]>([]); const [invoiceActions, setInvoiceActions] = useState({ canIssue: false, canRecordPayments: false }); const [invoicesLoading, setInvoicesLoading] = useState(false);
  const [selectedInvoice, setSelectedInvoice] = useState<SalesInvoice>(); const [paymentAmount, setPaymentAmount] = useState(""); const [paymentMethod, setPaymentMethod] = useState("upi"); const [paymentDate, setPaymentDate] = useState(today()); const [paymentReference, setPaymentReference] = useState("");
  const [priceDispatchId, setPriceDispatchId] = useState(""); const [invoicePriceInputs, setInvoicePriceInputs] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState(""); const [busy, setBusy] = useState(false); const dialogRef = useRef<HTMLDialogElement>(null);
  const [statusConfirmation, setStatusConfirmation] = useState<"cancelled" | "closed">(); const [statusConfirmationError, setStatusConfirmationError] = useState(""); const statusConfirmationRef = useRef<HTMLDialogElement>(null);

  useEffect(() => { const dialog = dialogRef.current; if (dialogMode && dialog && !dialog.open) dialog.showModal(); if (!dialogMode && dialog?.open) dialog.close(); }, [dialogMode]);
  useEffect(() => { const dialog = statusConfirmationRef.current; if (statusConfirmation && dialog && !dialog.open) dialog.showModal(); if (!statusConfirmation && dialog?.open) dialog.close(); }, [statusConfirmation]);
  useEffect(() => {
    if (dialogMode !== "edit" || !customerListOpen) return;
    let current = true; setCustomerError(""); setCustomerLoading(true);
    const timer = window.setTimeout(() => onSearchCustomers({ q: customerSearch.trim(), role: "customer", status: "active", limit: 100, offset: 0 })
      .then((items) => { if (current) { setCustomers(items); setCustomerActiveIndex(-1); } })
      .catch(() => { if (current) { setCustomers([]); setCustomerActiveIndex(-1); setCustomerError("Customer list could not be loaded."); } })
      .finally(() => { if (current) setCustomerLoading(false); }), 180);
    return () => { current = false; window.clearTimeout(timer); };
  }, [dialogMode, customerListOpen, customerSearch, customerRetry, onSearchCustomers]);
  useEffect(() => {
    const customer = customers[customerActiveIndex];
    if (customerListOpen && !customerLoading && !customerError && customer) document.getElementById(`sales-customer-option-${customer.id}`)?.scrollIntoView?.({ block: "nearest" });
  }, [customerActiveIndex, customerError, customerListOpen, customerLoading, customers]);
  useEffect(() => {
    if (dialogMode !== "detail" || !selectedId) return;
    let current = true; setDetailLoading(true); setInvoicesLoading(true); setFormError(""); setSelectedInvoice(undefined);
    onLoadOrder(selectedId).then((order) => { if (current) setSelectedOrder(order); }).catch((error) => { if (current) setFormError(errorMessage(error)); }).finally(() => { if (current) setDetailLoading(false); });
    onLoadInvoices(selectedId).then((result) => { if (current) { setDispatchInvoices(result.dispatches); setInvoiceActions({ canIssue: result.canIssue, canRecordPayments: result.canRecordPayments }); } }).catch(() => { if (current) { setDispatchInvoices([]); setInvoiceActions({ canIssue: false, canRecordPayments: false }); } }).finally(() => { if (current) setInvoicesLoading(false); });
    return () => { current = false; };
  }, [dialogMode, selectedId, onLoadOrder, onLoadInvoices]);

  function openNew() {
    setEditingId(undefined); setCustomerSearch(""); setCustomerListOpen(false); setCustomerActiveIndex(-1); setCustomerError(""); setFormError("");
    setDiscountPreview(null);
    setOrderInput({ idempotencyKey: crypto.randomUUID(), customerId: "", warehouseId: warehouses[0]?.id || "", orderedOn: today(), lines: [emptyLine()] }); setDialogMode("edit");
  }
  function openEdit(order: SalesOrder) {
    setEditingId(order.id); setCustomerSearch(order.customer.name); setCustomerListOpen(false); setCustomerActiveIndex(-1); setCustomerError(""); setFormError("");
    setDiscountPreview(order.discountPercent === undefined || !order.discountSource ? null : { percent: order.discountPercent, source: order.discountSource });
    setOrderInput({ customerId: order.customer.id, warehouseId: order.warehouse.id, orderedOn: order.orderedOn, lines: order.lines.map((line) => ({ productId: line.productId, quantity: line.orderedQuantity, unitPrice: line.unitPrice || "" })) }); setDialogMode("edit");
  }
  function chooseCustomer(customer: Contact) {
    setOrderInput((current) => ({ ...current, customerId: customer.id }));
    const percent = customer.customerDiscountPercent ?? defaultDiscountPercent;
    setDiscountPreview({ percent, source: customer.customerDiscountPercent !== undefined && customer.customerDiscountPercent !== null ? "customer" : Number(percent) > 0 ? "workspace" : "none" });
    setCustomerSearch(customer.name); setCustomerListOpen(false); setCustomerActiveIndex(-1); setCustomerError(""); setFormError("");
  }
  function handleCustomerKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault(); setCustomerListOpen(true);
      if (!customerLoading && !customerError && customers.length) setCustomerActiveIndex((index) => (index + 1) % customers.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault(); setCustomerListOpen(true);
      if (!customerLoading && !customerError && customers.length) setCustomerActiveIndex((index) => index <= 0 ? customers.length - 1 : index - 1);
    } else if (event.key === "Home" && customerListOpen && !customerLoading && !customerError && customers.length) {
      event.preventDefault(); setCustomerActiveIndex(0);
    } else if (event.key === "End" && customerListOpen && !customerLoading && !customerError && customers.length) {
      event.preventDefault(); setCustomerActiveIndex(customers.length - 1);
    } else if (event.key === "Enter" && customerListOpen && !customerLoading && !customerError && customers[customerActiveIndex]) {
      event.preventDefault(); chooseCustomer(customers[customerActiveIndex]);
    } else if (event.key === "Escape" && customerListOpen) {
      event.preventDefault(); setCustomerListOpen(false); setCustomerActiveIndex(-1);
    }
  }
  function openDetail(id: string) { setSelectedId(id); setSelectedOrder(undefined); setFormError(""); setDialogMode("detail"); }
  function openDispatch(order: SalesOrder) {
    setDispatchInput({ idempotencyKey: crypto.randomUUID(), businessDate: today(), lines: order.lines.filter((line) => Number(line.remainingQuantity) > 0).map((line) => ({ salesOrderLineId: line.id, quantity: "" })) });
    setFormError(""); setDialogMode("dispatch");
  }
  async function requestInvoice(dispatchId: string) {
    if (!selectedOrder) return;
    const invoice = await onIssueInvoice(selectedOrder.id, { idempotencyKey: crypto.randomUUID(), dispatchId, issuedOn: today() });
    setSelectedInvoice(invoice); setDispatchInvoices((rows) => rows.map((row) => row.id === dispatchId ? { ...row, missingPriceLines: [], invoice: { id: invoice.id, number: invoice.invoiceNumber, type: invoice.invoiceType, status: invoice.status, total: invoice.totals.total, balanceDue: invoice.totals.balanceDue, paymentStatus: invoice.paymentStatus } } : row)); setDialogMode("invoice");
  }
  async function issueInvoice(dispatchId: string) {
    if (!selectedOrder || busy) return;
    setBusy(true); setFormError("");
    try { await requestInvoice(dispatchId); } catch (error) { setFormError(invoiceErrorMessage(error)); } finally { setBusy(false); }
  }
  function beginIssueInvoice(dispatch: DispatchInvoiceRow) {
    if (dispatch.missingPriceLines.length) {
      setPriceDispatchId(dispatch.id); setInvoicePriceInputs(Object.fromEntries(dispatch.missingPriceLines.map((line) => [line.salesOrderLineId, ""]))); setFormError(""); setDialogMode("invoice-prices");
    } else void issueInvoice(dispatch.id);
  }
  async function saveInvoicePrices(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!selectedOrder || busy) return;
    const dispatch = dispatchInvoices.find((row) => row.id === priceDispatchId);
    if (!dispatch?.missingPriceLines.length) { setFormError("Reload this order to check its invoiceable dispatches."); return; }
    const lines = dispatch.missingPriceLines.map((line) => ({ salesOrderLineId: line.salesOrderLineId, unitPrice: invoicePriceInputs[line.salesOrderLineId]?.trim() || "" }));
    if (lines.some((line) => !/^\d{1,10}(?:\.\d{1,4})?$/.test(line.unitPrice))) { setFormError("Enter each unit price using digits and up to four decimal places. Use 0 for a free item."); return; }
    setBusy(true); setFormError("");
    try { await onSetLinePrices(selectedOrder.id, { lines }); await requestInvoice(priceDispatchId); }
    catch (error) { setFormError(invoiceErrorMessage(error)); }
    finally { setBusy(false); }
  }
  async function openInvoice(invoiceId: string) {
    setBusy(true); setFormError("");
    try { setSelectedInvoice(await onLoadInvoice(invoiceId)); setPaymentAmount(""); setPaymentDate(today()); setPaymentReference(""); setDialogMode("invoice"); }
    catch (error) { setFormError(invoiceErrorMessage(error)); }
    finally { setBusy(false); }
  }
  async function savePayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!selectedInvoice || busy) return;
    const amount = paymentAmount.trim();
    if (!/^\d+(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0 || Number(amount) > Number(selectedInvoice.totals.balanceDue)) { setFormError("Enter a payment greater than zero and no more than the remaining balance."); return; }
    setBusy(true); setFormError("");
    try { setSelectedInvoice(await onRecordPayment(selectedInvoice.id, { idempotencyKey: crypto.randomUUID(), amount, method: paymentMethod, paidOn: paymentDate, reference: paymentReference.trim() || undefined })); setPaymentAmount(""); setPaymentReference(""); }
    catch (error) { setFormError(invoiceErrorMessage(error)); }
    finally { setBusy(false); }
  }
  async function reversePayment(payment: InvoicePayment) {
    if (!selectedInvoice || busy || payment.status !== "posted") return;
    const reason = window.prompt("Why is this payment being reversed?");
    if (!reason?.trim()) return;
    setBusy(true); setFormError("");
    try { setSelectedInvoice(await onReversePayment(selectedInvoice.id, payment.id, reason.trim())); }
    catch (error) { setFormError(invoiceErrorMessage(error)); }
    finally { setBusy(false); }
  }
  async function saveOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return;
    const lines = orderInput.lines.filter((line) => line.productId && line.quantity.trim());
    if (!orderInput.customerId || !orderInput.warehouseId || !lines.length) { setFormError("Choose a customer, warehouse, and at least one product line."); return; }
    setBusy(true); setFormError("");
    try { await onSaveOrder({ ...orderInput, lines: lines.map((line) => ({ ...line, unitPrice: line.unitPrice?.trim() || null })) }, editingId); setDialogMode(null); onReload(); }
    catch (error) { setFormError(errorMessage(error)); } finally { setBusy(false); }
  }
  async function runStatus(status: "confirmed" | "cancelled" | "closed") {
    if (!selectedOrder || busy) return;
    if (status !== "confirmed") { setStatusConfirmationError(""); setStatusConfirmation(status); return; }
    await applyStatus(status);
  }
  async function applyStatus(status: "confirmed" | "cancelled" | "closed") {
    if (!selectedOrder || busy) return;
    setBusy(true); setFormError("");
    try { setSelectedOrder(await onSetStatus(selectedOrder.id, status)); onReload(); if (status !== "confirmed") setStatusConfirmation(undefined); }
    catch (error) { if (status !== "confirmed") setStatusConfirmationError(errorMessage(error)); else setFormError(errorMessage(error)); }
    finally { setBusy(false); }
  }
  async function confirmStatusChange() {
    if (!statusConfirmation || busy) return;
    await applyStatus(statusConfirmation);
  }
  async function postDispatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || !selectedOrder) return;
    const lines = dispatchInput.lines.filter((line) => line.quantity.trim());
    if (!lines.length) { setFormError("Enter a dispatch quantity for at least one line."); return; }
    setBusy(true); setFormError("");
    try { await onDispatch(selectedOrder.id, { ...dispatchInput, lines }); const updated = await onLoadOrder(selectedOrder.id); setSelectedOrder(updated); onReload(); setDialogMode("detail"); }
    catch (error) { setFormError(errorMessage(error)); } finally { setBusy(false); }
  }
  const start = total ? filters.offset + 1 : 0; const end = Math.min(filters.offset + filters.limit, total);
  const statuses: Exclude<SalesFilters["status"], "all">[] = ["open", "draft", "confirmed", "partially_dispatched", "closed", "cancelled"];

  return <>
    <div className="dash-page-heading sales-heading"><div><p className="dash-eyebrow">CUSTOMER WORKFLOW</p><h1>Sales</h1><p>Reserve stock for customer orders and record each dispatch.</p></div>{canCreate && <Button onClick={openNew} disabled={!products.length || !warehouses.length}><Plus size={15} />New sales order</Button>}</div>
    <div className="sales-filters"><label><span>Status</span><select value={filters.status} onChange={(event) => onFilter({ ...filters, status: event.target.value as SalesFilters["status"], offset: 0 })}><option value="all">All orders</option>{statuses.map((status) => <option key={status} value={status}>{status === "open" ? "Open orders" : displayStatus(status)}</option>)}</select></label><span className="sales-count">{total} {total === 1 ? "order" : "orders"}</span></div>
    {loadError ? <section className="dash-card product-no-results" role="alert"><h2>Could not load sales</h2><p>{loadError}</p><Button variant="ghost" onClick={onReload}>Try again</Button></section> : loading ? <p className="auth-working" role="status">Loading sales orders…</p> : orders.length === 0 ? <section className="dash-card sales-empty"><Truck size={29} /><h2>No sales orders yet</h2><p>Start a customer order to reserve stock and prepare dispatches.</p>{canCreate && <Button onClick={openNew} disabled={!products.length || !warehouses.length}><Plus size={15} />Create sales order</Button>}</section> : <>
      <section className="sales-list" aria-label="Sales orders">{orders.map((order) => <article className="dash-card sales-card" key={order.id}>
        <div className="sales-card-icon"><Package size={17} /></div><div className="sales-card-main"><strong>{order.orderNumber}</strong><span>{order.customer.name}</span></div>
        <div className="sales-card-location"><span>{order.warehouse.name}</span><small>{order.lineCount} {order.lineCount === 1 ? "line" : "lines"} · {order.orderedOn}</small></div>
        <span className={`sales-status is-${order.status}`}>{displayStatus(order.status)}</span><Button variant="ghost" onClick={() => openDetail(order.id)}><Eye size={14} />View</Button>
      </article>)}</section>
      <div className="sales-pagination"><span>{start}–{end} of {total}</span><Button variant="ghost" disabled={filters.offset === 0} onClick={() => onFilter({ ...filters, offset: Math.max(0, filters.offset - filters.limit) })}><ChevronLeft size={14} />Previous</Button><Button variant="ghost" disabled={filters.offset + filters.limit >= total} onClick={() => onFilter({ ...filters, offset: filters.offset + filters.limit })}>Next<ChevronRight size={14} /></Button></div>
    </>}

    <dialog ref={dialogRef} className="product-dialog sales-dialog" aria-labelledby="sales-dialog-title" onCancel={(event) => { event.preventDefault(); if (!busy) setDialogMode(null); }} onClose={() => setDialogMode(null)}>
      {dialogMode === "edit" && <form className="product-dialog-form" onSubmit={saveOrder}>
        <header className="product-dialog-header"><div><p className="dash-eyebrow">SALES ORDER</p><h2 id="sales-dialog-title">{editingId ? "Edit draft order" : "New sales order"}</h2><p>Confirm the order after checking its customer and quantities.</p></div></header>
        <div className="product-dialog-body sales-form-body">
          <div className="sales-form-grid"><div className="product-field"><Label htmlFor="sales-customer-search">Customer <span aria-hidden="true">*</span></Label><div className="sales-customer-combobox" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setCustomerListOpen(false); setCustomerActiveIndex(-1); } }}>
              <div className="sales-customer-control"><Input id="sales-customer-search" placeholder="Search or choose customer" value={customerSearch} role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded={customerListOpen} aria-controls="sales-customer-menu" aria-activedescendant={customerListOpen && !customerLoading && !customerError && customers[customerActiveIndex] ? `sales-customer-option-${customers[customerActiveIndex].id}` : undefined} aria-required="true" aria-invalid={Boolean(formError && !orderInput.customerId)} onFocus={() => setCustomerListOpen(true)} onKeyDown={handleCustomerKeyDown} onChange={(event) => { setCustomerSearch(event.target.value); setOrderInput((current) => ({ ...current, customerId: "" })); setDiscountPreview(null); setCustomerListOpen(true); setCustomerActiveIndex(-1); setCustomerError(""); setFormError(""); }} />
                <button type="button" className="sales-customer-toggle" aria-label={customerListOpen ? "Hide customer options" : "Show customer options"} aria-expanded={customerListOpen} onClick={() => { setCustomerListOpen((open) => !open); setCustomerActiveIndex(-1); }}><ChevronDown size={15} aria-hidden="true" /></button></div>
              <div id="sales-customer-menu" className="sales-customer-menu" hidden={!customerListOpen}>{customerListOpen && (customerLoading ? <div className="sales-customer-message" role="status">Searching customers…</div> : customerError ? <div className="sales-customer-message" role="alert">{customerError} <button type="button" onClick={() => setCustomerRetry((attempt) => attempt + 1)}>Try again</button></div> : customers.length ? <div id="sales-customer-options" role="listbox" aria-label="Customer options">{customers.map((customer, index) => <div id={`sales-customer-option-${customer.id}`} key={customer.id} role="option" aria-selected={orderInput.customerId === customer.id} className={`sales-customer-option${index === customerActiveIndex ? " is-active" : ""}`} onPointerDown={(event) => event.preventDefault()} onClick={() => chooseCustomer(customer)}>{customer.name}</div>)}</div> : <div className="sales-customer-message" role="status">No active customers found.</div>)}</div>
              {customerError && !customerListOpen && <p className="product-error" role="alert">{customerError}</p>}
            </div>
            </div>
            <div className="product-field"><Label htmlFor="sales-warehouse">Dispatch from <span aria-hidden="true">*</span></Label><select id="sales-warehouse" value={orderInput.warehouseId} onChange={(event) => setOrderInput({ ...orderInput, warehouseId: event.target.value })} required><option value="">Choose warehouse</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.branchName} · {warehouse.name}</option>)}</select></div>
            <div className="product-field"><Label htmlFor="sales-ordered-on">Order date <span aria-hidden="true">*</span></Label><Input id="sales-ordered-on" type="date" value={orderInput.orderedOn} onChange={(event) => setOrderInput({ ...orderInput, orderedOn: event.target.value })} required /></div></div>
          <div className="sales-line-heading"><div className="sales-products-title"><h3>Products</h3>{canReadPrices && discountPreview && <span className="sales-discount-inline" role="status">{discountPreview.source === "none" ? "No discount" : `${discountPreview.percent}% ${discountPreview.source === "customer" ? "customer" : "workspace default"} discount`}</span>}</div><Button type="button" variant="ghost" onClick={() => setOrderInput((current) => ({ ...current, lines: [...current.lines, emptyLine()] }))}><Plus size={14} />Add line</Button></div>
          {orderInput.lines.map((line, index) => <div className="sales-order-line" key={index}><div className="product-field"><Label htmlFor={`sales-product-${index}`}>Product</Label><select id={`sales-product-${index}`} value={line.productId} onChange={(event) => setOrderInput((current) => ({ ...current, lines: current.lines.map((item, row) => row === index ? { ...item, productId: event.target.value } : item) }))}><option value="">Choose product</option>{products.map((product) => <option key={product.id} value={product.id} disabled={orderInput.lines.some((item, row) => row !== index && item.productId === product.id)}>{product.sku} · {product.name}</option>)}</select></div>
            <div className="product-field"><Label htmlFor={`sales-quantity-${index}`}>Quantity</Label><Input id={`sales-quantity-${index}`} type="number" inputMode={line.productId && !["Kg", "Gram", "Litre", "Meter"].includes(products.find((item) => item.id === line.productId)?.unit || "") ? "numeric" : "decimal"} min={line.productId && !["Kg", "Gram", "Litre", "Meter"].includes(products.find((item) => item.id === line.productId)?.unit || "") ? "1" : "0.001"} step={line.productId && !["Kg", "Gram", "Litre", "Meter"].includes(products.find((item) => item.id === line.productId)?.unit || "") ? "1" : "0.001"} value={line.quantity} onChange={(event) => setOrderInput((current) => ({ ...current, lines: current.lines.map((item, row) => row === index ? { ...item, quantity: event.target.value } : item) }))} /></div>
            {canReadPrices && <div className="product-field"><Label htmlFor={`sales-price-${index}`}>Unit sale price</Label><Input id={`sales-price-${index}`} type="number" min="0" step="0.0001" value={line.unitPrice || ""} onChange={(event) => setOrderInput((current) => ({ ...current, lines: current.lines.map((item, row) => row === index ? { ...item, unitPrice: event.target.value } : item) }))} placeholder="Optional" /></div>}
            <button type="button" className="sales-remove-line" aria-label="Remove product line" disabled={orderInput.lines.length < 2} onClick={() => setOrderInput((current) => ({ ...current, lines: current.lines.filter((_, row) => row !== index) }))}>×</button></div>)}
          {formError && <p className="product-error" role="alert">{formError}</p>}
        </div><footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={() => setDialogMode(null)}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save draft"}</Button></footer>
      </form>}

      {dialogMode === "detail" && <div className="product-dialog-form"><header className="product-dialog-header"><div><p className="dash-eyebrow">SALES ORDER</p><h2 id="sales-dialog-title">{selectedOrder?.orderNumber || "Sales order"}</h2>{selectedOrder && <p>{selectedOrder.customer.name} · {selectedOrder.warehouse.name}</p>}</div></header>
        <div className="product-dialog-body sales-detail-body">{detailLoading ? <p role="status">Loading order…</p> : formError ? <div className="product-error" role="alert">{formError}<Button type="button" variant="ghost" onClick={() => selectedId && openDetail(selectedId)}>Try again</Button></div> : selectedOrder && <>
          <div className="sales-detail-meta"><span className={`sales-status is-${selectedOrder.status}`}>{displayStatus(selectedOrder.status)}</span><span>Ordered {selectedOrder.orderedOn}</span></div>
          {selectedOrder.canReadPrices && selectedOrder.discountPercent !== undefined && <p className="sales-discount-note">{selectedOrder.discountPercent}% {selectedOrder.discountSource === "customer" ? "customer discount" : selectedOrder.discountSource === "workspace" ? "workspace default discount" : "discount"} saved on this order.</p>}
          <div className="sales-detail-lines">{selectedOrder.lines.map((line) => <div className="sales-detail-line" key={line.id}><div><strong>{line.name}</strong><small>{line.sku} · {line.unit}{line.trackBatches ? " · batch tracked" : ""}</small></div><span>Ordered {line.orderedQuantity}</span><span>Dispatched {line.dispatchedQuantity}</span><strong>Due {line.remainingQuantity}</strong>{selectedOrder.canReadPrices && line.unitPrice !== undefined && <small>₹{Number(line.unitPrice).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 4 })} / unit</small>}{selectedOrder.canReadPrices && line.discountAmount !== undefined && <small>Discount: ₹{Number(line.discountAmount).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</small>}{selectedOrder.canReadPrices && line.lineNetAmount !== undefined && <strong>After discount: ₹{Number(line.lineNetAmount).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</strong>}{Number(line.reservedQuantity) > 0 && <small>{line.reservedQuantity} reserved</small>}</div>)}</div>
          {selectedOrder.dispatches.length > 0 && <section className="sales-dispatch-history"><h3>Dispatch history and invoices</h3>{invoicesLoading ? <p role="status">Loading invoices…</p> : selectedOrder.dispatches.map((dispatch) => { const invoiceRow = dispatchInvoices.find((row) => row.id === dispatch.id); return <div className="sales-dispatch-invoice-row" key={dispatch.id}><div><strong>{dispatch.documentNumber}</strong><span>{dispatch.businessDate} · {dispatch.totalQuantity} units</span></div>{invoiceRow?.invoice ? <><span className={`sales-status is-${invoiceRow.invoice.paymentStatus}`}>{invoiceRow.invoice.number} · {invoiceRow.invoice.paymentStatus.replaceAll("_", " ")}</span><Button type="button" variant="ghost" disabled={busy} onClick={() => void openInvoice(invoiceRow.invoice!.id)}><Eye size={14} />View invoice</Button></> : invoiceActions.canIssue ? <Button type="button" disabled={busy} onClick={() => invoiceRow && beginIssueInvoice(invoiceRow)}>Issue invoice</Button> : <span>Invoice unavailable</span>}</div>; })}</section>}
          <div className="sales-detail-actions">{selectedOrder.status === "draft" && canCreate && <Button type="button" variant="ghost" disabled={busy} onClick={() => openEdit(selectedOrder)}><Pencil size={14} />Edit draft</Button>}{selectedOrder.status === "draft" && canConfirm && <Button type="button" disabled={busy} onClick={() => void runStatus("confirmed")}>Confirm and reserve</Button>}{["confirmed", "partially_dispatched"].includes(selectedOrder.status) && canDispatch && <Button type="button" disabled={busy} onClick={() => openDispatch(selectedOrder)}><Truck size={14} />Record dispatch</Button>}{["draft", "confirmed"].includes(selectedOrder.status) && canConfirm && <Button type="button" variant="ghost" disabled={busy} onClick={() => void runStatus("cancelled")}>Cancel order</Button>}{selectedOrder.status === "partially_dispatched" && canConfirm && <Button type="button" variant="ghost" disabled={busy} onClick={() => void runStatus("closed")}>Close remaining</Button>}</div>
        </>}</div><footer className="product-dialog-actions"><Button type="button" variant="ghost" onClick={() => setDialogMode(null)}>Done</Button></footer>
      </div>}

      {dialogMode === "dispatch" && selectedOrder && <form className="product-dialog-form" onSubmit={postDispatch}><header className="product-dialog-header"><div><p className="dash-eyebrow">STOCK DISPATCH</p><h2 id="sales-dialog-title">{selectedOrder.orderNumber}</h2><p>Enter what is leaving this warehouse. Reserved batches are allocated by earliest expiry.</p></div></header>
        <div className="product-dialog-body sales-form-body"><div className="sales-form-grid"><div className="product-field"><Label htmlFor="dispatch-date">Dispatch date</Label><Input id="dispatch-date" type="date" required value={dispatchInput.businessDate} onChange={(event) => setDispatchInput({ ...dispatchInput, businessDate: event.target.value })} /></div></div>
          {dispatchInput.lines.map((line, index) => { const orderLine = selectedOrder.lines.find((item) => item.id === line.salesOrderLineId)!; const wholeQuantity = !["Kg", "Gram", "Litre", "Meter"].includes(orderLine.unit); return <div className="sales-dispatch-line" key={line.salesOrderLineId}><div><strong>{orderLine.name}</strong><small>{orderLine.sku} · {orderLine.remainingQuantity} remaining{orderLine.trackBatches ? " · reserved by batch" : ""}</small></div><div className="product-field"><Label htmlFor={`dispatch-quantity-${index}`}>Dispatch quantity</Label><Input id={`dispatch-quantity-${index}`} type="number" inputMode={wholeQuantity ? "numeric" : "decimal"} min={wholeQuantity ? "1" : "0.001"} max={orderLine.remainingQuantity} step={wholeQuantity ? "1" : "0.001"} value={line.quantity} onChange={(event) => setDispatchInput((current) => ({ ...current, lines: current.lines.map((item, row) => row === index ? { ...item, quantity: event.target.value } : item) }))} /></div></div>; })}
          {formError && <p className="product-error" role="alert">{formError}</p>}
        </div><footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={() => setDialogMode("detail")}>Back</Button><Button type="submit" disabled={busy}>{busy ? "Posting…" : "Post dispatch"}</Button></footer>
      </form>}

      {dialogMode === "invoice-prices" && selectedOrder && <form className="product-dialog-form" onSubmit={saveInvoicePrices}><header className="product-dialog-header"><div><p className="dash-eyebrow">INVOICE SETUP</p><h2 id="sales-dialog-title">Add missing sale prices</h2><p>These prices will be saved to the order and used to calculate this invoice.</p></div></header><div className="product-dialog-body invoice-price-body"><p>Enter the agreed unit price for each dispatched item. Saved prices cannot be changed; use <strong>0</strong> for a free item.</p>{dispatchInvoices.find((row) => row.id === priceDispatchId)?.missingPriceLines.map((line) => <div className="invoice-price-line" key={line.salesOrderLineId}><div><strong>{line.name}</strong><small>{line.sku} · {Number(line.quantity).toLocaleString("en-IN")} {line.unit}</small></div><label htmlFor={`invoice-price-${line.salesOrderLineId}`}>Unit sale price<input id={`invoice-price-${line.salesOrderLineId}`} type="text" inputMode="decimal" autoComplete="off" required maxLength={15} value={invoicePriceInputs[line.salesOrderLineId] || ""} onChange={(event) => setInvoicePriceInputs((current) => ({ ...current, [line.salesOrderLineId]: event.target.value.replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1") }))} /></label></div>)}{formError && <p className="product-error" role="alert">{formError}</p>}</div><footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={() => setDialogMode("detail")}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save prices and issue invoice"}</Button></footer></form>}

      {dialogMode === "invoice" && selectedInvoice && <div className="product-dialog-form invoice-dialog-form"><header className="product-dialog-header invoice-toolbar"><div><p className="dash-eyebrow">{invoiceTypeLabel(selectedInvoice.invoiceType)}</p><h2 id="sales-dialog-title">{selectedInvoice.invoiceNumber}</h2><p>{selectedInvoice.paymentStatus.replaceAll("_", " ")} · Dispatch {selectedInvoice.dispatch.number}</p></div><Button type="button" variant="ghost" onClick={() => window.print()}><Printer size={15} />Print invoice</Button></header>
        <div className="product-dialog-body invoice-app-body"><article className="invoice-paper" aria-label={`Invoice ${selectedInvoice.invoiceNumber}`}>
          <header className="invoice-paper-head"><div className="invoice-seller"><span className="invoice-monogram">{selectedInvoice.seller.name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span><div><h1>{selectedInvoice.seller.name}</h1><p>{selectedInvoice.seller.address}</p><p>{[selectedInvoice.seller.city, selectedInvoice.seller.state, selectedInvoice.seller.postalCode].filter(Boolean).join(", ")}</p>{selectedInvoice.seller.email && <p>{selectedInvoice.seller.email}</p>}{selectedInvoice.seller.phone && <p>{selectedInvoice.seller.phone}</p>}</div></div><div className="invoice-title"><h2>INVOICE</h2><strong>{selectedInvoice.invoiceNumber}</strong><span>{formatInvoiceDate(selectedInvoice.issuedOn)}</span><small>{invoiceTypeLabel(selectedInvoice.invoiceType)}</small></div></header>
          <div className="invoice-blue-rule" />
          <section className="invoice-parties"><div><h3>Bill to</h3><strong>{selectedInvoice.customer.name}</strong>{[selectedInvoice.customer.address, [selectedInvoice.customer.city, selectedInvoice.customer.state, selectedInvoice.customer.postalCode].filter(Boolean).join(", ")].filter(Boolean).map((line, index) => <span key={index}>{line}</span>)}{selectedInvoice.customer.email && <span>{selectedInvoice.customer.email}</span>}{selectedInvoice.customer.phone && <span>{selectedInvoice.customer.phone}</span>}{selectedInvoice.customer.gstin && <span>GSTIN: {selectedInvoice.customer.gstin}</span>}</div><div><h3>Invoice details</h3><p><span>Invoice number</span><strong>{selectedInvoice.invoiceNumber}</strong></p><p><span>Date</span><strong>{formatInvoiceDate(selectedInvoice.issuedOn)}</strong></p><p><span>Dispatch</span><strong>{selectedInvoice.dispatch.number}</strong></p>{selectedInvoice.dueOn && <p><span>Due date</span><strong>{formatInvoiceDate(selectedInvoice.dueOn)}</strong></p>}{selectedInvoice.placeOfSupplyStateCode && <p><span>Place of supply</span><strong>{selectedInvoice.placeOfSupplyStateCode} · {selectedInvoice.customer.state}</strong></p>}{selectedInvoice.seller.gstin && <p><span>Seller GSTIN</span><strong>{selectedInvoice.seller.gstin}</strong></p>}</div></section>
          <div className="invoice-lines-wrap"><table className="invoice-lines"><colgroup><col className="invoice-col-product" /><col className="invoice-col-hsn" /><col className="invoice-col-qty" /><col className="invoice-col-price" /><col className="invoice-col-tax" /><col className="invoice-col-amount" /></colgroup><thead><tr><th>Product</th><th>HSN</th><th>Qty</th><th>Unit price</th><th>Tax rate</th><th>Amount</th></tr></thead><tbody>{selectedInvoice.lines.map((line) => <tr key={line.id}><td><strong>{line.description}</strong><small>{line.sku}</small></td><td>{line.hsnCode || "—"}</td><td>{Number(line.quantity).toLocaleString("en-IN")} {line.unit}</td><td>{money(line.unitPrice)}</td><td>{Number(line.gstRate) > 0 ? `${line.gstRate}%` : "—"}{Number(line.cessRate) > 0 && <small>+ {line.cessRate}% cess</small>}</td><td>{money(line.subtotal)}</td></tr>)}</tbody></table></div>
          <section className="invoice-totals"><p><span>Subtotal</span><strong>{money(selectedInvoice.totals.subtotal)}</strong></p>{Number(selectedInvoice.totals.discount) > 0 && <p><span>Discount</span><strong>−{money(selectedInvoice.totals.discount)}</strong></p>}{Number(selectedInvoice.totals.cgst) + Number(selectedInvoice.totals.sgst) + Number(selectedInvoice.totals.igst) + Number(selectedInvoice.totals.cess) > 0 && <p><span>Taxable value</span><strong>{money(selectedInvoice.totals.taxable)}</strong></p>}{Number(selectedInvoice.totals.cgst) > 0 && <p><span>CGST</span><strong>{money(selectedInvoice.totals.cgst)}</strong></p>}{Number(selectedInvoice.totals.sgst) > 0 && <p><span>SGST</span><strong>{money(selectedInvoice.totals.sgst)}</strong></p>}{Number(selectedInvoice.totals.igst) > 0 && <p><span>IGST</span><strong>{money(selectedInvoice.totals.igst)}</strong></p>}{Number(selectedInvoice.totals.cess) > 0 && <p><span>Cess</span><strong>{money(selectedInvoice.totals.cess)}</strong></p>}<p className="invoice-grand-total"><span>Total</span><strong>{money(selectedInvoice.totals.total)}</strong></p>{Number(selectedInvoice.totals.paid) > 0 && <p><span>Paid</span><strong>{money(selectedInvoice.totals.paid)}</strong></p>}{Number(selectedInvoice.totals.balanceDue) > 0 && <p className="invoice-balance"><span>Balance due</span><strong>{money(selectedInvoice.totals.balanceDue)}</strong></p>}{Number(selectedInvoice.totals.total) > 0 && Number(selectedInvoice.totals.balanceDue) <= 0 && <p className="invoice-balance"><span>Payment status</span><strong>Paid in full</strong></p>}</section>
          <footer className="invoice-paper-footer"><span>{selectedInvoice.seller.footerNote || "Thank you for your business."}</span><span>Generated by Stockroom</span></footer>
        </article>
        {invoiceActions.canRecordPayments && selectedInvoice.status === "issued" && Number(selectedInvoice.totals.balanceDue) > 0 && <form className="invoice-payment-form" onSubmit={savePayment}><h3>Record payment</h3><div className="invoice-payment-fields"><label>Amount<input aria-label="Payment amount" type="number" inputMode="decimal" min="0.01" max={selectedInvoice.totals.balanceDue} step="0.01" required value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} /></label><label>Method<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}><option value="upi">UPI</option><option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option><option value="card">Card</option><option value="cheque">Cheque</option><option value="other">Other</option></select></label><label>Paid on<input aria-label="Payment date" type="date" required max={today()} value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} /></label><label>Reference<input aria-label="Payment reference" maxLength={120} value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} /></label></div><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save payment"}</Button></form>}
        {selectedInvoice.payments.length > 0 && <section className="invoice-payment-history"><h3>Payment history</h3>{selectedInvoice.payments.map((payment) => <div key={payment.id}><span>{formatInvoiceDate(payment.paidOn)} · {payment.method.replaceAll("_", " ")}{payment.reference ? ` · ${payment.reference}` : ""}{payment.reversalReason && <small className="invoice-reversal-note">Reversed: {payment.reversalReason}</small>}</span><strong>{money(payment.amount)} · {payment.status}</strong>{invoiceActions.canRecordPayments && payment.status === "posted" && <Button type="button" variant="ghost" disabled={busy} onClick={() => void reversePayment(payment)}>Reverse</Button>}</div>)}</section>}
        {formError && <p className="product-error" role="alert">{formError}</p>}</div><footer className="product-dialog-actions invoice-actions"><Button type="button" variant="ghost" onClick={() => setDialogMode("detail")}>Back to order</Button></footer>
      </div>}
    </dialog>
    <dialog ref={statusConfirmationRef} className="product-dialog sales-confirm-dialog" role="alertdialog" aria-labelledby="sales-status-confirm-title" aria-describedby="sales-status-confirm-description" onCancel={(event) => { event.preventDefault(); if (!busy) setStatusConfirmation(undefined); }} onClose={() => { if (!busy) setStatusConfirmation(undefined); }}>
      <form className="product-dialog-form" onSubmit={(event) => { event.preventDefault(); void confirmStatusChange(); }}>
        <header className="product-dialog-header"><div><p className="dash-eyebrow">SALES ORDER</p><h2 id="sales-status-confirm-title">{statusConfirmation === "cancelled" ? "Cancel this order?" : "Close this order?"}</h2><p>{selectedOrder?.orderNumber} · {selectedOrder?.customer.name}</p></div></header>
        <div className="product-dialog-body"><p id="sales-status-confirm-description" className="sales-confirm-copy">{statusConfirmation === "cancelled" ? "The order will be cancelled. Any reserved stock will be released. Dispatched items will remain in your records." : "Any unshipped quantity will be cancelled and its reservation released. Dispatched items will remain in your records."}</p>{statusConfirmationError && <p className="product-error" role="alert">{statusConfirmationError}</p>}</div>
        <footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={() => setStatusConfirmation(undefined)}>Keep order</Button><Button type="submit" className={statusConfirmation === "cancelled" ? "sales-confirm-danger" : undefined} disabled={busy}>{busy ? "Saving…" : statusConfirmation === "cancelled" ? "Cancel order" : "Close order"}</Button></footer>
      </form>
    </dialog>
  </>;
}
