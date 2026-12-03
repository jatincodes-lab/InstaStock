import { useEffect, useState } from "react";
import { BarChart3, ChevronLeft, ChevronRight, RotateCw } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { AuthError, createAuthClient } from "./lib/auth.mjs";
import "./stock-statement.css";

export type StockStatementRow = {
  productId: string; sku: string; name: string; unit: string;
  openingQuantity: string; receivedQuantity: string; transferInQuantity: string; transferOutQuantity: string;
  salesQuantity: string; otherQuantity: string; closingQuantity: string; currentValue?: string;
};
export type StockStatementData = {
  warehouseId: string; from: string; limit: number; offset: number; total: number; canReadCosts: boolean;
  summary: {
    currentValue: string | null; unvaluedCount: number;
  };
  rows: StockStatementRow[];
};
export type StockStatementInput = { warehouseId: string; from: string; limit: number; offset: number };

type WarehouseOption = { id: string; name: string; branchName: string };
const auth = createAuthClient();
const LIMIT = 100;
const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => `${today().slice(0, 8)}01`;

function formatQuantity(value: string) {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return "—";
  const negative = value.startsWith("-");
  const [wholeText, fractionText = ""] = (negative ? value.slice(1) : value).split(".");
  const fraction = fractionText.replace(/0+$/, "");
  return `${negative ? "−" : ""}${BigInt(wholeText).toLocaleString("en-IN")}${fraction ? `.${fraction}` : ""}`;
}

function formatMoney(value: string | null) {
  if (value === null || !/^-?\d+(?:\.\d+)?$/.test(value)) return "—";
  const negative = value.startsWith("-");
  const [wholeText, fractionText = ""] = (negative ? value.slice(1) : value).split(".");
  let whole = BigInt(wholeText);
  let paise = BigInt(fractionText.padEnd(3, "0").slice(0, 2));
  if (fractionText[2] >= "5") paise += 1n;
  if (paise === 100n) { whole += 1n; paise = 0n; }
  return `${negative ? "−" : ""}₹${whole.toLocaleString("en-IN")}.${paise.toString().padStart(2, "0")}`;
}

function errorMessage(error: unknown) {
  if (error instanceof AuthError) {
    if (error.code === "unauthenticated") return "Your session expired. Sign in again to view this report.";
    if (error.code === "forbidden" || error.code === "not_found") return "You do not have permission to view this report or warehouse.";
    if (error.code === "validation_failed") return "Choose a valid start date and warehouse.";
  }
  return "The stock statement could not be loaded. Check your connection and try again.";
}

