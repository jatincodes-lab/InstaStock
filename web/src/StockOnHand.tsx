import { ContentSkeleton } from "./components/ui/skeleton";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowDownLeft, ArrowUpRight, Clock3, ClipboardList, FileText, History, Package, RefreshCw, Search, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";

export type StockOnHandRow = {
  productId: string; sku: string; name: string; unit: string; allowsFraction: boolean; trackBatches: boolean; productActive: boolean; quantity: number;
  batchId?: string; batchNumber?: string; batchActive?: boolean; manufacturedAt?: string; expiresAt?: string; mrp?: number; unitCost?: number; reservedQuantity?: number; availableQuantity?: number; quarantineQuantity?: number; damagedQuantity?: number;
};
export type StockOnHandSnapshot = { rows: StockOnHandRow[]; canReadCosts: boolean; canAdjust: boolean };
export type StockMovement = {
  id: string; productId: string; sku: string; name: string; unit: string; batchId?: string; batchNumber?: string;
  quantityDelta: number; businessDate: string; postedAt: string; documentNumber: string; documentType: string;
  reason?: string; unitCost?: number;
};
export type StockMovementPage = { movements: StockMovement[]; nextCursor: string | null; canReadCosts: boolean };
export type StockAdjustmentRequest = {
  idempotencyKey: string; reason: string;
  entries: { productId: string; batchId?: string; quantityDelta: string }[];
};

export function StockOnHandLoading({ warehouseName }: { warehouseName: string }) {
  return <section>
    <header className="dash-page-heading"><div><h1>Stock on hand</h1><p>{warehouseName}</p></div></header>
    <ContentSkeleton label={`Loading stock for ${warehouseName}`} rows={5} />
  </section>;
}

