import { ContentSkeleton } from "./components/ui/skeleton";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Clock3, Package, Plus, RefreshCw, Warehouse, X } from "lucide-react";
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
type TransferAction = "ship" | "receive" | "discrepancy" | "cancel";
type DialogState = { kind: "detail"; id: string } | { kind: "action"; id: string; action: TransferAction } | null;
const filters: { id: Filter; label: string }[] = [{ id: "all", label: "All" }, { id: "draft", label: "Draft" }, { id: "in_transit", label: "In transit" }, { id: "completed", label: "Completed" }];
const auth = createAuthClient();
const idempotencyKey = () => crypto.randomUUID();
const errorCopy = (error: unknown) => error instanceof AuthError ? ({
  insufficient_stock: "There is not enough unreserved stock to ship this quantity. Refresh stock and reduce the amount.",
  stock_valuation_unavailable: "Stock valuation is out of sync. Contact an administrator before shipping.",
  transfer_not_actionable: "This transfer cannot take that action in its current status. Refresh the transfer and try again.",
  transfer_not_cancellable: "This transfer no longer has an unshipped remainder to cancel.",
  receive_quantity_exceeds_transit: "The quantity in transit changed. Refresh the transfer and enter an available amount.",
  ship_quantity_exceeds_remaining: "The unshipped quantity changed. Refresh the transfer and enter an available amount.",
  invalid_transfer_line: "One of these transfer lines is no longer valid. Refresh the transfer and try again.",
  invalid_transfer_product: "A product on this transfer is no longer active.",
  invalid_transfer_batch: "The selected batch is no longer active.",
  batch_selection_required: "This product requires a valid batch selection.",
  whole_quantity_required: "This product requires a whole-number quantity.",
  idempotency_conflict: "This action was already submitted with different quantities. Close and reopen the transfer before retrying.",
  validation_failed: "Check the quantities and reason, then try again.",
} as Record<string, string>)[error.code] || "The transfer could not be saved. Refresh and try again." : "We could not reach the server. Check your connection and retry.";

