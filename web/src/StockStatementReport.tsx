import ReportFilterToggle from "./ReportFilterToggle";
import { ContentSkeleton, Skeleton } from "./components/ui/skeleton";
import { useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, CalendarDays, ChevronLeft, ChevronRight, Download, RotateCw, Search } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { AuthError, createAuthClient } from "./lib/auth.mjs";
import "./stock-statement.css";

export type StockStatementRow = {
  productId: string; sku: string; name: string; unit: string;
  openingQuantity: string; receivedQuantity: string; transferInQuantity: string; transferOutQuantity: string;
  salesQuantity: string; otherQuantity: string; closingQuantity: string; currentValue?: string;
  reorderPoint: string; active: boolean;
};
type UnitSummary = Pick<StockStatementRow, "unit" | "openingQuantity" | "receivedQuantity" | "transferInQuantity" | "transferOutQuantity" | "salesQuantity" | "otherQuantity" | "closingQuantity"> & {
  positiveOtherQuantity: string; negativeOtherQuantity: string; stockedProducts: number;
};
export type StockStatementData = {
  warehouseId: string; from: string; to: string; limit: number; offset: number; total: number; canReadCosts: boolean;
  summary: {
    currentValue: string | null; unvaluedCount: number; stockedProductCount: number; lowStockCount: number; outOfStockCount: number;
    units: UnitSummary[]; valueLeaders: Array<{ productId: string; name: string; currentValue: string }>;
  };
  rows: StockStatementRow[];
};
export type StockStatementInput = { warehouseId: string; from: string; to: string; limit: number; offset: number; search?: string; view?: "all" | "attention" | "out"; sort?: "attention" | "name" | "stock" };

