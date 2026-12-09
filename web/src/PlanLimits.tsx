import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Bell, Building2, Package, Receipt, Sparkles, TriangleAlert, Users, Warehouse, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "./components/ui/alert";
import { createAuthClient, type PlanUsage } from "./lib/auth.mjs";
import "./plan-limits.css";

const api = createAuthClient();
const resources = {
  branches: ["branches", "activeBranches"],
  warehouses: ["warehouses", "activeWarehouses"],
  activeProducts: ["active products", "activeProducts"],
  monthlyInvoices: ["monthly invoices", "invoicesThisMonth"],
  teamMembers: ["team seats", "activeMembers"],
} as const;
const singularResources: Record<keyof typeof resources, string> = {
  branches: "branch", warehouses: "warehouse", activeProducts: "active product",
  monthlyInvoices: "monthly invoice", teamMembers: "team seat",
};
function capacityLabel(limit: number | null, singular: string, plural: string) {
  return limit === null ? `Unlimited ${plural}` : `${limit} ${limit === 1 ? singular : plural}`;
}
type Resource = keyof typeof resources;
type Snapshot = Awaited<ReturnType<typeof api.tenantPlan>>;
type Prompt = { resource: Resource; used: number; limit: number; requested: number; plan: string; soft?: boolean };
const Context = createContext<{
  snapshot: Snapshot | null,
  blocked: (resource: Resource, requested?: number) => boolean,
  promptFor: (resource: Resource) => void,
}>({ snapshot: null, blocked: () => false, promptFor: () => {} });
export const usePlanLimits = () => useContext(Context);

