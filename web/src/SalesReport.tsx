import ReportFilterToggle from "./ReportFilterToggle";
import { ContentSkeleton } from "./components/ui/skeleton";
import { useEffect, useRef, useState } from "react";
import { RotateCw, Search, X, Eye, CalendarDays, CreditCard, Wallet, Printer, ExternalLink, RefreshCw } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerTitle } from "./components/ui/drawer";
import { AuthError, createAuthClient } from "./lib/auth.mjs";
import type { SalesInvoice } from "./Sales";
import "./sales-report.css";

type WarehouseOption = { id: string; name: string; branchName: string };
export type SalesReportRow = { id: string; invoiceNumber: string; orderNumber: string; issuedOn: string; customerName: string; total: string; paid: string; balanceDue: string };
export type SalesReportData = { warehouseId: string; from: string; to: string; limit: number; offset: number; total: number; summary: { invoices: number; invoiced: string; average: string; unpaidInvoices: number; unpaidBalance: string }; rows: SalesReportRow[] };
export type SalesReportInput = { warehouseId: string; from: string; to: string; search?: string; payment?: "all" | "unpaid" | "paid"; limit: number; offset: number };

const auth = createAuthClient();
const LIMIT = 100;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const monthStart = () => `${today().slice(0, 8)}01`;
const daysAgo = (days: number) => { const date = new Date(`${today()}T00:00:00Z`); date.setUTCDate(date.getUTCDate() - days); return date.toISOString().slice(0, 10); };
function money(value: string) {
  if (typeof value !== "string" || value.length > 80 || !/^\d+(?:\.\d+)?$/.test(value)) return "—";
  const [wholeText, fraction = ""] = value.split(".");
  let whole = BigInt(wholeText); let paise = BigInt(fraction.padEnd(3, "0").slice(0, 2));
  if (fraction[2] >= "5") paise += 1n;
  if (paise === 100n) { whole += 1n; paise = 0n; }
  return `₹${whole.toLocaleString("en-IN")}.${paise.toString().padStart(2, "0")}`;
}
function sumMoney(...values: string[]) {
  const amounts = values.map(minorUnits);
  if (amounts.some((amount) => amount === null)) return "—";
  const paise = amounts.reduce<bigint>((sum, amount) => sum + (amount ?? 0n), 0n);
  return `${paise / 100n}.${(paise % 100n).toString().padStart(2, "0")}`;
}
const dateLabel = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "Date unavailable";
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? "Date unavailable" : new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(date);
};
function minorUnits(value: unknown) {
  if (typeof value !== "string" || value.length > 80 || !/^\d+(?:\.\d+)?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  let amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(3, "0").slice(0, 2));
  if (fraction[2] >= "5") amount += 1n;
  return amount;
}

function paidPercent(invoice: SalesInvoice) {
  const total = minorUnits(invoice.totals.total);
  const paid = minorUnits(invoice.totals.paid);
  if (total === null || paid === null) return 0;
  if (total === 0n) return minorUnits(invoice.totals.balanceDue) === 0n ? 100 : 0;
  return Math.max(0, Math.min(100, Number(paid * 10000n / total) / 100));
}

function itemsSummary(lines: SalesInvoice["lines"]) {
  if (!lines.length) return "0 items";
  const unit = typeof lines[0]?.unit === "string" ? lines[0].unit.trim() : "";
  if (!unit || lines.some((line) => !line || typeof line.unit !== "string" || line.unit.trim().toLocaleLowerCase() !== unit.toLocaleLowerCase())) return `${lines.length} items`;
  let quantity = 0n;
  for (const line of lines) {
    if (!line || typeof line.quantity !== "string" || line.quantity.length > 32 || !/^\d+(?:\.\d{1,3})?$/.test(line.quantity)) return `${lines.length} items`;
    const [whole, fraction = ""] = line.quantity.split(".");
    quantity += BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, "0"));
  }
  const whole = (quantity / 1000n).toLocaleString("en-IN");
  const fraction = (quantity % 1000n).toString().padStart(3, "0").replace(/0+$/, "");
  const label = unit.toLocaleLowerCase();
  const plural = ({ piece: "pieces", box: "boxes", batch: "batches", case: "cases" } as Record<string, string>)[label] ?? (/^(kg|g|mg|l|ml|m|cm|mm)$/.test(label) || label.endsWith("s") ? label : `${label}s`);
  return `${lines.length} items · ${whole}${fraction ? `.${fraction}` : ""} ${plural}`;
}

