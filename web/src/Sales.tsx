import InvoiceBlocker from "./InvoiceBlocker";
import InvoiceSettings from "./InvoiceSettings";
import { ContentSkeleton, Skeleton } from "./components/ui/skeleton";
import { usePlanLimits } from "./PlanLimits";
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from "react";
import { AlertCircle, Check, ChevronLeft, ChevronRight, Eye, FileText, Filter, LoaderCircle, MapPin, Package, Pencil, Phone, Plus, Printer, Receipt, Search, Trash2, Truck, Undo2, UserRound, Warehouse, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { useConfirmDialog } from "./components/ConfirmDialog";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import type { Contact, ContactFilters } from "./Contacts";
import type { Product } from "./ProductCatalog";
import { AuthError, type InvoiceProfile } from "./lib/auth.mjs";
import type { StockOnHandSnapshot } from "./StockOnHand";
import "./sales.css";

export type SalesStatus = "draft" | "confirmed" | "partially_dispatched" | "closed" | "cancelled";
export type SalesFilters = { status: "all" | "open" | SalesStatus; q: string; limit: number; offset: number };
export type SalesLineInput = { productId: string; quantity: string; unitPrice?: string | null; batchId?: string | null };
export type SalesOrderInput = { idempotencyKey?: string; customerId: string; warehouseId: string; orderedOn: string; lines: SalesLineInput[] };
export type SalesDispatchInput = { idempotencyKey: string; businessDate: string; lines: { salesOrderLineId: string; quantity: string }[] };
export type SalesLine = { id: string; productId: string; sku: string; name: string; unit: string; trackBatches: boolean; batchId?: string; batchNumber?: string; orderedQuantity: string; dispatchedQuantity: string; remainingQuantity: string; reservedQuantity: string; unitPrice?: string; discountAmount?: string; lineNetAmount?: string };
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

const emptyLine = (): SalesLineInput => ({ productId: "", quantity: "", unitPrice: "", batchId: "" });
const today = () => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };
const displayStatus = (status: SalesStatus) => status.replaceAll("_", " ");
const money = (value: string | number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value) || 0);
const parseScaled = (value: string, scale: number) => {
  if (!/^\d+(?:\.\d+)?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > scale) return null;
  return BigInt(whole) * 10n ** BigInt(scale) + BigInt((fraction + "0".repeat(scale)).slice(0, scale) || "0");
};
const roundedDivide = (numerator: bigint, denominator: bigint) => (numerator + denominator / 2n) / denominator;
const moneyMinor = (cents: bigint) => `₹${new Intl.NumberFormat("en-IN").format(cents / 100n)}.${String(cents % 100n).padStart(2, "0")}`;
const quantityText = (value: number) => value.toLocaleString("en-IN", { maximumFractionDigits: 3 });
const isDateExpired = (date?: string) => Boolean(date && date < today());
type SalesTotalsPreview = { subtotal: bigint; discount: bigint; taxable: bigint; cgst: bigint; sgst: bigint; igst: bigint; cess: bigint; total: bigint | null; missingInputs: boolean; taxSetupMissing: boolean };
function salesTotalsPreview(lines: SalesLineInput[], products: Product[], discountPercent: string, customerStateCode: string | undefined, taxProfile: InvoiceProfile | null): SalesTotalsPreview {
  const totals: SalesTotalsPreview = { subtotal: 0n, discount: 0n, taxable: 0n, cgst: 0n, sgst: 0n, igst: 0n, cess: 0n, total: 0n, missingInputs: false, taxSetupMissing: !taxProfile };
  const discountRate = parseScaled(discountPercent, 2) ?? 0n;
  let hasTaxableLines = false;
  for (const line of lines) {
    const product = products.find((item) => item.id === line.productId);
    const quantity = parseScaled(line.quantity, 3);
    const price = parseScaled(line.unitPrice || "", 4);
    if (!product || quantity === null || price === null) { totals.missingInputs = true; continue; }
    const subtotal = roundedDivide(quantity * price, 100_000n);
    const discount = roundedDivide(subtotal * discountRate, 10_000n);
    const taxableValue = subtotal - discount;
    totals.subtotal += subtotal; totals.discount += discount; totals.taxable += taxableValue;
    if (!taxProfile) continue;
    const taxable = taxProfile.taxRegime === "regular" && product.taxTreatment === "taxable";
    if (!product.taxTreatment || taxable && product.gstRate === undefined || taxProfile.taxRegime !== "unregistered" && !product.hsnCode) totals.taxSetupMissing = true;
    if (!taxable) continue;
    hasTaxableLines = true;
    const gstRate = parseScaled(String(product.gstRate ?? ""), 2);
    const cessRate = parseScaled(String(product.cess ?? 0), 2);
    if (gstRate === null || cessRate === null) { totals.taxSetupMissing = true; continue; }
    const gst = roundedDivide(taxableValue * gstRate, 10_000n);
    const cess = roundedDivide(taxableValue * cessRate, 10_000n);
    if (customerStateCode && /^\d{2}$/.test(customerStateCode)) {
      if (taxProfile.stateCode === customerStateCode) { const cgst = roundedDivide(gst, 2n); totals.cgst += cgst; totals.sgst += gst - cgst; }
      else totals.igst += gst;
    } else totals.taxSetupMissing = true;
    totals.cess += cess;
  }
  if (hasTaxableLines && !customerStateCode) totals.taxSetupMissing = true;
  if (totals.missingInputs || totals.taxSetupMissing) totals.total = null;
  else totals.total = totals.taxable + totals.cgst + totals.sgst + totals.igst + totals.cess;
  return totals;
}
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

function productOptionLabel(product: Product) {
  return `${product.categoryName ? `${product.parentCategoryName ? `${product.parentCategoryName} › ` : ""}${product.categoryName} · ` : ""}${product.name} · ${product.sku}`;
}

function SalesProductPicker({ index, product, products, usedProductIds, invalid, onChoose }: { index: number; product?: Product; products: Product[]; usedProductIds: string[]; invalid: boolean; onChoose: (product: Product) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [typing, setTyping] = useState(false);
  const [activeId, setActiveId] = useState("");
  const term = open && typing ? query.trim().toLocaleLowerCase() : "";
  const matching = products.filter((item) => !term || `${item.name} ${item.sku} ${item.categoryName || ""} ${item.parentCategoryName || ""}`.toLocaleLowerCase().includes(term));
  const options = matching.filter((item) => !usedProductIds.includes(item.id));
  const optionId = (id: string) => `sales-product-option-${index}-${id}`;
  useEffect(() => { if (open && activeId) document.getElementById(optionId(activeId))?.scrollIntoView?.({ block: "nearest" }); }, [open, activeId, index]);
  function close() { setOpen(false); setQuery(""); setTyping(false); setActiveId(""); }
  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault(); setOpen(true);
      const current = options.findIndex((item) => item.id === activeId);
      if (!options.length) return setActiveId("");
      const next = event.key === "ArrowDown" ? (current + 1 + options.length) % options.length : (current <= 0 ? options.length : current) - 1;
      setActiveId(options[next].id);
    } else if (event.key === "Enter" && open) {
      event.preventDefault();
      const selected = options.find((item) => item.id === activeId);
      if (selected) { onChoose(selected); close(); }
    } else if (event.key === "Escape" && open) {
      event.preventDefault(); close();
    }
  }
  return <div className="sales-product-combobox" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) close(); }}>
    <div className="sales-product-control"><Search size={15} aria-hidden="true" /><Input id={`sales-product-${index}`} autoComplete="off" placeholder="Search products by name, category, or SKU" value={typing ? query : product ? productOptionLabel(product) : ""} role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded={open} aria-controls={`sales-product-list-${index}`} aria-activedescendant={open && options.some((item) => item.id === activeId) ? optionId(activeId) : undefined} aria-invalid={invalid} onFocus={(event) => { setOpen(true); setQuery(""); setTyping(false); setActiveId(product?.id || ""); if (product) event.currentTarget.select(); }} onKeyDown={keyDown} onChange={(event) => { setOpen(true); setQuery(event.target.value); setTyping(true); setActiveId(""); }} /></div>
    <div id={`sales-product-list-${index}`} className="sales-product-menu" hidden={!open}>{open && (options.length ? <div role="listbox" aria-label="Matching products">{options.map((item) => <div id={optionId(item.id)} key={item.id} role="option" aria-selected={product?.id === item.id} className={`sales-product-option${activeId === item.id ? " is-active" : ""}`} onPointerDown={(event) => event.preventDefault()} onMouseEnter={() => setActiveId(item.id)} onClick={() => { onChoose(item); close(); }}><strong>{productOptionLabel(item)}</strong><small>{item.unit}{item.trackBatches ? " · Batch tracked" : ""}</small></div>)}</div> : <div className="sales-product-message" role="status">{matching.length ? "This product is already added to the order." : "No matching products."}</div>)}</div>
  </div>;
}