type WarehouseOption = { id: string; name: string; branchName: string };
type View = "all" | "attention" | "out";
type Preset = "today" | "7days" | "month" | "custom";
const auth = createAuthClient();
const LIMIT = 100;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const monthStart = (date: string) => `${date.slice(0, 8)}01`;
const shiftMonth = (date: string, amount: number) => {
  const [year, month] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 + amount, 1)).toISOString().slice(0, 10);
};
const daysInMonth = (month: string) => {
  const [year, number] = month.slice(0, 7).split("-").map(Number);
  return new Date(Date.UTC(year, number, 0)).getUTCDate();
};
const daysInCalendar = (month: string) => {
  const first = new Date(`${monthStart(month)}T00:00:00Z`).getUTCDay();
  return [...Array.from({ length: first }, () => ""), ...Array.from({ length: daysInMonth(month) }, (_, index) => `${month.slice(0, 7)}-${String(index + 1).padStart(2, "0")}`)];
};
const dayAfter = (date: string, days: number) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const daysAgo = (date: string, days: number) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() - days);
  return value.toISOString().slice(0, 10);
};
const formatDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`)) : "Select date";

function formatQuantity(value: string) {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return "—";
  const negative = value.startsWith("-");
  const [wholeText, fractionText = ""] = (negative ? value.slice(1) : value).split(".");
  const fraction = fractionText.replace(/0+$/, "");
  return `${negative ? "−" : ""}${BigInt(wholeText).toLocaleString("en-IN")}${fraction ? `.${fraction}` : ""}`;
}

function sumQuantities(...values: string[]) {
  const scale = Math.max(0, ...values.map((value) => value.split(".")[1]?.length ?? 0));
  const total = values.reduce((sum, value) => {
    const negative = value.startsWith("-");
    const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
    const amount = BigInt(`${whole}${fraction.padEnd(scale, "0")}`);
    return sum + (negative ? -amount : amount);
  }, 0n);
  const negative = total < 0n;
  const digits = (negative ? -total : total).toString().padStart(scale + 1, "0");
  const formatted = scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
  return `${negative ? "-" : ""}${formatted}`;
}

function percentage(value: string, total: string) {
  const scale = Math.max(value.split(".")[1]?.length ?? 0, total.split(".")[1]?.length ?? 0);
  const toInteger = (amount: string) => {
    const [whole, fraction = ""] = amount.split(".");
    return BigInt(`${whole}${fraction.padEnd(scale, "0")}`);
  };
  const denominator = toInteger(total);
  return denominator > 0n ? Number(toInteger(value) * 10000n / denominator) / 100 : 0;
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
    if (error.code === "validation_failed") return "Choose a valid date range, warehouse, or filter.";
  }
  return "The stock statement could not be loaded. Check your connection and try again.";
}

function csvCell(value: string, protectFormula = false) {
  const safe = protectFormula && /^[\s]*[=+@\-\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export default function StockStatementReport({ tenantId, warehouses, currentWarehouseId, initialView = "all" }: { tenantId: string; warehouses: WarehouseOption[]; currentWarehouseId: string; initialView?: View }) {
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [warehouseId, setWarehouseId] = useState(currentWarehouseId);
  const [from, setFrom] = useState(() => monthStart(today()));
  const [to, setTo] = useState(today);
  const [preset, setPreset] = useState<Preset>("month");
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState(() => monthStart(today()));
  const [draftFrom, setDraftFrom] = useState("");
  const [draftTo, setDraftTo] = useState("");
  const [view, setView] = useState<View>(initialView);
  const [sort, setSort] = useState<"attention" | "name" | "stock">("attention");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [data, setData] = useState<StockStatementData>();
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [tableLoading, setTableLoading] = useState(true);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const pickerRef = useRef<HTMLDivElement>(null);
  const pickerButtonRef = useRef<HTMLButtonElement>(null);
  const warehouse = warehouses.find((item) => item.id === warehouseId);
  const reportToday = today();
  const validRange = Boolean(warehouseId && from && to && from <= to && to <= reportToday);

  useEffect(() => {
    const timer = window.setTimeout(() => { setSearch(searchInput.trim().slice(0, 100)); setOffset(0); }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => { setSummaryLoading(true); }, [tenantId, warehouseId, from, to, reload]);

  useEffect(() => {
    if (!calendarOpen) return;
    const closeOnOutsideClick = (event: MouseEvent) => { if (!pickerRef.current?.contains(event.target as Node)) setCalendarOpen(false); };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [calendarOpen]);

  useEffect(() => {
    let active = true;
    if (!validRange) { setError("Choose a valid warehouse and date range ending no later than today."); setTableLoading(false); setSummaryLoading(false); return () => { active = false; }; }
    setTableLoading(true); setError("");
    auth.stockStatementReport(tenantId, { warehouseId, from, to, limit: LIMIT, offset, search, view, sort }).then((result) => { if (active) setData(result); })
      .catch((cause: unknown) => { if (active) setError(errorMessage(cause)); })
      .finally(() => { if (active) { setTableLoading(false); setSummaryLoading(false); } });
    return () => { active = false; };
  }, [tenantId, warehouseId, from, to, offset, search, view, sort, reload, validRange]);

  const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / LIMIT));
  const page = Math.floor(offset / LIMIT);
  const unitRows = useMemo(() => (data?.summary.units ?? []).filter((unit) =>
    [unit.openingQuantity, unit.receivedQuantity, unit.transferInQuantity, unit.transferOutQuantity, unit.salesQuantity, unit.otherQuantity, unit.closingQuantity].some((value) => /[1-9]/.test(value))
  ), [data?.summary.units]);
  const valueRemainder = data?.summary.currentValue === null || data?.summary.currentValue === undefined ? "0" : sumQuantities(data.summary.currentValue, ...(data.summary.valueLeaders ?? []).map((item) => `-${item.currentValue}`));
  const dateRange = (selected: Exclude<Preset, "custom">) => {
    const next = selected === "today" ? reportToday : selected === "7days" ? daysAgo(reportToday, 6) : monthStart(reportToday);
    setCalendarOpen(false); setPreset(selected); setFrom(next); setTo(reportToday); setOffset(0);
  };
  const openCustomCalendar = () => {
    setPreset("custom"); setDraftFrom(from); setDraftTo(to); setCalendarMonth(monthStart(from || reportToday)); setCalendarOpen(true);
  };
  const chooseCalendarDate = (date: string) => {
    if (!draftFrom || draftTo || date < draftFrom) { setDraftFrom(date); setDraftTo(""); return; }
    setDraftTo(date);
  };
  const calendarDates = useMemo(() => daysInCalendar(calendarMonth), [calendarMonth]);
  const calendarMin = daysAgo(reportToday, 5 * 366);
  const calendarMax = draftFrom && !draftTo ? (dayAfter(draftFrom, 5 * 366) < reportToday ? dayAfter(draftFrom, 5 * 366) : reportToday) : reportToday;
  const calendarMonthLabel = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${monthStart(calendarMonth)}T00:00:00Z`));

  const exportCsv = async () => {
    if (!data || exporting || data.total === 0 || !validRange) return;
    // shortcut: browser CSV export caps at 50,000 rows; use server-side streaming for larger exports.
    if (data.total > 50000) { setExportError("This report has more than 50,000 matching products. Narrow the search or filter before exporting."); return; }
    setExporting(true); setExportError("");
    try {
      const rows: StockStatementRow[] = [];
      for (let pageOffset = 0; pageOffset < data.total; pageOffset += LIMIT) {
        const pageData = await auth.stockStatementReport(tenantId, { warehouseId, from, to, limit: LIMIT, offset: pageOffset, search, view, sort });
        if (pageData.total !== data.total) throw new Error("The report changed while it was being exported. Refresh and try again.");
        rows.push(...pageData.rows);
        if (pageData.rows.length < LIMIT && rows.length < data.total) throw new Error("The report changed while it was being exported. Refresh and try again.");
      }
      const fields: Array<[keyof StockStatementRow, string]> = [
        ["name", "Product"], ["sku", "SKU"], ["unit", "Unit"], ["openingQuantity", "Opening"], ["receivedQuantity", "Received"],
        ["transferInQuantity", "Transfer in"], ["transferOutQuantity", "Transfer out"], ["salesQuantity", "Sold"], ["otherQuantity", "Other changes"], ["closingQuantity", "Current stock"],
      ];
      if (data.canReadCosts) fields.push(["currentValue", "Current value"]);
      const csv = [fields.map(([, label]) => csvCell(label)).join(","), ...rows.map((row) => fields.map(([key]) => {
        const value = key === "currentValue" ? row.currentValue ?? (/[1-9]/.test(row.closingQuantity) ? "Unvalued" : "0") : row[key];
        return csvCell(String(value ?? ""), key === "name" || key === "sku" || key === "unit");
      }).join(","))].join("\r\n");
      const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a"); link.href = url; link.download = `stock-statement-${from}-to-${to}.csv`; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setExportError(cause instanceof Error ? cause.message : "Could not export the stock statement."); }
    finally { setExporting(false); }
  };

  return <div className="stock-statement-page">
    <header className="dash-page-heading report-toolbar stock-statement-heading"><div><p className="dash-eyebrow">REPORTS</p><h1>Stock statement</h1><p>What came in, what went out, and what you have now.</p></div><div className="stock-statement-actions report-toolbar-actions"><Button type="button" variant="ghost" onClick={() => setReload((value) => value + 1)} disabled={tableLoading}><RotateCw size={15} aria-hidden="true" /><span className="report-action-label">Refresh</span></Button><Button type="button" aria-label="Export CSV" title="Export CSV" variant="outline" onClick={exportCsv} disabled={tableLoading || exporting || !data?.total || !validRange}><Download size={15} /><span className="report-action-label">{exporting ? "Exporting…" : "Export CSV"}</span></Button><ReportFilterToggle controls="stock-statement-filters" open={mobileFiltersOpen} active={warehouseId !== currentWarehouseId || preset !== "month" || view !== "all" || sort !== "attention" || Boolean(search.trim())} onToggle={() => setMobileFiltersOpen((open) => !open)} /></div></header>

    <section id="stock-statement-filters" className={`dash-card stock-statement-filters report-mobile-filters${mobileFiltersOpen ? " is-open" : ""}`} aria-label="Stock statement filters">
      <div className="product-field"><Label htmlFor="statement-warehouse">Warehouse</Label><select id="statement-warehouse" value={warehouseId} onChange={(event) => { setWarehouseId(event.target.value); setOffset(0); }} required>{warehouses.map((item) => <option key={item.id} value={item.id}>{item.branchName} · {item.name}</option>)}</select></div>
      <div className="stock-statement-presets" aria-label="Activity period">{(["today", "7days", "month"] as const).map((item) => <Button variant="unstyled" key={item} type="button" className={preset === item ? "is-active" : ""} onClick={() => dateRange(item)}>{item === "today" ? "Today" : item === "7days" ? "7 days" : "This month"}</Button>)}<Button variant="unstyled" type="button" className={preset === "custom" ? "is-active" : ""} onClick={openCustomCalendar}>Custom</Button></div>
      <div className="stock-statement-range-picker" ref={pickerRef}>
        <Button variant="unstyled" type="button" className="stock-statement-range-display" ref={pickerButtonRef} aria-haspopup="dialog" aria-expanded={calendarOpen} onClick={() => calendarOpen ? setCalendarOpen(false) : openCustomCalendar()}><span>Date range</span><strong>{formatDate(from)} – {formatDate(to)}</strong><CalendarDays size={15} aria-hidden="true" /></Button>
        {calendarOpen && <div className="stock-statement-calendar" role="dialog" aria-label="Choose a date range" onKeyDown={(event) => { if (event.key === "Escape") { setCalendarOpen(false); window.requestAnimationFrame(() => pickerButtonRef.current?.focus()); } }}>
          <header><Button variant="unstyled" type="button" aria-label="Previous month" disabled={monthStart(calendarMonth) <= monthStart(calendarMin)} onClick={() => setCalendarMonth((month) => shiftMonth(month, -1))}><ChevronLeft size={16} /></Button><strong>{calendarMonthLabel}</strong><Button variant="unstyled" type="button" aria-label="Next month" disabled={monthStart(calendarMonth) >= monthStart(reportToday)} onClick={() => setCalendarMonth((month) => shiftMonth(month, 1))}><ChevronRight size={16} /></Button></header>
          <p>{draftFrom && !draftTo ? `Choose an end date from ${formatDate(draftFrom)}` : "Choose a start date"}</p>
          <div className="stock-statement-calendar-weekdays" aria-hidden="true">{["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((day) => <span key={day}>{day}</span>)}</div>
          <div className="stock-statement-calendar-days" aria-label={calendarMonthLabel}>{calendarDates.map((date, index) => date ? <Button variant="unstyled" key={date} type="button" aria-label={formatDate(date)} aria-pressed={date === draftFrom || date === draftTo} disabled={date < calendarMin || date > calendarMax} className={[date > draftFrom && date < draftTo ? "is-in-range" : "", date === draftFrom ? "is-range-start" : "", date === draftTo ? "is-range-end" : ""].filter(Boolean).join(" ")} onClick={() => chooseCalendarDate(date)}>{Number(date.slice(-2))}</Button> : <span key={`empty-${index}`} aria-hidden="true" />)}</div>
          <footer><Button type="button" variant="ghost" onClick={() => { setCalendarOpen(false); window.requestAnimationFrame(() => pickerButtonRef.current?.focus()); }}>Cancel</Button><Button type="button" onClick={() => { if (draftFrom && draftTo) { setFrom(draftFrom); setTo(draftTo); setPreset("custom"); setOffset(0); setCalendarOpen(false); window.requestAnimationFrame(() => pickerButtonRef.current?.focus()); } }} disabled={!draftFrom || !draftTo}>Apply range</Button></footer>
        </div>}
      </div>
      <p>Opening is before the start date. Movements use this range; current stock remains live.</p>
    </section>

    {error && <section className="dash-card stock-statement-error" role="alert"><strong>Could not load the stock statement</strong><span>{error}</span><Button variant="ghost" onClick={() => setReload((value) => value + 1)}>Try again</Button></section>}
      <section className={`stock-statement-summary${data?.canReadCosts ? " has-costs" : ""}`} aria-label="Stock summary" aria-busy={summaryLoading}>
        {data?.canReadCosts && <article className="is-closing"><span>Value of current stock</span><strong>{summaryLoading ? "—" : formatMoney(data.summary.currentValue)}</strong><small>{warehouse ? `${warehouse.branchName} · ${warehouse.name}` : "Selected warehouse"}</small></article>}
        <article><span>Products in stock</span><strong>{summaryLoading || !data ? "—" : data.summary.stockedProductCount.toLocaleString("en-IN")}</strong><small>Active products with quantity on hand</small></article>
        <article className="is-attention"><span>Needs attention</span><strong>{summaryLoading || !data ? "—" : data.summary.lowStockCount.toLocaleString("en-IN")}</strong><small>At or below reorder point</small></article>
        <article><span>Out of stock</span><strong>{summaryLoading || !data ? "—" : data.summary.outOfStockCount.toLocaleString("en-IN")}</strong><small>Active products with no stock</small></article>
      </section>
      {data?.canReadCosts && !summaryLoading && data.summary.unvaluedCount > 0 && <p className="stock-statement-cost-note" role="status">Value is incomplete: {data.summary.unvaluedCount} stocked {data.summary.unvaluedCount === 1 ? "product has" : "products have"} no recorded cost.</p>}

      <div className="stock-statement-overview-grid">
        <section className="dash-card stock-statement-movements"><header><div><h2>How your stock changed</h2><p>{formatDate(from)} to {formatDate(to)} · grouped by unit</p></div></header>
          {summaryLoading ? <ContentSkeleton label="Loading movement totals" layout="list" rows={3} /> : unitRows.length === 0 ? <div className="stock-statement-no-movements">No stock movement in this period.</div> : <div className="stock-statement-unit-list">{unitRows.map((unit) => {
            const added = sumQuantities(unit.receivedQuantity, unit.transferInQuantity, unit.positiveOtherQuantity);
            const removed = sumQuantities(unit.transferOutQuantity, unit.salesQuantity, unit.negativeOtherQuantity);
            return <div className="stock-statement-unit-row" key={unit.unit}><strong>{unit.unit}</strong><span>Opening <b>{formatQuantity(unit.openingQuantity)}</b></span><span>Added <b className="is-positive">+{formatQuantity(added)}</b></span><span>Removed <b className="is-negative">−{formatQuantity(removed)}</b></span><span>In stock <b>{formatQuantity(unit.closingQuantity)}</b></span></div>;
          })}</div>}
          <p className="stock-statement-equation">Added includes receipts, transfers in, and positive adjustments. Removed includes sales, transfers out, and negative adjustments.</p>
        </section>
        {data?.canReadCosts && <section className="dash-card stock-statement-value-share"><header><div><h2>Where your stock value sits</h2><p>Top products by current value</p></div>{data.summary.currentValue !== null && <span>{formatMoney(data.summary.currentValue)}</span>}</header>
          {summaryLoading ? <ContentSkeleton label="Loading stock values" layout="list" rows={3} /> : data.summary.currentValue === null ? <div className="stock-statement-no-movements">Value breakdown is incomplete while stocked products have no recorded cost.</div> : !/[1-9]/.test(data.summary.currentValue) ? <div className="stock-statement-no-movements">No valued stock on hand.</div> : <div className="stock-statement-value-list">{data.summary.valueLeaders.map((item) => {
            const percent = Math.min(100, percentage(item.currentValue, data.summary.currentValue ?? "0"));
            return <div className="stock-statement-value-item" key={item.productId}><div><span>{item.name}</span><b>{formatMoney(item.currentValue)}</b></div><div className="stock-statement-value-track"><i style={{ width: `${percent}%` }} /></div></div>;
          })}{/[1-9]/.test(valueRemainder) && <div className="stock-statement-value-item" key="other"><div><span>Other products</span><b>{formatMoney(valueRemainder)}</b></div><div className="stock-statement-value-track"><i className="is-other" style={{ width: `${Math.min(100, percentage(valueRemainder, data.summary.currentValue ?? "0"))}%` }} /></div></div>}</div>}
        </section>}
      </div>

      <section className="dash-card stock-statement-table-card" aria-busy={tableLoading}>
        <header><div><h2>Product-by-product statement</h2><p>{warehouse ? `${warehouse.branchName} · ${warehouse.name}` : "Choose an accessible warehouse"} · Activity from {formatDate(from)} to {formatDate(to)} · stock on hand is live</p></div><span>{tableLoading ? <Skeleton className="ui-stock-availability-placeholder" /> : `${(data?.total ?? 0).toLocaleString("en-IN")} products`}</span></header>
        <div className="stock-statement-table-tools">
          <nav aria-label="Product stock filter"><Button variant="unstyled" type="button" className={view === "all" ? "is-active" : ""} onClick={() => { setView("all"); setOffset(0); }}>All products</Button><Button variant="unstyled" type="button" className={view === "attention" ? "is-active" : ""} onClick={() => { setView("attention"); setOffset(0); }}>Needs attention <i>{summaryLoading || !data ? "—" : data.summary.lowStockCount}</i></Button><Button variant="unstyled" type="button" className={view === "out" ? "is-active" : ""} onClick={() => { setView("out"); setOffset(0); }}>Out of stock <i>{summaryLoading || !data ? "—" : data.summary.outOfStockCount}</i></Button></nav>
          <div className="stock-statement-table-controls"><div className="stock-statement-search"><Search size={15} aria-hidden="true" /><Input aria-label="Search product or SKU" placeholder="Search product or SKU" value={searchInput} onChange={(event) => setSearchInput(event.target.value.slice(0, 100))} /></div><Label className="stock-statement-sort-label" htmlFor="statement-sort">Sort</Label><select id="statement-sort" value={sort} onChange={(event) => { setSort(event.target.value as "attention" | "name" | "stock"); setOffset(0); }}><option value="attention">Needs attention first</option><option value="name">Product name</option><option value="stock">Lowest stock</option></select></div>
        </div>
        {exportError && <p className="stock-statement-export-error" role="alert">{exportError}</p>}
        {tableLoading ? <ContentSkeleton label="Updating products" layout="table" rows={5} /> : error ? <div className="stock-statement-empty" role="alert"><strong>Could not update products</strong><span>Use Try again above to reload this list.</span></div> : !data?.rows.length ? <div className="stock-statement-empty"><BarChart3 size={25} /><strong>{search ? "No matching products" : view === "attention" ? "Nothing needs attention" : view === "out" ? "No active products are out of stock" : "No stock activity to show"}</strong><span>{search ? "Try another product name or SKU." : "Try another period or warehouse."}</span></div> : <div className="stock-statement-table-scroll"><table><thead><tr><th>Product</th><th>Opening</th><th>Received</th><th>Transfer in</th><th>Transfer out</th><th>Sold</th><th>Other changes</th><th>In stock</th>{data.canReadCosts && <th>Cost / value</th>}</tr></thead><tbody>{data.rows.map((row) => <tr key={row.productId}><td><strong>{row.name}</strong><small>{row.sku}{/[1-9]/.test(row.reorderPoint) && ` · Reorder at ${formatQuantity(row.reorderPoint)} ${row.unit}`}</small></td>{[row.openingQuantity, row.receivedQuantity, row.transferInQuantity, row.transferOutQuantity, row.salesQuantity, row.otherQuantity, row.closingQuantity].map((quantity, index) => <td key={index}>{formatQuantity(quantity)} <small>{row.unit}</small></td>)}{data.canReadCosts && <td>{formatMoney(row.currentValue ?? null)}</td>}</tr>)}</tbody></table></div>}
        {!tableLoading && !error && data && data.total > LIMIT && <footer className="stock-statement-pagination"><span>{offset + 1}–{Math.min(offset + data.rows.length, data.total)} of {data.total}</span><div><Button variant="ghost" disabled={offset === 0} onClick={() => setOffset((value) => Math.max(0, value - LIMIT))}><ChevronLeft size={14} />Previous</Button><span>Page {page + 1} of {pageCount}</span><Button variant="ghost" disabled={offset + LIMIT >= data.total} onClick={() => setOffset((value) => value + LIMIT)}>Next<ChevronRight size={14} /></Button></div></footer>}
      </section>
  </div>;
}
