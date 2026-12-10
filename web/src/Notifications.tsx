import { ContentSkeleton } from "./components/ui/skeleton";
import { Button } from "./components/ui/button";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, Bell, Building2, Check, CircleCheck, Package, Receipt, RefreshCw, Truck } from "lucide-react";
import { createAuthClient, type WorkspaceNotification, type WorkspaceNotificationFeed } from "./lib/auth.mjs";
import { usePlanLimits } from "./PlanLimits";
import "./notifications.css";

const api = createAuthClient();
type Action = WorkspaceNotification["action"];
type Filter = "all" | "plan_usage" | "stock_sales";

function useNotifications(tenantId: string) {
  const [feed, setFeed] = useState<WorkspaceNotificationFeed | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++version.current;
    setLoading(true); setError(false);
    try { const result = await api.notifications(tenantId); if (request === version.current) setFeed(result); }
    catch { if (request === version.current) setError(true); }
    finally { if (request === version.current) setLoading(false); }
  }, [tenantId]);
  useEffect(() => { void refresh(); const onFocus = () => void refresh(); window.addEventListener("focus", onFocus); return () => { version.current++; window.removeEventListener("focus", onFocus); }; }, [refresh]);
  const mark = useCallback(async (ids: string[] | "all") => {
    const request = ++version.current;
    setError(false);
    try {
      const next = ids === "all" ? await api.markAllNotificationsRead(tenantId) : await api.markNotificationsRead(tenantId, ids);
      if (request === version.current) setFeed(next);
    } catch { if (request === version.current) setError(true); }
  }, [tenantId]);
  return { feed, loading, error, refresh, mark };
}

