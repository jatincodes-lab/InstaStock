import { ContentSkeleton } from "./components/ui/skeleton";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, ClipboardList, LoaderCircle, Plus, RefreshCw, Search, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { useConfirmDialog } from "./components/ConfirmDialog";
import { AuthError, createAuthClient, type StockCount, type StockCountSummary } from "./lib/auth.mjs";
import type { Product } from "./ProductCatalog";
import "./stock-counts.css";

type Location = { id: string; name: string; branchName: string };
type Filter = "all" | StockCountSummary["status"];
type Entry = { quantity: string; note: string };
const auth = createAuthClient();
const today = () => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };
const newKey = () => crypto.randomUUID();
const quantityLabel = (value: string | null | undefined) => value === null || value === undefined ? "—" : Number(value).toLocaleString("en-IN", { maximumFractionDigits: 3 });
const dateLabel = (value: string) => { const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }); };
const errorLabel = (error: unknown) => error instanceof AuthError ? ({
  count_scope_conflict: "An open count already includes one or more selected products in this warehouse. Open that count or choose different products.",
  batch_setup_required: "A selected batch tracked product has no active batch to count. Set up its batch first, then start this count again.",
  idempotency_conflict: "This start request was already used with different details. Refresh and start again.",
  stale_count: "Someone else updated this count. Reload it to see the latest quantities before saving.",
  count_incomplete: "Enter a quantity for every row. Use 0 when you counted none; leave blank only while the count is still a draft.",
  count_reconciliation_conflict: "Stock changed after the physical count and the variance cannot be applied safely. Recount the affected items in a new count.",
  stock_reserved: "This variance would reduce stock below quantities reserved for confirmed sales. Resolve those orders or recount before approval.",
  count_not_editable: "This count is no longer open for edits. Reload to see its current status.",
  count_not_reopenable: "This count has already been approved or cancelled and cannot be sent back.",
  whole_quantity_required: "This product uses whole units. Enter a whole number.",
  validation_failed: "Check the selected products and quantities, then try again.",
} as Record<string, string>)[error.code] || "The stock count could not be saved. Refresh and try again." : "Could not reach the server. Check your connection and retry.";
const filters: Array<{ id: Filter; label: string }> = [{ id: "all", label: "All counts" }, { id: "in_progress", label: "In progress" }, { id: "submitted", label: "Needs review" }, { id: "approved", label: "Approved" }, { id: "cancelled", label: "Cancelled" }];
const statusLabel: Record<StockCountSummary["status"], string> = { in_progress: "In progress", submitted: "Needs review", approved: "Approved", cancelled: "Cancelled" };

