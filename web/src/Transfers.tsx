import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Plus, RefreshCw, Warehouse } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { useConfirmDialog } from "./components/ConfirmDialog";
import { AuthError, createAuthClient, type StockTransfer } from "./lib/auth.mjs";
import type { StockOnHandRow, StockOnHandSnapshot } from "./StockOnHand";
import "./transfers.css";

type Location = { id: string; name: string; branchName: string };
type DraftLine = { key: string; productId: string; batchId: string | null; quantity: string; name: string; batch: string | null; unit: string };
type Filter = "all" | "draft" | "in_transit" | "completed";
const filters: { id: Filter; label: string }[] = [{ id: "all", label: "All" }, { id: "draft", label: "Draft" }, { id: "in_transit", label: "In transit" }, { id: "completed", label: "Completed" }];
const auth = createAuthClient();
const idempotencyKey = () => crypto.randomUUID();
const errorCopy = (error: unknown) => error instanceof AuthError ? ({
  insufficient_stock: "There is not enough unreserved stock to ship this quantity.",
  stock_valuation_unavailable: "Stock valuation is out of sync. Contact an administrator before shipping.",
  transfer_not_actionable: "This transfer cannot take that action in its current status.",
  receive_quantity_exceeds_transit: "You cannot receive more than the quantity currently in transit.",
  ship_quantity_exceeds_remaining: "The shipment exceeds the unshipped quantity.",
  whole_quantity_required: "This product requires a whole-number quantity.",
} as Record<string, string>)[error.code] || "The transfer could not be saved. Refresh and try again." : "We could not reach the server. Check your connection and retry.";

function hasTransit(item: StockTransfer) { return item.lines.some((line) => line.inTransit > 0); }
function matchesFilter(item: StockTransfer, filter: Filter) {
  if (filter === "all") return true;
  if (filter === "draft") return item.status === "draft";
  if (filter === "completed") return item.status === "received" || item.status === "cancelled";
  return hasTransit(item) || ["partially_shipped", "partially_received", "in_transit"].includes(item.status);
}
function quantityText(value: number | string) { return Number(value).toLocaleString(undefined, { maximumFractionDigits: 3 }); }

