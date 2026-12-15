import { ContentSkeleton } from "./components/ui/skeleton";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, FileText, Package, RotateCw, Store, Users, Warehouse } from "lucide-react";
import { Button } from "./components/ui/button";
import { AuthError, createAuthClient, type PlanTier, type PlanUsage } from "./lib/auth.mjs";
import { upgradePlanFromQuery } from "./lib/upgrade-plan";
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
type RazorpayPayment = { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string };
type RazorpayOptions = { key: string; amount: number; currency: string; name: string; description: string; order_id: string; handler: (payment: RazorpayPayment) => void | Promise<void>; modal: { ondismiss: () => void }; theme: { color: string } };
declare global { interface Window { Razorpay?: new (options: RazorpayOptions) => { open: () => void; on: (event: "payment.failed", callback: (response: { error?: { description?: string } }) => void) => void } } }

let razorpayLoader: Promise<void> | null = null;
function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve();
  if (!razorpayLoader) razorpayLoader = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    const fail = () => {
      window.clearTimeout(timeout);
      script.remove();
      reject(new Error("checkout_unavailable"));
    };
    const timeout = window.setTimeout(fail, 12000);
    script.onload = () => {
      if (!window.Razorpay) { fail(); return; }
      window.clearTimeout(timeout);
      resolve();
    };
    script.onerror = fail;
    document.head.append(script);
  }).catch((error) => {
    razorpayLoader = null;
    throw error;
  });
  return razorpayLoader;
}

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
  const [preferredPlan] = useState(() => upgradePlanFromQuery(window.location.search));
  const [data, setData] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [notice, setNotice] = useState("");
  const [celebrationPlan, setCelebrationPlan] = useState<UpgradeKey | null>(null);
  const [savingPlan, setSavingPlan] = useState<UpgradeKey | null>(null);
  const sending = useRef(false);

  useEffect(() => {
    let ignore = false;
    (async () => {
      let reconciliation: Awaited<ReturnType<typeof auth.reconcilePlanPayments>> | null = null;
      try { reconciliation = await auth.reconcilePlanPayments(tenantId); }
      catch { if (!ignore) setNotice("Payment status could not be checked right now. Refresh to try again."); }
      return { snapshot: await auth.tenantPlan(tenantId), reconciliation };
    })().then(({ snapshot, reconciliation }) => {
      if (ignore) return;
      setData(snapshot);
      setLoadError("");
      if (reconciliation?.activated && snapshot.plan.key !== "free") {
        setCelebrationPlan(snapshot.plan.key);
        setNotice(`${snapshot.plan.name} is now active for this workspace.`);
      } else if (reconciliation?.status === "refunded") {
        setCelebrationPlan(null);
        setNotice("Razorpay reports a refund for this plan payment. Workspace access was restored where safe.");
      }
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

  function reload() {
    setLoading(true);
    setLoadError("");
    setSubmitError("");
    setNotice("");
    setCelebrationPlan(null);
    setRefresh((current) => current + 1);
  }

  async function reconcileAfterCheckout(plan: PlanTier & { key: UpgradeKey }, orderId: string, waits: number[]) {
    for (let attempt = 0; attempt < waits.length; attempt++) {
      if (attempt > 0) await new Promise((resolve) => window.setTimeout(resolve, waits[attempt]));
      try {
        const status = await auth.reconcilePlanPayments(tenantId, orderId);
        if (status.status === "review") {
          setNotice("Razorpay captured this payment after the checkout changed. Contact support to review the refund.");
          setRefresh((current) => current + 1);
          return true;
        }
        if (status.status === "refunded") {
          setSubmitError("");
          setCelebrationPlan(null);
          setNotice("Razorpay reports this payment was refunded. The workspace plan was adjusted where safe.");
          setRefresh((current) => current + 1);
          return true;
        }
        if (status.status !== "paid") continue;
        const snapshot = await auth.tenantPlan(tenantId);
        setData(snapshot);
        setLoadError("");
        if (planOrder.indexOf(snapshot.plan.key) >= planOrder.indexOf(plan.key)) {
          setSubmitError("");
          setCelebrationPlan(plan.key);
          setNotice(`Payment confirmed for ${plan.name}.`);
          return true;
        }
      } catch { /* Keep checking the provider; a temporary snapshot failure is recoverable. */ }
    }
    return false;
  }

  async function confirmCheckout(payment: RazorpayPayment, plan: PlanTier & { key: UpgradeKey }) {
    try {
      await auth.verifyPlanPayment(tenantId, payment);
    } catch (error) {
      const code = error instanceof AuthError ? error.code : "";
      if (code !== "payment_not_captured" && code !== "payment_status_unavailable") throw error;
    }
    if (await reconcileAfterCheckout(plan, payment.razorpay_order_id, [0, 700, 1400, 2800, 5000, 8000])) return;
    setNotice("Payment is still being confirmed by Razorpay. Your plan will update once capture is verified. Use Refresh to check again.");
    setRefresh((current) => current + 1);
  }

  const plans = data?.plans
    .filter((plan): plan is PlanTier & { key: UpgradeKey } =>
      plan.key !== "free" && (planOrder.indexOf(plan.key) > planOrder.indexOf(data.plan.key)
        || (plan.key === data.plan.key && Boolean(data.paidThrough) && !data.renewalQueued)))
    .sort((a, b) => planOrder.indexOf(a.key) - planOrder.indexOf(b.key)) ?? [];
  async function upgrade(plan: PlanTier & { key: UpgradeKey }) {
    if (!data?.canRequest || !data.checkoutAvailable || loading || sending.current) return;
    sending.current = true;
    setSavingPlan(plan.key);
    setSubmitError("");
    setNotice("");
    try {
      await loadRazorpay();
      const Razorpay = window.Razorpay;
      if (!Razorpay) throw new Error("checkout_unavailable");
      const order = await auth.createPlanPaymentOrder(tenantId, plan.key);
      await new Promise<void>((resolve) => {
        let verifying = false;
        const checkout = new Razorpay({
          key: order.key_id, amount: order.amount, currency: order.currency, order_id: order.order_id,
          name: "StockSpace", description: `${plan.name} · one month`, theme: { color: "#174d3c" },
          handler: async (payment) => {
            if (verifying) return;
            verifying = true;
            setSubmitError("");
            try {
              await confirmCheckout(payment, plan);
            } catch (error) {
              const code = error instanceof AuthError ? error.code : "";
              setCelebrationPlan(null);
              setNotice(code === "payment_refund_review"
                ? "This payment needs refund review. Contact support before paying again."
                : code === "payment_refunded"
                ? "Razorpay reports this payment was refunded. The plan was not activated."
                : code === "payment_mismatch" || code === "payment_signature_invalid"
                  ? "Payment details could not be matched to this order. The plan was not changed. Contact support before trying another payment."
                  : "Payment confirmation is pending. Refresh to check the status before paying again.");
              setRefresh((current) => current + 1);
            } finally { resolve(); }
          },
          modal: { ondismiss: () => {
            if (!verifying) {
              void reconcileAfterCheckout(plan, order.order_id, [0, 1200, 3000]).finally(() => resolve());
            }
          } },
        });
        checkout.on("payment.failed", (response) => {
          setSubmitError("Checking Razorpay’s final payment status…");
          void reconcileAfterCheckout(plan, order.order_id, [0, 1200, 3000]).then((confirmed) => {
            if (!confirmed) setSubmitError(response.error?.description || "Payment was not captured. No plan change was made.");
          });
        });
        checkout.open();
      });
    } catch (error) {
      const code = error instanceof AuthError ? error.code : "";
      if (code === "payment_in_progress") {
        setSubmitError("Razorpay is processing an earlier payment. Refresh before trying again.");
      } else if (code === "payment_status_unavailable") {
        setSubmitError("Razorpay could not confirm the previous checkout. Try again later or contact support.");
      } else if (code === "payment_refund_review") {
        setSubmitError("The previous payment needs refund review. Contact support before paying again.");
      } else if (code === "payment_status_updated" || code === "renewal_already_paid") {
        reload();
        setNotice("Payment status changed. Check your refreshed plan before paying again.");
      } else if (code === "payment_order_amount_changed") {
        setSubmitError("A previous checkout for this plan is still open at the old price. Reconcile or close it before retrying.");
      } else if (code === "payment_order_pending") {
        const pendingPlan = error instanceof AuthError ? error.fields.plan : "";
        setSubmitError(`This workspace already started a ${pendingPlan || "plan"} checkout. Select that plan to resume.`);
      } else if (code === "upgrade_plan_not_higher") {
        reload();
        setNotice("Your workspace plan changed. Check your current plan below.");
      } else if (code === "payments_unavailable") {
        setSubmitError("Online checkout is currently unavailable. Refresh to check again.");
      } else if (code === "payment_provider_auth_failed") {
        setSubmitError("Razorpay rejected the checkout configuration. Please contact support.");
      } else if (code === "payment_provider_unavailable") {
        setSubmitError("Razorpay could not be reached. Please try again in a moment.");
      } else if (code === "payment_order_failed" || code === "payment_order_invalid_response") {
        setSubmitError("Razorpay could not create a checkout order. If this continues, please contact support.");
      } else if (code === "unauthenticated") {
        setSubmitError("Your session expired. Sign in again to upgrade.");
      } else if (error instanceof Error && error.message === "checkout_unavailable") {
        setSubmitError("Razorpay Checkout could not load. Check your connection and try again.");
      } else {
        setSubmitError("Could not start checkout. Please try again.");
      }
    } finally {
      sending.current = false;
      setSavingPlan(null);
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
      <Button type="button" variant="outline" onClick={reload} disabled={loading || Boolean(savingPlan)}><RotateCw size={14} />Refresh</Button>
    </header>
    {loadError && <p className="plan-usage-error" role="alert">{loadError}</p>}
    {notice && <div className={`plan-usage-payment-status${celebrationPlan ? " is-success" : ""}`} role="status" aria-live="polite">
      {celebrationPlan && <span className="plan-usage-success-mark" aria-hidden="true">✓</span>}{notice}
    </div>}
    {loading && !data && <ContentSkeleton label="Loading plan and usage" layout="plan" rows={5} />}
    {data && <>
      <section className="plan-usage-summary" aria-labelledby="current-plan-title">
        <div className="plan-usage-current">
          <span>Current plan</span>
          <div><h2 id="current-plan-title">{data.plan.name}</h2>
            {data.plan.key === "free" && <p>₹0 forever</p>}</div>
          {data.paidThrough && <p>Paid through {new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: data.billingTimezone }).format(new Date(data.paidThrough))}. {data.renewalQueued ? "Next month is already paid." : "Renews manually."}</p>}
        </div>
      </section>
      {(request || priority.length > 0) && <section className={`plan-usage-advice${request ? " has-request" : ""}`}>
        <div aria-live="polite">
          {request ? <>
            <h3>{requestedPlan ? `${requestedPlan} upgrade request` : "Upgrade request"} · {requestLabel}</h3>
            <p>Our team will coordinate with the workspace owner.</p>
          </> : priority.length > 0 && <>
            <h3>{full.length ? "Limit reached" : "Approaching limits"} for {list.format(priority.map(({ label }) => label.toLowerCase()))}</h3>
            {capacityNotes.length > 0 && <p>{capacityNotes.join(" ")}</p>}
          </>}
        </div>
      </section>}

      {plans.length > 0 && <section className="plan-usage-section" aria-labelledby="upgrade-title">
        <div className="plan-usage-section-heading">
          <h2 id="upgrade-title">{data.paidThrough ? "Renew or change plan" : "Available upgrades"}</h2>
          {data.canRequest && (data.checkoutAvailable
            ? <p>Each payment covers one month. Upgrades start when payment is confirmed. Early renewals extend your paid access.</p>
            : <p role="status">Online checkout is currently unavailable. <Button type="button" variant="link" onClick={reload} disabled={loading}>Check again</Button></p>)}
        </div>
        {submitError && <p className="plan-usage-error" role="alert">{submitError}</p>}
        <div className="plan-usage-options">
          {plans.map((plan) => {
            const unlocked = priority.filter(({ used, max, limit }) => addsCapacity(used, max, plan[limit]));
            return <article key={plan.key} className={`plan-usage-option${preferredPlan === plan.key ? " plan-usage-option--preferred" : ""}`}>
              <h3>{plan.name}{preferredPlan === plan.key && <span>Selected plan</span>}</h3>
              <p className="plan-usage-price"><strong>₹{number.format(plan.monthlyPrice)}</strong> per month</p>
              {plan.key === suggested?.key && <p className="plan-usage-fit">Adds capacity for {list.format(unlocked.map(({ label }) => label.toLowerCase()))}</p>}
              <dl>{usage.map(({ key, limit, label, max }) => {
                const next = plan[limit];
                const opensLimit = unlocked.some((resource) => resource.key === key);
                return <div key={key} className={opensLimit ? "is-highlighted" : undefined}>
                  <dt>{label === "Invoices this month" ? "Invoices per month" : label}</dt>
                  <dd>{next === max ? `${limitText(next)} · same as current plan` : <strong>{limitText(next)}{next === null && limit === "monthlyInvoices" ? "*" : ""}</strong>}</dd>
                </div>;
              })}</dl>
              {data.canRequest && data.checkoutAvailable && <Button className="plan-usage-upgrade" type="button"
                aria-busy={savingPlan === plan.key} disabled={Boolean(savingPlan) || loading} onClick={() => void upgrade(plan)}>
                {savingPlan === plan.key ? "Waiting for payment…" : plan.key === data.plan.key ? `Renew ${plan.name}` : `Upgrade to ${plan.name}`}
                <ArrowUpRight size={15} aria-hidden="true" />
              </Button>}
            </article>;
          })}
        </div>
        {!data.canRequest && <p className="plan-usage-footnote">Only workspace owners can purchase upgrades.</p>}
        {plans.some((plan) => plan.monthlyInvoices === null) && <p className="plan-usage-footnote">*Unlimited invoices are subject to fair use.</p>}
      </section>}
      {preferredPlan && !plans.some((plan) => plan.key === preferredPlan) && <p role="status">Your workspace already has {preferredPlan === "business" ? "Business" : "Starter"} or a higher plan.</p>}
      {!!data.history?.length && <section className="plan-usage-section" aria-labelledby="payment-history-title">
        <h2 id="payment-history-title">Recent payments</h2>
        <ul>{data.history.map((payment) => <li key={payment.id}>
          {new Date(payment.paid_at ?? payment.created_at).toLocaleDateString("en-IN")} · {payment.plan_key === "business" ? "Business" : "Starter"} · ₹{number.format(payment.amount / 100)} · {payment.refund_review ? "Refund review needed" : payment.status === "refunded" ? "Refunded" : payment.status === "paid" ? "Paid" : payment.replaced ? "Replaced" : "Checkout started"}
        </li>)}</ul>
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
    </>}
  </main>;
}