function relativeDate(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const day = new Date(date); day.setHours(0, 0, 0, 0);
  const days = Math.round((today.getTime() - day.getTime()) / 86400000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : date.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function NotificationIcon({ item }: { item: WorkspaceNotification }) {
  if (item.id.startsWith("plan:")) return <AlertTriangle size={16} />;
  if (item.id === "stock:low") return <Package size={16} />;
  if (item.id === "sales:dispatch") return <Truck size={16} />;
  return <Receipt size={16} />;
}

function NotificationItems({ items, onActivate }: { items: WorkspaceNotification[]; onActivate: (item: WorkspaceNotification) => void }) {
  if (!items.length) return null;
  return <div className="notification-items">{items.map((item) => <Button variant="unstyled" key={item.id} type="button" className={`notification-item${item.readAt ? " is-read" : " is-unread"}${item.severity === "warning" ? " is-warning" : ""}`} onClick={() => onActivate(item)}>
    <span className="notification-item-icon"><NotificationIcon item={item} /></span>
    <span className="notification-item-body"><span className="notification-item-heading"><strong>{item.title}</strong><time dateTime={item.createdAt}>{relativeDate(item.createdAt)}{!item.readAt && <i aria-label="Unread" />}</time></span><span className="notification-item-description">{item.description}</span><span className="notification-item-action">{item.actionLabel}<ArrowRight size={13} /></span></span>
  </Button>)}</div>;
}

function NotificationFeed({ feed, loading, error, refresh, filter, setFilter, onActivate, compact = false }: {
  feed: WorkspaceNotificationFeed | null; loading: boolean; error: boolean; refresh: () => void;
  filter: Filter; setFilter: (filter: Filter) => void; onActivate: (item: WorkspaceNotification) => void; compact?: boolean;
}) {
  const all = feed?.notifications ?? [];
  const items = all.filter((item) => filter === "all" || item.category === filter);
  const newItems = items.filter((item) => !item.readAt);
  const earlierItems = items.filter((item) => item.readAt);
  const counts: Record<Filter, number> = { all: all.length, plan_usage: all.filter((item) => item.category === "plan_usage").length, stock_sales: all.filter((item) => item.category === "stock_sales").length };
  return <>
    <div className="notification-filters" role="group" aria-label="Filter notifications">{(["all", "plan_usage", "stock_sales"] as const).map((key) => <Button variant="unstyled" key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>{key === "all" ? "All" : key === "plan_usage" ? "Plan and usage" : "Stock and sales"}<span>{counts[key]}</span></Button>)}</div>
    {error && <div className="notification-error" role="alert"><span>Notifications couldn’t be updated.</span><Button variant="unstyled" type="button" onClick={refresh}>Retry</Button></div>}
    {loading && !feed ? <ContentSkeleton label="Loading notifications" layout="list" rows={3} /> : items.length === 0 ? <div className="notification-state"><span className="notification-state-icon"><CircleCheck size={20} /></span><strong>{error ? "Your alerts are temporarily unavailable" : filter === "all" ? "You’re all caught up" : "No alerts in this category"}</strong><p>{error ? "Retry to check your latest workspace alerts." : "New items that need attention will appear here."}</p>{error && <Button variant="unstyled" type="button" onClick={refresh}>Try again</Button>}</div> : <div className={`notification-feed${compact ? " is-compact" : ""}`} aria-live="polite">
      {newItems.length > 0 && <section className="notification-group"><h3>New <span>{newItems.length}</span></h3><NotificationItems items={newItems} onActivate={onActivate} /></section>}
      {earlierItems.length > 0 && <section className="notification-group"><h3>Earlier <span>{earlierItems.length}</span></h3><NotificationItems items={earlierItems} onActivate={onActivate} /></section>}
    </div>}
    {!compact && <footer className="notification-feed-footer"><span>{loading && feed ? "Updating…" : `${items.length} ${items.length === 1 ? "notification" : "notifications"}`}</span></footer>}
  </>;
}

export function NotificationCenter({ tenantId, onViewAll, onAction }: { tenantId: string; onViewAll: () => void; onAction: (action: Action) => void }) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const root = useRef<HTMLDivElement>(null);
  const { feed, loading, error, refresh, mark } = useNotifications(tenantId);
  const { promptFor } = usePlanLimits();
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", outside); document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  function activate(item: WorkspaceNotification) {
    void mark([item.id]);
    if (item.action.type === "plan") promptFor(item.action.resource);
    else onAction(item.action);
    setOpen(false);
  }
  return <div className="notification-center" ref={root}>
    <Button variant="unstyled" type="button" className="notification-bell" aria-label={`Notifications${feed?.unreadCount ? `, ${feed.unreadCount} unread` : ""}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => { const next = !open; setOpen(next); if (next) void refresh(); }}><Bell size={18} />{Boolean(feed?.unreadCount) && <span className="notification-badge">{feed!.unreadCount > 9 ? "9+" : feed!.unreadCount}</span>}</Button>
    {open && <section className="notification-popover" role="dialog" aria-modal="false" aria-label="Notifications">
      <header className="notification-popover-header"><div><h2>Notifications</h2><p>{feed?.unreadCount ?? 0} new · things that need your attention</p></div><Button variant="unstyled" type="button" disabled={!feed?.unreadCount || loading} onClick={() => void mark("all")}>Mark all read</Button></header>
      <NotificationFeed feed={feed} loading={loading} error={error} refresh={refresh} filter={filter} setFilter={setFilter} onActivate={activate} compact />
      <Button variant="unstyled" className="notification-view-all" type="button" onClick={() => { setOpen(false); onViewAll(); }}>View all notifications<ArrowRight size={14} /></Button>
    </section>}
  </div>;
}

export function NotificationsPage({ tenantId, onAction }: { tenantId: string; onAction: (action: Action) => void }) {
  const [filter, setFilter] = useState<Filter>("all");
  const { feed, loading, error, refresh, mark } = useNotifications(tenantId);
  const { promptFor } = usePlanLimits();
  function activate(item: WorkspaceNotification) {
    void mark([item.id]);
    if (item.action.type === "plan") promptFor(item.action.resource);
    else onAction(item.action);
  }
  return <main className="notification-page">
    <div className="notification-page-heading"><div><p className="notification-eyebrow">WORKSPACE UPDATES</p><h1>Notifications</h1><p>See plan capacity and operational alerts for your workspace.</p></div><Button variant="unstyled" type="button" onClick={refresh} disabled={loading}><RefreshCw size={15} className={loading ? "is-spinning" : ""} />Refresh</Button></div>
    <section className="notification-page-card" aria-label="Workspace notifications">
      <header className="notification-page-summary"><div><span className="notification-summary-icon"><Bell size={17} /></span><div><strong>{feed?.unreadCount ?? 0} new</strong><p>Plan usage, stock, and sales alerts</p></div></div><Button variant="unstyled" type="button" disabled={!feed?.unreadCount || loading} onClick={() => void mark("all")}><Check size={14} />Mark all read</Button></header>
      <NotificationFeed feed={feed} loading={loading} error={error} refresh={refresh} filter={filter} setFilter={setFilter} onActivate={activate} />
    </section>
    <div className="notification-privacy-note"><Building2 size={15} />Alerts reflect the locations and workspace information you’re allowed to view.</div>
  </main>;
}
