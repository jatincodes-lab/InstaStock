import Contacts, { type ContactInput } from "./Contacts";
import { ContentSkeleton } from "./components/ui/skeleton";
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Eye, Filter, Package, Pencil, Plus, Truck, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { useConfirmDialog } from "./components/ConfirmDialog";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import type { Contact, ContactFilters } from "./Contacts";
import type { Product } from "./ProductCatalog";
import { AuthError } from "./lib/auth.mjs";
import "./purchases.css";

export type PurchaseStatus = "draft" | "confirmed" | "partially_received" | "closed" | "cancelled";
export type PurchaseFilters = { status: "all" | "open" | PurchaseStatus; limit: number; offset: number };
export type PurchaseLineInput = { productId: string; quantity: string; unitCostEstimate?: string | null };
export type PurchaseOrderInput = { idempotencyKey?: string; supplierId: string; warehouseId: string; orderedOn: string; expectedOn?: string | null; lines: PurchaseLineInput[] };
export type PurchaseReceiptLineInput = { purchaseOrderLineId: string; quantity: string; unitCost?: string | null; mrp?: string | null; batchNumber?: string | null; manufacturedAt?: string | null; expiresAt?: string | null };
export type PurchaseReceiptInput = { idempotencyKey: string; businessDate: string; supplierReference?: string | null; lines: PurchaseReceiptLineInput[] };
export type PurchaseLine = { id: string; productId: string; sku: string; name: string; unit: string; trackBatches: boolean; orderedQuantity: string; receivedQuantity: string; remainingQuantity: string; unitCostEstimate?: string };
export type PurchaseOrder = { id: string; orderNumber: string; status: PurchaseStatus; supplier: { id: string; name: string }; warehouse: { id: string; name: string }; orderedOn: string; expectedOn?: string; createdAt: string; canManageCosts: boolean; lines: PurchaseLine[] };
export type PurchaseSummary = Omit<PurchaseOrder, "lines" | "canManageCosts" | "createdAt"> & { lineCount: number };
export type PurchasePage = { orders: PurchaseSummary[]; total: number; limit: number; offset: number; canManageCosts: boolean };
type WarehouseOption = { id: string; name: string; branchName: string };
type ReceiveRow = PurchaseReceiptLineInput;

const emptyLine = (): PurchaseLineInput => ({ productId: "", quantity: "", unitCostEstimate: "" });
const dateToday = () => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };
function displayStatus(status: PurchaseStatus) { return status.replaceAll("_", " "); }

function PurchaseProductPicker({ id, productId, products, usedProductIds, onChoose }: { id: string; productId: string; products: Product[]; usedProductIds: string[]; onChoose: (productId: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [typing, setTyping] = useState(false);
  const [activeId, setActiveId] = useState("");
  const controlRef = useRef<HTMLDivElement>(null);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>();
  const selected = products.find((product) => product.id === productId);
  const matching = products.filter((product) => !typing || product.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const available = matching.filter((product) => !usedProductIds.includes(product.id));

  useEffect(() => {
    if (!open) return;
    function positionMenu() {
      const bounds = controlRef.current?.getBoundingClientRect();
      if (!bounds) return;
      const below = window.innerHeight - bounds.bottom - 12;
      const above = bounds.top - 12;
      const opensAbove = below < Math.min(220, above) && above > below;
      const maxHeight = Math.max(90, Math.min(260, window.innerHeight * 0.35, opensAbove ? above : below));
      setMenuStyle({ position: "fixed", top: opensAbove ? bounds.top - maxHeight - 5 : bounds.bottom + 5, left: Math.min(bounds.left, window.innerWidth - bounds.width - 8), width: Math.min(bounds.width, window.innerWidth - 16), maxHeight });
    }
    positionMenu();
    window.addEventListener("resize", positionMenu);
    window.addEventListener("scroll", positionMenu, true);
    return () => { window.removeEventListener("resize", positionMenu); window.removeEventListener("scroll", positionMenu, true); };
  }, [open]);

  function close() { setOpen(false); setQuery(""); setTyping(false); setActiveId(""); }
  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault(); setOpen(true);
      if (!available.length) return setActiveId("");
      const current = available.findIndex((product) => product.id === activeId);
      const next = event.key === "ArrowDown" ? (current + 1 + available.length) % available.length : (current <= 0 ? available.length : current) - 1;
      setActiveId(available[next].id);
    } else if (event.key === "Enter" && open) {
      event.preventDefault();
      const product = available.find((item) => item.id === activeId);
      if (product) { onChoose(product.id); close(); }
    } else if (event.key === "Escape" && open) {
      event.preventDefault(); close();
    }
  }

  return <div className="purchase-product-combobox" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) close(); }}>
    <div className="purchase-product-control" ref={controlRef}><Input id={id} autoComplete="off" placeholder="Search products" value={typing ? query : selected?.name || ""} role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded={open} aria-controls={`${id}-options`} aria-activedescendant={open && available.some((product) => product.id === activeId) ? `${id}-option-${activeId}` : undefined} onFocus={() => setOpen(true)} onKeyDown={handleKeyDown} onChange={(event) => { setQuery(event.target.value); setTyping(true); setOpen(true); setActiveId(""); }} />
      <Button variant="unstyled" type="button" className="purchase-product-toggle" aria-label={open ? "Hide product options" : "Show product options"} aria-expanded={open} onClick={() => setOpen((value) => !value)}><ChevronDown size={15} aria-hidden="true" /></Button></div>
    {open && menuStyle && <div id={`${id}-options`} className="purchase-product-menu" style={menuStyle}>{available.length ? <div role="listbox" aria-label="Product options">{available.map((product) => <div id={`${id}-option-${product.id}`} key={product.id} role="option" aria-selected={product.id === productId} className={`purchase-product-option${activeId === product.id ? " is-active" : ""}`} onPointerDown={(event) => event.preventDefault()} onMouseEnter={() => setActiveId(product.id)} onClick={() => { onChoose(product.id); close(); }}>{product.name}</div>)}</div> : <div className="purchase-product-message" role="status">{matching.length ? "Matching products are already on this order." : "No matching products."}</div>}</div>}
  </div>;
}