export function PlanLimits({ tenantId, children }: { tenantId: string; children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const sequence = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const sending = useRef(false);
  const refresh = useCallback(async () => {
    const version = ++sequence.current;
    try {
      const next = await api.tenantPlan(tenantId);
      if (version === sequence.current) setSnapshot(next);
    } catch { /* Creation still goes through the server check. */ }
  }, [tenantId]);

  useEffect(() => {
    void refresh();
    const changed = (event: Event) => { if ((event as CustomEvent).detail === tenantId) void refresh(); };
    const limit = (event: Event) => {
      const fields = (event as CustomEvent).detail;
      if (fields.tenantId !== tenantId || !Object.hasOwn(resources, fields.resource)) return;
      setFeedback("");
      setPrompt({ resource: fields.resource, used: Number(fields.used), limit: Number(fields.limit), requested: Number(fields.requested), plan: fields.plan });
      void refresh();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("stockroom:usage-changed", changed);
    window.addEventListener("stockroom:limit", limit);
    return () => {
      sequence.current++;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("stockroom:usage-changed", changed);
      window.removeEventListener("stockroom:limit", limit);
    };
  }, [tenantId, refresh]);

  useEffect(() => {
    const el = dialog.current;
    if (prompt && el && !el.open) el.showModal();
    return () => { if (el?.open) el.close(); };
  }, [prompt]);

  function blocked(resource: Resource, requested = 1) {
    if (!snapshot) return false;
    const limit = snapshot.plan[resource];
    const used = snapshot.usage[resources[resource][1]];
    if (limit === null || used + requested <= limit) return false;
    setPrompt({ resource, limit, used, requested, plan: snapshot.plan.key });
    setFeedback("");
    void refresh();
    return true;
  }
  function promptFor(resource: Resource) {
    if (!snapshot) return;
    setFeedback("");
    setPrompt({ resource, limit: snapshot.plan[resource] ?? 0, used: snapshot.usage[resources[resource][1]], requested: 1, plan: snapshot.plan.key, soft: true });
  }
  const nextPlan = prompt && snapshot?.plans?.find(tier => tier.monthlyPrice > snapshot.plan.monthlyPrice &&
    (tier[prompt.resource] === null || Number(tier[prompt.resource]) >= prompt.used + prompt.requested));
  const fitsNow = prompt && !prompt.soft && snapshot && (snapshot.plan[prompt.resource] === null ||
    snapshot.usage[resources[prompt.resource][1]] + prompt.requested <= Number(snapshot.plan[prompt.resource]));
  const benefits = nextPlan ? [
    { Icon: Building2, label: nextPlan.branches === null ? "Unlimited branches" : `Manage up to ${capacityLabel(nextPlan.branches, "branch", "branches")}` },
    { Icon: Warehouse, label: nextPlan.warehouses === null ? "Unlimited warehouses" : `Stock across up to ${capacityLabel(nextPlan.warehouses, "warehouse", "warehouses")}` },
    { Icon: Users, label: nextPlan.teamMembers === null ? "Unlimited team seats" : `Add up to ${capacityLabel(nextPlan.teamMembers, "team member", "team members")}` },
    { Icon: Package, label: nextPlan.activeProducts === null ? "Unlimited active products" : `Track up to ${capacityLabel(nextPlan.activeProducts, "active product", "active products")}` },
    { Icon: Receipt, label: nextPlan.monthlyInvoices === null ? "Unlimited invoices per month" : `Issue up to ${capacityLabel(nextPlan.monthlyInvoices, "invoice per month", "invoices per month")}` },
  ] : [];
  async function request() {
    if (!prompt || !nextPlan || nextPlan.key === "free" || sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      await api.requestUpgrade(tenantId, nextPlan.key, "More capacity for " + resources[prompt.resource][0]);
      setFeedback("Upgrade request sent.");
      await refresh();
    } catch { setFeedback("Could not send the request. Check the request status and try again."); await refresh(); }
    finally { sending.current = false; setBusy(false); }
  }
  return <Context.Provider value={{ snapshot, blocked, promptFor }}>{children}
    {prompt && <dialog ref={dialog} className="quota-dialog" aria-labelledby="quota-title" onCancel={event => { event.preventDefault(); if (!busy) setPrompt(null); }}>
      <div className="quota-sheet">
        <span className="quota-handle" aria-hidden="true" />
        <div className="quota-sheet-top"><span className="quota-recommended">{nextPlan?.name ?? snapshot?.plan.name ?? prompt.plan}</span><div className="quota-illustration" aria-hidden="true"><span className="quota-illustration-glow" /><span className="quota-illustration-box quota-box-back"><Package size={17} /></span><span className="quota-illustration-box quota-box-front"><Package size={20} /></span><span className="quota-illustration-spark"><Sparkles size={13} /></span></div><button type="button" className="quota-close" aria-label="Close plan details" disabled={busy} onClick={() => setPrompt(null)}><X size={19} /></button></div>
        <h2 id="quota-title">{fitsNow ? "Capacity is available" : prompt.soft ? "Plan ahead for " + resources[prompt.resource][0] : "More room for " + resources[prompt.resource][0]}</h2>
        <p className="quota-description">{fitsNow ? "Your plan has room for this now. Close this message and retry." : prompt.soft ? "Choose a plan with room for your next stage of growth." : `You’re using ${prompt.used} of ${prompt.limit} ${prompt.limit === 1 ? singularResources[prompt.resource] : resources[prompt.resource][0]} on your current plan.`}</p>
        {prompt.resource === "monthlyInvoices" && snapshot?.invoiceResetOn && <p className="quota-context-note">Your invoice allowance resets on {snapshot.invoiceResetOn}.</p>}
        {prompt.resource === "teamMembers" && <p className="quota-context-note">Pending invitations reserve a team seat until they expire.</p>}
        {!fitsNow && nextPlan && <>
          <div className="quota-current-plan">Your current plan <strong>{snapshot?.plan.name || prompt.plan}</strong></div>
          <div className="quota-option"><div className="quota-price"><strong>₹{nextPlan.monthlyPrice.toLocaleString("en-IN")}</strong><span>/ month before GST</span></div></div>
          <ul className="quota-benefits">{benefits.map(({ Icon, label }) => <li key={label}><span><Icon size={15} /></span>{label}</li>)}</ul>
        </>}
        {!fitsNow && snapshot && !nextPlan && <p className="quota-context-note">No higher published plan covers this quantity.</p>}
        {snapshot?.request ? <p className="quota-request-status" role="status">Your {snapshot.request.plan} request is {snapshot.request.status.replaceAll("_", " ")}.</p> :
          !fitsNow && nextPlan && (snapshot?.canRequest
            ? <Button disabled={busy || feedback === "Upgrade request sent."} onClick={() => void request()}>{busy ? "Sending…" : <>Request {nextPlan.name} upgrade <ArrowUpRight size={16} /></>}</Button>
            : <p className="quota-context-note">Ask your workspace owner to request an upgrade.</p>)}
        {feedback && <p className="quota-request-status" role="status">{feedback}</p>}
        {fitsNow && <Button variant="ghost" disabled={busy} onClick={() => setPrompt(null)}>Close and retry</Button>}
      </div>
    </dialog>}
  </Context.Provider>;
}

export function CapacityNotifications() {
  const { snapshot, promptFor } = usePlanLimits();
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => { if (!menu.current?.contains(event.target as Node)) menu.current?.removeAttribute("open"); };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") menu.current?.removeAttribute("open"); };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => { document.removeEventListener("pointerdown", closeOutside); document.removeEventListener("keydown", closeOnEscape); };
  }, []);
  if (!snapshot) return null;
  const alerts = (Object.keys(resources) as Resource[]).flatMap(key => {
    const limit = snapshot.plan[key];
    const used = snapshot.usage[resources[key][1] as keyof PlanUsage];
    if (limit === null || limit < 1 || used < limit * 0.8) return [];
    return [{ key, limit, used, unit: limit === 1 ? singularResources[key] : resources[key][0], remaining: Math.max(0, limit - used), percent: Math.min(100, Math.round(used / limit * 100)) }];
  });
  return <details className="quota-notifications" ref={menu}>
    <summary aria-label={`Notifications${alerts.length ? `, ${alerts.length} capacity alerts` : ""}`}><Bell size={18} /><span className="sr-only">Notifications</span>{alerts.length > 0 && <span className="quota-notifications-count">{alerts.length > 9 ? "9+" : alerts.length}</span>}</summary>
    <section className="quota-notification-panel" aria-label="Usage notifications">
      <header><div><h2>Notifications</h2><p>Plan usage and capacity</p></div><span>{alerts.length} {alerts.length === 1 ? "alert" : "alerts"}</span></header>
      {alerts.length ? <ul>{alerts.map(({ key, limit, used, unit, remaining, percent }) => <li key={key}>
        <Alert className={`quota-notification-item${percent === 100 ? " is-full" : ""}`} variant="warning" role="status">
          <TriangleAlert className="quota-alert-icon" size={17} aria-hidden="true" />
          <div className="quota-alert-copy">
            <AlertTitle>{remaining ? "Capacity running low" : "Plan limit reached"}</AlertTitle>
            <AlertDescription>{used} of {limit} {unit} used</AlertDescription>
            <span className="quota-alert-track" role="progressbar" aria-label={`${used} of ${limit} ${unit} used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={{ width: `${percent}%` }} /></span>
            <button type="button" className="quota-alert-action" onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); promptFor(key); }}>{remaining} remaining · Review plans <ArrowUpRight size={12} /></button>
          </div>
        </Alert>
      </li>)}</ul> : <div className="quota-notification-empty"><span><Bell size={18} /></span><strong>You’re all caught up</strong><p>No plan limits are close to full.</p></div>}
    </section>
  </details>;
}