function quantityText(value: number | string) { return Number(value).toLocaleString(undefined, { maximumFractionDigits: 3 }); }
function scaled(value: string | number): bigint | null {
  const text = String(value).trim();
  if (!/^\d+(?:\.\d{1,3})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  try { return BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, "0")); } catch { return null; }
}
function scaledText(value: bigint) {
  const whole = value / 1000n;
  const fraction = String(value % 1000n).padStart(3, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}
function remainingToShip(line: StockTransfer["lines"][number]) { return Math.max(0, line.quantity - line.shipped - line.cancelled); }
function hasTransit(item: StockTransfer) { return item.lines.some((line) => line.inTransit > 0); }
function hasUnshipped(item: StockTransfer) { return item.lines.some((line) => remainingToShip(line) > 0); }
function matchesFilter(item: StockTransfer, filter: Filter) {
  if (filter === "all") return true;
  if (filter === "draft") return item.status === "draft";
  if (filter === "completed") return item.status === "received" || item.status === "cancelled";
  return hasTransit(item) || ["partially_shipped", "partially_received", "in_transit"].includes(item.status);
}
function progress(line: StockTransfer["lines"][number]) { return Math.min(100, Math.max(0, line.quantity ? line.shipped / line.quantity * 100 : 0)); }
function statusLabel(status: string) {
  if (status === "received") return "Completed";
  if (status === "cancelled") return "Cancelled";
  return status.replaceAll("_", " ");
}
function actionMax(line: StockTransfer["lines"][number], action: TransferAction) {
  if (action === "ship" || action === "cancel") return scaled(line.quantity)! - scaled(line.shipped)! - scaled(line.cancelled)!;
  if (action === "receive" || action === "discrepancy") return scaled(line.inTransit)!;
  return 0n;
}
function actionTitle(action: TransferAction) {
  return ({ ship: "Ship transfer quantities", receive: "Receive transfer quantities", discrepancy: "Report lost or damaged stock", cancel: "Cancel unshipped remainder" })[action];
}
function eventTitle(action: string) {
  return ({ "transfer.created": "Transfer created", "transfer.ship": "Stock shipped", "transfer.receive": "Stock received", "transfer.discrepancy": "Loss or damage recorded", "transfer.cancelled": "Unshipped remainder cancelled" })[action] || "Transfer updated";
}
function displayDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export default function Transfers({ tenantId, warehouses }: { tenantId: string; warehouses: Location[] }) {
  const { confirm } = useConfirmDialog();
  const [items, setItems] = useState<StockTransfer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [mobileCreateOpen, setMobileCreateOpen] = useState(false);
  const [source, setSource] = useState("");
  const [destination, setDestination] = useState("");
  const [snapshot, setSnapshot] = useState<StockOnHandSnapshot | null>(null);
  const [product, setProduct] = useState("");
  const [quantity, setQuantity] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [saving, setSaving] = useState(false);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [dialogTransfer, setDialogTransfer] = useState<StockTransfer | null>(null);
  const [dialogLoading, setDialogLoading] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const [actionQuantities, setActionQuantities] = useState<Record<string, string>>({});
  const [actionReason, setActionReason] = useState("");
  const [actionSaving, setActionSaving] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const dialogRequest = useRef(0);
  const actionKey = useRef("");
  const createBusy = useRef(false);
  const createOperation = useRef<{ signature: string; key: string; businessDate: string } | null>(null);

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
  useEffect(() => {
    const node = dialogRef.current;
    if (dialog && node && !node.open) node.showModal();
    else if (!dialog && node?.open) node.close();
  }, [dialog]);

  const choices = useMemo(() => (snapshot?.rows || []).filter((row) => row.productActive && (row.availableQuantity ?? row.quantity) > 0), [snapshot]);
  const selected = choices.find((row) => `${row.productId}:${row.batchId || ""}` === product);
  const selectedRemainingScaled = selected ? (scaled(selected.availableQuantity ?? selected.quantity) ?? 0n) - lines.filter((line) => line.productId === selected.productId && line.batchId === (selected.batchId ?? null)).reduce((total, line) => total + (scaled(line.quantity) ?? 0n), 0n) : 0n;
  const selectedRemaining = selectedRemainingScaled > 0n ? Number(scaledText(selectedRemainingScaled)) : 0;
  const filteredItems = useMemo(() => items.filter((item) => matchesFilter(item, filter)), [items, filter]);
  const counts = useMemo(() => Object.fromEntries(filters.map(({ id }) => [id, items.filter((item) => matchesFilter(item, id)).length])) as Record<Filter, number>, [items]);
  const actionCandidates = dialogTransfer && dialog?.kind === "action" ? dialogTransfer.lines.filter((line) => actionMax(line, dialog.action) > 0n) : [];

  function addLine() {
    const requested = scaled(quantity);
    if (lines.length >= 100) { setError("A transfer can contain at most 100 lines."); return; }
    const available = selected ? selectedRemainingScaled : null;
    if (!selected || requested === null || requested <= 0n || available === null || requested > available) return;
    if (!selected.allowsFraction && requested % 1000n !== 0n) { setError(`${selected.name} uses whole ${selected.unit.toLowerCase()} units.`); return; }
    if (!selected.trackBatches && selected.batchId) { setError("This item has inconsistent batch data. Refresh source stock before adding it."); return; }
    if (selected.trackBatches && !selected.batchId) { setError("Choose an available batch for this tracked product."); return; }
    setLines((current) => [...current, { key: idempotencyKey(), productId: selected.productId, batchId: selected.batchId ?? null, quantity: scaledText(requested), name: selected.name, batch: selected.batchNumber ?? null, unit: selected.unit }]);
    setProduct(""); setQuantity(""); setError("");
  }

  const lineSummary = useMemo(() => {
    const totals = new Map<string, bigint>();
    for (const line of lines) {
      const amount = scaled(line.quantity);
      if (amount !== null) totals.set(line.unit, (totals.get(line.unit) || 0n) + amount);
    }
    return [...totals].map(([unit, total]) => `${quantityText(Number(scaledText(total)))} ${unit}`).join(" · ");
  }, [lines]);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!source || !destination || source === destination || !lines.length || saving || createBusy.current) return;
    createBusy.current = true;
    setSaving(true); setError("");
    try {
      const signature = JSON.stringify({ source, destination, lines: lines.map(({ productId, batchId, quantity: amount }) => ({ productId, batchId, quantity: amount })) });
      if (createOperation.current?.signature !== signature) {
        const now = new Date();
        createOperation.current = { signature, key: idempotencyKey(), businessDate: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}` };
      }
      await auth.createTransfer(tenantId, { sourceWarehouseId: source, destinationWarehouseId: destination, businessDate: createOperation.current.businessDate, lines: lines.map(({ productId, batchId, quantity: amount }) => ({ productId, batchId, quantity: amount })), idempotencyKey: createOperation.current.key });
      createOperation.current = null;
      setLines([]); setQuantity(""); await reload();
    } catch (cause) { setError(errorCopy(cause)); }
    finally { createBusy.current = false; setSaving(false); }
  }

  async function loadDialogTransfer(id: string, kind: "detail" | "action", action?: TransferAction) {
    const request = ++dialogRequest.current;
    setDialogLoading(true); setDialogError(""); setDialogTransfer(null);
    try {
      const value = await auth.transfer(tenantId, id);
      if (request !== dialogRequest.current) return;
      setDialogTransfer(value);
      if (kind === "action" && action) {
        setActionQuantities(Object.fromEntries(value.lines.map((line) => [line.id, scaledText(actionMax(line, action))])));
      }
    } catch (cause) {
      if (request === dialogRequest.current) setDialogError(errorCopy(cause));
    } finally {
      if (request === dialogRequest.current) setDialogLoading(false);
    }
  }

  function openDetail(item: StockTransfer) {
    setDialog({ kind: "detail", id: item.id });
    void loadDialogTransfer(item.id, "detail");
  }

  function openAction(item: StockTransfer, action: TransferAction) {
    dialogRequest.current++;
    actionKey.current = "";
    setActionQuantities({}); setActionReason(""); setActionSaving(false);
    setDialog({ kind: "action", id: item.id, action });
    void loadDialogTransfer(item.id, "action", action);
  }

  function closeDialog() {
    dialogRequest.current++;
    actionKey.current = "";
    setDialog(null); setDialogTransfer(null); setDialogError(""); setActionSaving(false);
  }

  async function submitAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dialog || dialog.kind !== "action" || !dialogTransfer || actionSaving) return;
    const action = dialog.action;
    if ((action === "cancel" || action === "discrepancy") && (!actionReason.trim() || actionReason.trim().length > 500)) { setDialogError("Enter a reason of up to 500 characters."); return; }
    const actionLines: Array<{ lineId: string; quantity: string }> = [];
    if (action !== "cancel") {
      for (const line of dialogTransfer.lines) {
        const raw = actionQuantities[line.id]?.trim() || "";
        if (!raw) continue;
        const amount = scaled(raw);
        const max = actionMax(line, action);
        if (amount === null || amount <= 0n || amount > max) { setDialogError(`Enter a quantity above zero and no more than ${quantityText(Number(scaledText(max)))} ${line.unit} for ${line.product}.`); return; }
        if (!line.allowsFraction && amount % 1000n !== 0n) { setDialogError(`${line.product} requires a whole-number quantity.`); return; }
        actionLines.push({ lineId: line.id, quantity: scaledText(amount) });
      }
      if (!actionLines.length) { setDialogError("Enter a quantity for at least one item."); return; }
    }
    setActionSaving(true); setDialogError("");
    const key = actionKey.current || (actionKey.current = idempotencyKey());
    const body = action === "cancel"
      ? { idempotencyKey: key, reason: actionReason.trim() }
      : { idempotencyKey: key, lines: actionLines, ...(action === "discrepancy" ? { reason: actionReason.trim() } : {}) };
    try {
      await auth.transferAction(tenantId, dialogTransfer.id, action, body);
      actionKey.current = "";
      closeDialog();
      await reload();
    } catch (cause) { setDialogError(errorCopy(cause)); }
    finally { setActionSaving(false); }
  }

  function progressLabel(line: StockTransfer["lines"][number]) { return `${quantityText(line.shipped)} of ${quantityText(line.quantity)} ${line.unit}${line.batch ? ` · ${line.batch}` : ""}`; }

  return <div className="transfers-page">
    <header className="dash-page-heading transfer-page-heading">
      <div><h1>Stock transfers</h1><p>Move stock between your warehouses. Drafts don’t change stock until shipped.</p></div>
      <div className="transfer-page-actions">
        <Button variant="ghost" className="transfer-refresh" onClick={() => void reload()} aria-label="Refresh transfers"><RefreshCw size={14} /><span>Refresh</span></Button>
        <Button variant="unstyled" type="button" className="transfer-mobile-create-toggle" onClick={() => setMobileCreateOpen((open) => !open)} aria-label={mobileCreateOpen ? "Close new transfer form" : "New transfer"} aria-expanded={mobileCreateOpen} aria-controls="transfer-create" disabled={saving && mobileCreateOpen} title={mobileCreateOpen ? "Close new transfer form" : "New transfer"}>{mobileCreateOpen ? <X size={18} /> : <Plus size={18} />}</Button>
      </div>
    </header>

    {error && <div className="transfer-error" role="alert">{error}<Button variant="unstyled" type="button" onClick={() => setError("")}>Dismiss</Button></div>}

    <section id="transfer-create" className={`dash-card transfer-create${mobileCreateOpen ? " is-mobile-open" : ""}`}>
      <div className="transfer-create-heading"><h2><Plus size={16} />New transfer</h2><span>Draft until shipped</span></div>
      <form onSubmit={create}>
        <div className="transfer-location-fields">
          <div><Label htmlFor="transfer-source">From warehouse</Label><select id="transfer-source" value={source} onChange={async (event) => { const next = event.target.value; if (next === source) return; if (lines.length && !await confirm({ title: "Change source warehouse?", message: "The products already added are from the current source. Changing it will clear those lines.", confirmLabel: "Change source", danger: true })) return; setLines([]); if (destination === next) setDestination(""); setSource(next); }} required><option value="">Choose source</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.branchName} · {warehouse.name}</option>)}</select></div>
          <ArrowLeftRight size={16} aria-hidden="true" />
          <div><Label htmlFor="transfer-destination">To warehouse</Label><select id="transfer-destination" value={destination} onChange={(event) => setDestination(event.target.value)} required><option value="">Choose destination</option>{warehouses.filter((warehouse) => warehouse.id !== source).map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.branchName} · {warehouse.name}</option>)}</select></div>
        </div>

        <div className="transfer-line-builder">
          <div><Label htmlFor="transfer-product">Product and batch</Label><select id="transfer-product" value={product} onChange={(event) => { setProduct(event.target.value); setQuantity(""); setError(""); }} disabled={!snapshot}><option value="">{source ? "Search stocked product" : "Choose source first"}</option>{choices.map((row: StockOnHandRow) => <option key={`${row.productId}:${row.batchId || ""}`} value={`${row.productId}:${row.batchId || ""}`}>{row.name}{row.batchNumber ? ` · Batch ${row.batchNumber}` : ""} · {quantityText(row.availableQuantity ?? row.quantity)} {row.unit} available</option>)}</select></div>
          <div><Label htmlFor="transfer-quantity">Quantity{selected ? ` (${selected.unit})` : ""}</Label><Input id="transfer-quantity" type="number" inputMode={selected?.allowsFraction ? "decimal" : "numeric"} min={selected?.allowsFraction ? "0.001" : "1"} step={selected?.allowsFraction ? "0.001" : "1"} max={selected ? selectedRemaining : undefined} value={quantity} onChange={(event) => setQuantity(event.target.value)} disabled={!selected || selectedRemaining <= 0} /></div>
          <Button type="button" variant="ghost" className="transfer-add-line" disabled={!selected || lines.length >= 100 || !quantity || (scaled(quantity) ?? 0n) > selectedRemainingScaled} onClick={addLine}><Plus size={14} />Add item</Button>
        </div>

        {lines.length > 0 && <div className="transfer-draft-table-wrap"><table className="transfer-draft-table"><thead><tr><th>Item</th><th>Quantity</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{lines.map((line) => <tr key={line.key}><td><strong>{line.name}</strong>{line.batch && <small>Batch · {line.batch}</small>}</td><td>{quantityText(line.quantity)} {line.unit}</td><td><Button variant="unstyled" type="button" onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))} aria-label={`Remove ${line.name}${line.batch ? `, batch ${line.batch}` : ""}`}>Remove</Button></td></tr>)}</tbody></table></div>}

        <footer className="transfer-create-footer"><span>{lines.length ? <>{lines.length} {lines.length === 1 ? "item" : "items"} · {lineSummary} total</> : "Add one or more items to continue."}</span><Button type="submit" disabled={saving || !lines.length || !source || !destination || source === destination}>{saving ? "Saving…" : "Save draft transfer"}</Button></footer>
      </form>
    </section>

    <section className="dash-card transfer-list">
      <header className="transfer-list-heading"><div><h2>Transfers <span>{items.length}</span></h2></div><div className="transfer-filters" role="tablist" aria-label="Filter transfers">{filters.map(({ id, label }) => <Button variant="unstyled" key={id} type="button" role="tab" aria-selected={filter === id} className={filter === id ? "is-active" : ""} onClick={() => setFilter(id)}>{label}<span>{counts[id]}</span></Button>)}</div></header>
      {loading ? <ContentSkeleton label="Loading transfers" layout="table" rows={4} /> : !filteredItems.length ? <div className="transfer-empty"><Warehouse size={23} /><strong>{items.length ? "No transfers in this view" : "No transfers yet"}</strong><span>{items.length ? "Choose another status filter to see transfers." : "Create a draft above to move stock."}</span></div> : <div className="transfer-table-wrap"><table className="transfer-table"><thead><tr><th>Transfer</th><th>Route</th><th>Items shipped</th><th>Status</th><th>Actions</th></tr></thead><tbody>{filteredItems.map((item) => {
        const terminal = ["cancelled", "received"].includes(item.status);
        return <tr key={item.id}>
          <td><Button variant="unstyled" type="button" className="transfer-detail-link" onClick={() => openDetail(item)}>{item.number}</Button><small>{item.businessDate}</small></td>
          <td><span>{item.sourceWarehouse}</span><ArrowLeftRight size={13} /><span>{item.destinationWarehouse}</span></td>
          <td><div className="transfer-progress-list">{item.lines.map((line) => <div className="transfer-progress-item" key={line.id}><div><strong>{line.product}</strong><span>{progressLabel(line)}</span></div><div className="transfer-progress-track" role="progressbar" aria-label={`${line.product} shipped`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress(line))}><span style={{ width: `${progress(line)}%` }} /></div></div>)}</div></td>
          <td><span className={`transfer-status status-${item.status}`}>{statusLabel(item.status)}</span></td>
          <td className="transfer-actions">{!terminal && hasUnshipped(item) && <Button onClick={() => openAction(item, "ship")}><ArrowUpRight size={14} />Ship</Button>}{!terminal && hasTransit(item) && <Button variant="ghost" onClick={() => openAction(item, "receive")}><ArrowDownLeft size={14} />Receive</Button>}{!terminal && hasTransit(item) && <Button variant="unstyled" type="button" className="transfer-action-link" onClick={() => openAction(item, "discrepancy")}>Report loss</Button>}{!terminal && hasUnshipped(item) && <Button variant="unstyled" type="button" className="transfer-action-link transfer-cancel-link" onClick={() => openAction(item, "cancel")}>Cancel remainder</Button>}</td>
        </tr>;
      })}</tbody></table></div>}
    </section>

    <dialog ref={dialogRef} className="product-dialog transfer-dialog" aria-labelledby="transfer-dialog-title" onCancel={(event) => { event.preventDefault(); closeDialog(); }} onClose={() => { if (dialog) closeDialog(); }}>
      {dialog && <>
        <header className="product-dialog-header transfer-dialog-header"><div><p className="dash-eyebrow">STOCK TRANSFER</p><h2 id="transfer-dialog-title">{dialogTransfer?.number || (dialog.kind === "action" ? actionTitle(dialog.action) : "Transfer details")}</h2>{dialogTransfer && <p>{dialogTransfer.sourceWarehouse} <ArrowLeftRight size={13} /> {dialogTransfer.destinationWarehouse}</p>}</div><Button variant="unstyled" type="button" className="product-dialog-close" aria-label="Close transfer dialog" onClick={closeDialog}><X size={16} /></Button></header>
        {dialogLoading ? <ContentSkeleton label="Loading transfer" layout="form" rows={3} /> : dialogError && !dialogTransfer ? <div className="transfer-dialog-error" role="alert">{dialogError}<Button type="button" variant="ghost" onClick={() => dialog && void loadDialogTransfer(dialog.id, dialog.kind, dialog.kind === "action" ? dialog.action : undefined)}>Retry</Button></div> : dialogTransfer && dialog.kind === "detail" ? <div className="product-dialog-body transfer-detail-body">
          <div className="transfer-detail-overview"><div><span>Status</span><strong className={`transfer-status status-${dialogTransfer.status}`}>{statusLabel(dialogTransfer.status)}</strong></div><div><span>Transfer date</span><strong>{dialogTransfer.businessDate}</strong></div><div><span>Lines</span><strong>{dialogTransfer.lines.length}</strong></div></div>
          <section className="transfer-detail-section"><h3>Items</h3><div className="transfer-detail-table-wrap"><table className="transfer-detail-table"><thead><tr><th>Product</th><th>Requested</th><th>Shipped</th><th>In transit</th><th>Received</th><th>Cancelled</th><th>Lost</th></tr></thead><tbody>{dialogTransfer.lines.map((line) => <tr key={line.id}><td><strong>{line.product}</strong><small>{line.sku}{line.batch ? ` · Batch ${line.batch}` : ""}</small></td><td>{quantityText(line.quantity)} {line.unit}</td><td>{quantityText(line.shipped)} {line.unit}</td><td>{quantityText(line.inTransit)} {line.unit}</td><td>{quantityText(line.received)} {line.unit}</td><td>{quantityText(line.cancelled)} {line.unit}</td><td>{quantityText(line.lost)} {line.unit}</td></tr>)}</tbody></table></div></section>
          <section className="transfer-detail-section"><h3><Clock3 size={14} />Activity</h3>{dialogTransfer.events?.length ? <ol className="transfer-timeline">{dialogTransfer.events.map((event) => {
            const eventLines = Array.isArray(event.summary?.lines) ? event.summary.lines : [];
            return <li key={event.id}><span className="transfer-timeline-dot" /><div><strong>{eventTitle(event.action)}</strong><small>{displayDate(event.occurredAt)}{event.actor ? ` · ${event.actor}` : ""}</small>{eventLines.length > 0 && <ul>{eventLines.map((entry, index) => { const line = dialogTransfer.lines.find((candidate) => candidate.id === entry.lineId); return <li key={`${entry.lineId}-${index}`}>{line?.product || "Item"}: {quantityText(entry.quantity)} {line?.unit || "units"}</li>; })}</ul>}{event.summary?.reason && <p>Reason: {event.summary.reason}</p>}</div></li>;
          })}</ol> : <p className="transfer-no-history">No activity recorded yet.</p>}</section>
        </div> : dialogTransfer && dialog.kind === "action" ? <form className="product-dialog-form transfer-action-form" onSubmit={submitAction}>
          <div className="product-dialog-body transfer-action-body">
            <p className="transfer-action-intro">{dialog.action === "ship" ? "Enter the amount to ship for each item. Leave a line blank to ship none of it." : dialog.action === "receive" ? "Enter the amount received at the destination. Leave a line blank to receive none of it." : dialog.action === "discrepancy" ? "Enter the amount lost or damaged in transit. The remaining quantity stays in transit." : "This cancels only quantities that have not shipped. Quantities already in transit remain receivable."}</p>
            <div className="transfer-action-lines">{actionCandidates.length ? actionCandidates.map((line) => {
              const max = actionMax(line, dialog.action);
              return <div className="transfer-action-line" key={line.id}><div className="transfer-action-product"><Package size={15} /><div><strong>{line.product}</strong><small>{line.sku}{line.batch ? ` · Batch ${line.batch}` : ""}</small></div></div><div className="transfer-action-availability">{dialog.action === "ship" ? "Remaining to ship" : dialog.action === "cancel" ? "Will cancel" : dialog.action === "receive" ? "In transit" : "Available to report"}<strong>{quantityText(Number(scaledText(max)))} {line.unit}</strong></div>{dialog.action !== "cancel" && <div className="transfer-action-quantity"><Label htmlFor={`transfer-action-${line.id}`}>{dialog.action === "ship" ? "Ship quantity" : dialog.action === "receive" ? "Receive quantity" : "Loss quantity"}</Label><Input id={`transfer-action-${line.id}`} type="number" inputMode={line.allowsFraction ? "decimal" : "numeric"} min={line.allowsFraction ? "0.001" : "1"} max={Number(scaledText(max))} step={line.allowsFraction ? "0.001" : "1"} value={actionQuantities[line.id] ?? ""} onChange={(event) => { actionKey.current = ""; setDialogError(""); setActionQuantities((current) => ({ ...current, [line.id]: event.target.value })); }} /></div>}</div>;
            }) : <p className="transfer-no-history">No quantities are currently available for this action. Close and refresh the transfer list.</p>}</div>
            {(dialog.action === "cancel" || dialog.action === "discrepancy") && <div className="transfer-action-reason"><Label htmlFor="transfer-action-reason">Reason <span aria-hidden="true">*</span></Label><textarea id="transfer-action-reason" maxLength={500} required value={actionReason} onChange={(event) => { actionKey.current = ""; setDialogError(""); setActionReason(event.target.value); }} placeholder={dialog.action === "cancel" ? "Why is the remaining transfer being cancelled?" : "For example: carton damaged during delivery"} /></div>}
            {dialog.action === "cancel" && <p className="transfer-cancel-note">Any stock already in transit can still be received or reported as a discrepancy.</p>}
            {dialogError && <p className="transfer-dialog-error" role="alert">{dialogError}</p>}
          </div>
          <footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={actionSaving} onClick={closeDialog}>Back</Button><Button type="submit" className={dialog.action === "cancel" || dialog.action === "discrepancy" ? "transfer-danger-action" : undefined} disabled={actionSaving || dialogLoading || !dialogTransfer || !actionCandidates.length}>{actionSaving ? "Saving…" : dialog.action === "ship" ? "Ship quantities" : dialog.action === "receive" ? "Receive quantities" : dialog.action === "discrepancy" ? "Record loss" : "Cancel remainder"}</Button></footer>
        </form> : null}
      </>}
    </dialog>
  </div>;
}
