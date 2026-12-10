import { ContentSkeleton } from "./components/ui/skeleton";
import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { ArrowUpRight, FileText, Package, RotateCw, Store, Users, Warehouse, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "./components/ui/drawer";
import { AuthError, createAuthClient, type PlanTier, type PlanUsage } from "./lib/auth.mjs";
import "./plan-usage.css";

const auth = createAuthClient();
const number = new Intl.NumberFormat("en-IN");
const date = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const list = new Intl.ListFormat("en-IN");
const planOrder = ["free", "starter", "business"];
const resources = [
  { key: "activeMembers", limit: "teamMembers", label: "Team members", detail: "People with active access", icon: Users },
  { key: "activeBranches", limit: "branches", label: "Branches", detail: "Active business locations", icon: Store },
  { key: "activeWarehouses", limit: "warehouses", label: "Warehouses", detail: "Active stock locations", icon: Warehouse },
  { key: "activeProducts", limit: "activeProducts", label: "Active products", detail: "Items in your active catalog", icon: Package },
  { key: "invoicesThisMonth", limit: "monthlyInvoices", label: "Invoices this month", detail: "Invoices issued this month", icon: FileText },
] as const satisfies ReadonlyArray<{ key: keyof PlanUsage; limit: keyof PlanTier; label: string; detail: string; icon: typeof Users }>;

type Snapshot = Awaited<ReturnType<typeof auth.tenantPlan>>;
type UpgradeKey = Exclude<PlanTier["key"], "free">;

function limitText(value: number | null) {
  return value === null ? "Unlimited" : number.format(value);
}

function addsCapacity(used: number, current: number | null, next: number | null) {
  return current !== null && (next === null || next > Math.max(current, used));
}

export default function PlanUsagePage({ tenantId }: { tenantId: string }) {
  return <WorkspacePlanUsage key={tenantId} tenantId={tenantId} />;
}

function WorkspacePlanUsage({ tenantId }: { tenantId: string }) {
  const [data, setData] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [drawerMode, setDrawerMode] = useState<"compare" | "upgrade" | null>(null);
  const [selection, setSelection] = useState<UpgradeKey | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);
  const requestStatus = useRef<HTMLHeadingElement>(null);
  const drawerTrigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let ignore = false;
    auth.tenantPlan(tenantId).then((snapshot) => {
      if (ignore) return;
      setData(snapshot);
      setNeedsRefresh(false);
      setLoadError("");
    }).catch((error: unknown) => {
      if (ignore) return;
      if (error instanceof AuthError && (error.code === "not_found" || error.code === "forbidden" || error.code === "unauthenticated")) {
        setData(null);
        setLoadError(error.code === "unauthenticated" ? "Your session expired. Sign in again to view your plan." : "You don’t have access to this workspace’s plan.");
      } else {
        setLoadError("Could not refresh plan and usage. Try again.");
      }
    }).finally(() => {
      if (!ignore) setLoading(false);
    });
    return () => { ignore = true; };
  }, [refresh, tenantId]);

  function openPlans(event: MouseEvent<HTMLButtonElement>, mode: "compare" | "upgrade") {
    drawerTrigger.current = event.currentTarget;
    setDrawerMode(mode);
  }

  function reload() {
    setLoading(true);
    setLoadError("");
    setSubmitError("");
    setRefresh((current) => current + 1);
  }

  const plans = data?.plans
    .filter((plan): plan is PlanTier & { key: UpgradeKey } =>
      plan.key !== "free" && planOrder.indexOf(plan.key) > planOrder.indexOf(data.plan.key))
    .sort((a, b) => a.monthlyPrice - b.monthlyPrice) ?? [];
  const selected = plans.find((plan) => plan.key === selection);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !data?.canRequest || data.request || loading || needsRefresh || sending.current) return;
    sending.current = true;
    setSaving(true);
    setSubmitError("");
    try {
      const { request } = await auth.requestUpgrade(tenantId, selected.key, message.trim());
      setDrawerMode(null);
      setData({ ...data, request });
      setMessage("");
    } catch (error) {
      const code = error instanceof AuthError ? error.code : "";
      if (code === "upgrade_request_exists" || code === "upgrade_plan_not_higher" || code === "not_found" || code === "forbidden") {
        setNeedsRefresh(true);
        setSubmitError(code === "upgrade_request_exists"
          ? "This workspace already has an open request. Refresh to see its status."
          : "The workspace plan or your permissions changed. Refresh before requesting an upgrade.");
      } else {
        setSubmitError(code === "unauthenticated" ? "Your session expired. Sign in again to request an upgrade." : "Could not send your request. Your note is saved on this page. Try again.");
      }
    } finally {
      sending.current = false;
      setSaving(false);
    }
  }

  const usage = data ? resources.map((resource) => ({
    ...resource,
    used: data.usage[resource.key],
    max: data.plan[resource.limit],
  })) : [];
  const full = usage.filter(({ used, max }) => max !== null && used >= max);
  const near = usage.filter(({ used, max }) => max !== null && used < max && used / max >= 0.8);
  const priority = full.length ? full : near;
  const suggested = priority.length ? plans.find((plan) =>
    priority.every(({ used, max, limit }) => addsCapacity(used, max, plan[limit]))) : undefined;
  const reset = data?.invoiceResetOn ? new Date(`${data.invoiceResetOn}T00:00:00Z`) : null;
  const resetLabel = reset && Number.isFinite(reset.getTime()) ? date.format(reset) : "";
  const request = data?.request;
  const requestedPlan = data?.plans.find((plan) => plan.key === request?.plan)?.name;
  const requestLabel = request?.status === "offer_sent" ? "Offer sent"
    : request?.status === "contacted" ? "Workspace owner contacted"
    : "Awaiting follow-up";

  const canUpgrade = Boolean(data?.canRequest && !request && plans.length);
  const inUpgrade = drawerMode === "upgrade" && canUpgrade;
  const capacityNotes = plans.flatMap((plan) => {
    const additions = priority.flatMap(({ used, max, limit, label }) => {
      const next = plan[limit];
      if (!addsCapacity(used, max, next)) return [];
      const name = limit === "monthlyInvoices" ? "invoices per month" : label.toLowerCase();
      return [`${limitText(next)} ${name}`];
    });
    return additions.length ? [`${plan.name} gives you ${list.format(additions)}.`] : [];
  });

  return <main className="plan-usage-page">
    <header className="dash-page-heading">
      <div><h1>Plan and usage</h1><p>See your workspace limits and how much room you have left.</p></div>
      <Button type="button" variant="outline" onClick={reload} disabled={loading || saving}><RotateCw size={14} />Refresh</Button>
    </header>
    {loadError && <p className="plan-usage-error" role="alert">{loadError}</p>}
    {loading && !data && <ContentSkeleton label="Loading plan and usage" layout="plan" rows={5} />}
    {data && <>
      <section className="plan-usage-summary" aria-labelledby="current-plan-title">
        <div className="plan-usage-current">
          <span>Current plan</span>
          <div><h2 id="current-plan-title">{data.plan.name}</h2>
            <p>₹{number.format(data.plan.monthlyPrice)} {data.plan.monthlyPrice === 0 ? "forever" : "/ month before GST"}</p></div>
        </div>
        {canUpgrade && <Button className="plan-usage-desktop-action" type="button" onClick={(event) => openPlans(event, "upgrade")}>Upgrade plan</Button>}
      </section>
      {(request || priority.length > 0) && <section className={`plan-usage-advice${request ? " has-request" : ""}`}>
        <div aria-live="polite">
          {request ? <>
            <h3 ref={requestStatus} tabIndex={-1}>{requestedPlan ? `${requestedPlan} upgrade request` : "Upgrade request"} · {requestLabel}</h3>
            <p>Our team will coordinate with the workspace owner.</p>
          </> : priority.length > 0 && <>
            <h3>{full.length ? "Limit reached" : "Approaching limits"} for {list.format(priority.map(({ label }) => label.toLowerCase()))}</h3>
            {capacityNotes.length > 0 && <p>{capacityNotes.join(" ")}</p>}
          </>}
        </div>
        {plans.length > 0 && <Button className="plan-usage-compare" type="button" variant="link" onClick={(event) => openPlans(event, "compare")}>Compare plans</Button>}
      </section>}

      <section className="plan-usage-section" aria-labelledby="usage-title">
        <div className="plan-usage-section-heading"><h2 id="usage-title">What you’ve used</h2><p>Totals cover the whole workspace.</p></div>
        <ul className="plan-usage-list">
          {usage.map(({ key, label, detail, icon: Icon, used, max }) => {
            const atLimit = max !== null && used >= max;
            const nearLimit = max !== null && !atLimit && used / max >= 0.8;
            const status = max === null ? "Unlimited" : used > max ? "Over limit"
              : atLimit ? "Limit reached" : `${number.format(max - used)} left`;
            const tone = atLimit ? " is-at-limit" : nearLimit ? " is-near-limit" : "";
            return <li key={key} className={`plan-usage-row${tone}`}>
              <div className="plan-usage-resource">
                <span className="plan-usage-icon"><Icon size={18} aria-hidden="true" /></span>
                <div><strong>{label}</strong><small>{key === "invoicesThisMonth" && resetLabel ? `Resets ${resetLabel}` : detail}</small></div>
              </div>
              {max !== null && <div className="plan-usage-track" aria-hidden="true">
                <span style={{ width: `${atLimit ? 100 : used / max * 100}%` }} />
              </div>}
              <div className="plan-usage-amount">
                <div className="plan-usage-count"><strong>{number.format(used)}</strong> {max === null ? "used" : `of ${number.format(max)}`}</div>
                <span className="plan-usage-status">{status}</span>
              </div>
            </li>;
          })}
        </ul>
      </section>

      {plans.length > 0 && <div className="plan-usage-mobile-actions">
        <Button type="button" variant="link" onClick={(event) => openPlans(event, "compare")}>Compare plans</Button>
        {canUpgrade && <Button type="button" onClick={(event) => openPlans(event, "upgrade")}>Upgrade plan</Button>}
      </div>}
      <Drawer direction="right" open={drawerMode !== null && plans.length > 0} dismissible={!saving}
        onOpenChange={(open) => { if (!open && !saving) setDrawerMode(null); }}>
        <DrawerContent className="plan-usage-drawer" onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (request && requestStatus.current) requestStatus.current.focus();
          else if (drawerTrigger.current?.isConnected) drawerTrigger.current.focus();
        }}>
          <DrawerHeader className="plan-usage-drawer-header">
            <div>
              <DrawerTitle>{inUpgrade ? "Upgrade plan" : "Compare plans"}</DrawerTitle>
              <DrawerDescription>Paid plans are coming soon. Workspace owners can request an upgrade.</DrawerDescription>
            </div>
            <DrawerClose asChild><Button type="button" variant="outline" size="icon" aria-label="Close plan options" disabled={saving}><X size={18} /></Button></DrawerClose>
          </DrawerHeader>
          <form className="plan-usage-drawer-body" onSubmit={submit}>
            {loadError && <p className="plan-usage-error" role="alert">{loadError}</p>}
            <fieldset className="plan-usage-options" disabled={saving}>
              <legend className="sr-only">{inUpgrade ? "Choose a plan to request" : "Available plans"}</legend>
              {plans.map((plan) => {
                const unlocked = priority.filter(({ used, max, limit }) => addsCapacity(used, max, plan[limit]));
                return <article key={plan.key} className={`plan-usage-option${selected?.key === plan.key ? " is-selected" : ""}`}>
                  <h3>{inUpgrade ? <label>
                    <span>{plan.name}</span>
                    <input type="radio" name="upgrade-plan" value={plan.key} checked={selected?.key === plan.key} onChange={() => setSelection(plan.key)} />
                  </label> : plan.name}</h3>
                  <p className="plan-usage-price"><strong>₹{number.format(plan.monthlyPrice)}</strong> / month before GST</p>
                  {plan.key === suggested?.key && <p className="plan-usage-fit">Adds capacity for {list.format(unlocked.map(({ label }) => label.toLowerCase()))}</p>}
                  <dl>{usage.map(({ key, limit, label, max }) => {
                    const next = plan[limit];
                    const opensLimit = unlocked.some((resource) => resource.key === key);
                    return <div key={key} className={opensLimit ? "is-highlighted" : undefined}>
                      <dt>{label === "Invoices this month" ? "Invoices per month" : label}</dt>
                      <dd>{next === max ? `${limitText(next)} · same as current plan` : <>
                        <span>{limitText(max)}</span><span aria-hidden="true"> → </span><span className="sr-only"> to </span><strong>{limitText(next)}{next === null && limit === "monthlyInvoices" ? "*" : ""}</strong>
                      </>}</dd>
                    </div>;
                  })}</dl>
                </article>;
              })}
            </fieldset>
            {plans.some((plan) => plan.monthlyInvoices === null) && <p className="plan-usage-footnote">*Unlimited invoices are subject to fair use.</p>}
            {inUpgrade ? <>
              <div className="plan-usage-note">
                <label htmlFor="plan-upgrade-note">Tell us what you need <span>(optional)</span></label>
                <textarea id="plan-upgrade-note" rows={2} maxLength={500} value={message} onChange={(event) => setMessage(event.target.value)} disabled={saving} />
              </div>
              {submitError && <p className="plan-usage-error" role="alert">{submitError} {needsRefresh && <Button type="button" variant="outline" size="sm" onClick={reload} disabled={loading}>Refresh plan</Button>}</p>}
              <div className="plan-usage-submit">
                <Button type="submit" disabled={!selected || saving || loading || needsRefresh}>
                  {saving ? "Sending…" : selected ? `Request ${selected.name} upgrade` : "Select a plan to continue"}
                  <ArrowUpRight size={15} aria-hidden="true" />
                </Button>
              </div>
            </> : canUpgrade ? <div className="plan-usage-submit">
              <Button type="button" onClick={() => setDrawerMode("upgrade")}>Choose a plan <ArrowUpRight size={15} aria-hidden="true" /></Button>
            </div> : <p className="plan-usage-footnote">{request ? "An upgrade request is already open for this workspace." : "Only the workspace owner can request a plan change."}</p>}
          </form>
        </DrawerContent>
      </Drawer>
    </>}
  </main>;
}
