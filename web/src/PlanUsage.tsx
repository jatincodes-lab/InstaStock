import { useEffect, useState, type FormEvent } from "react";
import { ArrowUpRight, Check, RotateCw } from "lucide-react";
import { Button } from "./components/ui/button";
import { createAuthClient, type PlanTier, type PlanUsage } from "./lib/auth.mjs";
import "./plan-usage.css";

const auth = createAuthClient();
const usageRows: Array<{ key: keyof PlanUsage; label: string; limit: keyof PlanTier }> = [
  { key: "activeMembers", label: "Team members", limit: "teamMembers" },
  { key: "activeProducts", label: "Active products", limit: "activeProducts" },
  { key: "invoicesThisMonth", label: "Invoices this month", limit: "monthlyInvoices" },
  { key: "activeBranches", label: "Branches", limit: "branches" },
  { key: "activeWarehouses", label: "Warehouses", limit: "warehouses" },
];

export default function PlanUsage({ tenantId }: { tenantId: string }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof auth.tenantPlan>> | null>(null);
  const [message, setMessage] = useState(""); const [error, setError] = useState(""); const [loading, setLoading] = useState(true); const [saving, setSaving] = useState(false);
  async function load() { setLoading(true); setError(""); try { setData(await auth.tenantPlan(tenantId)); } catch { setError("Could not load plan details. Try again."); } finally { setLoading(false); } }
  useEffect(() => { void load(); }, [tenantId]);

  async function submit(event: FormEvent<HTMLFormElement>, plan: "starter" | "business") {
    event.preventDefault(); setSaving(true); setError("");
    try { await auth.requestUpgrade(tenantId, plan, message); setMessage(""); await load(); }
    catch (cause) { setError(cause instanceof Error && "code" in cause && cause.code === "upgrade_request_exists" ? "There is already an open request for this workspace." : "Could not send the upgrade request. Try again."); }
    finally { setSaving(false); }
  }

  const limitLabel = (value: number | null) => value === null ? "Unlimited" : value.toLocaleString("en-IN");
  return <main className="plan-usage-page">
    <header className="dash-page-heading"><div><p className="dash-eyebrow">WORKSPACE / PLAN</p><h1>Plan &amp; usage</h1><p>Review your plan and ask us about more capacity.</p></div><Button type="button" variant="ghost" onClick={() => void load()} disabled={loading}><RotateCw size={14} />Refresh</Button></header>
    {error && <p className="plan-usage-error" role="alert">{error}</p>}
    {loading && !data ? <section className="dash-card plan-usage-loading" role="status">Loading plan details…</section> : data && <>
      <section className="dash-card plan-current"><div><span className="dash-eyebrow">CURRENT PLAN</span><h2>{data.plan.name}</h2><p>{data.plan.monthlyPrice === 0 ? "Free forever" : `₹${data.plan.monthlyPrice.toLocaleString("en-IN")} / month, before GST`}</p></div><span className="plan-current-badge"><Check size={14} />Active</span></section>
      <section className="dash-card plan-usage-card"><div className="plan-section-heading"><div><h2>Usage this month</h2><p>Usage is read from your current workspace records.</p></div></div><div className="plan-usage-grid">{usageRows.map(({ key, label, limit }) => { const used = data.usage[key]; const max = data.plan[limit] as number | null; const percent = max === null ? null : Math.min(100, Math.round((used / max) * 100)); return <div className="plan-usage-item" key={key}><div><span>{label}</span><strong>{used.toLocaleString("en-IN")} <small>/ {limitLabel(max)}</small></strong></div>{percent !== null && <div className="plan-usage-meter" role="progressbar" aria-label={`${label} usage`} aria-valuemin={0} aria-valuemax={max ?? undefined} aria-valuenow={used}><span style={{ width: `${percent}%` }} /></div>}</div>; })}</div></section>
      {data.request ? <section className="dash-card plan-request-active"><span className="dash-eyebrow">UPGRADE REQUEST</span><h2>{data.request.plan === "business" ? "Business" : "Starter"} request is {data.request.status.replaceAll("_", " ")}</h2><p>We’ll follow up with the workspace owner.</p></section> : <section className="plan-upgrade-grid">{(["starter", "business"] as const).filter((key) => ["free", "starter"].includes(data.plan.key) && (key === "business" || data.plan.key === "free")).map((key) => { const plan = key === "starter" ? { name: "Starter", price: 499, detail: "5 team members · 5,000 products · 3,000 invoices / month · 3 warehouses" } : { name: "Business", price: 1499, detail: "20 team members · Unlimited products and invoices · 5 branches · 10 warehouses" }; return <form className="dash-card plan-upgrade-card" key={key} onSubmit={(event) => void submit(event, key)}><div><p className="dash-eyebrow">UPGRADE OPTION</p><h2>{plan.name}</h2><strong>₹{plan.price.toLocaleString("en-IN")} <small>/ month</small></strong><p>{plan.detail}</p></div>{data.canRequest ? <><label htmlFor={`upgrade-message-${key}`}>Message for our team <span>(optional)</span></label><textarea id={`upgrade-message-${key}`} maxLength={500} value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Tell us what your business needs." /><Button type="submit" disabled={saving}>{saving ? "Sending…" : "Request upgrade"}<ArrowUpRight size={15} /></Button></> : <p className="plan-owner-hint">Only the workspace owner can request a plan change.</p>}</form>; })}</section>}
    </>}
  </main>;
}