export default function StockStatementReport({ tenantId, warehouses, currentWarehouseId }: { tenantId: string; warehouses: WarehouseOption[]; currentWarehouseId: string }) {
  const [warehouseId, setWarehouseId] = useState(currentWarehouseId);
  const [from, setFrom] = useState(monthStart());
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [data, setData] = useState<StockStatementData>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const warehouse = warehouses.find((item) => item.id === warehouseId);

  useEffect(() => {
    let active = true;
    if (!warehouseId || !from || from > today()) { setError("Choose a valid start date and warehouse."); setLoading(false); return () => { active = false; }; }
    setLoading(true); setError("");
    auth.stockStatementReport(tenantId, { warehouseId, from, limit: LIMIT, offset }).then((result) => { if (active) setData(result); })
      .catch((cause: unknown) => { if (active) setError(errorMessage(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [tenantId, warehouseId, from, offset, reload]);

  const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / LIMIT));
  const page = Math.floor(offset / LIMIT);
  const columns: Array<[keyof Pick<StockStatementRow, "openingQuantity" | "receivedQuantity" | "transferInQuantity" | "transferOutQuantity" | "salesQuantity" | "otherQuantity" | "closingQuantity">, string]> = [
    ["openingQuantity", "Opening"], ["receivedQuantity", "Received"], ["transferInQuantity", "Transfer in"],
    ["transferOutQuantity", "Transfer out"], ["salesQuantity", "Sold"], ["otherQuantity", "Other changes"], ["closingQuantity", "Current stock"],
  ];

  return <div className="stock-statement-page">
    <header className="dash-page-heading stock-statement-heading"><div><p className="dash-eyebrow">REPORTS</p><h1>Stock statement</h1><p>A clear summary of what came in, what went out, and what is in stock now.</p></div><Button type="button" variant="ghost" onClick={() => setReload((value) => value + 1)} disabled={loading}><RotateCw size={15} />Refresh</Button></header>
    <section className="dash-card stock-statement-filters" aria-label="Stock statement filters">
      <div className="product-field"><Label htmlFor="statement-warehouse">Warehouse</Label><select id="statement-warehouse" value={warehouseId} onChange={(event) => { setWarehouseId(event.target.value); setOffset(0); }} required>{warehouses.map((item) => <option key={item.id} value={item.id}>{item.branchName} · {item.name}</option>)}</select></div>
      <div className="product-field"><Label htmlFor="statement-from">Show activity from</Label><Input id="statement-from" type="date" value={from} max={today()} onChange={(event) => { setFrom(event.target.value); setOffset(0); }} /></div>
      <p>Opening is the stock before this date. Current stock includes all activity through today.</p>
    </section>
    {error ? <section className="dash-card stock-statement-error" role="alert"><strong>Could not load the stock statement</strong><span>{error}</span><Button variant="ghost" onClick={() => setReload((value) => value + 1)}>Try again</Button></section> : <>
      {data?.canReadCosts && <section className="stock-statement-value"><div><span>Value of current stock</span><small>{warehouse ? `${warehouse.branchName} · ${warehouse.name}` : "Selected warehouse"}</small></div><strong>{loading ? "—" : formatMoney(data?.summary.currentValue ?? null)}</strong></section>}
      {data?.canReadCosts && !loading && data.summary.unvaluedCount > 0 && <p className="stock-statement-cost-note" role="status">Current stock value is incomplete: {data.summary.unvaluedCount} stocked {data.summary.unvaluedCount === 1 ? "product has" : "products have"} no recorded cost.</p>}
      <p className="stock-statement-explainer">Current stock = opening stock + received + transfers in − transfers out − sold + other changes. “Other changes” includes adjustments and returns.</p>
      <section className="dash-card stock-statement-table-card" aria-busy={loading}>
        <header><div><h2>Product-by-product statement</h2><p>{warehouse ? `${warehouse.branchName} · ${warehouse.name}` : "Choose an accessible warehouse"} · Activity from {from} through today</p></div><span>{loading ? "Loading…" : `${data?.total ?? 0} products`}</span></header>
        {loading ? <div className="stock-statement-loading" role="status">Loading stock statement…</div> : !data?.rows.length ? <div className="stock-statement-empty"><BarChart3 size={25} /><strong>No stock activity to show</strong><span>Try an earlier start date or another warehouse.</span></div> : <div className="stock-statement-table-scroll"><table><thead><tr><th>Product</th>{columns.map(([, label]) => <th key={label}>{label}</th>)}{data.canReadCosts && <th>Current value</th>}</tr></thead><tbody>{data.rows.map((row) => <tr key={row.productId}><td><strong>{row.name}</strong><small>{row.sku}</small></td>{columns.map(([key]) => <td key={key}>{formatQuantity(row[key])} <small>{row.unit}</small></td>)}{data.canReadCosts && <td>{formatMoney(row.currentValue ?? null)}</td>}</tr>)}</tbody></table></div>}
        {!loading && data && data.total > LIMIT && <footer className="stock-statement-pagination"><span>{offset + 1}–{Math.min(offset + data.rows.length, data.total)} of {data.total}</span><div><Button variant="ghost" disabled={offset === 0} onClick={() => setOffset((value) => Math.max(0, value - LIMIT))}><ChevronLeft size={14} />Previous</Button><span>Page {page + 1} of {pageCount}</span><Button variant="ghost" disabled={offset + LIMIT >= data.total} onClick={() => setOffset((value) => value + LIMIT)}>Next<ChevronRight size={14} /></Button></div></footer>}
      </section>
    </>}
  </div>;
}