export default function StockOnHand({ snapshot, movements, movementLoading, movementError, branchName, warehouseName, initialQuery = "", onReload, onLoadMovements, onAdjust }: {
  initialQuery?: string;
  snapshot: StockOnHandSnapshot; movements: StockMovementPage | null; movementLoading: boolean; movementError: string;
  branchName: string; warehouseName: string; onReload: () => void; onLoadMovements: (cursor?: string) => void;
  onAdjust: (input: StockAdjustmentRequest) => Promise<{ documentNumber: string }>;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [searchOpen, setSearchOpen] = useState(Boolean(initialQuery));
  const [tab, setTab] = useState<"stock" | "history">("stock");
  const [selected, setSelected] = useState<StockOnHandRow | null>(null);
  const [direction, setDirection] = useState<"increase" | "decrease">("increase");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const dialogRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!selected) return;
    dialogRef.current?.querySelector<HTMLElement>("select, input, button")?.focus();
    return () => triggerRef.current?.focus();
  }, [selected]);
  useEffect(() => {
    if (searchOpen && window.matchMedia("(max-width: 520px)").matches) searchInputRef.current?.focus();
  }, [searchOpen]);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? snapshot.rows.filter((row) => `${row.name} ${row.sku} ${row.batchNumber ?? ""}`.toLowerCase().includes(term)) : snapshot.rows;
  }, [snapshot.rows, query]);
  const totalUnits = snapshot.rows.reduce((sum, row) => sum + row.quantity, 0);

  function stockMobileCard(row: StockOnHandRow) {
    const batchLabel = row.batchNumber ?? (row.trackBatches ? "No active batch" : "—");
    const held = (row.quarantineQuantity || 0) + (row.damagedQuantity || 0);
    return <article className="stock-mobile-card" key={`${row.productId}:${row.batchId ?? "none"}`}>
      <div className="stock-mobile-card-heading"><div className="stock-mobile-product"><strong>{row.name}</strong><small>{row.sku}{!row.productActive && " · Archived product"}</small></div><div className={`stock-mobile-quantity${row.quantity <= 0 ? " is-zero" : ""}`}><strong>{row.quantity.toLocaleString(undefined, { maximumFractionDigits: 3 })} {row.unit}</strong><small>On hand</small></div></div>
      <div className="stock-mobile-card-meta"><span>{snapshot.canReadCosts ? row.unitCost !== undefined ? `Avg. cost ₹${row.unitCost.toLocaleString(undefined, { maximumFractionDigits: 4 })}` : "Not valued" : "Cost hidden"}</span><span>Batch {batchLabel}</span>{snapshot.canAdjust && <Button variant="unstyled" className="stock-adjust-button" onClick={() => showAdjustment(row)} disabled={!row.productActive || row.trackBatches && (!row.batchId || row.batchActive === false)}>Adjust<ArrowUpRight size={14} /></Button>}</div>
      {(row.batchActive === false || row.mrp !== undefined || row.expiresAt || held > 0) && <div className="stock-mobile-card-extra">{row.batchActive === false && <span>Archived batch</span>}{row.mrp !== undefined && <span>MRP ₹{row.mrp.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>}{row.expiresAt && <span>Expires {row.expiresAt}</span>}{held > 0 && <span>Held: {row.quarantineQuantity || 0} quarantine · {row.damagedQuantity || 0} damaged</span>}</div>}
    </article>;
  }

  function movementMobileCard(movement: StockMovement) {
    return <article className="stock-mobile-card stock-movement-mobile-card" key={movement.id}>
      <div className="stock-mobile-card-heading"><div className="stock-mobile-product"><strong>{movement.name}</strong><small>{movement.sku}{movement.batchNumber && ` · Batch ${movement.batchNumber}`}</small></div><strong className={`stock-mobile-quantity-value ${movement.quantityDelta < 0 ? "stock-delta-negative" : "stock-delta-positive"}`}>{movement.quantityDelta < 0 ? "−" : movement.quantityDelta > 0 ? "+" : ""}{Math.abs(movement.quantityDelta).toLocaleString(undefined, { maximumFractionDigits: 3 })} {movement.unit}</strong></div>
      <div className="stock-movement-mobile-meta"><span><Clock3 size={12} /><time dateTime={movement.postedAt}>{new Date(movement.postedAt).toLocaleString(undefined, { month: "numeric", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}</time></span><span><FileText size={12} />{movement.documentNumber}</span></div>
      {movement.reason && <small className="stock-mobile-movement-reason">{movement.reason}</small>}
    </article>;
  }

  function showAdjustment(row: StockOnHandRow) {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSelected(row); setDirection("increase"); setQuantity(""); setReason(""); setError("");
  }

  async function submitAdjustment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const quantityText = quantity.trim();
    if (!/^\d+(?:\.\d{1,3})?$/.test(quantityText) || Number(quantityText) <= 0 || !Number.isFinite(Number(quantityText))) {
      setError("Enter a quantity greater than zero with up to 3 decimal places."); return;
    }
    if (["Piece", "Box"].includes(selected.unit) && !Number.isInteger(Number(quantityText))) {
      setError(`${selected.name} uses whole ${selected.unit.toLowerCase()} units. Enter a whole quantity.`); return;
    }
    if (!reason.trim() || [...reason.trim()].length > 500) { setError("Enter a reason from 1 to 500 characters."); return; }
    setSaving(true); setError("");
    try {
      const quantityDelta = `${direction === "decrease" ? "-" : ""}${quantityText}`;
      const result = await onAdjust({ idempotencyKey, reason: reason.trim(), entries: [{ productId: selected.productId, ...(selected.batchId ? { batchId: selected.batchId } : {}), quantityDelta }] });
      setIdempotencyKey(crypto.randomUUID()); setSaved(`Adjustment ${result.documentNumber} posted.`); setSelected(null); onReload();
    } catch (cause) {
      const code = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "";
      setError(code === "network_error" ? "Connection lost. Retry without changing the entry to avoid a duplicate adjustment." : code === "insufficient_stock" ? "There is not enough stock for this decrease. Reload the balance and try again." : code === "stock_balance_conflict" ? "The saved valuation is out of sync with this balance. Contact an administrator before adjusting it." : code === "idempotency_conflict" ? "This save key belongs to a different adjustment. Reload the page before trying again." : code === "batch_invalid" ? "This batch is no longer active for the selected product. Reload stock and choose an active batch." : code === "not_found" || code === "forbidden" ? "You no longer have permission to adjust stock at this location." : "Could not post the adjustment. Check the entry and try again.");
    } finally { setSaving(false); }
  }

  return <>
    <div className="dash-page-heading product-heading stock-on-hand-heading"><div><p className="dash-eyebrow">INVENTORY</p><h1>Stock on hand</h1><p>Current quantities and every posted stock movement.</p></div><div className="stock-on-hand-heading-actions"><Button type="button" variant="ghost" className="stock-refresh-action" aria-label="Refresh stock" title="Refresh stock" onClick={() => { onReload(); if (tab === "history" && !movementLoading) onLoadMovements(); }}><RefreshCw className="stock-refresh-icon" size={16} /><span className="stock-refresh-label">Refresh</span></Button>{tab === "stock" && snapshot.rows.length > 0 && <Button type="button" variant="outline" className={`stock-search-toggle${searchOpen ? " is-open" : ""}`} aria-label={searchOpen ? "Close stock search" : query ? "Search stock, search active" : "Search stock"} title={searchOpen ? "Close stock search" : "Search stock"} aria-expanded={searchOpen} aria-controls="stock-on-hand-search" onClick={() => setSearchOpen((open) => !open)}>{searchOpen ? <X size={16} /> : <Search size={16} />}{query.trim() && !searchOpen && <span className="stock-search-indicator" aria-hidden="true" />}</Button>}</div></div>
    <div className="opening-stock-page-location"><span className="opening-stock-location-icon"><ClipboardList size={17} /></span><div><small>STOCK LOCATION</small><strong>{branchName} · {warehouseName}</strong></div><span className="opening-stock-count">{snapshot.rows.length} stock rows · {totalUnits.toLocaleString(undefined, { maximumFractionDigits: 3 })} units</span></div>
    <div className="stock-view-tabs" aria-label="Inventory views"><Button variant="unstyled" type="button" aria-pressed={tab === "stock"} onClick={() => setTab("stock")}><Package size={15} />On hand</Button><Button variant="unstyled" type="button" aria-pressed={tab === "history"} onClick={() => { setTab("history"); if (!movementLoading) onLoadMovements(); }}><History size={15} />Movement history</Button></div>
    {saved && <p className="stock-success" role="status">{saved}</p>}
    {tab === "stock" ? <>
      {snapshot.rows.length > 0 && <label id="stock-on-hand-search" className={`product-search stock-search-control${searchOpen ? " is-open" : ""}`}><Search size={16} /><Input ref={searchInputRef} aria-label="Search stock" placeholder="Search products, SKU, or batch" value={query} onChange={(event) => setQuery(event.target.value)} /></label>}
      {filtered.length === 0 ? <section className="dash-card product-no-results"><h2>{snapshot.rows.length ? "No matching stock" : "No products yet"}</h2><p>{snapshot.rows.length ? "Try another product or batch." : "Add products to the catalog to see them here."}</p></section> : <div className="dash-card product-table-wrap stock-on-hand-panel"><table className="product-table stock-on-hand-desktop-table"><thead><tr><th scope="col">SKU / Product</th><th scope="col">Batch</th><th scope="col">On hand</th><th scope="col">Average cost</th>{snapshot.canAdjust && <th scope="col">Action</th>}</tr></thead><tbody>{filtered.map((row) => <tr key={`${row.productId}:${row.batchId ?? "none"}`}><td><span className="sku">{row.sku}</span><div className="product-name-cell">{row.name}</div><small>{row.unit}{!row.productActive && <span className="product-hsn"> · Archived product</span>}</small></td><td>{row.batchNumber ?? (row.trackBatches ? "No active batch" : "—")}{row.batchActive === false && <small className="product-hsn">Archived batch</small>}{row.mrp !== undefined && <small className="product-hsn">MRP ₹{row.mrp}</small>}{row.expiresAt && <small className="product-hsn">Expires {row.expiresAt}</small>}</td><td className="product-stock-cell">{row.quantity.toLocaleString(undefined, { maximumFractionDigits: 3 })} {row.unit}{((row.quarantineQuantity || 0) + (row.damagedQuantity || 0)) > 0 && <small className="product-hsn">Held: {row.quarantineQuantity || 0} quarantine � {row.damagedQuantity || 0} damaged</small>}</td><td>{snapshot.canReadCosts && row.unitCost !== undefined ? `₹${row.unitCost.toLocaleString(undefined, { maximumFractionDigits: 4 })}` : snapshot.canReadCosts ? "Not valued" : "Hidden"}</td>{snapshot.canAdjust && <td><Button variant="unstyled" className="stock-adjust-button" onClick={() => showAdjustment(row)} disabled={!row.productActive || row.trackBatches && (!row.batchId || row.batchActive === false)}>Adjust<ArrowUpRight size={14} /></Button></td>}</tr>)}</tbody></table><div className="stock-on-hand-mobile-list">{filtered.map(stockMobileCard)}</div></div>}
    </> : <section className="dash-card product-table-wrap"><h2 className="stock-history-heading">Movement history</h2>{movementError ? <div role="alert"><p>{movementError}</p><Button variant="ghost" onClick={() => onLoadMovements()}>Try again</Button></div> : movementLoading && !movements ? <ContentSkeleton label="Loading movement history" layout="table" rows={4} /> : movements?.movements.length ? <><table className="product-table stock-movement-table stock-movement-desktop-table"><thead><tr><th scope="col">Date</th><th scope="col">Product</th><th scope="col">Change</th><th scope="col">Document / reason</th></tr></thead><tbody>{movements.movements.map((movement) => <tr key={movement.id}><td>{new Date(movement.postedAt).toLocaleString()}</td><td><span className="sku">{movement.sku}</span><div className="product-name-cell">{movement.name}</div>{movement.batchNumber && <small>{movement.batchNumber}</small>}</td><td className={`stock-movement-change ${movement.quantityDelta < 0 ? "stock-delta-negative" : "stock-delta-positive"}`}>{movement.quantityDelta < 0 ? "-" : movement.quantityDelta > 0 ? "+" : ""}{Math.abs(movement.quantityDelta).toLocaleString(undefined, { maximumFractionDigits: 3 })} {movement.unit}</td><td><strong>{movement.documentNumber}</strong>{movement.reason && <small className="stock-movement-reason">{movement.reason}</small>}</td></tr>)}</tbody></table><div className="stock-movement-mobile-list">{movements.movements.map(movementMobileCard)}</div>{movements.nextCursor && <div className="stock-more"><Button variant="ghost" disabled={movementLoading} onClick={() => onLoadMovements(movements.nextCursor!)}>{movementLoading ? "Loading…" : "Load older movements"}</Button></div>}</> : <p className="product-note">No stock movements have been posted at this location.</p>}</section>}
    {selected && <div className="stock-adjustment-backdrop" role="dialog" aria-modal="true" aria-labelledby="stock-adjustment-title" ref={dialogRef} onKeyDown={(event) => { if (event.key === "Escape" && !saving) setSelected(null); if (event.key === "Tab") { const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)') ?? [])]; if (focusable.length && event.shiftKey && document.activeElement === focusable[0]) { event.preventDefault(); focusable.at(-1)?.focus(); } else if (focusable.length && !event.shiftKey && document.activeElement === focusable.at(-1)) { event.preventDefault(); focusable[0].focus(); } } }} onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setSelected(null); }}><form className="stock-adjustment-dialog" onSubmit={submitAdjustment}><header><div><p className="dash-eyebrow">STOCK ADJUSTMENT</p><h2 id="stock-adjustment-title">{selected.name}</h2><p>{selected.batchNumber ? `Batch ${selected.batchNumber} · ` : ""}Current quantity: {selected.quantity} {selected.unit}</p></div><Button variant="unstyled" type="button" aria-label="Close adjustment" disabled={saving} onClick={() => setSelected(null)}>×</Button></header><label className="stock-adjustment-field">Adjustment type<select value={direction} disabled={saving} onChange={(event) => setDirection(event.target.value as "increase" | "decrease")}><option value="increase">Add stock</option><option value="decrease">Remove stock</option></select></label><label className="stock-adjustment-field">Quantity<Input type="number" inputMode="decimal" min={selected.unit === "Piece" || selected.unit === "Box" ? "1" : "0.001"} step={selected.unit === "Piece" || selected.unit === "Box" ? "1" : "0.001"} value={quantity} disabled={saving} onChange={(event) => setQuantity(event.target.value)} /></label><label className="stock-adjustment-field">Reason<Input maxLength={500} placeholder="e.g. Physical count correction" value={reason} disabled={saving} onChange={(event) => setReason(event.target.value)} /></label>{error && <p className="product-error" role="alert">{error}</p>}<footer><Button type="button" variant="ghost" disabled={saving} onClick={() => setSelected(null)}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? "Posting…" : "Post adjustment"}{direction === "increase" ? <ArrowUpRight size={15} /> : <ArrowDownLeft size={15} />}</Button></footer></form></div>}
  </>;
}