export default function Transfers({ tenantId, warehouses }: { tenantId: string; warehouses: Location[] }) {
  const { confirm, prompt } = useConfirmDialog();
  const [items, setItems] = useState<StockTransfer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [source, setSource] = useState("");
  const [destination, setDestination] = useState("");
  const [snapshot, setSnapshot] = useState<StockOnHandSnapshot | null>(null);
  const [product, setProduct] = useState("");
  const [quantity, setQuantity] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    try { setItems((await auth.transfers(tenantId)).transfers); }
    catch (cause) { setError(errorCopy(cause)); }
    finally { setLoading(false); }
  }, [tenantId]);

  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => {
    let current = true;
    setSnapshot(null); setProduct(""); setQuantity("");
    if (source) auth.stockOnHand(tenantId, source).then((value) => { if (current) setSnapshot(value); }).catch(() => { if (current) setError("Could not load source stock."); });
    return () => { current = false; };
  }, [source, tenantId]);

  const choices = useMemo(() => (snapshot?.rows || []).filter((row) => row.productActive && (row.availableQuantity ?? row.quantity) > 0), [snapshot]);
  const selected = choices.find((row) => `${row.productId}:${row.batchId || ""}` === product);
  const filteredItems = useMemo(() => items.filter((item) => matchesFilter(item, filter)), [items, filter]);
  const counts = useMemo(() => Object.fromEntries(filters.map(({ id }) => [id, items.filter((item) => matchesFilter(item, id)).length])) as Record<Filter, number>, [items]);

  function addLine() {
    if (!selected || !quantity || Number(quantity) <= 0 || Number(quantity) > (selected.availableQuantity ?? selected.quantity)) return;
    if (["Piece", "Box"].includes(selected.unit) && !Number.isInteger(Number(quantity))) { setError(`${selected.name} uses whole ${selected.unit.toLowerCase()} units.`); return; }
    setLines((current) => [...current, { key: idempotencyKey(), productId: selected.productId, batchId: selected.batchId ?? null, quantity, name: selected.name, batch: selected.batchNumber ?? null, unit: selected.unit }]);
    setProduct(""); setQuantity(""); setError("");
  }

  const lineSummary = useMemo(() => {
    const totals = new Map<string, number>();
    for (const line of lines) totals.set(line.unit, Math.round(((totals.get(line.unit) || 0) + Number(line.quantity)) * 1000) / 1000);
    return [...totals].map(([unit, total]) => `${quantityText(total)} ${unit}`).join(" · ");
  }, [lines]);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!source || !destination || source === destination || !lines.length) return;
    setSaving(true); setError("");
    try {
      const now = new Date();
      const businessDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      await auth.createTransfer(tenantId, { sourceWarehouseId: source, destinationWarehouseId: destination, businessDate, lines: lines.map(({ productId, batchId, quantity: amount }) => ({ productId, batchId, quantity: amount })), idempotencyKey: idempotencyKey() });
      setLines([]); setQuantity(""); await reload();
    } catch (cause) { setError(errorCopy(cause)); }
    finally { setSaving(false); }
  }

  async function runAction(item: StockTransfer, action: "ship" | "receive" | "cancel" | "discrepancy") {
    try {
      if (action === "cancel" && !await confirm({ title: "Cancel transfer remainder?", message: "Unshipped quantities will be cancelled. Stock already in transit will remain available to receive.", confirmLabel: "Cancel remainder", danger: true })) return;
      const reason = action === "discrepancy" ? await prompt({ title: "Report transfer discrepancy", message: "This quantity will be removed from stock in transit and recorded as lost or damaged.", inputLabel: "Reason", placeholder: "For example: carton damaged during delivery", confirmLabel: "Record discrepancy", danger: true }) : null;
      if (action === "discrepancy" && !reason) return;
      const actionLines = item.lines.flatMap((line) => {
        const amount = action === "ship" ? line.quantity - line.shipped - line.cancelled : line.inTransit;
        return amount > 0 ? [{ lineId: line.id, quantity: String(amount) }] : [];
      });
      const body = action === "cancel" ? { idempotencyKey: idempotencyKey(), reason: "Cancelled by user" } : { idempotencyKey: idempotencyKey(), lines: actionLines, ...(reason ? { reason } : {}) };
      await auth.transferAction(tenantId, item.id, action, body); await reload();
    } catch (cause) { await reload(); setError(errorCopy(cause)); }
  }

  function progress(line: StockTransfer["lines"][number]) { return Math.min(100, Math.max(0, line.quantity ? line.shipped / line.quantity * 100 : 0)); }

  return <div className="transfers-page">
    <header className="dash-page-heading transfer-page-heading">
      <div><h1>Stock transfers</h1><p>Move stock between your warehouses. Drafts don’t change stock until shipped.</p></div>
      <Button variant="ghost" className="transfer-refresh" onClick={() => void reload()} aria-label="Refresh transfers"><RefreshCw size={14} />Refresh</Button>
    </header>

    {error && <div className="transfer-error" role="alert">{error}<button type="button" onClick={() => setError("")}>Dismiss</button></div>}

    <section className="dash-card transfer-create">
      <div className="transfer-create-heading"><h2><Plus size={16} />New transfer</h2><span>Draft until shipped</span></div>
      <form onSubmit={create}>
        <div className="transfer-location-fields">
          <div><Label htmlFor="transfer-source">From warehouse</Label><select id="transfer-source" value={source} onChange={async (event) => { const next = event.target.value; if (next === source) return; if (lines.length && !await confirm({ title: "Change source warehouse?", message: "The products already added are from the current source. Changing it will clear those lines.", confirmLabel: "Change source", danger: true })) return; setLines([]); setSource(next); }} required><option value="">Choose source</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.branchName} · {warehouse.name}</option>)}</select></div>
          <ArrowLeftRight size={16} aria-hidden="true" />
          <div><Label htmlFor="transfer-destination">To warehouse</Label><select id="transfer-destination" value={destination} onChange={(event) => setDestination(event.target.value)} required><option value="">Choose destination</option>{warehouses.filter((warehouse) => warehouse.id !== source).map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.branchName} · {warehouse.name}</option>)}</select></div>
        </div>

        <div className="transfer-line-builder">
          <div><Label htmlFor="transfer-product">Product and batch</Label><select id="transfer-product" value={product} onChange={(event) => setProduct(event.target.value)} disabled={!snapshot}><option value="">{source ? "Search stocked product" : "Choose source first"}</option>{choices.map((row: StockOnHandRow) => <option key={`${row.productId}:${row.batchId || ""}`} value={`${row.productId}:${row.batchId || ""}`}>{row.name}{row.batchNumber ? ` · Batch ${row.batchNumber}` : ""} · {quantityText(row.availableQuantity ?? row.quantity)} {row.unit} available</option>)}</select></div>
          <div><Label htmlFor="transfer-quantity">Quantity{selected ? ` (${selected.unit})` : ""}</Label><Input id="transfer-quantity" type="number" inputMode="decimal" min={selected && ["Piece", "Box"].includes(selected.unit) ? "1" : "0.001"} step={selected && ["Piece", "Box"].includes(selected.unit) ? "1" : "0.001"} max={selected ? selected.availableQuantity ?? selected.quantity : undefined} value={quantity} onChange={(event) => setQuantity(event.target.value)} disabled={!selected} /></div>
          <Button type="button" variant="ghost" className="transfer-add-line" disabled={!selected || !quantity || Number(quantity) > (selected?.availableQuantity ?? selected?.quantity ?? 0)} onClick={addLine}><Plus size={14} />Add item</Button>
        </div>

        {lines.length > 0 && <div className="transfer-draft-table-wrap"><table className="transfer-draft-table"><thead><tr><th>Item</th><th>Quantity</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{lines.map((line) => <tr key={line.key}><td><strong>{line.name}</strong>{line.batch && <small>Batch · {line.batch}</small>}</td><td>{quantityText(line.quantity)} {line.unit}</td><td><button type="button" onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))} aria-label={`Remove ${line.name}`}>Remove</button></td></tr>)}</tbody></table></div>}

        <footer className="transfer-create-footer"><span>{lines.length ? <>{lines.length} {lines.length === 1 ? "item" : "items"} · {lineSummary} total</> : "Add one or more items to continue."}</span><Button type="submit" disabled={saving || !lines.length || !source || !destination || source === destination}>{saving ? "Saving…" : "Save draft transfer"}</Button></footer>
      </form>
    </section>

    <section className="dash-card transfer-list">
      <header className="transfer-list-heading"><div><h2>Transfers <span>{items.length}</span></h2></div><div className="transfer-filters" role="tablist" aria-label="Filter transfers">{filters.map(({ id, label }) => <button key={id} type="button" role="tab" aria-selected={filter === id} className={filter === id ? "is-active" : ""} onClick={() => setFilter(id)}>{label}<span>{counts[id]}</span></button>)}</div></header>
      {loading ? <div className="transfer-skeleton" aria-label="Loading transfers"><i /><i /><i /></div> : !filteredItems.length ? <div className="transfer-empty"><Warehouse size={23} /><strong>{items.length ? "No transfers in this view" : "No transfers yet"}</strong><span>{items.length ? "Choose another status filter to see transfers." : "Create a draft above to move stock."}</span></div> : <div className="transfer-table-wrap"><table className="transfer-table"><thead><tr><th>Transfer</th><th>Route</th><th>Items shipped</th><th>Status</th><th>Actions</th></tr></thead><tbody>{filteredItems.map((item) => <tr key={item.id}>
        <td><strong>{item.number}</strong><small>{item.businessDate}</small></td>
        <td><span>{item.sourceWarehouse}</span><ArrowLeftRight size={13} /><span>{item.destinationWarehouse}</span></td>
        <td><div className="transfer-progress-list">{item.lines.map((line) => <div className="transfer-progress-item" key={line.id}><div><strong>{line.product}</strong><span>{quantityText(line.shipped)} of {quantityText(line.quantity)} {line.unit}{line.batch ? ` · ${line.batch}` : ""}</span></div><div className="transfer-progress-track" role="progressbar" aria-label={`${line.product} shipped`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress(line))}><span style={{ width: `${progress(line)}%` }} /></div></div>)}</div></td>
        <td><span className={`transfer-status status-${item.status}`}>{item.status === "received" || item.status === "cancelled" ? "Completed" : item.status.replaceAll("_", " ")}</span></td>
        <td className="transfer-actions">{["draft", "partially_shipped"].includes(item.status) && <Button onClick={() => void runAction(item, "ship")}><ArrowUpRight size={14} />Ship</Button>}{hasTransit(item) && <Button variant="ghost" onClick={() => void runAction(item, "receive")}><ArrowDownLeft size={14} />Receive</Button>}{hasTransit(item) && <button type="button" className="transfer-action-link" onClick={() => void runAction(item, "discrepancy")}>Report loss</button>}{!["cancelled", "received"].includes(item.status) && <button type="button" className="transfer-action-link transfer-cancel-link" onClick={() => void runAction(item, "cancel")}>Cancel</button>}</td>
      </tr>)}</tbody></table></div>}
    </section>
  </div>;
}
