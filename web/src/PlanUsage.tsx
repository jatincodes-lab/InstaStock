import { useEffect, useState, type FormEvent } from "react";
import { ArrowUpRight, Check, FileText, MapPin, Package, RotateCw, Users, Warehouse } from "lucide-react";
import { Button } from "./components/ui/button";
import { createAuthClient, type PlanTier, type PlanUsage } from "./lib/auth.mjs";
import "./plan-usage.css";

const auth = createAuthClient();
const usageRows: Array<{ key: keyof PlanUsage; label: string; limit: keyof PlanTier; icon: typeof Users; wide?: boolean }> = [
  { key: "activeMembers", label: "Team members", limit: "teamMembers", icon: Users },
  { key: "activeProducts", label: "Active products", limit: "activeProducts", icon: Package, wide: true },
  { key: "invoicesThisMonth", label: "Invoices this month", limit: "monthlyInvoices", icon: FileText, wide: true },
  { key: "activeBranches", label: "Branches", limit: "branches", icon: MapPin },
  { key: "activeWarehouses", label: "Warehouses", limit: "warehouses", icon: Warehouse },
];

export default function PlanUsage({ tenantId }: { tenantId: string }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof auth.tenantPlan>> | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    setError("");
    try { setData(await auth.tenantPlan(tenantId)); }
    catch { setError("Could not load plan details. Try again."); }
    finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, [tenantId]);

  async function submit(event: FormEvent<HTMLFormElement>, plan: "starter" | "business") {
    event.preventDefault();
    setSaving(true);
    setError("");
    try { await auth.requestUpgrade(tenantId, plan, message); setMessage(""); await load(); }
    catch (cause) { setError(cause instanceof Error && "code" in cause && cause.code === "upgrade_request_exists" ? "There is already an open request for this workspace." : "Could not send the upgrade request. Try again."); }
    finally { setSaving(false); }
  }

  const limitLabel = (value: number | null) => value === null ? "Unlimited" : value.toLocaleString("en-IN");
  const plans = [
    { key: "starter" as const, name: "Starter", price: 499, detail: "5 team members · 5,000 products · 3,000 invoices / month · 3 warehouses" },
    { key: "business" as const, name: "Business", price: 1499, detail: "20 team members · Unlimited products and invoices · 5 branches · 10 warehouses" },
  ].filter(({ key }) => ["free", "starter"].includes(data?.plan.key ?? "free") && (key === "business" || data?.plan.key === "free"));

  return <main className="plan-usage-page">
    <header className="dash-page-heading">
      <div><p className="dash-eyebrow">WORKSPACE / PLAN</p><h1>Plan and usage</h1><p>See what your plan includes and how much you’ve used this month.</p></div>
      <Button type="button" variant="ghost" onClick={() => void load()} disabled={loading}><RotateCw size={14} />Refresh</Button>
    </header>
    {error && <p className="plan-usage-error" role="alert">{error}</p>}
    {loading && !data ? <section className="dash-card plan-usage-loading" role="status">Loading plan details…</section> : data && <>
      <section className="plan-overview">
        <div className="plan-current-wrap">
          <div className="plan-back-card plan-back-card-one" aria-hidden="true" />
          <div className="plan-back-card plan-back-card-two" aria-hidden="true" />
          <article className="plan-current">
            <div className="plan-current-top"><span className="plan-current-icon"><Check size={16} /></span><span className="dash-eyebrow">CURRENT PLAN</span><span className="plan-current-badge">Active</span></div>
            <h2>{data.plan.name}</h2>
            <p className="plan-current-price">₹{data.plan.monthlyPrice.toLocaleString("en-IN")}<small>{data.plan.monthlyPrice === 0 ? " forever" : " / month"}</small></p>
            <div className="plan-current-foot"><span>Prices shown before GST.</span><strong>You are here</strong></div>
          </article>
        </div>
        <section className="plan-includes" aria-labelledby="plan-includes-title">
          <h2 className="plan-overline" id="plan-includes-title">WHAT YOUR PLAN INCLUDES</h2>
          <div className="plan-includes-grid">
            {[
              { label: "Team members", icon: Users, limit: limitLabel(data.plan.teamMembers), used: data.usage.activeMembers.toLocaleString("en-IN") },
              { label: "Active products", icon: Package, limit: limitLabel(data.plan.activeProducts), used: data.usage.activeProducts.toLocaleString("en-IN") },
              { label: "Invoices a month", icon: FileText, limit: limitLabel(data.plan.monthlyInvoices), used: data.usage.invoicesThisMonth.toLocaleString("en-IN") },
              { label: "Branches · warehouses", icon: Warehouse, limit: `${data.plan.branches} · ${data.plan.warehouses}`, used: `${data.usage.activeBranches} · ${data.usage.activeWarehouses}` },
            ].map(({ label, icon: Icon, limit, used }) => <article className="plan-include-item" key={label}>
              <span className="plan-include-icon"><Icon size={15} /></span>
              <span>{label}</span>
              <strong>{limit}</strong>
              <small>{used} in use</small>
            </article>)}
          </div>
          {plans.length > 0 && !data.request && <div className="plan-overview-actions">
            {data.canRequest ? <a className="button button-primary" href="#plan-options">Ask for more capacity <ArrowUpRight size={15} /></a> : <span className="plan-overview-owner-hint">Only the workspace owner can request changes.</span>}
            <a className="button button-ghost" href="#plan-options">Compare plans</a>
          </div>}
        </section>
      </section>

      <section className="plan-usage-section" aria-labelledby="usage-title">
        <div className="plan-section-heading"><div><h2 id="usage-title">Usage this month</h2><p>Read from your current workspace records.</p></div><span>Live workspace usage</span></div>
        <div className="plan-usage-grid">
          {usageRows.map(({ key, label, limit, icon: Icon, wide }) => {
            const used = data.usage[key];
            const max = data.plan[limit] as number | null;
            const percent = max === null ? null : Math.min(100, Math.round((used / max) * 100));
            const remaining = max === null ? null : Math.max(0, max - used);
            return <article className={`plan-usage-item${wide ? " is-wide" : ""}`} key={key}>
              <div className="plan-usage-item-heading"><span className="plan-include-icon"><Icon size={15} /></span><span>{label}</span></div>
              <strong>{used.toLocaleString("en-IN")} {max === null ? <small className="plan-unlimited">Unlimited</small> : <small>of {max.toLocaleString("en-IN")}</small>}</strong>
              {max !== null ? <><div className="plan-usage-meter" role="progressbar" aria-label={`${label} usage`} aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.min(used, max)}><span style={{ width: `${percent}%` }} /></div><small className="plan-usage-caption">{remaining!.toLocaleString("en-IN")} left · {percent}% used</small></> : <small className="plan-usage-caption">No limit on your plan</small>}
            </article>;
          })}
        </div>
      </section>

      {data.request ? <section className="dash-card plan-request-active"><span className="dash-eyebrow">UPGRADE REQUEST</span><h2>{data.request.plan === "business" ? "Business" : "Starter"} request is {data.request.status.replaceAll("_", " ")}</h2><p>We’ll follow up with the workspace owner.</p></section> : plans.length > 0 && <section className="plan-capacity-note">
        <div><span className="plan-capacity-icon">?</span><div><strong>Need more team members, branches or warehouses?</strong><p>Tell us what you need. We’ll be in touch before you reach a limit.</p></div></div>
        {data.canRequest ? <a className="button button-primary" href="#plan-options">Ask for more capacity <ArrowUpRight size={15} /></a> : <p className="plan-owner-hint">Only the workspace owner can request a plan change.</p>}
      </section>}

      {!data.request && plans.length > 0 && <section id="plan-options" className="plan-upgrade-section" aria-labelledby="plan-options-title">
        <div className="plan-section-heading"><div><h2 id="plan-options-title">Compare plans</h2><p>Choose a plan to discuss with our team.</p></div></div>
        <div className="plan-upgrade-grid">{plans.map((plan) => <form className="dash-card plan-upgrade-card" key={plan.key} onSubmit={(event) => void submit(event, plan.key)}>
          <div><p className="dash-eyebrow">UPGRADE OPTION</p><h3>{plan.name}</h3><strong>₹{plan.price.toLocaleString("en-IN")} <small>/ month</small></strong><p>{plan.detail}</p></div>
          {data.canRequest ? <><label htmlFor={`upgrade-message-${plan.key}`}>Message for our team <span>(optional)</span></label><textarea id={`upgrade-message-${plan.key}`} maxLength={500} value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Tell us what your business needs." /><Button type="submit" disabled={saving}>{saving ? "Sending…" : "Request upgrade"}<ArrowUpRight size={15} /></Button></> : <p className="plan-owner-hint">Only the workspace owner can request a plan change.</p>}
        </form>)}</div>
      </section>}
    </>}
  </main>;
}