function quantityLabel(value: unknown, unit: unknown) {
  const quantityValue = typeof value === "string" ? value : "";
  const unitValue = typeof unit === "string" ? unit.trim() : "";
  if (quantityValue.length > 32 || !/^\d+(?:\.\d{1,3})?$/.test(quantityValue)) return `${quantityValue || "—"} ${unitValue}`.trim();
  const [wholeText, fraction = ""] = quantityValue.split(".");
  const whole = BigInt(wholeText);
  const fractional = fraction.padEnd(3, "0");
  const displayValue = `${whole.toLocaleString("en-IN")}${fractional.replace(/0+$/, "") ? `.${fractional.replace(/0+$/, "")}` : ""}`;
  const label = unitValue.toLocaleLowerCase();
  const isSingular = whole === 1n && !/[1-9]/.test(fractional);
  const unitText = ({ piece: isSingular ? "piece" : "pieces", box: isSingular ? "box" : "boxes", batch: isSingular ? "batch" : "batches", case: isSingular ? "case" : "cases" } as Record<string, string>)[label]
    ?? (/^(kg|g|mg|l|ml|m|cm|mm)$/.test(label) || label.endsWith("s") ? label : `${label}${isSingular ? "" : "s"}`);
  return `${displayValue} ${unitText}`.trim();
}

function paymentMethodLabel(value: unknown) {
  const method = typeof value === "string" ? value.trim().toLocaleLowerCase() : "other";
  if (!method) return "Other";
  if (method === "upi") return "UPI";
  return method.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toLocaleUpperCase());
}

function paymentStatus(invoice: SalesInvoice) {
  if (invoice.status === "voided") return { label: "Voided", className: "is-voided" };
  const balance = minorUnits(invoice.totals.balanceDue);
  const paid = minorUnits(invoice.totals.paid);
  if (balance === 0n) return { label: "Paid", className: "is-paid" };
  if (invoice.paymentStatus === "overdue") return { label: "Overdue", className: "is-overdue" };
  if (paid !== null && paid > 0n) return { label: "Part paid", className: "is-partially-paid" };
  return { label: "Unpaid", className: "is-unpaid" };
}

export type SalesReportInvoiceAction = "open" | "print" | "payment";

function errorMessage(error: unknown) {
  if (error instanceof AuthError) {
    if (error.code === "unauthenticated") return "Your session expired. Sign in again to view this report.";
    if (error.code === "forbidden" || error.code === "not_found") return "You do not have permission to view this report or warehouse.";
    if (error.code === "validation_failed") return "Choose a valid date range, warehouse, or search term.";
  }
  return "The sales report could not be loaded. Check your connection and try again.";
}

