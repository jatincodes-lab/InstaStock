import ReportFilterToggle from "./ReportFilterToggle";
import { ContentSkeleton } from "./components/ui/skeleton";
import { useEffect, useMemo, useState } from "react";
import { Download, RotateCw, Search } from "lucide-react";
import { createAuthClient } from "./lib/auth.mjs";
import type { StockMovement } from "./StockOnHand";
import { Button } from "./components/ui/button";
import "./stock-movement-ledger.css";

type Warehouse = { id: string; name: string; branchName: string };
const auth = createAuthClient();
const movementNames: Record<string, string> = { receipt: "Received", issue: "Dispatched", transfer_ship: "Transfer sent", transfer_receive: "Transfer received", adjustment: "Adjustment", return: "Return", reversal: "Reversal" };
const movementType = (row: StockMovement) => (row as StockMovement & { eventType?: string }).eventType || row.documentType;
const today = new Date().toISOString().slice(0, 10);
const monthStart = `${today.slice(0, 8)}01`;

function csvCell(value: unknown) {
  const text = String(value ?? "");
  return `"${(/^[\s]*[=+@\-]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
}

export default function StockMovementLedger({ tenantId, warehouses, currentWarehouseId }: { tenantId: string; warehouses: Warehouse[]; currentWarehouseId: string }) {
  const [warehouseId, setWarehouseId] = useState(currentWarehouseId);
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const [search, setSearch] = useState("");
  const [batch, setBatch] = useState("all");
  const [type, setType] = useState("all");
  const [sort, setSort] = useState<"asc" | "desc">("asc");
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const location = warehouses.find((item) => item.id === warehouseId);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true); setError("");
      try {
        const rows: StockMovement[] = [];
        let cursor: string | undefined;
        do {
          const page = await auth.stockMovements(tenantId, warehouseId, cursor);
          rows.push(...page.movements);
          cursor = page.nextCursor || undefined;
        } while (cursor && rows.length < 10000);
        if (!cancelled) setMovements(rows);
      } catch {
        if (!cancelled) setError("Could not load stock movements. Check your access and try again.");
      } finally { if (!cancelled) setLoading(false); }
    }
    if (warehouseId) void load();
    return () => { cancelled = true; };
  }, [tenantId, warehouseId, reload]);

  const batches = useMemo(() => [...new Set(movements.map((row) => row.batchNumber).filter((item): item is string => Boolean(item)))].sort(), [movements]);
  const productTerm = search.trim().toLowerCase();
  const rows = useMemo(() => movements.filter((row) => row.businessDate >= from && row.businessDate <= to &&
    (!productTerm || `${row.name} ${row.sku}`.toLowerCase().includes(productTerm)) &&
    (batch === "all" || row.batchNumber === batch) && (type === "all" || movementType(row) === type))
    .sort((a, b) => (sort === "asc" ? 1 : -1) * (a.postedAt.localeCompare(b.postedAt) || a.id.localeCompare(b.id))),
  [movements, from, to, productTerm, batch, type, sort]);
  const selectedProduct = rows.length && rows.every((row) => row.productId === rows[0].productId) ? rows[0] : null;
  const runningBalances = useMemo(() => {
    const totals = new Map<string, number>();
    const after = new Map<string, number>();
    const key = (row: StockMovement) => `${row.productId}:${row.batchId || "none"}`;
    [...movements].sort((a, b) => a.postedAt.localeCompare(b.postedAt) || a.id.localeCompare(b.id)).forEach((row) => {
      const next = (totals.get(key(row)) || 0) + row.quantityDelta;
      totals.set(key(row), next);
      if (row.businessDate >= from && row.businessDate <= to) after.set(row.id, next);
    });
    return after;
  }, [movements, from, to]);
  const productRows = selectedProduct ? movements.filter((row) => row.productId === selectedProduct.productId && row.businessDate <= to && (batch === "all" || row.batchNumber === batch)) : [];
  const opening = productRows.filter((row) => row.businessDate < from).reduce((sum, row) => sum + row.quantityDelta, 0);
  const received = rows.filter((row) => ["receipt", "transfer_receive"].includes(movementType(row))).reduce((sum, row) => sum + row.quantityDelta, 0);
  const sent = rows.filter((row) => ["issue", "transfer_ship"].includes(movementType(row))).reduce((sum, row) => sum + row.quantityDelta, 0);
  const other = rows.filter((row) => !["receipt", "transfer_receive", "issue", "transfer_ship"].includes(movementType(row))).reduce((sum, row) => sum + row.quantityDelta, 0);
  const balance = opening + rows.reduce((sum, row) => sum + row.quantityDelta, 0);
  const batchesForProduct = selectedProduct ? productRows.filter((row) => row.batchNumber === selectedProduct.batchNumber) : [];
  const openingBalance = selectedProduct ? batchesForProduct.filter((row) => row.businessDate < from).reduce((sum, row) => sum + row.quantityDelta, 0) : 0;


  function exportCsv() {
    const csv = [["Date", "Product", "SKU", "Batch", "Movement", "Source document", "Change", "Balance"], ...rows.map((row) => {

      return [row.businessDate, row.name, row.sku, row.batchNumber || "", movementNames[movementType(row)] || movementType(row), row.documentNumber, row.quantityDelta, runningBalances.get(row.id) ?? ""];
    })].map((line) => line.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = `stock-movement-ledger-${from}-to-${to}.csv`; link.click(); URL.revokeObjectURL(url);
  }

  return <main className="movement-ledger">
    <header className="dash-page-heading report-toolbar movement-ledger-heading"><div><p className="dash-eyebrow">REPORTS / INVENTORY</p><h1>Stock movement ledger</h1><p>Trace a product’s stock: what changed, when, where, and which document caused it.</p></div><div className="movement-ledger-actions report-toolbar-actions"><Button type="button" aria-label="Export CSV" title="Export CSV" variant="outline" disabled={loading || !rows.length} onClick={exportCsv}><Download size={14} /><span className="report-action-label">Export CSV</span></Button><Button type="button" variant="ghost" disabled={loading} onClick={() => setReload((n) => n + 1)}><RotateCw size={14} aria-hidden="true" /><span className="report-action-label">Refresh</span></Button><ReportFilterToggle controls="movement-ledger-filters" open={mobileFiltersOpen} active={warehouseId !== currentWarehouseId || from !== monthStart || to !== today || Boolean(search.trim()) || batch !== "all" || type !== "all" || sort !== "asc"} onToggle={() => setMobileFiltersOpen((open) => !open)} /></div></header>
    <section id="movement-ledger-filters" className={`dash-card movement-ledger-filters report-mobile-filters${mobileFiltersOpen ? " is-open" : ""}`} aria-label="Ledger filters">
      <label><span>Warehouse</span><select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>{warehouses.map((item) => <option key={item.id} value={item.id}>{item.branchName} · {item.name}</option>)}</select></label>
      <label><span>Date range</span><div className="movement-date-fields"><input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /><input type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} /></div></label>
      <label className="movement-product-filter"><span>Product name or SKU</span><div><Search size={14} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search product or SKU" /></div></label>
      <label><span>Batch</span><select value={batch} onChange={(e) => setBatch(e.target.value)}><option value="all">All batches</option>{batches.map((item) => <option key={item}>{item}</option>)}</select></label>
      <label><span>Movement type</span><select value={type} onChange={(e) => setType(e.target.value)}><option value="all">All movements</option>{Object.keys(movementNames).map((item) => <option key={item} value={item}>{movementNames[item]}</option>)}</select></label>
      <label><span>Sort</span><select value={sort} onChange={(e) => setSort(e.target.value as "asc" | "desc")}><option value="asc">Oldest first</option><option value="desc">Newest first</option></select></label>
      <Button variant="unstyled" className="movement-reset" type="button" onClick={() => { setFrom(monthStart); setTo(today); setSearch(""); setBatch("all"); setType("all"); setSort("asc"); }}>Reset filters</Button>
    </section>
    {selectedProduct && <section className="dash-card movement-summary"><header><strong>Balance summary</strong><span>{selectedProduct.name} · {selectedProduct.unit}</span></header><div className="movement-summary-values"><div><span>Opening</span><strong>{opening.toLocaleString()} {selectedProduct.unit}</strong></div><b>+</b><div><span>Received</span><strong className="movement-positive">{received.toLocaleString()}</strong></div><b>−</b><div><span>Sent or dispatched</span><strong className="movement-negative">{Math.abs(sent).toLocaleString()}</strong></div><b>+</b><div><span>Adjustments and returns</span><strong>{other.toLocaleString()}</strong></div><b>=</b><div className="movement-closing"><span>Closing</span><strong>{balance.toLocaleString()} {selectedProduct.unit}</strong></div></div></section>}
    {error ? <section className="dash-card movement-ledger-message" role="alert">{error}</section> : loading ? <ContentSkeleton label="Loading movements" layout="table" rows={5} /> : <><div className="movement-ledger-desktop dash-card"><table><thead><tr><th>Date and time</th><th>Product</th><th>Batch</th><th>Movement</th><th>Source document</th><th>Change</th><th>Balance</th></tr></thead><tbody>{selectedProduct && <tr className="movement-opening-row"><td colSpan={6}>Opening balance · before {from} · {location?.name}</td><td>{openingBalance.toLocaleString()}</td></tr>}{rows.map((row) => { return <tr key={row.id}><td>{new Date(row.postedAt).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</td><td><strong>{row.name}</strong><small>{row.sku}</small></td><td>{row.batchNumber || "—"}</td><td><span className={`movement-type movement-${movementType(row)}`}>{movementNames[movementType(row)] || movementType(row)}</span></td><td><strong>{row.documentNumber}</strong>{row.reason && <small>{row.reason}</small>}</td><td className={row.quantityDelta >= 0 ? "movement-positive" : "movement-negative"}>{row.quantityDelta > 0 ? "+" : ""}{row.quantityDelta.toLocaleString()} {row.unit}</td><td>{runningBalances.get(row.id)?.toLocaleString() ?? 0}</td></tr>})}{selectedProduct && <tr className="movement-closing-row"><td colSpan={6}>Closing balance · after {to}</td><td>{balance.toLocaleString()}</td></tr>}{!rows.length && <tr><td colSpan={7}>No movements match these filters.</td></tr>}</tbody></table></div>
    <div className="movement-ledger-mobile">{selectedProduct && <div className="dash-card movement-mobile-summary"><span>{selectedProduct.name}</span><small>{location?.branchName} · {location?.name} · {from} – {to}</small><div><i>Opening<strong>{openingBalance.toLocaleString()}</strong></i><i>Sent<strong className="movement-negative">{sent.toLocaleString()}</strong></i><i>Adjust.<strong className="movement-positive">{other.toLocaleString()}</strong></i><i>Closing<strong>{balance.toLocaleString()}</strong></i></div></div>}{rows.map((row) => <article className="dash-card movement-mobile-row" key={row.id}><header><span className={`movement-type movement-${movementType(row)}`}>{movementNames[movementType(row)] || movementType(row)}</span><time>{row.businessDate} · {new Date(row.postedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}</time></header><strong>{row.name}</strong><small>{row.sku}{row.batchNumber ? ` · ${row.batchNumber}` : ""}</small><div data-balance={runningBalances.get(row.id)?.toLocaleString() ?? "0"}><span>{row.documentNumber}</span><b className={row.quantityDelta >= 0 ? "movement-positive" : "movement-negative"}>{row.quantityDelta > 0 ? "+" : ""}{row.quantityDelta.toLocaleString()} {row.unit}</b></div></article>)}{!rows.length && <div className="dash-card movement-ledger-message">No movements match these filters.</div>}</div><p className="movement-ledger-count">{rows.length} movements · Filters apply to the export</p></>}
  </main>;
}