function errorMessage(error: unknown) {
  const code = error instanceof AuthError ? error.code : "";
  if (code === "unauthenticated") return "Your session expired. Sign in again to manage purchases.";
  if (code === "forbidden" || code === "not_found") return "You do not have permission to perform this purchase action.";
  if (code.includes("idempotency_conflict")) return "This request key was already used for different details. Reload the order and try again.";
  if (code.includes("quantity_exceeded")) return "The received quantity exceeds the amount still due.";
  if (code.includes("batch_conflict")) return "That batch number already exists with different details.";
  if (code.startsWith("purchase_order_") || code.startsWith("purchase_supplier_") || code.startsWith("purchase_products_")) return "The order changed or is no longer available for this action. Reload it and try again.";
  if (code === "validation_failed") return "Check the purchase details and try again.";
  return "The purchase action could not be completed. Check your connection and try again.";
}

export default function Purchases({ csvActions, orders, total, filters, loading, loadError, products, warehouses, canManageCosts, initialOrderId, reorder, initialReceive, onAddSupplier, onFilter, onReload, onLoadOrder, onSearchSuppliers, onSaveOrder, onSetStatus, onReceive }: {
  csvActions?: import("react").ReactNode;
  orders: PurchaseSummary[]; total: number; filters: PurchaseFilters; loading: boolean; loadError: string; products: Product[]; warehouses: WarehouseOption[]; canManageCosts: boolean;
  initialOrderId?: string;
  reorder?: { productId: string; warehouseId: string };
  initialReceive?: boolean;
  onAddSupplier?: (input: ContactInput) => Promise<Contact>;
  onFilter: (filters: PurchaseFilters) => void; onReload: () => void; onLoadOrder: (id: string) => Promise<PurchaseOrder>;
  onSearchSuppliers: (filters: Partial<ContactFilters>) => Promise<Contact[]>;
  onSaveOrder: (input: PurchaseOrderInput, orderId?: string) => Promise<void>;
  onSetStatus: (orderId: string, status: "confirmed" | "cancelled" | "closed") => Promise<PurchaseOrder>;
  onReceive: (orderId: string, input: PurchaseReceiptInput) => Promise<void>;
}) {
  const { confirm } = useConfirmDialog();
  const [dialogMode, setDialogMode] = useState<"edit" | "detail" | "receive" | null>(reorder ? "edit" : initialOrderId ? "detail" : null);
  const [editingId, setEditingId] = useState<string>();
  const [selectedId, setSelectedId] = useState(initialOrderId);
  const [selectedOrder, setSelectedOrder] = useState<PurchaseOrder>();
  const [detailLoading, setDetailLoading] = useState(false);
  const [supplierSearch, setSupplierSearch] = useState("");
  const [suppliers, setSuppliers] = useState<Contact[]>([]);
  const [supplierLoading, setSupplierLoading] = useState(false);
  const [supplierListOpen, setSupplierListOpen] = useState(false);
  const [supplierActiveIndex, setSupplierActiveIndex] = useState(-1);
  const [supplierRetry, setSupplierRetry] = useState(0);
  const [supplierLoadError, setSupplierLoadError] = useState("");
  const [orderInput, setOrderInput] = useState<PurchaseOrderInput>({ idempotencyKey: crypto.randomUUID(), supplierId: "", warehouseId: reorder?.warehouseId ?? "", orderedOn: dateToday(), expectedOn: "", lines: [{ ...emptyLine(), productId: reorder?.productId ?? "" }] });
  const [receiveRows, setReceiveRows] = useState<ReceiveRow[]>([]);
  const [receiveInput, setReceiveInput] = useState<PurchaseReceiptInput>({ idempotencyKey: "", businessDate: dateToday(), supplierReference: "", lines: [] });
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const receiveOnLoad = useRef(initialReceive);
  const [addingSupplier, setAddingSupplier] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialogMode && dialog && !dialog.open) dialog.showModal();
    if (!dialogMode && dialog?.open) dialog.close();
  }, [dialogMode]);
  useEffect(() => {
    if (dialogMode !== "edit" || !supplierListOpen) return;
    let current = true;
    setSupplierLoadError("");
    setSupplierLoading(true);
    const timer = window.setTimeout(() => onSearchSuppliers({ q: supplierSearch.trim(), role: "supplier", status: "active", limit: 100, offset: 0 })
      .then((items) => { if (current) { setSuppliers(items); setSupplierActiveIndex(-1); } })
      .catch(() => { if (current) { setSuppliers([]); setSupplierActiveIndex(-1); setSupplierLoadError("Supplier list could not be loaded."); } })
      .finally(() => { if (current) setSupplierLoading(false); }), 180);
    return () => { current = false; window.clearTimeout(timer); };
  }, [dialogMode, supplierListOpen, supplierSearch, supplierRetry, onSearchSuppliers]);
  useEffect(() => {
    if (dialogMode !== "detail" || !selectedId) return;
    let current = true; setDetailLoading(true); setFormError("");
    onLoadOrder(selectedId).then((order) => {
      if (!current) return;
      setSelectedOrder(order);
      if (receiveOnLoad.current && ["confirmed", "partially_received"].includes(order.status)) {
        receiveOnLoad.current = false;
        openReceive(order);
      }
    }).catch((error) => { if (current) setFormError(errorMessage(error)); }).finally(() => { if (current) setDetailLoading(false); });
    return () => { current = false; };
  }, [dialogMode, selectedId, onLoadOrder]);

  function openNew() {
    setEditingId(undefined); setSupplierSearch(""); setSupplierListOpen(false); setSupplierActiveIndex(-1); setSupplierLoadError(""); setFormError("");
    setOrderInput({ idempotencyKey: crypto.randomUUID(), supplierId: "", warehouseId: warehouses[0]?.id || "", orderedOn: dateToday(), expectedOn: "", lines: [emptyLine()] });
    setDialogMode("edit");
  }
  function openEdit(order: PurchaseOrder) {
    setEditingId(order.id); setSupplierSearch(order.supplier.name); setSupplierListOpen(false); setSupplierActiveIndex(-1); setSupplierLoadError(""); setFormError("");
    setOrderInput({ supplierId: order.supplier.id, warehouseId: order.warehouse.id, orderedOn: order.orderedOn, expectedOn: order.expectedOn || "", lines: order.lines.map((line) => ({ productId: line.productId, quantity: line.orderedQuantity, unitCostEstimate: line.unitCostEstimate || "" })) });
    setDialogMode("edit");
  }
  function openDetail(orderId: string) { setSelectedId(orderId); setSelectedOrder(undefined); setFormError(""); setDialogMode("detail"); }
  function openReceive(order: PurchaseOrder) {
    const lines = order.lines.filter((line) => Number(line.remainingQuantity) > 0);
    setReceiveRows(lines.map((line) => ({ purchaseOrderLineId: line.id, quantity: line.remainingQuantity, unitCost: line.unitCostEstimate || "", mrp: "", batchNumber: "", manufacturedAt: "", expiresAt: "" })));
    setReceiveInput({ idempotencyKey: crypto.randomUUID(), businessDate: dateToday(), supplierReference: "", lines: [] });
    setFormError(""); setDialogMode("receive");
  }
  function updateOrderLine(index: number, key: keyof PurchaseLineInput, value: string) {
    setOrderInput((current) => ({ ...current, lines: current.lines.map((line, position) => position === index ? { ...line, [key]: value } : line) }));
  }
  function chooseSupplier(supplier: Contact) {
    setOrderInput((current) => ({ ...current, supplierId: supplier.id }));
    setSupplierSearch(supplier.name);
    setSupplierListOpen(false);
    setSupplierActiveIndex(-1);
    setSupplierLoadError("");
    setFormError("");
  }
  function handleSupplierKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault(); setSupplierListOpen(true);
      if (!supplierLoading && !supplierLoadError && suppliers.length) setSupplierActiveIndex((index) => (index + 1) % suppliers.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault(); setSupplierListOpen(true);
      if (!supplierLoading && !supplierLoadError && suppliers.length) setSupplierActiveIndex((index) => index <= 0 ? suppliers.length - 1 : index - 1);
    } else if (event.key === "Home" && supplierListOpen && !supplierLoading && !supplierLoadError && suppliers.length) {
      event.preventDefault(); setSupplierActiveIndex(0);
    } else if (event.key === "End" && supplierListOpen && !supplierLoading && !supplierLoadError && suppliers.length) {
      event.preventDefault(); setSupplierActiveIndex(suppliers.length - 1);
    } else if (event.key === "Enter" && supplierListOpen && !supplierLoading && !supplierLoadError && suppliers[supplierActiveIndex]) {
      event.preventDefault(); chooseSupplier(suppliers[supplierActiveIndex]);
    } else if (event.key === "Escape" && supplierListOpen) {
      event.preventDefault(); setSupplierListOpen(false); setSupplierActiveIndex(-1);
    }
  }
  function addReceiveBatch(line: PurchaseLine) {
    setReceiveRows((rows) => [...rows, { purchaseOrderLineId: line.id, quantity: "", unitCost: line.unitCostEstimate || "", mrp: "", batchNumber: "", manufacturedAt: "", expiresAt: "" }]);
  }
  async function saveOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return;
    const lines = orderInput.lines.filter((line) => line.productId && line.quantity.trim());
    if (!orderInput.supplierId || !orderInput.warehouseId || !lines.length) { setFormError("Choose a supplier, warehouse, and at least one product line."); return; }
    setBusy(true); setFormError("");
    try { await onSaveOrder({ ...orderInput, expectedOn: orderInput.expectedOn || null, lines }, editingId); setDialogMode(null); onReload(); }
    catch (error) { setFormError(errorMessage(error)); }
    finally { setBusy(false); }
  }
  async function runStatus(status: "confirmed" | "cancelled" | "closed") {
    if (!selectedOrder || busy) return;
    if (status !== "confirmed") {
      const cancelled = status === "cancelled";
      const confirmed = await confirm({ title: `${cancelled ? "Cancel" : "Close"} ${selectedOrder.orderNumber}?`, message: cancelled ? "Any quantities already received will remain in stock." : "The remaining undelivered quantity will be cancelled.", confirmLabel: cancelled ? "Cancel order" : "Close order", danger: true });
      if (!confirmed) return;
    }
    setBusy(true); setFormError("");
    try { const updated = await onSetStatus(selectedOrder.id, status); setSelectedOrder(updated); onReload(); }
    catch (error) { setFormError(errorMessage(error)); }
    finally { setBusy(false); }
  }
  async function postReceipt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || !selectedOrder) return;
    const lines = receiveRows.filter((line) => line.quantity.trim()).map((line) => ({
      ...line, ...(line.unitCost?.trim() ? { unitCost: line.unitCost.trim() } : { unitCost: null }),
      ...(line.mrp?.trim() ? { mrp: line.mrp.trim() } : { mrp: null }),
      ...(line.batchNumber?.trim() ? { batchNumber: line.batchNumber.trim() } : { batchNumber: null }),
      ...(line.manufacturedAt?.trim() ? { manufacturedAt: line.manufacturedAt.trim() } : { manufacturedAt: null }),
      ...(line.expiresAt?.trim() ? { expiresAt: line.expiresAt.trim() } : { expiresAt: null }),
    }));
    if (!lines.length) { setFormError("Enter a quantity for at least one line."); return; }
    setBusy(true); setFormError("");
    try {
      await onReceive(selectedOrder.id, { ...receiveInput, supplierReference: receiveInput.supplierReference || null, lines });
      const updated = await onLoadOrder(selectedOrder.id); setSelectedOrder(updated); onReload(); setDialogMode("detail");
    } catch (error) { setFormError(errorMessage(error)); }
    finally { setBusy(false); }
  }
  const start = total ? filters.offset + 1 : 0; const end = Math.min(filters.offset + filters.limit, total);
  const statusOptions: PurchaseStatus[] = ["draft", "confirmed", "partially_received", "closed", "cancelled"];
  const purchaseSetupMessage = dialogMode === "edit" && !editingId ? !products.length && !warehouses.length ? "Add a product and an active warehouse before creating a purchase order." : !products.length ? "Add at least one product before creating a purchase order." : !warehouses.length ? "Add an active warehouse before creating a purchase order." : "" : "";

  return <>
    <div className="dash-page-heading purchase-heading"><div><p className="dash-eyebrow">SUPPLIER WORKFLOW</p><h1>Purchases</h1><p>Create supplier orders and record stock as deliveries arrive.</p></div><div className="product-heading-actions purchase-heading-actions">{csvActions}<Button type="button" variant="outline" className={`purchase-filter-toggle${mobileFiltersOpen ? " is-open" : ""}`} onClick={() => setMobileFiltersOpen((open) => !open)} aria-label={mobileFiltersOpen ? "Close purchase filters" : "Filter purchase orders"} title={mobileFiltersOpen ? "Close purchase filters" : "Filter purchase orders"} aria-expanded={mobileFiltersOpen} aria-controls="purchase-filters">{mobileFiltersOpen ? <X size={17} /> : <Filter size={17} />}{filters.status !== "all" && <span className="purchase-filter-indicator" aria-hidden="true" />}</Button><Button className="purchase-mobile-action purchase-new-action" onClick={openNew} aria-label="New purchase order" title="New purchase order"><Plus size={17} /><span>New purchase order</span></Button></div></div>
    <div id="purchase-filters" className={`purchase-filters${mobileFiltersOpen ? " is-open" : ""}`}><label><span>Status</span><select value={filters.status} onChange={(event) => onFilter({ ...filters, status: event.target.value as PurchaseFilters["status"], offset: 0 })}><option value="all">All orders</option><option value="open">To receive</option>{statusOptions.map((status) => <option key={status} value={status}>{displayStatus(status)}</option>)}</select></label><span className="purchase-count">{total} {total === 1 ? "order" : "orders"}</span></div>
    {loadError ? <section className="dash-card product-no-results" role="alert"><h2>Could not load purchases</h2><p>{loadError}</p><Button variant="ghost" onClick={onReload}>Try again</Button></section> : loading ? <ContentSkeleton label="Loading purchase orders" layout="table" rows={5} /> : orders.length === 0 ? <section className="dash-card purchase-empty"><Truck size={29} /><h2>No purchase orders yet</h2><p>Start a supplier order to track expected and received stock.</p><Button onClick={openNew}><Plus size={15} />Create purchase order</Button></section> : <>
      <section className="purchase-list" aria-label="Purchase orders">{orders.map((order) => <article className="dash-card purchase-card" key={order.id}>
        <div className="purchase-card-icon"><Package size={17} /></div><div className="purchase-card-main"><strong>{order.orderNumber}</strong><span>{order.supplier.name}</span></div>
        <div className="purchase-card-location"><span>{order.warehouse.name}</span><small>{order.lineCount} {order.lineCount === 1 ? "line" : "lines"} · {order.orderedOn}</small></div>
        <span className={`purchase-status is-${order.status}`}>{displayStatus(order.status)}</span>
        <Button variant="ghost" aria-label={`View ${order.orderNumber}`} onClick={() => openDetail(order.id)}><Eye size={15} />View</Button>
      </article>)}</section>
      <div className="contacts-pagination"><span>Showing {start}–{end} of {total}</span><div><Button variant="ghost" disabled={loading || filters.offset === 0} onClick={() => onFilter({ ...filters, offset: Math.max(0, filters.offset - filters.limit) })}><ChevronLeft size={15} />Previous</Button><Button variant="ghost" disabled={loading || end >= total} onClick={() => onFilter({ ...filters, offset: filters.offset + filters.limit })}>Next<ChevronRight size={15} /></Button></div></div>
    </>}

    <dialog ref={dialogRef} className="product-dialog purchase-dialog" aria-labelledby="purchase-dialog-title" onCancel={(event) => { event.preventDefault(); if (!busy) setDialogMode(null); }} onClose={() => setDialogMode(null)}>
      {dialogMode === "edit" && <form className="product-dialog-form" onSubmit={saveOrder}>
        <header className="product-dialog-header"><div><p className="dash-eyebrow">PURCHASE ORDER</p><h2 id="purchase-dialog-title">{editingId ? "Edit draft order" : "New purchase order"}</h2><p>Save a draft before confirming it with the supplier.</p></div></header>
        <div className="product-dialog-body purchase-form-body">
          {purchaseSetupMessage && <p className="purchase-setup-note" role="status">{purchaseSetupMessage}</p>}
          <div className="purchase-form-grid"><div className="product-field"><Label htmlFor="purchase-supplier-search">Supplier <span aria-hidden="true">*</span></Label><div className="purchase-supplier-combobox" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setSupplierListOpen(false); setSupplierActiveIndex(-1); } }}>
              <div className="purchase-supplier-control"><Input id="purchase-supplier-search" placeholder="Search or choose supplier" value={supplierSearch} role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded={supplierListOpen} aria-controls="purchase-supplier-menu" aria-activedescendant={supplierListOpen && !supplierLoading && !supplierLoadError && suppliers[supplierActiveIndex] ? `purchase-supplier-option-${suppliers[supplierActiveIndex].id}` : undefined} aria-required="true" aria-invalid={Boolean(formError && !orderInput.supplierId)} onFocus={() => setSupplierListOpen(true)} onKeyDown={handleSupplierKeyDown} onChange={(event) => { setSupplierSearch(event.target.value); setOrderInput((current) => ({ ...current, supplierId: "" })); setSupplierListOpen(true); setSupplierActiveIndex(-1); setSupplierLoadError(""); setFormError(""); }} />
                <Button variant="unstyled" type="button" className="purchase-supplier-toggle" aria-label={supplierListOpen ? "Hide supplier options" : "Show supplier options"} aria-expanded={supplierListOpen} onClick={() => { setSupplierListOpen((open) => !open); setSupplierActiveIndex(-1); }}><ChevronDown size={15} aria-hidden="true" /></Button></div>
              <div id="purchase-supplier-menu" className="purchase-supplier-menu" hidden={!supplierListOpen}>{supplierListOpen && (supplierLoading ? <ContentSkeleton label="Searching suppliers" layout="list" rows={2} /> : supplierLoadError ? <div className="purchase-supplier-message" role="alert">{supplierLoadError} <Button variant="unstyled" type="button" onClick={() => setSupplierRetry((attempt) => attempt + 1)}>Try again</Button></div> : suppliers.length ? <div id="purchase-supplier-options" role="listbox" aria-label="Supplier options">{suppliers.map((supplier, index) => <div id={`purchase-supplier-option-${supplier.id}`} key={supplier.id} role="option" aria-selected={orderInput.supplierId === supplier.id} className={`purchase-supplier-option${index === supplierActiveIndex ? " is-active" : ""}`} onPointerDown={(event) => event.preventDefault()} onClick={() => chooseSupplier(supplier)}>{supplier.name}</div>)}</div> : <div className="purchase-supplier-message" role="status">No active suppliers found.</div>)}</div>
              {onAddSupplier && <Button type="button" variant="link" onClick={() => { setSupplierListOpen(false); setAddingSupplier(true); }}>Add supplier</Button>}
              {supplierLoadError && !supplierListOpen && <p className="product-error" role="alert">{supplierLoadError}</p>}
            </div>
            </div>
            <div className="product-field"><Label htmlFor="purchase-warehouse">Receive at <span aria-hidden="true">*</span></Label><select id="purchase-warehouse" value={orderInput.warehouseId} onChange={(event) => setOrderInput({ ...orderInput, warehouseId: event.target.value })} required><option value="">Choose warehouse</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.branchName} · {warehouse.name}</option>)}</select></div>
            <div className="product-field"><Label htmlFor="purchase-ordered-on">Order date <span aria-hidden="true">*</span></Label><Input id="purchase-ordered-on" type="date" value={orderInput.orderedOn} onChange={(event) => setOrderInput({ ...orderInput, orderedOn: event.target.value })} required /></div>
            <div className="product-field"><Label htmlFor="purchase-expected-on">Expected date</Label><Input id="purchase-expected-on" type="date" min={orderInput.orderedOn} value={orderInput.expectedOn || ""} onChange={(event) => setOrderInput({ ...orderInput, expectedOn: event.target.value })} /></div></div>
          <div className="purchase-line-heading"><h3>Products</h3><Button type="button" variant="ghost" onClick={() => setOrderInput((current) => ({ ...current, lines: [...current.lines, emptyLine()] }))}><Plus size={14} />Add line</Button></div>
          {orderInput.lines.map((line, index) => <div className="purchase-order-line" key={index}><div className="product-field"><Label htmlFor={`purchase-product-${index}`}>Product</Label><PurchaseProductPicker id={`purchase-product-${index}`} productId={line.productId} products={products} usedProductIds={orderInput.lines.filter((_, lineIndex) => lineIndex !== index).map((item) => item.productId)} onChoose={(productId) => updateOrderLine(index, "productId", productId)} /></div><div className="product-field"><Label htmlFor={`purchase-quantity-${index}`}>Quantity</Label><Input id={`purchase-quantity-${index}`} type="number" inputMode={line.productId && !["Kg", "Gram", "Litre", "Meter"].includes(products.find((item) => item.id === line.productId)?.unit || "") ? "numeric" : "decimal"} min={line.productId && !["Kg", "Gram", "Litre", "Meter"].includes(products.find((item) => item.id === line.productId)?.unit || "") ? "1" : "0.001"} step={line.productId && !["Kg", "Gram", "Litre", "Meter"].includes(products.find((item) => item.id === line.productId)?.unit || "") ? "1" : "0.001"} value={line.quantity} onChange={(event) => updateOrderLine(index, "quantity", event.target.value)} /></div>{canManageCosts && <div className="product-field"><Label htmlFor={`purchase-cost-${index}`}>Estimated unit cost</Label><Input id={`purchase-cost-${index}`} type="number" min="0" step="0.0001" value={line.unitCostEstimate || ""} onChange={(event) => updateOrderLine(index, "unitCostEstimate", event.target.value)} placeholder="Optional" /></div>}<Button variant="unstyled" type="button" className="purchase-remove-line" aria-label="Remove product line" disabled={orderInput.lines.length < 2} onClick={() => setOrderInput((current) => ({ ...current, lines: current.lines.filter((_, lineIndex) => lineIndex !== index) }))}>×</Button></div>)}
          {formError && <p className="product-error" role="alert">{formError}</p>}
        </div><footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={() => setDialogMode(null)}>Cancel</Button><Button type="submit" disabled={busy || Boolean(purchaseSetupMessage)}>{busy ? "Saving…" : editingId ? "Save draft" : "Create draft"}</Button></footer>
      </form>}

      {dialogMode === "detail" && <div className="product-dialog-form"><header className="product-dialog-header"><div><p className="dash-eyebrow">PURCHASE ORDER</p><h2 id="purchase-dialog-title">{selectedOrder?.orderNumber || "Purchase order"}</h2>{selectedOrder && <p>{selectedOrder.supplier.name} · {selectedOrder.warehouse.name}</p>}</div></header>
        <div className="product-dialog-body purchase-detail-body">{detailLoading ? <ContentSkeleton label="Loading order" layout="form" rows={3} /> : formError ? <div className="product-error" role="alert">{formError}<Button type="button" variant="ghost" onClick={() => selectedId && openDetail(selectedId)}>Try again</Button></div> : selectedOrder && <>
          <div className="purchase-detail-meta"><span className={`purchase-status is-${selectedOrder.status}`}>{displayStatus(selectedOrder.status)}</span><span>Ordered {selectedOrder.orderedOn}</span>{selectedOrder.expectedOn && <span>Expected {selectedOrder.expectedOn}</span>}</div>
          <div className="purchase-detail-lines">{selectedOrder.lines.map((line) => <div className="purchase-detail-line" key={line.id}><div><strong>{line.name}</strong><small>{line.sku} · {line.unit}{line.trackBatches ? " · batch tracked" : ""}</small></div><span>Ordered {line.orderedQuantity}</span><span>Received {line.receivedQuantity}</span><strong>Due {line.remainingQuantity}</strong></div>)}</div>
          <div className="purchase-detail-actions">{selectedOrder.status === "draft" && <><Button type="button" variant="ghost" disabled={busy} onClick={() => openEdit(selectedOrder)}><Pencil size={14} />Edit draft</Button><Button type="button" disabled={busy} onClick={() => void runStatus("confirmed")}>Confirm order</Button></>}
            {["confirmed", "partially_received"].includes(selectedOrder.status) && <Button type="button" disabled={busy || selectedOrder.lines.every((line) => Number(line.remainingQuantity) <= 0)} onClick={() => openReceive(selectedOrder)}><Truck size={14} />Record delivery</Button>}
            {selectedOrder.status === "partially_received" && <Button type="button" variant="ghost" disabled={busy} onClick={() => void runStatus("closed")}>Close remaining</Button>}
            {["draft", "confirmed", "partially_received"].includes(selectedOrder.status) && <Button type="button" variant="ghost" disabled={busy} onClick={() => void runStatus("cancelled")}>Cancel order</Button>}
          </div>{formError && <p className="product-error" role="alert">{formError}</p>}
        </>}</div><footer className="product-dialog-actions"><Button type="button" variant="ghost" onClick={() => setDialogMode(null)}>Close</Button></footer>
      </div>}

      {dialogMode === "receive" && selectedOrder && <form className="product-dialog-form" onSubmit={postReceipt}><header className="product-dialog-header"><div><p className="dash-eyebrow">RECEIVE DELIVERY</p><h2 id="purchase-dialog-title">{selectedOrder.orderNumber}</h2><p>Record only the quantities that arrived in this delivery.</p></div></header>
        <div className="product-dialog-body purchase-form-body"><div className="purchase-form-grid"><div className="product-field"><Label htmlFor="receipt-date">Received on</Label><Input id="receipt-date" type="date" required value={receiveInput.businessDate} onChange={(event) => setReceiveInput({ ...receiveInput, businessDate: event.target.value })} /></div><div className="product-field"><Label htmlFor="receipt-reference">Supplier reference</Label><Input id="receipt-reference" maxLength={120} value={receiveInput.supplierReference || ""} onChange={(event) => setReceiveInput({ ...receiveInput, supplierReference: event.target.value })} /></div></div>
          {receiveRows.map((row, index) => { const line = selectedOrder.lines.find((item) => item.id === row.purchaseOrderLineId)!; return <div className="purchase-receive-line" key={`${row.purchaseOrderLineId}-${index}`}><div className="purchase-receive-title"><strong>{line.name}</strong><small>{line.sku} · {line.remainingQuantity} remaining</small>{line.trackBatches && <Button type="button" variant="ghost" onClick={() => addReceiveBatch(line)}><Plus size={13} />Add batch</Button>}</div><div className="purchase-form-grid"><div className="product-field"><Label htmlFor={`received-quantity-${index}`}>Received quantity</Label><Input id={`received-quantity-${index}`} type="number" inputMode={!["Kg", "Gram", "Litre", "Meter"].includes(line.unit) ? "numeric" : "decimal"} min={!["Kg", "Gram", "Litre", "Meter"].includes(line.unit) ? "1" : "0.001"} step={!["Kg", "Gram", "Litre", "Meter"].includes(line.unit) ? "1" : "0.001"} value={row.quantity || ""} onChange={(event) => setReceiveRows((rows) => rows.map((item, itemIndex) => itemIndex === index ? { ...item, quantity: event.target.value } : item))} /></div>{selectedOrder.canManageCosts && <div className="product-field"><Label htmlFor={`received-cost-${index}`}>Unit cost</Label><Input id={`received-cost-${index}`} type="number" min="0" step="0.0001" value={row.unitCost || ""} onChange={(event) => setReceiveRows((rows) => rows.map((item, itemIndex) => itemIndex === index ? { ...item, unitCost: event.target.value } : item))} placeholder="Optional" /></div>}{line.trackBatches && <><div className="product-field"><Label htmlFor={`received-batch-${index}`}>Batch number</Label><Input id={`received-batch-${index}`} maxLength={80} value={row.batchNumber || ""} onChange={(event) => setReceiveRows((rows) => rows.map((item, itemIndex) => itemIndex === index ? { ...item, batchNumber: event.target.value } : item))} /></div><div className="product-field"><Label htmlFor={`received-mrp-${index}`}>MRP</Label><Input id={`received-mrp-${index}`} type="number" min="0" step="0.0001" value={row.mrp || ""} onChange={(event) => setReceiveRows((rows) => rows.map((item, itemIndex) => itemIndex === index ? { ...item, mrp: event.target.value } : item))} /></div></>}</div></div>; })}
          {formError && <p className="product-error" role="alert">{formError}</p>}
        </div><footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={() => setDialogMode("detail")}>Back</Button><Button type="submit" disabled={busy}>{busy ? "Posting…" : "Post receipt"}</Button></footer>
      </form>}
    </dialog>
    {addingSupplier && onAddSupplier && <Contacts contacts={[]} total={0}
      filters={{ q: "", role: "supplier", status: "active", limit: 1, offset: 0 }}
      loading={false} loadError="" onSearch={() => {}} onReload={() => {}} onSetActive={async () => {}}
      onSupplierClose={() => setAddingSupplier(false)}
      onSave={async input => chooseSupplier(await onAddSupplier(input))} />}
  </>;
}
