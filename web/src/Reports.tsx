import ReportFilterToggle from "./ReportFilterToggle";
import { ContentSkeleton } from "./components/ui/skeleton";
import { useEffect, useMemo, useState } from "react";
import { BarChart3, Download, RotateCw } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { AuthError, createAuthClient } from "./lib/auth.mjs";
import "./reports.css";

export type ReportType = "stock" | "sales" | "purchases";
type WarehouseOption = { id: string; name: string; branchName: string };
type ReportCategory = { id: string; name: string; parentId: string | null; status: "active" | "archived" };
type ReportRow = { categoryId: string | null; categoryPath: string; productCount: number; quantity: string; amount: string | null; taxAmount: string | null; lowStockCount: number; unvaluedCount: number };
export type CategoryReportData = {
  type: ReportType; warehouseId: string; from: string; to: string; categories: ReportCategory[]; rows: ReportRow[];
  total: number; limit: number; offset: number; canReadCosts: boolean; availableReports: ReportType[];
  summary: { productCount: number; quantity: string; amount: string | null; taxAmount: string | null; lowStockCount: number; unvaluedCount: number };
};
export type CategoryReportInput = { type: ReportType; warehouseId: string; from: string; to: string; categoryId: string; limit: number; offset: number };

const auth = createAuthClient();
const LIMIT = 100;
const dateToday = () => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };
const monthStart = () => `${dateToday().slice(0, 8)}01`;