export default function SalesReport({ tenantId, warehouses, currentWarehouseId, canRecordPayments, onOpenInvoice, initiallyUnpaid = false, initialInvoiceId = "" }: { initiallyUnpaid?: boolean; initialInvoiceId?: string; tenantId: string; warehouses: WarehouseOption[]; currentWarehouseId: string; canRecordPayments: boolean; onOpenInvoice: (orderId: string, invoiceId: string, action: SalesReportInvoiceAction) => void }) {
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [warehouseId, setWarehouseId] = useState(currentWarehouseId);
  const [from, setFrom] = useState(() => daysAgo(initiallyUnpaid ? 5 * 365 : 6));
  const [to, setTo] = useState(today);
  const [period, setPeriod] = useState(initiallyUnpaid ? "custom" : "week");
  const [payment, setPayment] = useState<"all" | "unpaid" | "paid">(initiallyUnpaid ? "unpaid" : "all");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [data, setData] = useState<SalesReportData>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedInvoiceId, setSelectedInvoiceId] = useState(initialInvoiceId);
  const [invoice, setInvoice] = useState<SalesInvoice>();
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [invoiceError, setInvoiceError] = useState("");
  const [invoiceReload, setInvoiceReload] = useState(0);
  const openerRef = useRef<HTMLButtonElement>(null);
  const warehouse = warehouses.find((item) => item.id === warehouseId);

  useEffect(() => {
    const timer = window.setTimeout(() => { setSearch(searchInput.trim()); setOffset(0); }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let active = true;
    if (!warehouseId || !from || !to || from > to || to > today()) { setError("Choose an accessible warehouse and a valid date range."); setLoading(false); return () => { active = false; }; }
    setLoading(true); setError("");
    auth.salesReport(tenantId, { warehouseId, from, to, search, payment, limit: LIMIT, offset }).then((result) => { if (active) setData(result); }).catch((cause: unknown) => {
      if (active) setError(errorMessage(cause));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [tenantId, warehouseId, from, to, search, payment, offset, reload]);

  useEffect(() => {
    if (!selectedInvoiceId) { setInvoice(undefined); setInvoiceError(""); return; }
    let active = true;
    setInvoiceLoading(true); setInvoiceError("");
    auth.salesInvoice(tenantId, selectedInvoiceId).then((result) => { if (active) setInvoice(result); }).catch((cause: unknown) => {
      if (active) setInvoiceError(errorMessage(cause));
    }).finally(() => { if (active) setInvoiceLoading(false); });
    return () => { active = false; };
  }, [tenantId, selectedInvoiceId, invoiceReload]);

  const page = Math.floor(offset / LIMIT) + 1;
  const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / LIMIT));
  const invoiceLines = Array.isArray(invoice?.lines) ? invoice.lines : [];
  const invoicePayments = Array.isArray(invoice?.payments) ? invoice.payments : [];
  const invoiceTax = invoice ? sumMoney(invoice.totals.cgst, invoice.totals.sgst, invoice.totals.igst, invoice.totals.cess) : "0.00";
  const invoiceDiscount = invoice ? minorUnits(invoice.totals.discount) : null;
  const invoiceTaxAmount = minorUnits(invoiceTax);
  const invoiceBalance = invoice ? minorUnits(invoice.totals.balanceDue) : null;
  const invoicePaymentStatus = invoice ? paymentStatus(invoice) : null;
  const invoiceCanRecordPayment = Boolean(invoice && canRecordPayments && invoice.status === "issued" && invoiceBalance !== null && invoiceBalance > 0n);

  return <div className="sales-report-page">
    <div className="dash-page-heading report-toolbar sales-report-heading"><div><p className="dash-eyebrow">SALES</p><h1>Sales report</h1><p>Browse issued invoices and open one to see its items.</p></div><div className="report-toolbar-actions report-toolbar-single-action"><Button type="button" variant="ghost" onClick={() => setReload((value) => value + 1)} disabled={loading}><RotateCw size={14} aria-hidden="true" /><span className="report-action-label">Refresh</span></Button><ReportFilterToggle controls="sales-report-filters" open={mobileFiltersOpen} active={warehouseId !== currentWarehouseId || period !== "week" || payment !== "all" || Boolean(search.trim())} onToggle={() => setMobileFiltersOpen((open) => !open)} /></div></div>
    <section id="sales-report-filters" className={`sales-report-filters report-mobile-filters${mobileFiltersOpen ? " is-open" : ""}`}>
      <div className="product-field"><Label htmlFor="sales-report-warehouse">Warehouse</Label><select id="sales-report-warehouse" value={warehouseId} onChange={(event) => { setWarehouseId(event.target.value); setOffset(0); setSelectedInvoiceId(""); }} required>{warehouses.map((item) => <option key={item.id} value={item.id}>{item.branchName} · {item.name}</option>)}</select></div>
      <div className="sales-report-period"><div className="sales-report-range-tabs" aria-label="Date period"><Button variant="unstyled" className={period === "today" ? "is-active" : ""} type="button" onClick={() => { setPeriod("today"); setFrom(today()); setTo(today()); setOffset(0); }}>Today</Button><Button variant="unstyled" className={period === "week" ? "is-active" : ""} type="button" onClick={() => { setPeriod("week"); setFrom(daysAgo(6)); setTo(today()); setOffset(0); }}>7 days</Button><Button variant="unstyled" className={period === "month" ? "is-active" : ""} type="button" onClick={() => { setPeriod("month"); setFrom(monthStart()); setTo(today()); setOffset(0); }}>This month</Button><Button variant="unstyled" className={period === "custom" ? "is-active" : ""} type="button" onClick={() => setPeriod("custom")}>Custom</Button></div><div className="sales-report-date-inputs"><Input aria-label="From date" type="date" value={from} max={to} onChange={(event) => { setFrom(event.target.value); setPeriod("custom"); setOffset(0); }} /><span>to</span><Input aria-label="To date" type="date" value={to} min={from} max={today()} onChange={(event) => { setTo(event.target.value); setPeriod("custom"); setOffset(0); }} /></div></div>
      <div className="product-field sales-report-search"><Label htmlFor="sales-report-search">Find sale</Label><div><Search size={15} aria-hidden="true" /><Input id="sales-report-search" type="search" maxLength={100} value={searchInput} placeholder="Invoice number or customer" onChange={(event) => setSearchInput(event.target.value)} /></div></div>
    </section>
    {error ? <section className="dash-card reports-state" role="alert"><h2>Could not load sales</h2><p>{error}</p><Button variant="ghost" onClick={() => setReload((value) => value + 1)}>Try again</Button></section> : <>
      <section className="sales-report-metrics" aria-label="Sales summary" aria-busy={loading}><article><span>Invoices issued</span><strong>{data?.summary.invoices ?? "—"}</strong><small>{dateLabel(from)} to {dateLabel(to)}</small></article><article><span>Total invoiced</span><strong>{data ? money(data.summary.invoiced) : "—"}</strong><small>Issued invoices</small></article><article><span>Average invoice</span><strong>{data ? money(data.summary.average) : "—"}</strong><small>Per issued invoice</small></article><article className="sales-report-unpaid"><span>Unpaid</span><strong>{data?.summary.unpaidInvoices ?? "—"} invoices</strong><small>{data ? money(data.summary.unpaidBalance) : "Balance due"}</small></article></section>
      <section className="dash-card sales-report-table-card" aria-busy={loading}>
        <header><div><h2>Issued invoices</h2><p>{warehouse ? `${warehouse.branchName} · ${warehouse.name}` : "Choose an accessible warehouse"} · {data?.total.toLocaleString("en-IN") ?? 0} invoices</p></div><div className="sales-report-status-tabs" role="group" aria-label="Filter payment status">{(["all", "unpaid", "paid"] as const).map((status) => <Button variant="unstyled" key={status} type="button" className={payment === status ? "is-active" : ""} onClick={() => { setPayment(status); setOffset(0); }} aria-pressed={payment === status}>{status === "all" ? "All" : status === "unpaid" ? "Unpaid" : "Paid"}</Button>)}</div></header>
        {loading ? <ContentSkeleton label="Loading sales report" layout="table" rows={5} /> : !data?.rows.length ? <div className="sales-report-empty"><strong>No sales found</strong><span>Try another date range, warehouse, or search.</span></div> : <div className="sales-report-table-scroll"><table><thead><tr><th>Invoice</th><th>Date</th><th>Customer</th><th>Payment</th><th>Total</th><th></th></tr></thead><tbody>{data.rows.map((row) => <tr key={row.id}><td><Button variant="unstyled" type="button" className="sales-report-invoice-link" aria-haspopup="dialog" onClick={(event) => { openerRef.current = event.currentTarget; setSelectedInvoiceId(row.id); }}>{row.invoiceNumber}</Button><small>{row.orderNumber}</small></td><td>{dateLabel(row.issuedOn)}</td><td>{row.customerName}</td><td><span className={`sales-report-payment ${Number(row.balanceDue) > 0 ? "is-unpaid" : "is-paid"}`}>{Number(row.balanceDue) > 0 ? Number(row.paid) > 0 ? "Part paid" : "Unpaid" : "Paid"}</span></td><td>{money(row.total)}</td><td><Button variant="unstyled" type="button" className="sales-report-view" aria-label={`View invoice ${row.invoiceNumber}`} onClick={(event) => { openerRef.current = event.currentTarget; setSelectedInvoiceId(row.id); }}><Eye size={14} />View</Button></td></tr>)}</tbody></table></div>}
        {!loading && data && data.total > LIMIT && <footer className="sales-report-pagination"><span>{offset + 1}–{Math.min(offset + data.rows.length, data.total)} of {data.total}</span><div><Button variant="ghost" disabled={offset === 0} onClick={() => setOffset((value) => Math.max(0, value - LIMIT))}>Previous</Button><span>Page {page} of {pageCount}</span><Button variant="ghost" disabled={offset + LIMIT >= data.total} onClick={() => setOffset((value) => value + LIMIT)}>Next</Button></div></footer>}
      </section></>}
        <Drawer open={Boolean(selectedInvoiceId)} onOpenChange={(open) => { if (!open) setSelectedInvoiceId(""); }} direction="right" handleOnly>
          <DrawerContent className="sales-report-dialog sales-report-drawer" aria-describedby="sales-report-dialog-description" onCloseAutoFocus={(event) => { event.preventDefault(); openerRef.current?.focus(); }}>
            <header className="sales-report-detail-header">
              <div><p className="dash-eyebrow">SALE DETAILS</p><DrawerTitle id="sales-report-dialog-title">{invoice?.invoiceNumber ?? "Invoice details"} {invoice && invoicePaymentStatus && <span className={`sales-report-payment ${invoicePaymentStatus.className}`}>{invoicePaymentStatus.label}</span>}</DrawerTitle>
                <DrawerDescription id="sales-report-dialog-description">{invoice ? <><span>{invoice.customer.name}</span><span className="sales-report-issued-date"><CalendarDays size={13} />{dateLabel(invoice.issuedOn)}</span></> : "Review invoice items and totals."}</DrawerDescription>
              </div><DrawerClose asChild><Button variant="unstyled" type="button" className="sales-report-close" aria-label="Close sale details"><X size={19} /></Button></DrawerClose>
            </header>
            {invoiceLoading ? <ContentSkeleton label="Loading invoice details" layout="list" rows={4} /> : invoiceError ? <div className="sales-report-detail-error" role="alert"><p>{invoiceError}</p><Button type="button" variant="ghost" onClick={() => setInvoiceReload((value) => value + 1)}><RefreshCw size={14} />Try again</Button></div> : invoice && <>
              <div className="sales-report-detail-content">
                <section className="sales-report-balance-card" aria-label="Invoice payment summary"><div className="sales-report-balance-head"><div><span>Balance due</span><strong>{money(invoice.totals.balanceDue)}</strong></div>{invoiceCanRecordPayment && <Button type="button" className="sales-report-inline-payment" onClick={() => onOpenInvoice(invoice.order.id, invoice.id, "payment")}>Record payment</Button>}</div><div className="sales-report-progress" role="progressbar" aria-label="Invoice amount paid" aria-valuemin={0} aria-valuemax={100} aria-valuenow={paidPercent(invoice)}><span style={{ width: `${paidPercent(invoice)}%` }} /></div><div className="sales-report-balance-meta"><span>Paid {money(invoice.totals.paid)}</span><span>Invoiced {money(invoice.totals.total)}</span></div></section>
                <section className="sales-report-timeline" aria-label="Invoice status"><div className="is-complete"><i /><span>Ordered</span><small>{invoice.order.number}</small></div><div className="is-complete"><i /><span>Dispatched</span><small>{invoice.dispatch?.number || "Dispatch record"}</small></div><div className="is-complete"><i /><span>Invoiced</span><small>{invoice.invoiceNumber}</small></div><div className={invoice.status === "voided" ? "is-voided" : invoiceBalance === 0n ? "is-complete" : "is-current"} aria-current={invoiceBalance !== 0n && invoice.status !== "voided" ? "step" : undefined}><i /><span>{invoice.status === "voided" ? "Voided" : "Paid"}</span><small>{invoicePaymentStatus?.label === "Paid" ? "Paid in full" : invoicePaymentStatus?.label}</small></div></section>
                <section className="sales-report-items"><div className="sales-report-items-heading"><h3>Items</h3><span className="sales-report-items-summary">{itemsSummary(invoiceLines)}</span><span className="sales-report-items-accent" /></div>
                  <div className="sales-report-lines-scroll"><table><thead><tr><th>Item</th><th>Quantity</th><th>Unit price</th><th>Line total</th></tr></thead><tbody>{invoiceLines.map((line) => <tr key={line.id}><td><strong>{line.description}</strong><small>SKU: {line.sku}</small><small className="sales-report-mobile-line-price">{quantityLabel(line.quantity, line.unit)} × {money(line.unitPrice)}</small></td><td>{quantityLabel(line.quantity, line.unit)}</td><td>{money(line.unitPrice)}</td><td>{money(line.total)}</td></tr>)}</tbody></table></div>
                </section>
                <dl className="sales-report-totals"><div><dt>Subtotal</dt><dd>{money(invoice.totals.subtotal)}</dd></div>{invoiceDiscount === null ? <div><dt>Discount</dt><dd>—</dd></div> : invoiceDiscount > 0n && <div><dt>Discount</dt><dd>−{money(invoice.totals.discount)}</dd></div>}{invoiceTaxAmount === null ? <div><dt>Tax</dt><dd>—</dd></div> : invoiceTaxAmount > 0n && <div><dt>Tax</dt><dd>{money(invoiceTax)}</dd></div>}{invoiceDiscount === 0n && invoiceTaxAmount === 0n && <div className="sales-report-no-adjustments"><dt>No discount or tax on this invoice</dt></div>}<div className="sales-report-grand-total"><dt>Invoice total</dt><dd>{money(invoice.totals.total)}</dd></div></dl>
                {invoicePayments.length > 0 && <section className="sales-report-payment-history"><h3>Payments</h3>{invoicePayments.map((item) => <div className="sales-report-payment-row" key={item.id}><span className="sales-report-payment-icon"><Wallet size={16} aria-hidden="true" /></span><div className="sales-report-payment-copy"><strong>{paymentMethodLabel(item.method)}</strong><small>{dateLabel(item.paidOn)}{item.reference ? ` · Ref ${item.reference}` : ""}</small>{item.status === "reversed" && <small className="sales-report-reversal-note">Reversed{item.reversalReason ? ` · ${item.reversalReason}` : ""}</small>}</div><strong className={`sales-report-payment-amount${item.status === "reversed" ? " is-reversed" : ""}`}>{item.status === "reversed" ? "−" : "+"}{money(item.amount)}</strong></div>)}</section>}
              </div>
              <footer className="sales-report-actions"><Button type="button" variant="ghost" onClick={() => onOpenInvoice(invoice.order.id, invoice.id, "print")}><Printer size={15} />Print invoice</Button><Button type="button" variant="ghost" onClick={() => onOpenInvoice(invoice.order.id, invoice.id, "open")}><ExternalLink size={15} />Open invoice</Button>{invoiceCanRecordPayment && <Button type="button" onClick={() => onOpenInvoice(invoice.order.id, invoice.id, "payment")}><CreditCard size={15} />Record payment</Button>}</footer>
            </>}
          </DrawerContent>
        </Drawer>
  </div>;
}
