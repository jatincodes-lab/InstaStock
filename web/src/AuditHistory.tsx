import ReportFilterToggle from "./ReportFilterToggle";
import { ContentSkeleton } from "./components/ui/skeleton";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, RotateCw, Search } from "lucide-react";
import { Button } from "./components/ui/button";
import { createAuthClient } from "./lib/auth.mjs";
import "./audit-history.css";

type AuditEvent = { id: string; action: string; entityType: string; entityId: string | null; occurredAt: string; actor: string; summary: Record<string, unknown> };
const auth = createAuthClient();
const sectionForEntity: Record<string, string> = { stock_document: "Stock movement ledger", sales_order: "Sales", sales_invoice: "Sales report", purchase_order: "Purchases", contact: "Contacts", product: "Products", product_category: "Categories", membership: "Team", role: "Team", invitation: "Team", branch: "Settings", warehouse: "Settings", tenant: "Settings" };
function titleAction(value: string) { return value.split(/[._]/).filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join(" "); }
function displayValue(value: unknown) { return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value) ?? "—"; }
function localDate(date: Date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; }
function formatUtc(value: string, detailed = false) { return `${new Date(value).toLocaleString("en-IN", detailed ? { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" } : { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`; }

export default function AuditHistory({ tenantId, onOpenSection }: { tenantId: string; onOpenSection: (page: string) => void }) {
  const now = new Date();
  const fromDate = new Date(now); fromDate.setDate(fromDate.getDate() - 6);
  const defaultTo = localDate(now); const defaultFrom = localDate(fromDate);
  const [from, setFrom] = useState(defaultFrom); const [to, setTo] = useState(defaultTo);
  const [action, setAction] = useState(""); const [entityType, setEntityType] = useState("");
  const [actor, setActor] = useState(""); const [search, setSearch] = useState("");
  const [events, setEvents] = useState<AuditEvent[]>([]); const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false); const [error, setError] = useState(""); const [reload, setReload] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false); const [selected, setSelected] = useState<AuditEvent | null>(null);
  const requestVersion = useRef(0);

  useEffect(() => {
    const version = ++requestVersion.current;
    let active = true;
    setLoading(true); setError("");
    auth.auditEvents(tenantId, { from, to, action: action.trim(), entityType: entityType.trim(), actor: actor.trim(), q: search.trim() })
      .then((page) => { if (active && version === requestVersion.current) { setEvents(page.events); setCursor(page.nextCursor); setSelected(null); } })
      .catch((cause) => { if (active && version === requestVersion.current) { setEvents([]); setCursor(null); setError(cause?.code === "forbidden" || cause?.code === "not_found" ? "You don't have permission to view this audit history." : "Could not load audit history. Check your connection and try again."); } })
      .finally(() => { if (active && version === requestVersion.current) setLoading(false); });
    return () => { active = false; };
  }, [tenantId, from, to, action, entityType, actor, search, reload]);

  async function loadOlder() {
    if (!cursor || loading) return;
    const version = requestVersion.current;
    setLoading(true); setError("");
    try {
      const page = await auth.auditEvents(tenantId, { from, to, action: action.trim(), entityType: entityType.trim(), actor: actor.trim(), q: search.trim(), cursor });
      if (version === requestVersion.current) { setEvents((current) => [...current, ...page.events]); setCursor(page.nextCursor); }
    } catch { if (version === requestVersion.current) setError("Could not load older events. Your current results are still available."); }
    finally { if (version === requestVersion.current) setLoading(false); }
  }

  const reset = () => { setFrom(defaultFrom); setTo(defaultTo); setAction(""); setEntityType(""); setActor(""); setSearch(""); };
  const activeFilters = Number(Boolean(action.trim())) + Number(Boolean(entityType.trim())) + Number(Boolean(actor.trim())) + Number(Boolean(search.trim())) + Number(from !== defaultFrom || to !== defaultTo);
  const sourceSection = selected ? sectionForEntity[selected.entityType] : undefined;

  return <main className="audit-history">
    <header className="dash-page-heading report-toolbar audit-heading"><div><p className="dash-eyebrow">REPORTS / ACCOUNTABILITY</p><h1>Audit history</h1><p>See who changed what in your workspace, and when.</p></div><div className="report-toolbar-actions report-toolbar-single-action"><Button type="button" variant="ghost" onClick={() => setReload((value) => value + 1)} disabled={loading}><RotateCw size={14} aria-hidden="true" /><span className="report-action-label">Refresh</span></Button><ReportFilterToggle controls="audit-filters" open={filtersOpen} active={activeFilters > 0} onToggle={() => setFiltersOpen((open) => !open)} /></div></header>
    <section id="audit-filters" className={`dash-card audit-filters report-mobile-filters${filtersOpen ? " is-open" : ""}`} aria-label="Audit history filters">
      <label><span>From (UTC)</span><input type="date" value={from} max={to} onChange={(event) => setFrom(event.target.value)} /></label>
      <label><span>To (UTC)</span><input type="date" value={to} min={from} max={defaultTo} onChange={(event) => setTo(event.target.value)} /></label>
      <label><span>Action</span><input value={action} onChange={(event) => setAction(event.target.value.toLowerCase())} placeholder="e.g. transfer.received" /></label>
      <label><span>Record type</span><input value={entityType} onChange={(event) => setEntityType(event.target.value.toLowerCase())} placeholder="e.g. stock_document" /></label>
      <label><span>Team member</span><input value={actor} onChange={(event) => setActor(event.target.value)} placeholder="Search by email" /></label>
      <label className="audit-search"><span>Search history</span><div><Search size={14} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Action, record, ID, or detail" /></div></label>
      <Button variant="unstyled" className="audit-reset" type="button" onClick={reset}>Reset filters</Button>
    </section>
    <div className="audit-results-heading"><strong>{events.length}{cursor ? "+" : ""} events</strong><span>Newest first · UTC</span></div>
    {error && <p className="audit-error" role="alert">{error}</p>}
    {loading && !events.length ? <ContentSkeleton label="Loading audit history" layout="list" rows={5} /> : !events.length ? <div className="dash-card audit-empty"><strong>No matching activity</strong><span>Try a wider date range or clear a filter.</span></div> : <div className={`audit-layout${selected ? " has-detail" : ""}`}>
      <section className="dash-card audit-list" aria-label="Audit events">{events.map((event) => <Button variant="unstyled" type="button" className={`audit-event${selected?.id === event.id ? " is-selected" : ""}`} key={event.id} aria-label={`View details for ${titleAction(event.action)} by ${event.actor}`} aria-pressed={selected?.id === event.id} onClick={() => setSelected(event)}><span className="audit-event-mark" aria-hidden="true" /><span className="audit-event-main"><strong>{titleAction(event.action)}</strong><small>{event.actor} · {titleAction(event.entityType)}</small><time dateTime={event.occurredAt}>{formatUtc(event.occurredAt)}</time></span></Button>)}</section>
      {selected && <aside className="dash-card audit-detail"><div className="audit-detail-heading"><div><p className="dash-eyebrow">EVENT DETAILS</p><h2>{titleAction(selected.action)}</h2></div><Button variant="unstyled" type="button" onClick={() => setSelected(null)} aria-label="Close event details">×</Button></div><dl><div><dt>Team member</dt><dd>{selected.actor}</dd></div><div><dt>Date and time</dt><dd>{formatUtc(selected.occurredAt, true)}</dd></div><div><dt>Record</dt><dd>{titleAction(selected.entityType)}{selected.entityId ? ` · ${selected.entityId}` : ""}</dd></div>{Object.entries(selected.summary).map(([key, value]) => <div key={key}><dt>{titleAction(key)}</dt><dd>{displayValue(value)}</dd></div>)}</dl>{sourceSection && <Button type="button" variant="ghost" onClick={() => onOpenSection(sourceSection)}>Open {sourceSection}<ArrowUpRight size={14} /></Button>}</aside>}
    </div>}
    {cursor && <div className="audit-load-more"><Button type="button" variant="ghost" onClick={() => void loadOlder()} disabled={loading}>{loading ? "Loading…" : "Load older events"}</Button></div>}
  </main>;
}