export default function Sales({ onOrderClosed, csvActions, orders, total, filters, loading, loadError, products, productsLoading, productsLoadError, warehouses, defaultDiscountPercent = "0", invoiceProfile, profileLoaded, tenantId, businessName, canManageSettings, canEditInvoiceCustomer, canEditInvoiceProduct, onInvoiceProductSaved, onProfileSaved, onPreviewInvoice, onLoadStock, canReadPrices, canReadInvoices, canCreate, canConfirm, canDispatch, initialDispatch, initialOrderId, onInitialOrderOpened, initialInvoiceRequest, onInitialInvoiceOpened, onFilter, onReload, onLoadOrder, onLoadInvoices, onSetLinePrices, onIssueInvoice, onLoadInvoice, onRecordPayment, onReversePayment, onSearchCustomers, onSaveOrder, onSetStatus, onDispatch }: {
  onOrderClosed?: () => void;
  csvActions?: import("react").ReactNode;
  orders: SalesSummary[]; total: number; filters: SalesFilters; loading: boolean; loadError: string; products: Product[]; warehouses: WarehouseOption[];
  productsLoading: boolean;
  productsLoadError: string;
  defaultDiscountPercent?: string;
  tenantId: string; businessName: string; canManageSettings: boolean; profileLoaded: boolean;
  canEditInvoiceCustomer: boolean; canEditInvoiceProduct: boolean;
  onInvoiceProductSaved: (product: Product) => void;
  onProfileSaved: (profile: InvoiceProfile) => void;
  onPreviewInvoice: (orderId: string, input: { idempotencyKey: string; dispatchId: string; issuedOn: string }) => Promise<string>;
  invoiceProfile: InvoiceProfile | null; onLoadStock: (warehouseId: string) => Promise<StockOnHandSnapshot>;
  canReadPrices: boolean; canReadInvoices: boolean; canCreate: boolean; canConfirm: boolean; canDispatch: boolean;
  initialDispatch?: boolean;
  initialOrderId?: string | null; onInitialOrderOpened?: () => void;
  initialInvoiceRequest?: { id: string; orderId: string; invoiceId: string; action: "open" | "print" | "payment" } | null; onInitialInvoiceOpened?: () => void;
  onFilter: (filters: SalesFilters) => void; onReload: () => void; onLoadOrder: (id: string) => Promise<SalesOrder>;
  onLoadInvoices: (orderId: string) => Promise<{ dispatches: DispatchInvoiceRow[]; canIssue: boolean; canRecordPayments: boolean }>;
  onSetLinePrices: (orderId: string, input: SalesLinePriceInput) => Promise<{ updated: number }>;
  onIssueInvoice: (orderId: string, input: { idempotencyKey: string; dispatchId: string; issuedOn: string; dueOn?: string; expectedTotal?: string }) => Promise<SalesInvoice>;
  onLoadInvoice: (invoiceId: string) => Promise<SalesInvoice>;
  onRecordPayment: (invoiceId: string, input: { idempotencyKey: string; amount: string; method: string; paidOn: string; reference?: string }) => Promise<SalesInvoice>;
  onReversePayment: (invoiceId: string, paymentId: string, reason: string) => Promise<SalesInvoice>;
  onSearchCustomers: (filters: Partial<ContactFilters>) => Promise<Contact[]>; onSaveOrder: (input: SalesOrderInput, orderId?: string) => Promise<SalesOrder>;
  onSetStatus: (orderId: string, status: "confirmed" | "cancelled" | "closed") => Promise<SalesOrder>;
  onDispatch: (orderId: string, input: SalesDispatchInput) => Promise<void>;
}) {
  const { confirm, prompt } = useConfirmDialog();
  const [dialogMode, setDialogMode] = useState<"edit" | "detail" | "dispatch" | "invoice-prices" | "invoice" | "setup-prompt" | "setup-form" | "review" | "fix-invoice" | null>(null);
  const [editingId, setEditingId] = useState<string>(); const [selectedId, setSelectedId] = useState<string>(); const [selectedOrder, setSelectedOrder] = useState<SalesOrder>();
  const [detailLoading, setDetailLoading] = useState(false); const [customerSearch, setCustomerSearch] = useState(""); const [customers, setCustomers] = useState<Contact[]>([]); const [customerError, setCustomerError] = useState("");
  const [customerLoading, setCustomerLoading] = useState(false); const [customerListOpen, setCustomerListOpen] = useState(false); const [customerActiveIndex, setCustomerActiveIndex] = useState(-1); const [customerRetry, setCustomerRetry] = useState(0);
  const [orderInput, setOrderInput] = useState<SalesOrderInput>({ idempotencyKey: crypto.randomUUID(), customerId: "", warehouseId: "", orderedOn: today(), lines: [] });
  const [dispatchInput, setDispatchInput] = useState<SalesDispatchInput>({ idempotencyKey: "", businessDate: today(), lines: [] });
  const [discountPreview, setDiscountPreview] = useState<{ percent: string; source: "customer" | "workspace" | "none" } | null>(null);
  const [stockSnapshot, setStockSnapshot] = useState<StockOnHandSnapshot | null>(null); const [salesStockLoading, setSalesStockLoading] = useState(false); const [salesStockError, setSalesStockError] = useState(""); const [salesStockRetry, setSalesStockRetry] = useState(0);
  const [dispatchInvoices, setDispatchInvoices] = useState<DispatchInvoiceRow[]>([]); const [invoiceActions, setInvoiceActions] = useState({ canIssue: false, canRecordPayments: false }); const [invoicesLoading, setInvoicesLoading] = useState(false);
  const [selectedInvoice, setSelectedInvoice] = useState<SalesInvoice>(); const [printInvoiceAfterLoad, setPrintInvoiceAfterLoad] = useState(false); const [paymentAmount, setPaymentAmount] = useState(""); const [paymentMethod, setPaymentMethod] = useState("upi"); const [paymentDate, setPaymentDate] = useState(today()); const [paymentReference, setPaymentReference] = useState(""); const [mobilePaymentOpen, setMobilePaymentOpen] = useState(false); const [desktopPaymentVisible, setDesktopPaymentVisible] = useState(true); const [mobileKeyboardInset, setMobileKeyboardInset] = useState(0); const [mobileViewportHeight, setMobileViewportHeight] = useState<number>(); const [mobileViewportTop, setMobileViewportTop] = useState(0);
  const [priceDispatchId, setPriceDispatchId] = useState(""); const [invoicePriceInputs, setInvoicePriceInputs] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState(""); const [busy, setBusy] = useState(false); const dialogRef = useRef<HTMLDialogElement>(null);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const summaryDetailsRef = useRef<HTMLDetailsElement>(null);
  const [removedLine, setRemovedLine] = useState<{ line: SalesLineInput; index: number } | null>(null); const undoTimer = useRef<number | undefined>(undefined); const initialOrderRef = useRef("");
  const [statusConfirmation, setStatusConfirmation] = useState<"cancelled" | "closed">(); const [statusConfirmationError, setStatusConfirmationError] = useState(""); const statusConfirmationRef = useRef<HTMLDialogElement>(null);
  const dispatchOnLoad = useRef(initialDispatch);
  const initialOrderHandledRef = useRef(""); const [routedInvoiceRequest, setRoutedInvoiceRequest] = useState<typeof initialInvoiceRequest>(null); const [searchQuery, setSearchQuery] = useState(filters.q);

  useEffect(() => { const dialog = dialogRef.current; if (dialogMode && dialog && !dialog.open) { dialog.showModal(); if (dialogMode === "edit") dialog.querySelector<HTMLElement>("[data-dialog-initial-focus]")?.focus({ preventScroll: true }); } if (!dialogMode && dialog?.open) dialog.close(); }, [dialogMode]);
  useEffect(() => { if (dialogMode === "invoice" && selectedInvoice && printInvoiceAfterLoad) { setPrintInvoiceAfterLoad(false); window.requestAnimationFrame(() => window.print()); } }, [dialogMode, selectedInvoice, printInvoiceAfterLoad]);
  useEffect(() => { if (mobilePaymentOpen) window.requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLInputElement>(".invoice-payment-sheet input")?.focus({ preventScroll: true })); }, [mobilePaymentOpen]);
  useEffect(() => {
    if (!mobilePaymentOpen || !window.visualViewport) { setMobileKeyboardInset(0); setMobileViewportHeight(undefined); setMobileViewportTop(0); return; }
    const viewport = window.visualViewport;
    const syncViewport = () => {
      setMobileKeyboardInset(Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop));
      setMobileViewportHeight(viewport.height);
      setMobileViewportTop(viewport.offsetTop);
    };
    syncViewport(); viewport.addEventListener("resize", syncViewport); viewport.addEventListener("scroll", syncViewport);
    return () => { viewport.removeEventListener("resize", syncViewport); viewport.removeEventListener("scroll", syncViewport); };
  }, [mobilePaymentOpen]);
  useEffect(() => {
    if (dialogMode !== "edit") return;
    const media = window.matchMedia("(min-width: 561px)");
    const sync = () => { if (summaryDetailsRef.current) summaryDetailsRef.current.open = media.matches; };
    sync(); media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, [dialogMode]);
  useEffect(() => { const dialog = statusConfirmationRef.current; if (statusConfirmation && dialog && !dialog.open) dialog.showModal(); if (!statusConfirmation && dialog?.open) dialog.close(); }, [statusConfirmation]);
  useEffect(() => () => window.clearTimeout(undoTimer.current), []);
  useEffect(() => { setSearchQuery(filters.q); }, [filters.q]);
  useEffect(() => {
    const q = searchQuery.trim();
    if (q === filters.q) return;
    const timer = window.setTimeout(() => onFilter({ ...filters, q, offset: 0 }), 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery, filters.q, filters.status, filters.limit, onFilter]);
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
    if (dialogMode !== "edit") return;
    if (!orderInput.warehouseId) { setStockSnapshot(null); setSalesStockLoading(false); setSalesStockError(""); return; }
    let current = true; setSalesStockLoading(true); setSalesStockError(""); setStockSnapshot(null);
    onLoadStock(orderInput.warehouseId).then((snapshot) => { if (current) setStockSnapshot(snapshot); }).catch((error) => {
      if (!current) return;
      const code = error instanceof AuthError ? error.code : "";
      setStockSnapshot(null);
      setSalesStockError(code === "unauthenticated" ? "Your session expired. Sign in again to view warehouse stock." : code === "forbidden" || code === "not_found" ? "Stock quantities are unavailable for this warehouse or your role." : "Could not load warehouse stock. Retry to choose a batch.");
    }).finally(() => { if (current) setSalesStockLoading(false); });
    return () => { current = false; };
  }, [dialogMode, orderInput.warehouseId, onLoadStock, salesStockRetry]);
  useEffect(() => {
    const customer = customers[customerActiveIndex];
    if (customerListOpen && !customerLoading && !customerError && customer) document.getElementById(`sales-customer-option-${customer.id}`)?.scrollIntoView?.({ block: "nearest" });
  }, [customerActiveIndex, customerError, customerListOpen, customerLoading, customers]);
  useEffect(() => {
    if (dialogMode !== "detail" || !selectedId) return;
    let current = true; setDetailLoading(true); setInvoicesLoading(true); setFormError(""); setSelectedInvoice(undefined);
    onLoadOrder(selectedId).then((order) => {
      if (!current) return;
      setSelectedOrder(order);
      if (dispatchOnLoad.current && canDispatch && ["confirmed", "partially_dispatched"].includes(order.status)) {
        dispatchOnLoad.current = false;
        openDispatch(order);
      }
    }).catch((error) => { if (current) setFormError(errorMessage(error)); }).finally(() => { if (current) setDetailLoading(false); });
    onLoadInvoices(selectedId).then((result) => { if (current) { setDispatchInvoices(result.dispatches); setInvoiceActions({ canIssue: result.canIssue, canRecordPayments: result.canRecordPayments }); } }).catch(() => { if (current) { setDispatchInvoices([]); setInvoiceActions({ canIssue: false, canRecordPayments: false }); } }).finally(() => { if (current) setInvoicesLoading(false); });
    return () => { current = false; };
  }, [dialogMode, selectedId, onLoadOrder, onLoadInvoices]);
  useEffect(() => {
    if (!initialOrderId || initialOrderHandledRef.current === initialOrderId) return;
    initialOrderHandledRef.current = initialOrderId;
    setSelectedId(initialOrderId); setSelectedOrder(undefined); setFormError(""); setDialogMode("detail");
    onInitialOrderOpened?.();
  }, [initialOrderId, onInitialOrderOpened]);
  useEffect(() => { if (initialInvoiceRequest) setRoutedInvoiceRequest(initialInvoiceRequest); }, [initialInvoiceRequest]);
  useEffect(() => {
    const request = routedInvoiceRequest;
    if (onOrderClosed || !request || dialogMode !== "detail" || selectedId !== request.orderId || invoicesLoading || !selectedOrder) return;
    const match = dispatchInvoices.find((row) => row.invoice?.id === request.invoiceId);
    setRoutedInvoiceRequest(null); onInitialInvoiceOpened?.();
    if (!match?.invoice) { setFormError("This invoice is no longer available on the order. Refresh the order and try again."); return; }
    if (request.action === "payment" && !invoiceActions.canRecordPayments) { setFormError("You do not have permission to record payments for this invoice."); return; }
    void openInvoice(request.invoiceId, request.action === "print", request.action === "payment");
  }, [routedInvoiceRequest, dialogMode, selectedId, invoicesLoading, selectedOrder, dispatchInvoices, invoiceActions.canRecordPayments, onInitialInvoiceOpened]);

  function openNew() {
    setEditingId(undefined); setCustomerSearch(""); setCustomerListOpen(false); setCustomerActiveIndex(-1); setCustomerError(""); setFormError("");
    setDiscountPreview(null);
    const input = { idempotencyKey: crypto.randomUUID(), customerId: "", warehouseId: warehouses[0]?.id || "", orderedOn: today(), lines: [] };
    initialOrderRef.current = JSON.stringify({ ...input, customerSearch: "" });
    setOrderInput(input); setRemovedLine(null); setDialogMode("edit");
  }
  function openEdit(order: SalesOrder) {
    setEditingId(order.id); setCustomerSearch(order.customer.name); setCustomerListOpen(false); setCustomerActiveIndex(-1); setCustomerError(""); setFormError("");
    setDiscountPreview(order.discountPercent === undefined || !order.discountSource ? null : { percent: order.discountPercent, source: order.discountSource });
    const input = { customerId: order.customer.id, warehouseId: order.warehouse.id, orderedOn: order.orderedOn, lines: order.lines.map((line) => ({ productId: line.productId, quantity: line.orderedQuantity, unitPrice: line.unitPrice || "", batchId: line.batchId || "" })) };
    initialOrderRef.current = JSON.stringify({ ...input, customerSearch: order.customer.name });
    setOrderInput(input); setRemovedLine(null); setDialogMode("edit");
  }
  async function closeEditor() {
    if (busy) return;
    if (JSON.stringify({ ...orderInput, customerSearch }) !== initialOrderRef.current && !await confirm({ title: "Discard this sales order?", message: "Your unsaved changes will be lost.", confirmLabel: "Discard changes", danger: true })) return;
    setDialogMode(null);
  }
  function chooseCustomer(customer: Contact) {
    setOrderInput((current) => ({ ...current, customerId: customer.id }));
    const percent = customer.customerDiscountPercent ?? defaultDiscountPercent;
    setDiscountPreview({ percent, source: customer.customerDiscountPercent !== undefined && customer.customerDiscountPercent !== null ? "customer" : Number(percent) > 0 ? "workspace" : "none" });
    setCustomerSearch(customer.name); setCustomerListOpen(false); setCustomerActiveIndex(-1); setCustomerError(""); setFormError("");
  }
  function updateLine(index: number, changes: Partial<SalesLineInput>) {
    setOrderInput((current) => ({ ...current, lines: current.lines.map((line, row) => row === index ? { ...line, ...changes } : line) }));
  }
  function removeLine(index: number) {
    if (!orderInput.lines.length) return;
    window.clearTimeout(undoTimer.current);
    setRemovedLine({ line: orderInput.lines[index], index });
    setOrderInput((current) => ({ ...current, lines: current.lines.filter((_, row) => row !== index) }));
    undoTimer.current = window.setTimeout(() => setRemovedLine(null), 6000);
  }
  function undoRemoveLine() {
    if (!removedLine || orderInput.lines.length >= 100) return;
    window.clearTimeout(undoTimer.current);
    setOrderInput((current) => ({ ...current, lines: [...current.lines.slice(0, removedLine.index), removedLine.line, ...current.lines.slice(removedLine.index)] }));
    setRemovedLine(null);
  }
  function addLine() { setOrderInput((current) => current.lines.length >= 100 ? current : ({ ...current, lines: [...current.lines, emptyLine()] })); }
  function addNextLine(event: KeyboardEvent<HTMLInputElement>, index: number) {
    if (event.key === "Enter" && index === orderInput.lines.length - 1 && orderInput.lines.length < 100) { event.preventDefault(); addLine(); window.setTimeout(() => document.getElementById(`sales-product-${index + 1}`)?.focus(), 0); }
  }
  function changeWarehouse(warehouseId: string) {
    setOrderInput((current) => ({ ...current, warehouseId, lines: current.lines.map((line) => ({ ...line, batchId: "" })) }));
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
    setDispatchInput({ idempotencyKey: crypto.randomUUID(), businessDate: today(), lines: order.lines.filter((line) => Number(line.remainingQuantity) > 0).map((line) => ({ salesOrderLineId: line.id, quantity: line.remainingQuantity })) });
    setFormError(""); setDialogMode("dispatch");
  }
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [setupDispatch, setSetupDispatch] = useState<string>();
  const [invoiceBlocker, setInvoiceBlocker] = useState<AuthError>();
  const [reviewTotal, setReviewTotal] = useState<string>();
  const issueAttempt = useRef<{ idempotencyKey: string; dispatchId: string; issuedOn: string } | undefined>(undefined);

  function startSetup(dispatchId?: string) {
    setFormError("");
    setSetupDispatch(dispatchId);
    setReviewTotal(undefined);
    setDialogMode(dispatchId || !canManageSettings ? "setup-prompt" : "setup-form");
  }

  function showInvoiceBlocker(error: unknown, dispatchId: string) {
    if (!(error instanceof AuthError) ||
        !["invoice_tax_setup_required", "invoice_hsn_required", "invoice_customer_state_required"].includes(error.code)) return false;
    setInvoiceBlocker(error);
    setSetupDispatch(dispatchId);
    setDialogMode("fix-invoice");
    return true;
  }

  async function reviewInvoice(dispatchId: string, amountChanged = false) {
    if (!selectedOrder) return;
    setDialogMode("review");
    setReviewTotal(undefined);
    setBusy(true);
    setFormError("");
    try {
      setReviewTotal(await onPreviewInvoice(selectedOrder.id, {
        idempotencyKey: crypto.randomUUID(), dispatchId, issuedOn: today()
      }));
      if (amountChanged) setFormError("The amount changed. Review the updated total before issuing.");
    } catch (error) {
      if (error instanceof AuthError && error.code === "invoice_profile_incomplete") {
        issueAttempt.current = undefined;
        startSetup(dispatchId);
      }
      else if (!showInvoiceBlocker(error, dispatchId)) setFormError(invoiceErrorMessage(error));
    } finally { setBusy(false); }
  }

  async function requestInvoice(dispatchId: string) {
    if (!selectedOrder) return;
    if (issueAttempt.current?.dispatchId !== dispatchId) {
      issueAttempt.current = { idempotencyKey: crypto.randomUUID(), dispatchId, issuedOn: today() };
    }
    const invoice = await onIssueInvoice(selectedOrder.id, {
      ...issueAttempt.current, expectedTotal: setupDispatch === dispatchId ? reviewTotal : undefined
    });
    issueAttempt.current = undefined;
    setSetupDispatch(undefined);
    setMobilePaymentOpen(false); setDesktopPaymentVisible(true); setSelectedInvoice(invoice); setDispatchInvoices((rows) => rows.map((row) => row.id === dispatchId ? { ...row, missingPriceLines: [], invoice: { id: invoice.id, number: invoice.invoiceNumber, type: invoice.invoiceType, status: invoice.status, total: invoice.totals.total, balanceDue: invoice.totals.balanceDue, paymentStatus: invoice.paymentStatus } } : row)); setDialogMode("invoice");
  }
  async function issueInvoice(dispatchId: string) {
    if (!selectedOrder || busy) return;
    setBusy(true); setFormError("");
    try { await requestInvoice(dispatchId); }
    catch (error) {
      if (error instanceof AuthError && error.code === "invoice_profile_incomplete") {
        issueAttempt.current = undefined;
        startSetup(dispatchId);
      }
      else if (error instanceof AuthError && error.code === "invoice_total_changed") {
        issueAttempt.current = undefined;
        await reviewInvoice(dispatchId, true);

      } else {
        if (error instanceof AuthError && error.status >= 400 && error.status < 500) issueAttempt.current = undefined;
        if (!showInvoiceBlocker(error, dispatchId)) {
          if (dialogMode === "invoice-prices") setDialogMode("detail");
          setFormError(invoiceErrorMessage(error));
        }
      }
    } finally { setBusy(false); }
  }
  const { blocked } = usePlanLimits();
  function beginIssueInvoice(dispatch: DispatchInvoiceRow) {
    setSetupDispatch(undefined);
    if (issueAttempt.current?.dispatchId === dispatch.id) {
      void issueInvoice(dispatch.id);
      return;
    }
    if (blocked("monthlyInvoices")) return;
    if (profileLoaded && !invoiceProfile) {
      startSetup(dispatch.id);
      return;
    }
    continueInvoice(dispatch);
  }

  function continueInvoice(dispatch: DispatchInvoiceRow, review = false) {
    if (dispatch.missingPriceLines.length) {
      setPriceDispatchId(dispatch.id); setInvoicePriceInputs(Object.fromEntries(dispatch.missingPriceLines.map((line) => [line.salesOrderLineId, ""]))); setFormError(""); setDialogMode("invoice-prices");
    } else if (review) void reviewInvoice(dispatch.id);
    else void issueInvoice(dispatch.id);
  }
  async function saveInvoicePrices(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!selectedOrder || busy) return;
    const dispatch = dispatchInvoices.find((row) => row.id === priceDispatchId);
    if (!dispatch?.missingPriceLines.length) { setFormError("Reload this order to check its invoiceable dispatches."); return; }
    const lines = dispatch.missingPriceLines.map((line) => ({ salesOrderLineId: line.salesOrderLineId, unitPrice: invoicePriceInputs[line.salesOrderLineId]?.trim() || "" }));
    if (lines.some((line) => !/^\d{1,10}(?:\.\d{1,4})?$/.test(line.unitPrice))) { setFormError("Enter each unit price using digits and up to four decimal places. Use 0 for a free item."); return; }
    setBusy(true); setFormError("");
    try {
      await onSetLinePrices(selectedOrder.id, { lines });
      setDispatchInvoices(rows => rows.map(row => row.id === priceDispatchId ? { ...row, missingPriceLines: [] } : row));
      if (setupDispatch === priceDispatchId) await reviewInvoice(priceDispatchId);
      else await issueInvoice(priceDispatchId);
    }
    catch (error) { setFormError(invoiceErrorMessage(error)); }
    finally { setBusy(false); }
  }
  async function openInvoice(invoiceId: string, printAfterLoad = false, paymentAfterLoad = false) {
    setBusy(true); setFormError("");
    try { const invoice = await onLoadInvoice(invoiceId); setSelectedInvoice(invoice); setPaymentAmount(""); setPaymentDate(today()); setPaymentReference(""); setMobilePaymentOpen(paymentAfterLoad && window.matchMedia("(max-width: 760px)").matches && invoice.status === "issued" && Number(invoice.totals.balanceDue) > 0); setDesktopPaymentVisible(true); setPrintInvoiceAfterLoad(printAfterLoad); setDialogMode("invoice"); }
    catch (error) { setPrintInvoiceAfterLoad(false); setFormError(invoiceErrorMessage(error)); }
    finally { setBusy(false); }
  }
  function closeMobilePayment() {
    setMobilePaymentOpen(false);
    window.requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLButtonElement>(".invoice-mobile-payment-cta")?.focus());
  }
  function dismissPaymentForm() {
    if (window.matchMedia("(max-width: 760px)").matches) closeMobilePayment();
    else { setDesktopPaymentVisible(false); window.requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLButtonElement>(".invoice-desktop-payment-cta")?.focus()); }
  }
  function trapMobilePaymentFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const elements = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]):not([tabindex="-1"]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])')];
    const first = elements[0]; const last = elements[elements.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  async function savePayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!selectedInvoice || busy) return;
    const amount = paymentAmount.trim();
    if (!/^\d+(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0 || Number(amount) > Number(selectedInvoice.totals.balanceDue)) { setFormError("Enter a payment greater than zero and no more than the remaining balance."); return; }
    setBusy(true); setFormError("");
    try { setSelectedInvoice(await onRecordPayment(selectedInvoice.id, { idempotencyKey: crypto.randomUUID(), amount, method: paymentMethod, paidOn: paymentDate, reference: paymentReference.trim() || undefined })); setPaymentAmount(""); setPaymentReference(""); setMobilePaymentOpen(false); if (onOrderClosed) onReload(); }
    catch (error) { setFormError(invoiceErrorMessage(error)); }
    finally { setBusy(false); }
  }
  async function reversePayment(payment: InvoicePayment) {
    if (!selectedInvoice || busy || payment.status !== "posted") return;
    const reason = await prompt({ title: "Reverse this payment?", message: "The reversal will be recorded in the invoice payment history.", inputLabel: "Reason", placeholder: "Enter the reason for reversal", confirmLabel: "Reverse payment", danger: true });
    if (!reason) return;
    setBusy(true); setFormError("");
    try { setSelectedInvoice(await onReversePayment(selectedInvoice.id, payment.id, reason.trim())); if (onOrderClosed) onReload(); }
    catch (error) { setFormError(invoiceErrorMessage(error)); }
    finally { setBusy(false); }
  }
  let newOrderSetupMessage = "";
  if (!editingId) {
    if (productsLoading && !products.length) newOrderSetupMessage = "Loading the product catalog…";
    else if (!products.length && productsLoadError) newOrderSetupMessage = productsLoadError;
    else if (!products.length && !warehouses.length) newOrderSetupMessage = "Add a product and an active warehouse before creating a sales order.";
    else if (!products.length) newOrderSetupMessage = "Add at least one product before creating a sales order.";
    else if (!warehouses.length) newOrderSetupMessage = "Add an active warehouse before creating a sales order.";
  }

  async function saveOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || newOrderSetupMessage) return;
    const confirmAfterSave = (event.nativeEvent as SubmitEvent).submitter instanceof HTMLButtonElement && (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "confirm";
    if (orderInput.lines.some((line) => line.productId && !line.quantity.trim())) { setFormError("Enter a quantity for each selected product."); return; }
    const lines = orderInput.lines.filter((line) => line.productId && line.quantity.trim());
    if (!orderInput.customerId || !orderInput.warehouseId || !lines.length) { setFormError("Choose a customer, warehouse, and at least one product line."); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(orderInput.orderedOn)) { setFormError("Choose a valid order date."); return; }
    if (lines.length > 100) { setFormError("A sales order can contain at most 100 product lines."); return; }
    for (const line of lines) {
      const product = products.find((item) => item.id === line.productId);
      const quantity = line.quantity.trim(); const price = line.unitPrice?.trim() || "";
      if (!product || !/^\d{1,12}(?:\.\d{1,3})?$/.test(quantity) || Number(quantity) <= 0) { setFormError("Enter a positive quantity with up to three decimal places for each product."); return; }
      if (!["Kg", "Gram", "Litre", "Meter"].includes(product.unit) && !Number.isInteger(Number(quantity))) { setFormError(`${product.name} is sold in whole ${product.unit.toLowerCase()} units.`); return; }
      if (price && !/^\d{1,10}(?:\.\d{1,4})?$/.test(price)) { setFormError("Enter each unit price with up to four decimal places."); return; }
    }
    setBusy(true); setFormError("");
    try {
      const saved = await onSaveOrder({ ...orderInput, lines: lines.map((line) => ({ ...line, batchId: line.batchId || null, unitPrice: line.unitPrice?.trim() || null })) }, editingId);
      initialOrderRef.current = JSON.stringify({ ...orderInput, customerSearch });
      if (confirmAfterSave) await onSetStatus(saved.id, "confirmed");
      setDialogMode(null); onReload();
    }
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
  const selectedCustomer = customers.find((customer) => customer.id === orderInput.customerId);
  const orderTotals = salesTotalsPreview(orderInput.lines, products, discountPreview?.percent || "0", selectedCustomer?.address?.stateCode, invoiceProfile);
  const hasSalesFilters = Boolean(filters.q) || filters.status !== "all";
  const statuses: Exclude<SalesFilters["status"], "all">[] = ["open", "draft", "confirmed", "partially_dispatched", "closed", "cancelled"];

  return <>
    {!onOrderClosed && <>
    <div className="dash-page-heading sales-heading"><div><p className="dash-eyebrow">CUSTOMER WORKFLOW</p><h1>Sales</h1><p>Reserve stock for customer orders and record each dispatch.</p></div><div className="product-heading-actions sales-heading-actions">{csvActions}<Button type="button" variant="outline" className={`sales-filter-toggle${mobileFiltersOpen ? " is-open" : ""}`} onClick={() => setMobileFiltersOpen((open) => !open)} aria-label={mobileFiltersOpen ? "Close sales filters" : "Filter sales orders"} title={mobileFiltersOpen ? "Close sales filters" : "Filter sales orders"} aria-expanded={mobileFiltersOpen} aria-controls="sales-filters">{mobileFiltersOpen ? <X size={17} /> : <Filter size={17} />}{(filters.status !== "all" || searchQuery.trim()) && <span className="sales-filter-indicator" aria-hidden="true" />}</Button>{canCreate && <Button type="button" className="sales-new-action" onClick={openNew} aria-label="New sales order" title="New sales order"><Plus size={17} /><span>New sales order</span></Button>}</div></div>
    {canReadInvoices && profileLoaded && !invoiceProfile && !bannerDismissed && <aside className="invoice-setup-banner">
      <div><strong>Complete your invoice setup</strong><p>{canManageSettings ? "Add your business details to start issuing invoices." : "Ask your workspace administrator to add invoice details."}</p></div>
      {canManageSettings && <Button onClick={() => startSetup()}>Set up now</Button>}
      <Button variant="ghost" aria-label="Dismiss invoice setup reminder" onClick={() => setBannerDismissed(true)}><X size={16} /></Button>
    </aside>}
    <div id="sales-filters" className={`sales-filters${mobileFiltersOpen ? " is-open" : ""}`}><label><span>Status</span><select value={filters.status} onChange={(event) => onFilter({ ...filters, status: event.target.value as SalesFilters["status"], offset: 0 })}><option value="all">All orders</option>{statuses.map((status) => <option key={status} value={status}>{status === "open" ? "Open orders" : displayStatus(status)}</option>)}</select></label><div className="sales-search"><Search size={15} aria-hidden="true" /><Input id="sales-search" maxLength={100} aria-label={canReadInvoices ? "Search invoices, orders, or customers" : "Search orders or customers"} autoComplete="off" placeholder={canReadInvoices ? "Search invoice, order number, or customer" : "Search order number or customer"} value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} />{searchQuery && <Button variant="unstyled" type="button" aria-label="Clear sales search" onClick={() => setSearchQuery("")}><X size={14} /></Button>}</div><span className="sales-count">{total} {total === 1 ? "order" : "orders"}</span></div>
    {loadError ? <section className="dash-card product-no-results" role="alert"><h2>Could not load sales</h2><p>{loadError}</p><Button variant="ghost" onClick={onReload}>Try again</Button></section> : loading ? <ContentSkeleton label="Loading sales orders" layout="table" rows={5} /> : orders.length === 0 ? <section className="dash-card sales-empty"><Truck size={29} /><h2>{hasSalesFilters ? "No matching sales orders" : "No sales orders yet"}</h2><p>{hasSalesFilters ? "Try another search term or status filter." : "Start a customer order to reserve stock and prepare dispatches."}</p>{canCreate && !hasSalesFilters && <Button type="button" onClick={openNew}><Plus size={15} />Create sales order</Button>}</section> : <>
      <section className="sales-list" aria-label="Sales orders">{orders.map((order) => <article className="dash-card sales-card" key={order.id}>
        <div className="sales-card-icon"><Package size={17} /></div><div className="sales-card-main"><strong>{order.orderNumber}</strong><span>{order.customer.name}</span></div>
        <div className="sales-card-location"><span>{order.warehouse.name}</span><small>{order.lineCount} {order.lineCount === 1 ? "line" : "lines"} · {order.orderedOn}</small></div>
        <span className={`sales-status is-${order.status}`}>{displayStatus(order.status)}</span><Button variant="ghost" onClick={() => openDetail(order.id)}><Eye size={14} />View</Button>
      </article>)}</section>
      <div className="sales-pagination"><span>{start}–{end} of {total}</span><Button variant="ghost" disabled={filters.offset === 0} onClick={() => onFilter({ ...filters, offset: Math.max(0, filters.offset - filters.limit) })}><ChevronLeft size={14} />Previous</Button><Button variant="ghost" disabled={filters.offset + filters.limit >= total} onClick={() => onFilter({ ...filters, offset: filters.offset + filters.limit })}>Next<ChevronRight size={14} /></Button></div>
    </>}

    </>}
    <dialog ref={dialogRef} className={`product-dialog sales-dialog${dialogMode === "edit" ? " sales-entry-dialog" : ""}`} aria-labelledby="sales-dialog-title" onCancel={(event) => { event.preventDefault(); if (busy) return; if (mobilePaymentOpen) closeMobilePayment(); else if (dialogMode === "edit") void closeEditor(); else setDialogMode(null); }} onClose={() => { setDialogMode(null); onOrderClosed?.(); }}>
      {dialogMode === "edit" && <form className="product-dialog-form sales-entry-form" onSubmit={saveOrder}>
        <header className="product-dialog-header sales-entry-titlebar"><Button variant="unstyled" type="button" className="sales-mobile-back" aria-label="Back to sales" onClick={() => void closeEditor()}><ChevronLeft size={21} /></Button><div className="sales-title-copy"><h2 id="sales-dialog-title" tabIndex={-1} data-dialog-initial-focus>{editingId ? "Edit draft order" : "New sales order"}</h2><small className="sales-mobile-date">{orderInput.orderedOn}</small><p>Choose a customer and items. Stock is checked when you confirm.</p></div>{(JSON.stringify({ ...orderInput, customerSearch }) !== initialOrderRef.current || editingId) && <div className="sales-entry-window-state">{JSON.stringify({ ...orderInput, customerSearch }) !== initialOrderRef.current ? <span>Unsaved</span> : <span>Saved draft</span>}<small>{orderInput.orderedOn}</small></div>}</header>
        <div className="sales-entry-layout">
          <main className="sales-entry-main">
            {newOrderSetupMessage && <p className="sales-order-setup-note" role="status">{newOrderSetupMessage}</p>}
            <section className="sales-entry-section"><div className="sales-entry-section-heading"><div><h3>Customer and order</h3></div></div>
              <div className="sales-entry-fields">
                <div className="product-field sales-customer-field"><Label htmlFor="sales-customer-search">Customer <span aria-hidden="true">*</span></Label><div className="sales-customer-combobox" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setCustomerListOpen(false); setCustomerActiveIndex(-1); } }}>
                  <div className="sales-customer-control"><Search size={15} aria-hidden="true" /><Input id="sales-customer-search" autoComplete="off" placeholder="Search by customer name" value={customerSearch} role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded={customerListOpen} aria-controls="sales-customer-menu" aria-activedescendant={customerListOpen && !customerLoading && !customerError && customers[customerActiveIndex] ? `sales-customer-option-${customers[customerActiveIndex].id}` : undefined} aria-required="true" aria-invalid={Boolean(formError && !orderInput.customerId)} onFocus={() => setCustomerListOpen(true)} onKeyDown={handleCustomerKeyDown} onChange={(event) => { setCustomerSearch(event.target.value); setOrderInput((current) => ({ ...current, customerId: "" })); setDiscountPreview(null); setCustomerListOpen(true); setCustomerActiveIndex(-1); setCustomerError(""); setFormError(""); }} />
                    {customerSearch && <Button variant="unstyled" type="button" className="sales-customer-toggle" aria-label="Clear customer search" title="Clear customer" onClick={() => { setCustomerSearch(""); setOrderInput((current) => ({ ...current, customerId: "" })); setDiscountPreview(null); setCustomerListOpen(true); setCustomerActiveIndex(-1); }}><X size={14} aria-hidden="true" /></Button>}</div>
                  {!orderInput.customerId && <small className="sales-customer-search-hint">Browse recent customers or type a name or mobile number.</small>}
                  <div id="sales-customer-menu" className="sales-customer-menu" hidden={!customerListOpen}>{customerListOpen && (customerLoading ? <ContentSkeleton label="Searching customers" layout="list" rows={2} /> : customerError ? <div className="sales-customer-message" role="alert">{customerError} <Button variant="unstyled" type="button" onClick={() => setCustomerRetry((attempt) => attempt + 1)}>Try again</Button></div> : customers.length ? <div id="sales-customer-options" role="listbox" aria-label={customerSearch.trim() ? "Matching customers" : "Recent customers"}>{customers.map((customer, index) => <div id={`sales-customer-option-${customer.id}`} key={customer.id} role="option" aria-selected={orderInput.customerId === customer.id} className={`sales-customer-option${index === customerActiveIndex ? " is-active" : ""}`} onPointerDown={(event) => event.preventDefault()} onClick={() => chooseCustomer(customer)}><strong>{customer.name}</strong>{customer.mobile && <small>{customer.mobile}</small>}</div>)}</div> : <div className="sales-customer-message" role="status">No matching customers. Add customers in Contacts.</div>)}</div>
                  {customerError && !customerListOpen && <p className="product-error" role="alert">{customerError}</p>}
                  </div>
                </div>
                <div className="product-field"><Label htmlFor="sales-warehouse">Dispatch from <span aria-hidden="true">*</span></Label><select id="sales-warehouse" value={orderInput.warehouseId} aria-invalid={Boolean(formError && !orderInput.warehouseId)} onChange={(event) => changeWarehouse(event.target.value)}><option value="">Choose warehouse</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.branchName} · {warehouse.name}</option>)}</select>{formError && !orderInput.warehouseId && <small className="sales-field-error">Choose a dispatch warehouse.</small>}</div>
                <div className="product-field"><Label htmlFor="sales-ordered-on">Order date <span aria-hidden="true">*</span></Label><Input id="sales-ordered-on" type="date" value={orderInput.orderedOn} aria-invalid={Boolean(formError && !orderInput.orderedOn)} onChange={(event) => setOrderInput((current) => ({ ...current, orderedOn: event.target.value }))} />{formError && !orderInput.orderedOn && <small className="sales-field-error">Choose an order date.</small>}</div>
              </div>
              {formError && !orderInput.customerId && <small className="sales-field-error" role="alert">Choose a customer from the search results.</small>}
              {orderInput.customerId && selectedCustomer && <div className="sales-selected-customer">
                <div className="sales-customer-card-icon"><UserRound size={17} /></div>
                <div className="sales-customer-card-main"><strong>{selectedCustomer.name}</strong>{selectedCustomer.mobile && <span className="sales-customer-phone"><Phone size={13} />{selectedCustomer.mobile}</span>}
                  {selectedCustomer.address && <details className="sales-customer-address"><summary><span className="address-show">Show address</span><span className="address-hide">Hide address</span></summary><div><MapPin size={13} /><span>{[selectedCustomer.address.address, selectedCustomer.address.city, selectedCustomer.address.state, selectedCustomer.address.postalCode].filter(Boolean).join(", ")}</span></div>{selectedCustomer.email && <p>{selectedCustomer.email}</p>}</details>}
                  {!selectedCustomer.address && selectedCustomer.email && <span>{selectedCustomer.email}</span>}
                </div>
                <span className="sales-customer-discount">{discountPreview?.source === "customer" ? `${discountPreview.percent}% customer discount` : discountPreview?.source === "workspace" ? `${discountPreview.percent}% workspace discount` : "No discount"}</span>
              </div>}
            </section>

            <section className="sales-entry-section sales-items-section"><div className="sales-entry-section-heading"><div><h3>Items</h3><p>Choose products, available stock, quantities, and unit prices. Batch selection appears for tracked products.</p></div></div>
              <div className="sales-line-heading"><Button type="button" variant="ghost" className="sales-add-line" disabled={orderInput.lines.length >= 100} onClick={addLine}><Plus size={14} />Add item</Button></div>
              {salesStockLoading && <ContentSkeleton label="Loading warehouse batches and stock" layout="list" rows={2} />}
              {salesStockError && <p className="sales-stock-message is-error" role="alert"><AlertCircle size={14} />{salesStockError}<Button variant="unstyled" type="button" onClick={() => setSalesStockRetry((attempt) => attempt + 1)}>Retry</Button></p>}
              {!orderInput.lines.length && <div className="sales-empty-lines"><span className="sales-empty-icon"><Package size={18} /></span><strong>No items yet</strong><p>Add products to this order. Stock availability appears as you add each item.</p><Button type="button" onClick={addLine}><Plus size={14} />Add first item</Button></div>}
              <div className="sales-order-lines">{orderInput.lines.map((line, index) => {
                const product = products.find((item) => item.id === line.productId);
                const productStock = stockSnapshot?.rows.filter((row) => row.productId === line.productId) ?? [];
                const batches = productStock.filter((row) => row.batchId && (row.batchActive !== false && !isDateExpired(row.expiresAt) || row.batchId === line.batchId));
                const selectedBatch = batches.find((row) => row.batchId === line.batchId);
                const simpleStock = productStock.find((row) => !row.batchId);
                const available = (row: typeof productStock[number]) => row.availableQuantity ?? Math.max(0, row.quantity - (row.reservedQuantity ?? 0));
                const availableQuantity = product?.trackBatches ? (selectedBatch ? available(selectedBatch) : batches.reduce((sum, batch) => sum + available(batch), 0)) : simpleStock ? available(simpleStock) : 0;
                const requestedQuantity = Number(line.quantity) || 0;
                const listPrice = selectedBatch?.mrp ?? simpleStock?.mrp;
                const lineTotal = parseScaled(line.quantity, 3) !== null && parseScaled(line.unitPrice || "", 4) !== null ? roundedDivide(parseScaled(line.quantity, 3)! * parseScaled(line.unitPrice || "", 4)!, 100_000n) : null;
                const wholeUnits = product ? !["Kg", "Gram", "Litre", "Meter"].includes(product.unit) : false;
                const usedProductIds = orderInput.lines.filter((_, row) => row !== index).map((item) => item.productId).filter(Boolean);
                return <article className="sales-order-line" key={`${index}:${line.productId}`}>
                  <div className="sales-line-number">{String(index + 1).padStart(2, "0")}</div>
                  <div className={`sales-line-fields${product?.trackBatches ? " has-batch" : ""}`}>
                    <div className="product-field sales-product-choice"><Label htmlFor={`sales-product-${index}`}>Product</Label><SalesProductPicker index={index} product={product} products={products} usedProductIds={usedProductIds} invalid={Boolean(formError && !line.productId)} onChoose={(item) => updateLine(index, { productId: item.id, quantity: "", unitPrice: "", batchId: "" })} />{product && <small className="sales-product-unit">{product.categoryName ? `${product.parentCategoryName ? `${product.parentCategoryName} › ` : ""}${product.categoryName} · ` : ""}SKU {product.sku} · {product.unit}{product.taxTreatment === "taxable" && product.gstRate !== undefined ? ` · GST ${product.gstRate}%` : ""}</small>}</div>
                    {product?.trackBatches && <div className="product-field sales-batch-choice"><Label htmlFor={`sales-batch-${index}`}>Batch</Label><select id={`sales-batch-${index}`} value={line.batchId || ""} disabled={salesStockLoading} onChange={(event) => updateLine(index, { batchId: event.target.value })}><option value="">{salesStockLoading ? "Select batch" : salesStockError ? "Automatic FEFO (stock unavailable)" : "Automatic FEFO allocation"}</option>{batches.map((batch) => <option key={batch.batchId} value={batch.batchId} disabled={available(batch) <= 0 || batch.batchActive === false || isDateExpired(batch.expiresAt)}>{batch.batchNumber || "Unnamed batch"} · {quantityText(available(batch))} {product.unit} available{batch.expiresAt ? ` · exp ${batch.expiresAt}` : ""}</option>)}</select>{!salesStockLoading && stockSnapshot && batches.length === 0 && <small className="sales-stock-warning">No active, unexpired batches here. Stock is checked when confirming.</small>}</div>}
                    <div className="product-field sales-quantity-field"><Label htmlFor={`sales-quantity-${index}`}>Quantity</Label><div className="sales-input-with-unit"><Input id={`sales-quantity-${index}`} type="number" inputMode={wholeUnits ? "numeric" : "decimal"} min={wholeUnits ? "1" : "0.001"} step={wholeUnits ? "1" : "0.001"} value={line.quantity} onKeyDown={!canReadPrices ? (event) => addNextLine(event, index) : undefined} onChange={(event) => updateLine(index, { quantity: event.target.value })} placeholder="0" /><span>{product?.unit || "unit"}</span></div>{product && <small className={`sales-quantity-stock${requestedQuantity > availableQuantity && stockSnapshot ? " is-warning" : ""}`} role={requestedQuantity > availableQuantity && stockSnapshot ? "alert" : undefined}>{salesStockLoading ? <Skeleton className="ui-stock-availability-placeholder" /> : stockSnapshot ? `${quantityText(availableQuantity)} ${product.unit} available${requestedQuantity > availableQuantity ? ` · short by ${quantityText(requestedQuantity - availableQuantity)}` : ""}` : "Stock availability is checked when confirming."}</small>}</div>
                    {canReadPrices && <div className="product-field sales-price-field"><Label htmlFor={`sales-price-${index}`}>Unit price</Label><div className="sales-input-with-unit"><span>₹</span><Input id={`sales-price-${index}`} type="number" min="0" max="9999999999.9999" step="0.0001" value={line.unitPrice || ""} onKeyDown={(event) => addNextLine(event, index)} onChange={(event) => updateLine(index, { unitPrice: event.target.value })} placeholder="0.00" /></div>{listPrice !== undefined && Number(line.unitPrice) !== listPrice && <small className="sales-list-price-hint">List price {money(listPrice)}</small>}</div>}
                  </div>
                  <div className="sales-line-actions">{product && <strong className="sales-line-total">{lineTotal === null ? "—" : moneyMinor(lineTotal)}</strong>}<Button variant="unstyled" type="button" className="sales-remove-line" aria-label={`Remove ${product?.name || "item"}`} title="Remove item" onClick={() => removeLine(index)}><Trash2 size={16} /></Button></div>
                </article>;
              })}</div>
              {removedLine && <div className="sales-undo-toast" role="status">Item removed <Button variant="unstyled" type="button" onClick={undoRemoveLine}><Undo2 size={14} />Undo</Button></div>}
              {formError && <p className="sales-order-error" role="alert"><AlertCircle size={15} />{formError}</p>}
            </section>
          </main>

          <aside className="sales-entry-summary">
            <div className="sales-summary-heading"><span><Receipt size={17} /></span><div><h3>Order summary</h3><p>Live estimate</p></div></div>
            <div className="sales-summary-mobile-bar">
              <div className="sales-summary-mobile-meta"><span>{orderInput.lines.filter((line) => line.productId).length} {orderInput.lines.filter((line) => line.productId).length === 1 ? "item" : "items"}</span>
                {canReadPrices && <div className="sales-summary-total" aria-live="polite" aria-atomic="true"><span>{orderTotals.total === null && orderTotals.taxSetupMissing ? "Total before tax" : "Estimated total incl. tax"}</span><strong>{orderTotals.total === null && orderTotals.taxSetupMissing && !orderTotals.missingInputs ? moneyMinor(orderTotals.taxable) : orderTotals.total === null ? "—" : moneyMinor(orderTotals.total)}</strong></div>}
              </div>
              <details ref={summaryDetailsRef} className="sales-summary-details"><summary><span>Order details</span><ChevronRight size={14} /></summary><div className="sales-summary-breakdown">
                <div className="sales-summary-customer"><small>CUSTOMER</small><strong>{selectedCustomer?.name || customerSearch || "Choose a customer"}</strong>{selectedCustomer?.mobile && <span>{selectedCustomer.mobile}</span>}{orderInput.warehouseId && <span><Warehouse size={13} />{warehouses.find((warehouse) => warehouse.id === orderInput.warehouseId)?.name}</span>}</div>
                {canReadPrices ? <><div className="sales-summary-lines" aria-live="polite" aria-atomic="true"><span>Subtotal <strong>{moneyMinor(orderTotals.subtotal)}</strong></span>{orderTotals.discount > 0n && <span>Discount {discountPreview?.percent ? `(${discountPreview.percent}%)` : ""}<strong className="sales-summary-discount">−{moneyMinor(orderTotals.discount)}</strong></span>}<span>Taxable value <strong>{moneyMinor(orderTotals.taxable)}</strong></span>{orderTotals.cgst + orderTotals.sgst > 0n && <span>CGST · SGST <strong>{moneyMinor(orderTotals.cgst + orderTotals.sgst)}</strong></span>}{orderTotals.igst > 0n && <span>IGST <strong>{moneyMinor(orderTotals.igst)}</strong></span>}{orderTotals.cess > 0n && <span>Cess <strong>{moneyMinor(orderTotals.cess)}</strong></span>}</div>
                  {orderTotals.missingInputs && <p className="sales-summary-note">Enter a quantity and unit price for every item to calculate the total.</p>}
                  {orderTotals.taxSetupMissing && <p className="sales-summary-note is-warning"><AlertCircle size={14} />Tax estimate needs a configured invoice profile, product tax settings, and customer state when GST applies.</p>}
                </> : <p className="sales-summary-note">Price and tax totals are hidden for your account.</p>}
                <div className="sales-summary-footnote"><Check size={14} /><span>Stock is checked again when the order is confirmed. This draft does not reserve stock.</span></div>
              </div></details>
            </div>
          </aside>
        </div>
        <footer className="product-dialog-actions sales-entry-footer"><span>{JSON.stringify({ ...orderInput, customerSearch }) !== initialOrderRef.current ? <><FileText size={15} />Changes not saved yet</> : editingId ? <><FileText size={15} />Saved draft</> : null}</span><div><Button className="sales-mobile-cancel" type="button" variant="ghost" disabled={busy} onClick={() => void closeEditor()}>Cancel</Button><Button type="submit" name="sales-action" value="draft" variant="ghost" disabled={busy || Boolean(newOrderSetupMessage)}>{busy ? "Saving…" : "Save draft"}</Button>{canConfirm && <Button type="submit" name="sales-action" value="confirm" disabled={busy || Boolean(newOrderSetupMessage)}>{busy ? <><LoaderCircle size={15} />Saving…</> : <><Check size={15} />Save &amp; confirm</>}</Button>}</div></footer>
      </form>}

      {dialogMode === "detail" && <div className="product-dialog-form sales-order-detail"><header className="product-dialog-header sales-order-detail-header"><div><div className="sales-order-title"><h2 id="sales-dialog-title">{selectedOrder?.orderNumber || "Sales order"}</h2>{selectedOrder && <span className={`sales-status is-${selectedOrder.status}`}>{displayStatus(selectedOrder.status)}</span>}</div>{selectedOrder && <p>{selectedOrder.customer.name} · {selectedOrder.warehouse.name}<br />Ordered {selectedOrder.orderedOn}</p>}</div><Button variant="unstyled" type="button" className="product-dialog-close" aria-label="Close sales order" onClick={() => setDialogMode(null)}><X size={16} /></Button></header>
        <div className="product-dialog-body sales-detail-body">{detailLoading ? <ContentSkeleton label="Loading sales order" layout="form" rows={4} /> : formError ? <div className="product-error" role="alert">{formError}<Button type="button" variant="ghost" onClick={() => selectedId && openDetail(selectedId)}>Try again</Button></div> : selectedOrder && <>
          {(() => { const ordered = selectedOrder.lines.reduce((sum, line) => sum + Number(line.orderedQuantity), 0); const dispatched = selectedOrder.lines.reduce((sum, line) => sum + Number(line.dispatchedQuantity), 0); const value = selectedOrder.lines.reduce((sum, line) => sum + Number(line.lineNetAmount ?? 0), 0); const valueAvailable = selectedOrder.canReadPrices && selectedOrder.lines.every((line) => line.lineNetAmount !== undefined); return <div className="sales-detail-stats"><div><span>Ordered</span><strong>{quantityText(ordered)} pcs</strong></div><div><span>Dispatched</span><strong>{quantityText(dispatched)} pcs</strong></div><div><span>Pending</span><strong>{quantityText(Math.max(0, ordered - dispatched))} pcs</strong></div><div><span>Order value</span><strong>{valueAvailable ? money(value) : "—"}</strong></div></div>; })()}
          {selectedOrder.canReadPrices && selectedOrder.discountPercent !== undefined && <p className="sales-discount-note">{selectedOrder.discountPercent}% {selectedOrder.discountSource === "customer" ? "customer discount" : selectedOrder.discountSource === "workspace" ? "workspace default discount" : "discount"} saved on this order.</p>}
          <section className="sales-detail-items"><h3>Items</h3><div className="sales-detail-lines"><div className="sales-detail-table-head"><span>Product</span><span>Qty</span>{selectedOrder.canReadPrices && <><span>Unit price</span><span>Discount</span><span>Amount</span></>}</div>{selectedOrder.lines.map((line) => {
            const quantity = Number(line.orderedQuantity) || 0;
            const discountEach = quantity > 0 ? Number(line.discountAmount ?? 0) / quantity : 0;
            return <div className="sales-detail-line" key={line.id}><div><strong>{line.name}</strong><small>{line.sku} · {line.unit}{line.trackBatches ? " · batch tracked" : ""}</small></div><span>{quantityText(quantity)}</span>{selectedOrder.canReadPrices && <><span>{line.unitPrice === undefined ? "—" : money(line.unitPrice)}</span><span>{discountEach > 0 ? `−${money(discountEach)}${Number(selectedOrder.discountPercent) > 0 ? ` (${selectedOrder.discountPercent}%)` : ""}` : "—"}</span><strong>{line.lineNetAmount === undefined ? "—" : money(line.lineNetAmount)}</strong></>}</div>;
          })}{selectedOrder.canReadPrices && <div className="sales-detail-lines-total"><span>Total (before tax)</span><strong>{selectedOrder.lines.every((line) => line.lineNetAmount !== undefined) ? money(selectedOrder.lines.reduce((sum, line) => sum + Number(line.lineNetAmount), 0)) : "—"}</strong></div>}</div></section>
          {selectedOrder.dispatches.length > 0 && <section className="sales-dispatch-history"><h3>Dispatches and invoices</h3>{invoicesLoading ? <ContentSkeleton label="Loading invoices" layout="list" rows={2} /> : selectedOrder.dispatches.map((dispatch) => { const invoiceRow = dispatchInvoices.find((row) => row.id === dispatch.id); return <div className="sales-dispatch-invoice-row" key={dispatch.id}><div><strong>{dispatch.documentNumber}</strong><span>{dispatch.businessDate} · {dispatch.totalQuantity} units</span></div>{invoiceRow?.invoice ? <><span className={`sales-status is-${invoiceRow.invoice.paymentStatus}`}>{invoiceRow.invoice.paymentStatus === "paid" ? "Paid" : `${invoiceRow.invoice.paymentStatus.replaceAll("_", " ")} · ${money(invoiceRow.invoice.balanceDue)}`}</span><Button type="button" variant="ghost" disabled={busy} onClick={() => void openInvoice(invoiceRow.invoice!.id)}><Eye size={14} />View invoice</Button></> : invoiceActions.canIssue ? <Button type="button" disabled={busy} onClick={() => invoiceRow && beginIssueInvoice(invoiceRow)}>Issue invoice</Button> : <span>Invoice unavailable</span>}</div>; })}</section>}
          <div className="sales-detail-actions">{selectedOrder.status === "draft" && canCreate && <Button type="button" variant="ghost" disabled={busy} onClick={() => openEdit(selectedOrder)}><Pencil size={14} />Edit draft</Button>}{selectedOrder.status === "draft" && canConfirm && <Button type="button" disabled={busy} onClick={() => void runStatus("confirmed")}>Confirm and reserve</Button>}{["confirmed", "partially_dispatched"].includes(selectedOrder.status) && canDispatch && <Button type="button" disabled={busy} onClick={() => openDispatch(selectedOrder)}><Truck size={14} />Record dispatch</Button>}{["draft", "confirmed"].includes(selectedOrder.status) && canConfirm && <Button type="button" variant="ghost" disabled={busy} onClick={() => void runStatus("cancelled")}>Cancel order</Button>}{selectedOrder.status === "partially_dispatched" && canConfirm && <Button type="button" variant="ghost" disabled={busy} onClick={() => void runStatus("closed")}>Close remaining</Button>}</div>
        </>}</div><footer className="product-dialog-actions sales-order-detail-footer">{dispatchInvoices.find((row) => (!onOrderClosed || row.invoice?.id === initialInvoiceRequest?.invoiceId) && row.invoice?.status === "issued")?.invoice && <Button type="button" variant="ghost" disabled={busy} onClick={() => { const invoice = dispatchInvoices.find((row) => (!onOrderClosed || row.invoice?.id === initialInvoiceRequest?.invoiceId) && row.invoice?.status === "issued")?.invoice; if (invoice) void openInvoice(invoice.id, true); }}><Printer size={14} />Print invoice</Button>}{selectedOrder && invoiceActions.canRecordPayments && dispatchInvoices.find((row) => (!onOrderClosed || row.invoice?.id === initialInvoiceRequest?.invoiceId) && row.invoice?.status === "issued" && Number(row.invoice.balanceDue) > 0)?.invoice && <Button type="button" onClick={() => { const invoice = dispatchInvoices.find((row) => (!onOrderClosed || row.invoice?.id === initialInvoiceRequest?.invoiceId) && row.invoice?.status === "issued" && Number(row.invoice.balanceDue) > 0)?.invoice; if (invoice) void openInvoice(invoice.id); }}>Record payment</Button>}<Button type="button" variant="ghost" onClick={() => setDialogMode(null)}>Done</Button></footer>
      </div>}

      {dialogMode === "dispatch" && selectedOrder && <form className="product-dialog-form" onSubmit={postDispatch}><header className="product-dialog-header"><div><p className="dash-eyebrow">STOCK DISPATCH</p><h2 id="sales-dialog-title">{selectedOrder.orderNumber}</h2><p>Quantities start at the remaining amounts. Edit them for a partial dispatch or clear a quantity to skip that item. Reserved batches are allocated by earliest expiry.</p></div></header>
        <div className="product-dialog-body sales-form-body"><div className="sales-form-grid"><div className="product-field"><Label htmlFor="dispatch-date">Dispatch date</Label><Input id="dispatch-date" type="date" required value={dispatchInput.businessDate} onChange={(event) => setDispatchInput({ ...dispatchInput, businessDate: event.target.value })} /></div></div>
          {dispatchInput.lines.map((line, index) => { const orderLine = selectedOrder.lines.find((item) => item.id === line.salesOrderLineId)!; const wholeQuantity = !["Kg", "Gram", "Litre", "Meter"].includes(orderLine.unit); return <div className="sales-dispatch-line" key={line.salesOrderLineId}><div><strong>{orderLine.name}</strong><small>{orderLine.sku} · {orderLine.remainingQuantity} remaining{orderLine.trackBatches ? " · reserved by batch" : ""}</small></div><div className="product-field"><Label htmlFor={`dispatch-quantity-${index}`}>Dispatch quantity</Label><Input id={`dispatch-quantity-${index}`} type="number" inputMode={wholeQuantity ? "numeric" : "decimal"} min={wholeQuantity ? "1" : "0.001"} max={orderLine.remainingQuantity} step={wholeQuantity ? "1" : "0.001"} value={line.quantity} onChange={(event) => setDispatchInput((current) => ({ ...current, lines: current.lines.map((item, row) => row === index ? { ...item, quantity: event.target.value } : item) }))} /></div></div>; })}
          {formError && <p className="product-error" role="alert">{formError}</p>}
        </div><footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={() => setDialogMode("detail")}>Back</Button><Button type="submit" disabled={busy}>{busy ? "Posting…" : "Post dispatch"}</Button></footer>
      </form>}

      {dialogMode === "fix-invoice" && invoiceBlocker && selectedOrder && setupDispatch && <InvoiceBlocker
        key={invoiceBlocker.fields.productId ?? selectedOrder.customer.id}
        tenantId={tenantId} blocker={invoiceBlocker} customer={selectedOrder.customer}
        product={products.find(product => product.id === invoiceBlocker.fields.productId)}
        canEditCustomer={canEditInvoiceCustomer} canEditProduct={canEditInvoiceProduct}
        onBusy={setBusy} onCancel={() => { setFormError(""); setDialogMode("detail"); }}
        onProductSaved={onInvoiceProductSaved} onContinue={() => void reviewInvoice(setupDispatch)} />}
      {dialogMode === "setup-form" && <div className="product-dialog-form invoice-setup-form">
        <Button className="product-dialog-close" variant="unstyled" aria-label="Close invoice setup" disabled={busy} onClick={() => setDialogMode(null)}><X size={18} /></Button>
        <InvoiceSettings tenantId={tenantId} setup={{
          name: businessName, onSaving: setBusy,
          onCancel: () => setDialogMode(setupDispatch ? "detail" : null),
          onSaved: profile => {
            onProfileSaved(profile);
            const dispatch = dispatchInvoices.find(row => row.id === setupDispatch);
            if (dispatch) continueInvoice(dispatch, true);
            else setDialogMode(setupDispatch ? "detail" : null);
          }
        }} />
      </div>}
      {(dialogMode === "setup-prompt" || dialogMode === "review") && <div className="product-dialog-form invoice-setup">
        <header className="product-dialog-header">
          <h2 id="sales-dialog-title">{dialogMode === "review" ? "Review invoice" : "Set up your first invoice"}</h2>
          <Button variant="unstyled" className="product-dialog-close" aria-label="Close" disabled={busy} onClick={() => setDialogMode(null)}><X size={18} /></Button>
        </header>
        <div className="product-dialog-body">
          {dialogMode === "setup-prompt" ? <>
            <p>{canManageSettings ? "Add your business details once to start issuing invoices." : "Ask your workspace administrator to complete Invoice details in Settings."}</p>
            {setupDispatch && <p><Check size={16} /> Your sales order is saved.</p>}
          </> : <>
            <p>{selectedOrder?.customer.name} ? {selectedOrder?.orderNumber}</p>
            <p>{dispatchInvoices.find(row => row.id === setupDispatch)?.number}</p>
            {busy && !reviewTotal ? <p role="status">Calculating invoice total?</p> : reviewTotal && <strong>Invoice amount {money(reviewTotal)}</strong>}
          </>}
          {formError && <p className="product-error" role="alert">{formError}</p>}
        </div>
        <footer className="product-dialog-actions">
          <Button variant="ghost" disabled={busy} onClick={() => { setFormError(""); setDialogMode(setupDispatch ? "detail" : null); }}>{dialogMode === "review" ? "Back to order" : "Later"}</Button>
          {dialogMode === "setup-prompt" ? canManageSettings && <Button onClick={() => setDialogMode("setup-form")}>Set up invoice details</Button>
            : setupDispatch && <Button disabled={busy} onClick={() => reviewTotal ? void issueInvoice(setupDispatch) : void reviewInvoice(setupDispatch)}>
              {busy ? "Please wait?" : reviewTotal ? "Issue invoice" : "Retry calculation"}
            </Button>}
        </footer>
      </div>}
      {dialogMode === "invoice-prices" && selectedOrder && <form className="product-dialog-form" onSubmit={saveInvoicePrices}><header className="product-dialog-header"><div><p className="dash-eyebrow">INVOICE SETUP</p><h2 id="sales-dialog-title">Add missing sale prices</h2><p>These prices will be saved to the order and used to calculate this invoice.</p></div></header><div className="product-dialog-body invoice-price-body"><p>Enter the agreed unit price for each dispatched item. Saved prices cannot be changed; use <strong>0</strong> for a free item.</p>{dispatchInvoices.find((row) => row.id === priceDispatchId)?.missingPriceLines.map((line) => <div className="invoice-price-line" key={line.salesOrderLineId}><div><strong>{line.name}</strong><small>{line.sku} · {Number(line.quantity).toLocaleString("en-IN")} {line.unit}</small></div><label htmlFor={`invoice-price-${line.salesOrderLineId}`}>Unit sale price<input id={`invoice-price-${line.salesOrderLineId}`} type="text" inputMode="decimal" autoComplete="off" required maxLength={15} value={invoicePriceInputs[line.salesOrderLineId] || ""} onChange={(event) => setInvoicePriceInputs((current) => ({ ...current, [line.salesOrderLineId]: event.target.value.replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1") }))} /></label></div>)}{formError && <p className="product-error" role="alert">{formError}</p>}</div><footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={() => setDialogMode("detail")}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : setupDispatch ? "Save prices and review" : "Save prices and issue invoice"}</Button></footer></form>}

      {dialogMode === "invoice" && selectedInvoice && <div className="product-dialog-form invoice-dialog-form"><header className="product-dialog-header invoice-toolbar"><div><p className="dash-eyebrow">{invoiceTypeLabel(selectedInvoice.invoiceType)}</p><h2 id="sales-dialog-title">{selectedInvoice.invoiceNumber}</h2><p>{selectedInvoice.paymentStatus.replaceAll("_", " ")} · Dispatch {selectedInvoice.dispatch.number}</p></div><Button type="button" variant="ghost" onClick={() => window.print()}><Printer size={15} />Print invoice</Button></header>
        <div className="product-dialog-body invoice-app-body"><article className="invoice-paper" aria-label={`Invoice ${selectedInvoice.invoiceNumber}`}>
          <header className="invoice-paper-head"><div className="invoice-seller"><span className="invoice-monogram">{selectedInvoice.seller.name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span><div><h1>{selectedInvoice.seller.name}</h1><p>{selectedInvoice.seller.address}</p><p>{[selectedInvoice.seller.city, selectedInvoice.seller.state, selectedInvoice.seller.postalCode].filter(Boolean).join(", ")}</p>{selectedInvoice.seller.email && <p>{selectedInvoice.seller.email}</p>}{selectedInvoice.seller.phone && <p>{selectedInvoice.seller.phone}</p>}</div></div><div className="invoice-title"><h2>INVOICE</h2><strong>{selectedInvoice.invoiceNumber}</strong><span>{formatInvoiceDate(selectedInvoice.issuedOn)}</span><small>{invoiceTypeLabel(selectedInvoice.invoiceType)}</small></div></header>
          <div className="invoice-blue-rule" />
          <section className="invoice-parties"><div><h3>Bill to</h3><strong>{selectedInvoice.customer.name}</strong>{[selectedInvoice.customer.address, [selectedInvoice.customer.city, selectedInvoice.customer.state, selectedInvoice.customer.postalCode].filter(Boolean).join(", ")].filter(Boolean).map((line, index) => <span key={index}>{line}</span>)}{selectedInvoice.customer.email && <span>{selectedInvoice.customer.email}</span>}{selectedInvoice.customer.phone && <span>{selectedInvoice.customer.phone}</span>}{selectedInvoice.customer.gstin && <span>GSTIN: {selectedInvoice.customer.gstin}</span>}</div><div><h3>Invoice details</h3><p><span>Invoice number</span><strong>{selectedInvoice.invoiceNumber}</strong></p><p><span>Date</span><strong>{formatInvoiceDate(selectedInvoice.issuedOn)}</strong></p><p><span>Dispatch</span><strong>{selectedInvoice.dispatch.number}</strong></p>{selectedInvoice.dueOn && <p><span>Due date</span><strong>{formatInvoiceDate(selectedInvoice.dueOn)}</strong></p>}{selectedInvoice.placeOfSupplyStateCode && <p><span>Place of supply</span><strong>{selectedInvoice.placeOfSupplyStateCode} · {selectedInvoice.customer.state}</strong></p>}{selectedInvoice.seller.gstin && <p><span>Seller GSTIN</span><strong>{selectedInvoice.seller.gstin}</strong></p>}</div></section>
          <div className="invoice-lines-wrap"><table className="invoice-lines"><colgroup><col className="invoice-col-product" /><col className="invoice-col-hsn" /><col className="invoice-col-qty" /><col className="invoice-col-price" /><col className="invoice-col-tax" /><col className="invoice-col-amount" /></colgroup><thead><tr><th>Product</th><th>HSN</th><th>Qty</th><th>Unit price</th><th>Tax rate</th><th>Amount</th></tr></thead><tbody>{selectedInvoice.lines.map((line) => <tr key={line.id}><td><strong>{line.description}</strong><small>{line.sku}</small></td><td>{line.hsnCode || "—"}</td><td>{Number(line.quantity).toLocaleString("en-IN")} {line.unit}</td><td>{money(line.unitPrice)}</td><td>{Number(line.gstRate) > 0 ? `${line.gstRate}%` : "—"}{Number(line.cessRate) > 0 && <small>+ {line.cessRate}% cess</small>}</td><td>{money(line.subtotal)}</td></tr>)}</tbody></table></div>
          <section className="invoice-totals"><p><span>Subtotal</span><strong>{money(selectedInvoice.totals.subtotal)}</strong></p>{Number(selectedInvoice.totals.discount) > 0 && <p><span>Discount</span><strong>−{money(selectedInvoice.totals.discount)}</strong></p>}{Number(selectedInvoice.totals.cgst) + Number(selectedInvoice.totals.sgst) + Number(selectedInvoice.totals.igst) + Number(selectedInvoice.totals.cess) > 0 && <p><span>Taxable value</span><strong>{money(selectedInvoice.totals.taxable)}</strong></p>}{Number(selectedInvoice.totals.cgst) > 0 && <p><span>CGST</span><strong>{money(selectedInvoice.totals.cgst)}</strong></p>}{Number(selectedInvoice.totals.sgst) > 0 && <p><span>SGST</span><strong>{money(selectedInvoice.totals.sgst)}</strong></p>}{Number(selectedInvoice.totals.igst) > 0 && <p><span>IGST</span><strong>{money(selectedInvoice.totals.igst)}</strong></p>}{Number(selectedInvoice.totals.cess) > 0 && <p><span>Cess</span><strong>{money(selectedInvoice.totals.cess)}</strong></p>}<p className="invoice-grand-total"><span>Total</span><strong>{money(selectedInvoice.totals.total)}</strong></p>{Number(selectedInvoice.totals.paid) > 0 && <p><span>Paid</span><strong>{money(selectedInvoice.totals.paid)}</strong></p>}{Number(selectedInvoice.totals.balanceDue) > 0 && <p className="invoice-balance"><span>Balance due</span><strong>{money(selectedInvoice.totals.balanceDue)}</strong></p>}{Number(selectedInvoice.totals.total) > 0 && Number(selectedInvoice.totals.balanceDue) <= 0 && <p className="invoice-balance"><span>Payment status</span><strong>Paid in full</strong></p>}</section>
          <footer className="invoice-paper-footer"><span>{selectedInvoice.seller.footerNote || "Thank you for your business."}</span><span>Generated by StockSpace</span></footer>
        </article>
        {invoiceActions.canRecordPayments && selectedInvoice.status === "issued" && Number(selectedInvoice.totals.balanceDue) > 0 && <div className={`invoice-payment-sheet${mobilePaymentOpen ? " is-open" : ""}${desktopPaymentVisible ? "" : " is-desktop-dismissed"}`} style={{ "--invoice-keyboard-inset": `${mobileKeyboardInset}px`, "--invoice-viewport-height": mobileViewportHeight ? `${mobileViewportHeight}px` : "100dvh", "--invoice-viewport-top": `${mobileViewportTop}px` } as CSSProperties} role={mobilePaymentOpen ? "dialog" : undefined} aria-modal={mobilePaymentOpen ? true : undefined} aria-labelledby={mobilePaymentOpen ? "invoice-payment-title" : undefined} onKeyDown={trapMobilePaymentFocus}><Button variant="unstyled" type="button" className="invoice-payment-backdrop" tabIndex={-1} aria-label="Close payment form" onClick={closeMobilePayment} /><form className="invoice-payment-form" onSubmit={savePayment}><header className="invoice-payment-heading"><h3 id="invoice-payment-title">Record payment</h3><Button type="button" variant="ghost" className="invoice-payment-close" aria-label="Close payment form" onClick={dismissPaymentForm}><X size={17} /></Button></header><div className="invoice-payment-fields"><label>Amount<input aria-label="Payment amount" type="number" inputMode="decimal" min="0.01" max={selectedInvoice.totals.balanceDue} step="0.01" required value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} /></label><label>Method<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}><option value="upi">UPI</option><option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option><option value="card">Card</option><option value="cheque">Cheque</option><option value="other">Other</option></select></label><label>Paid on<input aria-label="Payment date" type="date" required max={today()} value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} /></label><label>Reference<input aria-label="Payment reference" maxLength={120} value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} /></label></div><Button type="submit" disabled={busy}>{busy ? "Saving…" : paymentAmount ? `Save payment · ${money(paymentAmount)}` : "Save payment"}</Button></form></div>}
        {selectedInvoice.payments.length > 0 && <section className="invoice-payment-history"><h3>Payment history</h3>{selectedInvoice.payments.map((payment) => <div key={payment.id}><span>{formatInvoiceDate(payment.paidOn)} · {payment.method.replaceAll("_", " ")}{payment.reference ? ` · ${payment.reference}` : ""}{payment.reversalReason && <small className="invoice-reversal-note">Reversed: {payment.reversalReason}</small>}</span><strong>{money(payment.amount)} · {payment.status}</strong>{invoiceActions.canRecordPayments && payment.status === "posted" && <Button type="button" variant="ghost" disabled={busy} onClick={() => void reversePayment(payment)}>Reverse</Button>}</div>)}</section>}
        {formError && <p className="product-error" role="alert">{formError}</p>}</div><footer className="product-dialog-actions invoice-actions"><Button type="button" variant="ghost" className="invoice-back-button" aria-label="Back to order" onClick={() => setDialogMode("detail")}><ChevronLeft size={18} /><span className="invoice-back-label">Back to order</span></Button>{invoiceActions.canRecordPayments && selectedInvoice.status === "issued" && Number(selectedInvoice.totals.balanceDue) > 0 && <>{!desktopPaymentVisible && <Button type="button" className="invoice-desktop-payment-cta" onClick={() => setDesktopPaymentVisible(true)}>Record payment</Button>}<Button type="button" className="invoice-mobile-payment-cta" onClick={() => { setDesktopPaymentVisible(true); setMobilePaymentOpen(true); }}>Record payment</Button></>}</footer>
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