function amount(value: string | null) {
  if (value === null) return "—";
  if (!/^\d+(?:\.\d+)?$/.test(value)) return "—";
  const [wholeText, fractionText = ""] = value.split(".");
  let whole = BigInt(wholeText); let minor = BigInt(fractionText.padEnd(3, "0").slice(0, 2));
  if (fractionText[2] >= "5") minor += 1n;
  if (minor === 100n) { whole += 1n; minor = 0n; }
  return `₹${whole.toLocaleString("en-IN")}.${minor.toString().padStart(2, "0")}`;
}
function quantity(value: string) {
  if (!/^\d+(?:\.\d+)?$/.test(value)) return "—";
  const [whole, fraction = ""] = value.split(".");
  const trimmedFraction = fraction.replace(/0+$/, "");
  return `${BigInt(whole).toLocaleString("en-IN")}${trimmedFraction ? `.${trimmedFraction}` : ""}`;
}
function csvValue(value: unknown) {
  const text = String(value ?? "");
  const safe = /^[\s]*[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export default function Reports({ tenantId, warehouses, currentWarehouseId }: { tenantId: string; warehouses: WarehouseOption[]; currentWarehouseId: string }) {
  const [type, setType] = useState<ReportType>("stock");
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [warehouseId, setWarehouseId] = useState(currentWarehouseId);
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(dateToday());
  const [categoryId, setCategoryId] = useState("all");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<CategoryReportData>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const warehouse = warehouses.find((item) => item.id === warehouseId);
  const categories = data?.categories ?? [];
  const categoryOptions = useMemo(() => {
    const roots = categories.filter((category) => category.parentId === null).sort((a, b) => a.name.localeCompare(b.name));
    return roots.flatMap((root) => [root, ...categories.filter((category) => category.parentId === root.id).sort((a, b) => a.name.localeCompare(b.name))]);
  }, [categories]);

  useEffect(() => {
    let active = true;
    if (!warehouseId || !from || !to || to < from) { setError("Choose a valid date range and warehouse."); setLoading(false); return () => { active = false; }; }
    setLoading(true); setError("");
    auth.categoryReport(tenantId, { type, warehouseId, from, to, categoryId, limit: LIMIT, offset }).then((result) => {
      if (!active) return;
      setData(result);
      if (!result.availableReports.includes(type)) setType(result.availableReports[0] ?? "stock");
    }).catch((cause: unknown) => {
      if (!active) return;
      const code = cause instanceof AuthError ? cause.code : "";
      setError(code === "unauthenticated" ? "Your session expired. Sign in again to view reports." : code === "forbidden" || code === "not_found" ? "You do not have permission to view this report or warehouse." : code === "validation_failed" ? "The filters are invalid. Review the category and date range." : "Reports could not be loaded. Check your connection and retry.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [tenantId, type, warehouseId, from, to, categoryId, offset, reload]);

  const reportTitle = type === "sales" ? "Invoiced sales" : type === "purchases" ? "Received purchases" : "Stock on hand";
  const amountLabel = type === "sales" ? "Invoiced total · includes tax" : type === "purchases" ? "Received cost" : "Inventory value";
  const amountVisible = type === "sales" || data?.canReadCosts === true;
  const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / LIMIT));
  const page = Math.floor(offset / LIMIT);

  function downloadCsv() {
    if (!data?.rows.length) return;
    const columns = ["Category", "Products", "Quantity", ...(amountVisible ? [amountLabel] : []), ...(type === "sales" ? ["Tax"] : []), ...(type === "stock" ? ["Low stock products"] : [])];
    const lines = [columns.map(csvValue).join(","), ...data.rows.map((row) => [row.categoryPath, row.productCount, row.quantity, ...(amountVisible ? [row.amount ?? ""] : []), ...(type === "sales" ? [row.taxAmount ?? ""] : []), ...(type === "stock" ? [row.lowStockCount] : [])].map(csvValue).join(","))];
    const url = URL.createObjectURL(new Blob([`\uFEFF${lines.join("\r\n")}`], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = `instastock-${type}-categories-${from}-${to}-page-${page + 1}.csv`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  return <>
    <div className="dash-page-heading report-toolbar reports-heading"><div><p className="dash-eyebrow">WORKSPACE</p><h1>Reports</h1><p>Explore stock and transactions by product category.</p></div><div className="report-toolbar-actions report-toolbar-single-action"><Button className="report-mobile-export" type="button" variant="ghost" onClick={downloadCsv} disabled={loading || !data?.rows.length} aria-label="Export page" title="Export page"><Download size={16} aria-hidden="true" /></Button><Button type="button" variant="ghost" onClick={() => setReload((value) => value + 1)} disabled={loading}><RotateCw size={14} aria-hidden="true" /><span className="report-action-label">Refresh</span></Button><ReportFilterToggle controls="reports-filters" open={mobileFiltersOpen} active={warehouseId !== currentWarehouseId || type !== "stock" || from !== monthStart() || to !== dateToday() || categoryId !== "all"} onToggle={() => setMobileFiltersOpen((open) => !open)} /></div></div>
    <section id="reports-filters" className={`dash-card reports-filters report-mobile-filters${mobileFiltersOpen ? " is-open" : ""}`}>
      <div className="product-field"><Label htmlFor="report-type">Report</Label><select id="report-type" value={type} onChange={(event) => { setType(event.target.value as ReportType); setOffset(0); }}>{(data?.availableReports ?? ["stock"]).map((report) => <option key={report} value={report}>{report === "stock" ? "Stock on hand" : report === "sales" ? "Invoiced sales" : "Received purchases"}</option>)}</select></div>
      <div className="product-field"><Label htmlFor="report-warehouse">Warehouse</Label><select id="report-warehouse" value={warehouseId} onChange={(event) => { setWarehouseId(event.target.value); setOffset(0); }} required>{warehouses.map((item) => <option key={item.id} value={item.id}>{item.branchName} · {item.name}</option>)}</select></div>
      {type !== "stock" && <><div className="product-field"><Label htmlFor="report-from">From</Label><Input id="report-from" type="date" value={from} max={to} onChange={(event) => { setFrom(event.target.value); setOffset(0); }} /></div><div className="product-field"><Label htmlFor="report-to">To</Label><Input id="report-to" type="date" value={to} min={from} onChange={(event) => { setTo(event.target.value); setOffset(0); }} /></div></>}
      <div className="product-field reports-category-filter"><Label htmlFor="report-category">Category</Label><select id="report-category" value={categoryId} onChange={(event) => { setCategoryId(event.target.value); setOffset(0); }}><option value="all">All categories</option><option value="uncategorized">Uncategorized</option>{categoryOptions.map((category) => <option key={category.id} value={category.id}>{category.parentId ? `↳ ${category.name}` : category.name}{category.status === "archived" ? " · Archived" : ""}</option>)}</select></div>
    </section>
    <p className="reports-category-note">Historical transactions are grouped by each product’s current category. A category change also changes how older transactions appear here.</p>
    {error ? <section className="dash-card reports-state" role="alert"><h2>Could not load this report</h2><p>{error}</p><Button variant="ghost" onClick={() => setReload((value) => value + 1)}>Try again</Button></section> : <>
      <div className="reports-summary" aria-live="polite">
        <article><span>Products</span><strong>{loading ? "—" : (data?.summary.productCount ?? 0).toLocaleString("en-IN")}</strong></article>
        <article><span>{type === "stock" ? "On hand" : type === "sales" ? "Invoiced quantity" : "Received quantity"}</span><strong>{loading ? "—" : quantity(data?.summary.quantity ?? "0")}</strong></article>
        {amountVisible && <article><span>{amountLabel}</span><strong>{loading ? "—" : amount(data?.summary.amount ?? null)}</strong></article>}
        {type === "stock" && <article><span>Low stock products</span><strong>{loading ? "—" : (data?.summary.lowStockCount ?? 0).toLocaleString("en-IN")}</strong></article>}
        {type === "sales" && <article><span>Tax included in total</span><strong>{loading ? "—" : amount(data?.summary.taxAmount ?? "0")}</strong></article>}
      </div>
      {amountVisible && (data?.summary.unvaluedCount ?? 0) > 0 && <p className="reports-incomplete-cost" role="status">Amounts are omitted for {data?.summary.unvaluedCount} {type === "purchases" ? "receipt lines without recorded cost" : "products without a recorded inventory valuation"}. Affected category values and the overall total are hidden so incomplete costs are not presented as complete.</p>}
      <section className="dash-card reports-table-card" aria-busy={loading}>
        <header><div><h2>{reportTitle} by category</h2><p>{warehouse ? `${warehouse.branchName} · ${warehouse.name}` : "Choose an accessible warehouse"}{type !== "stock" ? ` · ${from} to ${to}` : " · Current balances"}</p></div><Button className="report-table-export" type="button" variant="ghost" onClick={downloadCsv} disabled={loading || !data?.rows.length}><Download size={14} />Export page</Button></header>
        {loading ? <ContentSkeleton label="Loading report" layout="table" rows={5} /> : !data?.rows.length ? <div className="reports-empty"><BarChart3 size={24} /><strong>No matching report rows</strong><span>Try another category, date range, or warehouse.</span></div> : <div className="reports-table-scroll"><table><thead><tr><th>Category</th><th>Products</th><th>{type === "stock" ? "On hand" : "Quantity"}</th>{amountVisible && <th>{amountLabel}</th>}{type === "sales" && <th>Tax</th>}{type === "stock" && <th>Low stock</th>}</tr></thead><tbody>{data.rows.map((row) => <tr key={row.categoryId ?? "uncategorized"}><td><strong>{row.categoryPath}</strong></td><td data-label="Products">{row.productCount.toLocaleString("en-IN")}</td><td data-label={type === "stock" ? "On hand" : "Quantity"}>{quantity(row.quantity)}</td>{amountVisible && <td data-label={amountLabel}>{amount(row.amount)}</td>}{type === "sales" && <td data-label="Tax">{amount(row.taxAmount)}</td>}{type === "stock" && <td data-label="Low stock">{row.lowStockCount.toLocaleString("en-IN")}</td>}</tr>)}</tbody></table></div>}
        {!loading && data && data.total > LIMIT && <footer className="reports-pagination"><span>{offset + 1}–{Math.min(offset + data.rows.length, data.total)} of {data.total} categories</span><div><Button variant="ghost" disabled={offset === 0} onClick={() => setOffset((value) => Math.max(0, value - LIMIT))}>Previous</Button><span>Page {page + 1} of {pageCount}</span><Button variant="ghost" disabled={offset + LIMIT >= data.total} onClick={() => setOffset((value) => value + LIMIT)}>Next</Button></div></footer>}
      </section>
    </>}
  </>;
}
