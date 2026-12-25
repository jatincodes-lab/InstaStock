import ReportFilterToggle from "./ReportFilterToggle";
import { ContentSkeleton } from "./components/ui/skeleton";
import { useEffect, useRef, useState } from "react";
import { Download, RotateCw, Search, Users, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { AuthError, createAuthClient } from "./lib/auth.mjs";
import "./customer-analysis.css";

type WarehouseOption = { id: string; name: string; branchName: string };
export type CustomerAnalysisRow = { id: string; name: string; email: string | null; mobile: string | null; status: "active" | "archived"; invoiceCount: number; orderCount: number; sales: string; collected: string; outstanding: string; averageInvoice: string; lastPurchase: string | null };
export type CustomerAnalysisData = { warehouseId: string; from: string; to: string; limit: number; offset: number; total: number; summary: { periodSales: string; periodCollected: string; outstanding: string; purchasingCustomers: number; repeatCustomers: number }; rows: CustomerAnalysisRow[] };
export type CustomerAnalysisInput = { warehouseId: string; from: string; to: string; search?: string; limit: number; offset: number };
export type CustomerAnalysisDetail = { warehouseId: string; from: string; to: string; customer: Pick<CustomerAnalysisRow, "id" | "name" | "email" | "mobile" | "status">; invoices: Array<{ id: string; orderId?: string; number: string; issuedOn: string; total: string; paidAsOf: string; outstanding: string }>; products: Array<{ sku: string; name: string; unit: string; quantity: string; sales: string }>; hasMorePayments?: boolean; payments: Array<{ id: string; invoiceId: string; orderId?: string; counted?: boolean; invoiceNumber: string; amount: string; method: string; paidOn: string; reference: string | null; status: "posted" | "reversed" }> };
const auth = createAuthClient();
const LIMIT = 100;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Calcutta" }).format(new Date());
const monthStart = () => `${today().slice(0, 8)}01`;

function money(value: string) {
  if (!/^\d+(?:\.\d+)?$/.test(value)) return "—";
  const [wholeText, fraction = ""] = value.split(".");
  let whole = BigInt(wholeText); let paise = BigInt(fraction.padEnd(3, "0").slice(0, 2));
  if (fraction[2] >= "5") paise += 1n;
  if (paise === 100n) { whole += 1n; paise = 0n; }
  return `₹${whole.toLocaleString("en-IN")}.${paise.toString().padStart(2, "0")}`;
}

function csvCell(value: unknown) {
  const text = String(value ?? "");
  const safe = /^[\s\u200b-\u200f\u202a-\u202e\u2060-\u206f]*[=+\-@\t\r\nï¼ï¼‹ï¼ï¼ ]/u.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export default function CustomerAnalysisReport({ tenantId, warehouses, currentWarehouseId, onOpenInvoice, orderOpen, paymentRevision }: { tenantId: string; warehouses: WarehouseOption[]; currentWarehouseId: string; orderOpen: boolean; paymentRevision: number; onOpenInvoice: (invoiceId: string, orderId: string | undefined, signal: AbortSignal) => Promise<void> }) {
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [warehouseId, setWarehouseId] = useState(currentWarehouseId);
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [data, setData] = useState<CustomerAnalysisData>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedCustomerId, setSelectedCustomerId] = useState("");
  const [detailTab, setDetailTab] = useState<"invoices" | "payments">("invoices");
  const [paymentOffset, setPaymentOffset] = useState(0);
  const [detail, setDetail] = useState<CustomerAnalysisDetail>();
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [openingInvoiceId, setOpeningInvoiceId] = useState("");
  const request = useRef<AbortController | null>(null);
  const [invoiceError, setInvoiceError] = useState("");
  useEffect(() => {
    setInvoiceError("");
    setOpeningInvoiceId("");
    return () => request.current?.abort();
  }, [selectedCustomerId]);

  async function openInvoice(invoiceId: string, orderId?: string) {
    const controller = new AbortController();
    request.current = controller;
    setInvoiceError("");
    setOpeningInvoiceId(invoiceId);
    try {
      await onOpenInvoice(invoiceId, orderId, controller.signal);
    } catch {
      if (!controller.signal.aborted) setInvoiceError("Could not open this invoice. Select it again to retry.");
    } finally {
      if (!controller.signal.aborted) setOpeningInvoiceId("");
    }
  }

  const warehouse = warehouses.find((item) => item.id === warehouseId);

  useEffect(() => {
    const timer = window.setTimeout(() => { setSearch(searchInput.trim()); setOffset(0); }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let active = true;
    if (!warehouseId || !from || !to || from > to || to > today()) { setError("Choose an accessible warehouse and a valid date range."); setLoading(false); return () => { active = false; }; }
    setLoading(true); setError("");
    auth.customerAnalysisReport(tenantId, { warehouseId, from, to, search, limit: LIMIT, offset }).then((result) => {
      if (active) setData(result);
    }).catch((cause: unknown) => {
      if (!active) return;
      const code = cause instanceof AuthError ? cause.code : "";
      setError(code === "unauthenticated" ? "Your session expired. Sign in again to view reports." : code === "forbidden" || code === "not_found" ? "You do not have permission to view this report or warehouse." : code === "validation_failed" ? "The filters are invalid. Review the date range and search." : "Customer analysis could not be loaded. Check your connection and retry.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [tenantId, warehouseId, from, to, search, offset, reload, paymentRevision]);

  useEffect(() => {
    if (!selectedCustomerId) { setDetail(undefined); setDetailError(""); return; }
    let active = true;
    setDetailLoading(true); setDetailError("");
    auth.customerAnalysisDetail(tenantId, selectedCustomerId, { warehouseId, from, to, paymentOffset }).then((result) => { if (active) setDetail(result); }).catch((cause: unknown) => {
      if (!active) return;
      const code = cause instanceof AuthError ? cause.code : "";
      setDetailError(code === "unauthenticated" ? "Your session expired. Sign in again to view customer details." : code === "forbidden" || code === "not_found" ? "This customer or warehouse is no longer available to your account." : "Customer details could not be loaded. Check your connection and retry.");
    }).finally(() => { if (active) setDetailLoading(false); });
    return () => { active = false; };
  }, [tenantId, selectedCustomerId, warehouseId, from, to, paymentRevision, paymentOffset]);

  useEffect(() => {
    if (!selectedCustomerId || orderOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setSelectedCustomerId(""); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [selectedCustomerId, orderOpen]);

  function downloadCsv() {
    if (!data?.rows.length) return;
    const columns = ["Customer", "Email", "Mobile", "Status", "Orders", "Invoices", "Invoiced sales", "Payments received", "Outstanding as of end date", "Average invoice", "Last purchase"];
    const lines = [columns.map(csvCell).join(","), ...data.rows.map((row) => [row.name, row.email, row.mobile, row.status, row.orderCount, row.invoiceCount, row.sales, row.collected, row.outstanding, row.averageInvoice, row.lastPurchase].map(csvCell).join(","))];
    const url = URL.createObjectURL(new Blob([`\uFEFF${lines.join("\r\n")}`], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = `customer-analysis-${from}-${to}-page-${Math.floor(offset / LIMIT) + 1}.csv`; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  const page = Math.floor(offset / LIMIT) + 1;
  const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / LIMIT));
  return <div className="customer-analysis-page">
    <div className="dash-page-heading report-toolbar customer-analysis-heading"><div><p className="dash-eyebrow">CUSTOMER REPORT</p><h1>Customer analysis</h1><p>See invoiced sales, collections, and outstanding balances by customer.</p></div><div className="report-toolbar-actions report-toolbar-single-action"><Button type="button" variant="ghost" onClick={() => setReload((n) => n + 1)} disabled={loading}><RotateCw size={14} aria-hidden="true" /><span className="report-action-label">Refresh</span></Button><ReportFilterToggle controls="customer-analysis-filters" open={mobileFiltersOpen} active={warehouseId !== currentWarehouseId || from !== monthStart() || to !== today() || Boolean(search.trim())} onToggle={() => setMobileFiltersOpen((open) => !open)} /></div></div>
    <section id="customer-analysis-filters" className={`dash-card customer-analysis-filters report-mobile-filters${mobileFiltersOpen ? " is-open" : ""}`}>
      <div className="product-field"><Label htmlFor="customer-analysis-location">Warehouse</Label><select id="customer-analysis-location" value={warehouseId} onChange={(event) => { setWarehouseId(event.target.value); setOffset(0); }} required>{warehouses.map((item) => <option key={item.id} value={item.id}>{item.branchName} · {item.name}</option>)}</select></div>
      <div className="product-field"><Label htmlFor="customer-analysis-from">From</Label><Input id="customer-analysis-from" type="date" value={from} max={to} onChange={(event) => { setFrom(event.target.value); setOffset(0); }} /></div>
      <div className="product-field"><Label htmlFor="customer-analysis-to">To</Label><Input id="customer-analysis-to" type="date" value={to} min={from} max={today()} onChange={(event) => { setTo(event.target.value); setOffset(0); }} /></div>
      <div className="product-field customer-analysis-search"><Label htmlFor="customer-analysis-search">Find customer</Label><div><Search size={15} /><Input id="customer-analysis-search" type="search" maxLength={100} value={searchInput} placeholder="Name, email, or mobile" onChange={(event) => setSearchInput(event.target.value)} /></div></div>
    </section>
    <p className="customer-analysis-note">Invoiced sales include tax and use issued invoice dates. Collections use posted payment dates. Outstanding is calculated through {to || "the selected end date"}; stock returns do not create financial credits.</p>
    {error ? <section className="dash-card reports-state" role="alert"><h2>Could not load customer analysis</h2><p>{error}</p><Button variant="ghost" onClick={() => setReload((n) => n + 1)}>Try again</Button></section> : <>
      <div className="customer-analysis-summary" aria-live="polite">
        <article><span>Invoiced sales</span><strong>{loading ? "—" : money(data?.summary.periodSales ?? "0")}</strong><small>{from} to {to}</small></article>
        <article><span>Payments received</span><strong>{loading ? "—" : money(data?.summary.periodCollected ?? "0")}</strong><small>Posted payments by payment date</small></article>
        <article><span>Outstanding balance</span><strong>{loading ? "—" : money(data?.summary.outstanding ?? "0")}</strong><small>As of {to}</small></article>
        <article><span>Repeat customers</span><strong>{loading ? "—" : (data?.summary.repeatCustomers ?? 0).toLocaleString("en-IN")}</strong><small>At least two invoices, from {data?.summary.purchasingCustomers.toLocaleString("en-IN") ?? "—"} buyers</small></article>
      </div>
      <section className="dash-card customer-analysis-table-card" aria-busy={loading}>
        <header><div><h2>Customers</h2><p>{warehouse ? `${warehouse.branchName} · ${warehouse.name}` : "Choose an accessible warehouse"} · {data?.total.toLocaleString("en-IN") ?? 0} customers with sales, payments or a balance</p></div><Button className="customer-analysis-mobile-export" type="button" variant="ghost" onClick={downloadCsv} disabled={loading || !data?.rows.length} aria-label="Export page" title="Export page"><Download size={16} aria-hidden="true" /><span>Export page</span></Button></header>
        {loading ? <ContentSkeleton label="Loading customer analysis" layout="table" rows={5} /> : !data?.rows.length ? <div className="customer-analysis-empty"><Users size={24} /><strong>No matching customers</strong><span>Try another date range or search term.</span></div> : <div className="customer-analysis-table-scroll"><table><thead><tr><th>Customer</th><th>Orders</th><th>Invoices</th><th>Invoiced sales</th><th>Collected</th><th>Outstanding</th><th>Avg. invoice</th><th>Last purchase</th></tr></thead><tbody>{data.rows.map((row) => <tr key={row.id}><td><Button variant="unstyled" className="customer-analysis-customer-link" type="button" onClick={() => { setDetailTab("invoices"); setPaymentOffset(0); setSelectedCustomerId(row.id); }}><strong>{row.name}</strong><small>{row.email || row.mobile || (row.status === "archived" ? "Archived customer" : "Customer")}{row.status === "archived" && (row.email || row.mobile) ? " · Archived" : ""}</small></Button><div className="customer-analysis-mobile-data"><div className={`customer-analysis-mobile-outstanding${row.outstanding === "0.00" ? "" : " has-balance"}`}><strong>{money(row.outstanding)}</strong><span>Outstanding</span></div><div className="customer-analysis-mobile-stats"><div><span>Invoiced</span><strong>{money(row.sales)}</strong></div><div><span>Collected</span><strong>{money(row.collected)}</strong></div></div><div className="customer-analysis-mobile-meta"><div><strong>{row.orderCount.toLocaleString("en-IN")} order · {row.invoiceCount.toLocaleString("en-IN")} invoice</strong><span>Last purchase: {row.lastPurchase ? new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${row.lastPurchase}T00:00:00Z`)) : "—"}</span></div><div><span>Avg. invoice</span><strong>{money(row.averageInvoice)}</strong></div></div></div></td><td>{row.orderCount.toLocaleString("en-IN")}</td><td>{row.invoiceCount.toLocaleString("en-IN")}</td><td>{money(row.sales)}</td><td>{money(row.collected)}</td><td className={row.outstanding === "0.00" ? "" : "has-balance"}>{money(row.outstanding)}</td><td>{money(row.averageInvoice)}</td><td>{row.lastPurchase ? new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${row.lastPurchase}T00:00:00Z`)) : "—"}</td></tr>)}</tbody></table></div>}
        {!loading && data && data.total > LIMIT && <footer className="customer-analysis-pagination"><span>{offset + 1}–{Math.min(offset + data.rows.length, data.total)} of {data.total}</span><div><Button variant="ghost" disabled={offset === 0} onClick={() => setOffset((n) => Math.max(0, n - LIMIT))}>Previous</Button><span>Page {page} of {pageCount}</span><Button variant="ghost" disabled={offset + LIMIT >= data.total} onClick={() => setOffset((n) => n + LIMIT)}>Next</Button></div></footer>}
      </section>
    </>}
    {selectedCustomerId && <div className="customer-analysis-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedCustomerId(""); }}><section className="customer-analysis-detail" role="dialog" aria-modal="true" aria-labelledby="customer-analysis-detail-title"><header><div><p className="dash-eyebrow">CUSTOMER DETAIL</p><h2 id="customer-analysis-detail-title">{detail?.customer.name ?? "Customer"}</h2><p>{detail?.customer.email || detail?.customer.mobile || "Customer transaction history"}{detail?.customer.status === "archived" ? " · Archived" : ""}</p></div><Button type="button" variant="unstyled" className="customer-analysis-close" aria-label="Close customer details" onClick={() => setSelectedCustomerId("")}><X size={18} /></Button></header>{detailLoading ? <ContentSkeleton label="Loading customer details" layout="list" rows={4} /> : detailError ? <p className="customer-analysis-detail-error" role="alert">{detailError}</p> : detail && <div className="customer-analysis-detail-content">{invoiceError && <p className="customer-analysis-detail-error" role="alert">{invoiceError}</p>}<div className="customer-analysis-detail-tabs" role="group" aria-label="Customer transactions">
          <Button variant={detailTab === "invoices" ? "default" : "ghost"} aria-pressed={detailTab === "invoices"} onClick={() => setDetailTab("invoices")}>Invoices</Button>
          <Button variant={detailTab === "payments" ? "default" : "ghost"} aria-pressed={detailTab === "payments"} onClick={() => setDetailTab("payments")}>Payments</Button>
        </div>
        {detailTab === "invoices" ? <section><h3>Invoices · latest 100 through {to}</h3>{detail.invoices.length ? <div className="customer-analysis-detail-scroll"><table><thead><tr><th>Invoice</th><th>Date</th><th>Total</th><th>Paid</th><th>Balance</th></tr></thead><tbody>{detail.invoices.map((invoice) => <tr key={invoice.id}><td><Button type="button" variant="unstyled" className="customer-analysis-invoice-link" disabled={Boolean(openingInvoiceId)} onClick={() => void openInvoice(invoice.id, invoice.orderId)}>{openingInvoiceId === invoice.id ? "Opening…" : invoice.number}</Button></td><td>{invoice.issuedOn}</td><td>{money(invoice.total)}</td><td>{money(invoice.paidAsOf)}</td><td className={invoice.outstanding === "0.00" ? "" : "has-balance"}>{money(invoice.outstanding)}</td></tr>)}</tbody></table></div> : <p className="customer-analysis-detail-empty">No issued invoices found for this warehouse.</p>}</section> : <section>
          <h3>Payments ? {from} to {to}</h3>
          {detail.payments.length ? <div className="customer-analysis-detail-scroll"><table>
            <thead><tr><th>Invoice</th><th>Paid on</th><th>Method</th><th>Amount</th><th>Status</th></tr></thead>
            <tbody>{detail.payments.map(payment => <tr key={payment.id}>
              <td><Button type="button" variant="unstyled" className="customer-analysis-invoice-link" disabled={Boolean(openingInvoiceId)}
                onClick={() => void openInvoice(payment.invoiceId, payment.orderId)}>{payment.invoiceNumber}</Button>
                {payment.reference && <small>Ref {payment.reference}</small>}</td>
              <td>{payment.paidOn}</td><td>{payment.method.replaceAll("_", " ")}</td><td>{money(payment.amount)}</td>
              <td>{payment.status === "posted" ? "Posted" : payment.counted ? "Reversed after period" : "Reversed ? excluded"}</td>
            </tr>)}</tbody>
          </table></div> : <p className="customer-analysis-detail-empty">No payments on this page.</p>}
          {(paymentOffset > 0 || detail.hasMorePayments) && <footer className="customer-analysis-detail-tabs">
            <Button variant="ghost" disabled={paymentOffset === 0} onClick={() => setPaymentOffset(n => n - 100)}>Previous</Button>
            <Button variant="ghost" disabled={!detail.hasMorePayments} onClick={() => setPaymentOffset(n => n + 100)}>Next</Button>
          </footer>}
        </section>}</div>}</section></div>}
  </div>;
}