export default function StockCounts({ tenantId, warehouses, products, currentWarehouseId, productsLoading, productsLoadError, onReloadProducts, canCreate, canEnter, canApprove, onOpenOrder }: {
  tenantId: string; warehouses: Location[]; products: Product[]; currentWarehouseId: string; productsLoading: boolean; productsLoadError: string; onReloadProducts: () => void;
  canCreate: boolean; canEnter: boolean; canApprove: boolean;
  onOpenOrder: (orderId: string) => void;
}) {
  const { confirm } = useConfirmDialog();
  const [items, setItems] = useState<StockCountSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [selectedId, setSelectedId] = useState("");
  const [count, setCount] = useState<StockCount | null>(null);
  const [countLoading, setCountLoading] = useState(false);
  const [reservation, setReservation] = useState<Record<string, string>>({});
  const [countError, setCountError] = useState("");
  const [working, setWorking] = useState(false);
  const [creating, setCreating] = useState(false);
  const [warehouseId, setWarehouseId] = useState(currentWarehouseId);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [productSearch, setProductSearch] = useState("");
  const [selectedProducts, setSelectedProducts] = useState<string[]>([]);
  const [blindCount, setBlindCount] = useState(true);
  const [draft, setDraft] = useState<Record<string, Entry>>({});
  const [saved, setSaved] = useState(false);
  const createOperation = useRef<{ signature: string; key: string } | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (searchOpen && window.matchMedia("(max-width: 600px)").matches) searchInputRef.current?.focus();
  }, [searchOpen]);

  const reload = async () => {
    setLoading(true); setLoadError("");
    try { setItems((await auth.stockCounts(tenantId)).counts); }
    catch (error) { setLoadError(errorLabel(error)); }
    finally { setLoading(false); }
  };
  const openCount = async (id: string) => {
    setSelectedId(id); setCountLoading(true); setCountError(""); setSaved(false);
    try {
      const result = await auth.stockCount(tenantId, id);
      setCount(result);
      setDraft(Object.fromEntries(result.lines.map((line) => [line.id, { quantity: line.countedQuantity ?? "", note: line.note ?? "" }])));
    } catch (error) { setCount(null); setCountError(errorLabel(error)); }
    finally { setCountLoading(false); }
  };
  useEffect(() => { setSelectedId(""); setCount(null); setCreating(false); setSelectedProducts([]); setWarehouseId(currentWarehouseId); void reload(); }, [tenantId]);
  useEffect(() => { if (!selectedId) setWarehouseId(currentWarehouseId); }, [currentWarehouseId, selectedId]);

  const visibleProducts = useMemo(() => {
    const term = productSearch.trim().toLocaleLowerCase();
    return products.filter((product) => !term || `${product.name} ${product.sku} ${product.categoryName || ""} ${product.parentCategoryName || ""}`.toLocaleLowerCase().includes(term));
  }, [products, productSearch]);
  const visibleCounts = useMemo(() => items.filter((item) => (filter === "all" || item.status === filter) && (!search.trim() || `${item.number} ${item.warehouse} ${item.status}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))), [items, filter, search]);
  const counted = count?.lines.filter((line) => (draft[line.id]?.quantity ?? "") !== "").length ?? 0;
  const differences = count?.lines.filter((line) => line.expectedQuantity !== null && (draft[line.id]?.quantity ?? "") !== "" && Number(draft[line.id]?.quantity) !== Number(line.expectedQuantity)).length ?? 0;
  const allEntered = Boolean(count?.lines.length && counted === count.lines.length);

  const toggleProduct = (id: string) => setSelectedProducts((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const toggleVisibleProducts = () => {
    const ids = visibleProducts.map((product) => product.id);
    const allSelected = ids.length > 0 && ids.every((id) => selectedProducts.includes(id));
    setSelectedProducts((current) => allSelected ? current.filter((id) => !ids.includes(id)) : [...new Set([...current, ...ids])]);
  };
  const startCount = async () => {
    if (working || !warehouseId || !selectedProducts.length) return;
    if (selectedProducts.length > 500) { setCountError("A count can include up to 500 products. Remove some selections and start separate counts."); return; }
    setWorking(true); setCountError("");
    try {
      const businessDate = today();
      const signature = JSON.stringify([warehouseId, businessDate, [...selectedProducts].sort(), blindCount]);
      if (createOperation.current?.signature !== signature) createOperation.current = { signature, key: newKey() };
      const result = await auth.createStockCount(tenantId, { idempotencyKey: createOperation.current.key, warehouseId, businessDate, productIds: selectedProducts, blindCount });
      createOperation.current = null;
      setCreating(false); setSelectedProducts([]); setProductSearch("");
      await reload(); await openCount(result.id);
    } catch (error) { setCountError(errorLabel(error)); }
    finally { setWorking(false); }
  };
  const saveCount = async () => {
    if (!count || working || count.status !== "in_progress") return;
    setWorking(true); setCountError(""); setSaved(false);
    try {
      await auth.saveStockCount(tenantId, count.id, { expectedVersion: count.version, entries: count.lines.map((line) => ({ lineId: line.id, countedQuantity: draft[line.id]?.quantity.trim() || null, note: draft[line.id]?.note.trim() || null })) });
      await openCount(count.id); setSaved(true); await reload();
    } catch (error) { const message = errorLabel(error); if (error instanceof AuthError && error.code === "stale_count" && count) await openCount(count.id); setCountError(message); }
    finally { setWorking(false); }
  };
  const runAction = async (action: "submit" | "approve" | "reopen" | "cancel") => {
    setReservation({});
    if (!count || working) return;
    if (action === "approve" && !await confirm({ title: "Approve stock count?", message: "This posts the reviewed differences as stock adjustments. The approved count cannot be edited.", confirmLabel: "Approve count" })) return;
    if (action === "reopen" && !await confirm({ title: "Send count back for recount?", message: "Saved quantities will be cleared so staff can count these products again.", confirmLabel: "Send back" })) return;
    if (action === "cancel" && !await confirm({ title: "Cancel this count?", message: "The draft will be closed without changing stock.", confirmLabel: "Cancel count", danger: true })) return;
    setWorking(true); setCountError(""); setSaved(false);
    try {
      if (action === "submit") {
        await auth.saveStockCount(tenantId, count.id, { expectedVersion: count.version, entries: count.lines.map((line) => ({ lineId: line.id, countedQuantity: draft[line.id]?.quantity.trim() || null, note: draft[line.id]?.note.trim() || null })) });
      }
      await auth.stockCountAction(tenantId, count.id, action);
      await reload(); await openCount(count.id);
    } catch (error) {
      if (error instanceof AuthError && error.code === "stock_reserved") setReservation(error.fields);
      const message = errorLabel(error); if (error instanceof AuthError && ["stale_count", "count_incomplete", "count_reconciliation_conflict", "stock_reserved", "count_not_editable", "count_not_submittable", "count_not_approvable", "count_not_cancellable", "count_not_reopenable"].includes(error.code)) await openCount(count.id); setCountError(message); }
    finally { setWorking(false); }
  };
  const backToList = () => { setSelectedId(""); setCount(null); setCountError(""); setSaved(false); };

  return <div className="stock-counts-page">
    <header className="stock-counts-heading"><div><p className="dash-eyebrow">INVENTORY CONTROL</p><h1>Stock counts</h1><p>Count what is physically in a warehouse and review differences before stock changes.</p></div><div className="stock-counts-heading-actions">{!selectedId && !creating && <Button type="button" variant="outline" className="stock-count-search-toggle" aria-label={searchOpen ? "Close stock count search" : search ? "Search stock counts, search active" : "Search stock counts"} title={searchOpen ? "Close search" : "Search stock counts"} aria-expanded={searchOpen} aria-controls="stock-count-search" onClick={() => setSearchOpen((open) => !open)}>{searchOpen ? <X size={16} /> : <Search size={16} />}{search && !searchOpen && <span className="stock-count-search-indicator" aria-hidden="true" />}</Button>}{!selectedId && canCreate && <Button type="button" className="stock-count-start-action" aria-label="Start stock count" title="Start stock count" onClick={() => { setCreating((value) => !value); setCountError(""); }}><Plus size={16} /><span>Start stock count</span></Button>}</div></header>

    {countError && <div className="stock-count-error" role="alert">{countError}
      {reservation.product && <div>
        <strong>{reservation.product}</strong> ? Counted {reservation.counted} ? Reserved {reservation.reserved}
        {Object.entries(reservation).filter(([key]) => key.startsWith("order:")).map(([key, number]) =>
          <Button key={key} variant="link" onClick={() => onOpenOrder(key.slice(6))}>{number}</Button>)}
        {reservation.moreOrders && <p>{reservation.moreOrders}</p>}
      </div>}
      <Button variant="unstyled" type="button" aria-label="Dismiss message" onClick={() => setCountError("")}>×</Button></div>}

    {creating && !selectedId && <section className="dash-card stock-count-create"><div className="stock-count-section-heading"><div><h2>Set up a count</h2><p>Choose a warehouse and products. Batch tracked items are counted by batch.</p></div><Button variant="unstyled" className="stock-count-text-button" type="button" onClick={() => setCreating(false)}>Close</Button></div>
      <div className="stock-count-create-fields"><Label>Warehouse<select value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)}>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.branchName} · {warehouse.name}</option>)}</select></Label><label className="stock-count-blind"><input type="checkbox" checked={blindCount} onChange={(event) => setBlindCount(event.target.checked)} /><span><strong>Hide expected quantities while counting</strong><small>Helps staff count independently. Differences appear after submission.</small></span></label></div>
      <div className="stock-count-product-picker"><div className="stock-count-picker-heading"><label className="stock-count-search"><Search size={16} /><Input value={productSearch} onChange={(event) => setProductSearch(event.target.value)} placeholder="Search products by name, category, or SKU" aria-label="Search products for count" /></label><Button variant="ghost" onClick={toggleVisibleProducts} disabled={!visibleProducts.length}>{visibleProducts.length > 0 && visibleProducts.every((product) => selectedProducts.includes(product.id)) ? "Clear visible" : "Select visible"}</Button><span>{selectedProducts.length} selected</span></div>
        {productsLoadError ? <div className="stock-count-empty" role="alert">{productsLoadError}<Button variant="ghost" onClick={onReloadProducts}><RefreshCw size={14} /> Retry product list</Button></div> : productsLoading ? <ContentSkeleton label="Loading products" layout="list" rows={3} /> : visibleProducts.length ? <div className="stock-count-product-list">{visibleProducts.map((product) => <label key={product.id} className="stock-count-product-choice"><input type="checkbox" checked={selectedProducts.includes(product.id)} onChange={() => toggleProduct(product.id)} /><span><strong>{product.name}</strong><small>{product.categoryName || "Uncategorized"} · SKU {product.sku} · {product.unit}{product.trackBatches ? " · Batch tracked" : ""}</small></span></label>)}</div> : <div className="stock-count-empty">No products match your search.</div>}
      </div><p className="stock-count-footnote">Counts support up to 500 products and 1,000 product or batch rows at a time. Products with no active batch cannot be counted until a batch is set up.</p><div className="stock-count-form-actions"><Button variant="ghost" onClick={() => { setCreating(false); setSelectedProducts([]); }}>Cancel</Button><Button onClick={() => void startCount()} disabled={working || !warehouseId || !selectedProducts.length || productsLoading}>{working && <LoaderCircle className="stock-count-spinner" size={15} />} Start count</Button></div>
    </section>}

    {selectedId ? <section className="dash-card stock-count-detail">
      <div className="stock-count-detail-top"><Button variant="ghost" onClick={backToList}><ArrowLeft size={15} /> All counts</Button>{count && <span className={`stock-count-status status-${count.status}`}>{statusLabel[count.status]}</span>}</div>
      {countLoading ? <ContentSkeleton label="Loading count" layout="form" rows={3} /> : count ? <>
        <div className="stock-count-section-heading"><div><p className="dash-eyebrow">{count.number} · {dateLabel(count.businessDate)}</p><h2>{count.warehouse}</h2><p>{count.lines.length} product or batch rows · {count.blindCount ? "Blind count" : "Expected quantities shown"}</p></div>{count.status === "in_progress" && canCreate && <Button variant="ghost" onClick={() => void runAction("cancel")} disabled={working}>Cancel count</Button>}</div>
        {count.status === "in_progress" && <div className="stock-count-progress" aria-live="polite"><span>{counted} of {count.lines.length} counted</span><span>{count.blindCount ? "Expected quantities hidden" : `${differences} differences so far`}</span></div>}
        {count.status === "submitted" && <div className="stock-count-review-note"><Check size={16} /> Review the differences. Approval applies the adjustments and records them in stock history.</div>}
        {count.status === "submitted" && count.lines.some((line) => line.hadMovement) && <div className="stock-count-activity-note" role="status">Stock activity occurred during this count. Expected quantities include movements recorded before each product was counted.</div>}
        {count.lines.length ? <div className="stock-count-table-wrap"><table className="stock-count-table"><thead><tr><th>Product</th><th>System says</th><th>Counted</th><th>Difference</th><th>Note</th></tr></thead><tbody>{count.lines.map((line) => {
          const entry = draft[line.id] || { quantity: "", note: "" };
          const delta = line.expectedQuantity === null || !entry.quantity.trim() ? null : Number(entry.quantity) - Number(line.expectedQuantity);
          return <tr key={line.id} className={delta !== null && delta !== 0 ? "has-variance" : ""}><th scope="row"><strong>{line.product}</strong><small>{line.sku} · {line.unit}{line.batch ? ` · Batch ${line.batch}` : line.batchId ? " · Batch" : ""}</small></th><td>{quantityLabel(line.expectedQuantity)}</td><td>{count.status === "in_progress" && canEnter ? <label className="stock-count-quantity"><Input inputMode={line.allowsFraction ? "decimal" : "numeric"} value={entry.quantity} onChange={(event) => setDraft((current) => ({ ...current, [line.id]: { ...entry, quantity: event.target.value.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1").slice(0, 22) } }))} aria-label={`Counted quantity for ${line.product}${line.batch ? ` batch ${line.batch}` : ""}`} placeholder="Enter quantity" /> <span>{line.unit}</span></label> : quantityLabel(line.countedQuantity)}</td><td className={delta === null || delta === 0 ? "" : delta < 0 ? "stock-count-negative" : "stock-count-positive"}>{delta === null ? "—" : `${delta > 0 ? "+" : ""}${quantityLabel(String(delta))}`}</td><td>{count.status === "in_progress" && canEnter ? <Input className="stock-count-note" value={entry.note} onChange={(event) => setDraft((current) => ({ ...current, [line.id]: { ...entry, note: event.target.value } }))} placeholder="Optional note" aria-label={`Note for ${line.product}`} maxLength={500} /> : line.note || "—"}</td></tr>;
        })}</tbody></table></div> : <div className="stock-count-empty">This count has no product rows. Cancel it and start a count with active products and batches.</div>}
        {saved && <p className="stock-count-saved" role="status"><Check size={14} /> Draft saved.</p>}
        <div className="stock-count-footer"><span>{count.status === "in_progress" ? "Your draft is saved when you choose Save progress." : count.status === "approved" ? "Approved quantities and any adjustments are in stock history." : count.status === "cancelled" ? "This count was cancelled; it did not change stock." : `${differences} rows differ from expected stock.`}</span><div>{count.status === "in_progress" && canEnter && <><Button variant="ghost" onClick={() => void saveCount()} disabled={working || !count.lines.length}>{working && <LoaderCircle className="stock-count-spinner" size={15} />} Save progress</Button><Button onClick={() => void runAction("submit")} disabled={working || !allEntered}>{working && <LoaderCircle className="stock-count-spinner" size={15} />} Submit for review</Button></>}{count.status === "submitted" && canApprove && <><Button variant="ghost" onClick={() => void runAction("reopen")} disabled={working}>Send back for recount</Button><Button onClick={() => void runAction("approve")} disabled={working || !count.lines.length}>{working && <LoaderCircle className="stock-count-spinner" size={15} />} Approve and apply changes</Button></>}</div></div>
      </> : <div className="stock-count-empty" role="alert">{countError || "This count could not be loaded."}<Button variant="ghost" onClick={() => void openCount(selectedId)}><RefreshCw size={14} /> Try again</Button></div>}
    </section> : !creating && <>
      <div className="stock-count-list-tools"><label id="stock-count-search" className={`stock-count-search-control${searchOpen ? " is-open" : ""}`}><span className="sr-only">Search counts</span><Search size={15} /><Input ref={searchInputRef} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search count number or warehouse" /></label><div className="stock-count-filters" role="group" aria-label="Filter stock counts">{filters.map((item) => <Button variant="unstyled" type="button" key={item.id} aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>{item.label}</Button>)}</div></div>
      {loadError ? <div className="stock-count-empty" role="alert">{loadError}<Button variant="ghost" onClick={() => void reload()}><RefreshCw size={14} /> Retry</Button></div> : loading ? <ContentSkeleton label="Loading stock counts" layout="table" rows={5} /> : visibleCounts.length ? <div className="stock-count-list">{visibleCounts.map((item) => <Button variant="unstyled" className="stock-count-list-item" type="button" key={item.id} onClick={() => void openCount(item.id)}><span className="stock-count-list-icon"><ClipboardList size={18} /></span><span className="stock-count-list-main"><strong>{item.number}</strong><small>{item.warehouse} · Started {dateLabel(item.businessDate)}</small></span><span className="stock-count-list-progress">{item.countedCount} / {item.lineCount} counted</span><span className={`stock-count-status status-${item.status}`}>{statusLabel[item.status]}</span><span className="stock-count-open">→</span></Button>)}</div> : <div className="stock-count-empty"><ClipboardList size={25} /><strong>No stock counts here yet</strong><span>Start a count to compare physical quantities with stockroom records.</span>{canCreate && <Button onClick={() => setCreating(true)}><Plus size={15} /> Start stock count</Button>}</div>}
    </>}
  </div>;
}

