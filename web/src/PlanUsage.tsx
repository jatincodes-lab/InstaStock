import { ContentSkeleton } from "./components/ui/skeleton";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, CircleCheck, CircleX, Clock3, FileText, MinusCircle, Package, RotateCw, Store, Users, Warehouse, X } from "lucide-react";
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
type PaidPlan = PlanTier & { key: UpgradeKey };
type CheckoutAttempt = { plan: PaidPlan; orderId: string; amount: number; renewal: boolean };
type PaymentResult = CheckoutAttempt & { status: "checking" | "paid" | "failed" | "cancelled" | "refunded" | "review" | "unavailable" };

const paymentTitles = {
  checking: "Checking your payment",
  unavailable: "Payment confirmation pending",
  paid: "Payment received",
  failed: "Payment didn’t go through",
  cancelled: "Payment cancelled",
  refunded: "Payment refunded",
  review: "Payment needs review",
};

const paymentMessages = {
  checking: "We’re checking your payment with Razorpay. This can take a few minutes.",
  unavailable: "Check the status again before making another payment.",
  paid: "Razorpay confirmed your payment. Thank you.",
  failed: "Razorpay reported a failed payment. You can try again or choose a different method.",
  cancelled: "You closed the payment window. No payment was confirmed.",
  refunded: "Razorpay reported a refund for this payment.",
  review: "Check your billing history for this payment before paying again.",
};

function CancelledPaymentArt() {
  return <svg viewBox="-4 -4 104 104" className="plan-payment-cancel-art" aria-hidden="true">
    <g className="plan-payment-room">
      <path d="M17.7 27.5 48 10v35L17.7 62.5Z" fill="#2f6b55" />
      <path d="M48 10 78.3 27.5v35L48 45Z" fill="#14332a" />
      <path d="m48 45-30.3 17.5L48 80l30.3-17.5Z" fill="#cfe9dc" />
      <path d="M28.7 52.5 40 59v13l-11.3-6.5Z" fill="#12b886" />
      <path d="m40 59 11.3-6.5v13L40 72Z" fill="#0b8f66" />
      <path d="m40 46 11.3 6.5L40 59l-11.3-6.5Z" fill="#34d4a1" />
    </g>
    <path className="plan-payment-cancel-slot" d="m57 55 11.3 6.5L57 68l-11.3-6.5Z"
      fill="none" stroke="#12b886" strokeWidth="1.7" strokeDasharray="2.4 2.4" strokeLinejoin="round" />
    <g className="plan-payment-cancel-lift">
      <path d="m45.7 48.5 11.3 6.5v13l-11.3-6.5Z" fill="#12b886" />
      <path d="m57 55 11.3-6.5v13L57 68Z" fill="#0b8f66" />
      <path d="m57 42 11.3 6.5L57 55l-11.3-6.5Z" fill="#34d4a1" />
    </g>
    <g className="plan-payment-cancel-badge">
      <circle cx="82" cy="16" r="10" fill="#fff" stroke="#1c2420" strokeWidth="2" />
      <path d="M77.5 16h9" stroke="#1c2420" strokeWidth="2.4" strokeLinecap="round" />
    </g>
  </svg>;
}

function PaymentResultDetails({ result, data }: { result: PaymentResult; data: Snapshot | null }) {
  const { status } = result;
  const paid = status === "paid";
  const checking = status === "checking";
  const cancelled = status === "cancelled";
  const payment = data?.history?.find((item) => item.razorpay_order_id === result.orderId);
  const scheduled = paid && payment?.period_start && Date.parse(payment.period_start) > Date.now();
  const art = paid ? "success" : status === "failed" ? "denied" : checking || status === "unavailable" ? "pending" : null;
  const StatusIcon = paid ? CircleCheck : status === "failed" ? CircleX : art ? Clock3 : status === "refunded" ? MinusCircle : FileText;
  const accessEnds = data?.billingState === "grace" ? data.graceEndsAt : data?.paidThrough;
  const access = data && (accessEnds ? data.plan.name + " until " + billingDate(accessEnds, data.billingTimezone) : data.plan.name);
  const message = scheduled ? "Your next billing period is paid. Thank you."
    : paid && payment?.period_end ? "Your " + result.plan.name + " plan is " + (result.renewal ? "renewed." : "active.") + " Thank you."
    : paymentMessages[status];
  return <>
    <div className="plan-payment-art" aria-hidden="true">
      {art ? <>
        <picture>
          <source media="(prefers-reduced-motion: reduce)" srcSet="data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'/%3E" />
          <img src={"/payment-" + art + ".svg"} alt="" width={150} height={150} />
        </picture>
        <StatusIcon className="plan-payment-static-art" size={56} strokeWidth={1.5} />
      </> : cancelled ? <CancelledPaymentArt /> : <StatusIcon size={56} strokeWidth={1.5} />}
    </div>
    <div className="plan-payment-heading" role="status" aria-atomic="true">
      <h2 id="plan-payment-title" tabIndex={-1}>{paymentTitles[status]}
        {checking && <span className="plan-payment-dots" aria-hidden="true"><i /><i /><i /></span>}
      </h2>
      <p>{message}</p>
    </div>
    {checking && <div className="plan-payment-progress" aria-hidden="true" />}
    <dl className="plan-payment-details">
      <div><dt>{paid ? "Amount paid" : "Amount"}</dt><dd><strong>₹{number.format(result.amount / 100)}</strong></dd></div>
      {!cancelled && status !== "failed" && <div><dt>Plan</dt><dd>{result.plan.name} · {result.renewal ? "monthly renewal" : "monthly plan"}</dd></div>}
      {scheduled && payment?.period_start &&
        <div><dt>Starts on</dt><dd>{billingDate(payment.period_start, data?.billingTimezone)}</dd></div>}
      {paid && payment?.period_end && <div><dt>Paid through</dt><dd>{billingDate(payment.period_end, data?.billingTimezone)}</dd></div>}
      {paid && payment?.razorpay_payment_id && <div><dt>Payment ID</dt><dd>{payment.razorpay_payment_id}</dd></div>}
      {!paid && status !== "failed" && access && <div><dt>{cancelled ? "Your plan" : "Your access"}</dt><dd>{access}</dd></div>}
      {cancelled && <div><dt>What happens next</dt><dd>Your current access continues. You can check billing history before trying again.</dd></div>}
      {status === "failed" && <>
        <div><dt>Reason</dt><dd>Payment failed</dd></div>
        <div><dt>Good to know</dt><dd>If your bank shows a hold, check its status before trying again.</dd></div>
      </>}
    </dl>
  </>;
}

function PaymentCheckStatus({ nextCheckAt }: { nextCheckAt: number | null }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (nextCheckAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [nextCheckAt]);
  const seconds = nextCheckAt === null ? 0 : Math.ceil((nextCheckAt - now) / 1000);
  return <div className="plan-payment-check-status">
    <span className="plan-payment-spinner" aria-hidden="true" />
    {seconds > 0 ? "Checking again in " + seconds + " s" : "Checking payment status…"}
  </div>;
}

type RazorpayPayment = { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string };
type RazorpayOptions = { key: string; amount: number; currency: string; name: string; description: string; order_id: string; handler: (payment: RazorpayPayment) => void | Promise<void>; modal: { ondismiss: () => void }; theme: { color: string } };
declare global { interface Window { Razorpay?: new (options: RazorpayOptions) => { open: () => void } } }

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

function billingDate(value: string, timeZone?: string, withTime = true) {
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric", month: "short", year: "numeric", timeZone,
    ...(withTime && { hour: "numeric", minute: "2-digit", timeZoneName: "short" }),
  }).format(new Date(value));
}

function graceTimeLeft(cutoff: string) {
  const days = Math.ceil((Date.parse(cutoff) - Date.now()) / 86400000);
  return days > 1 ? `${days} days left` : "Less than a day left";
}

export function BillingReminder({ tenantId, onOpen }: { tenantId: string; onOpen: () => void }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  useEffect(() => {
    let ignore = false;
    let request = 0;
    const update = async () => {
      const id = ++request;
      try {
        const next = await auth.tenantPlan(tenantId);
        if (!ignore && id === request) setSnapshot(next);
      } catch { /* Workspace navigation remains available. */ }
    };
    setSnapshot(null);
    void update();
    const interval = window.setInterval(update, 60000);
    window.addEventListener("focus", update);
    window.addEventListener("stockspace:billing-updated", update);
    return () => {
      ignore = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", update);
      window.removeEventListener("stockspace:billing-updated", update);
    };
  }, [tenantId]);
  if (snapshot?.billingState !== "grace" || !snapshot.graceEndsAt || Date.parse(snapshot.graceEndsAt) <= Date.now()) return null;
  return <aside className="plan-billing-callout plan-billing-reminder is-grace" aria-label="Billing reminder">
    <p><strong>{snapshot.plan.name} access ends on {billingDate(snapshot.graceEndsAt, snapshot.billingTimezone)}.</strong>{" "}
      {snapshot.canRequest ? graceTimeLeft(snapshot.graceEndsAt) + "." : "Contact your workspace owner to renew."}</p>
    {snapshot.canRequest && <Button type="button" variant="link" onClick={onOpen}>Go to Plan and usage</Button>}
  </aside>;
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
  const [paymentState, setPaymentState] = useState<"checking" | "failed" | null>(null);
  const [review, setReview] = useState<PaidPlan | null>(null);
  const [compare, setCompare] = useState(Boolean(preferredPlan));
  const [billingOpen, setBillingOpen] = useState(false);
  const [result, setResult] = useState<PaymentResult | null>(null);
  const [chooseMethod, setChooseMethod] = useState(false);
  const [nextCheckAt, setNextCheckAt] = useState<number | null>(null);
  const lastAttempt = useRef<CheckoutAttempt | null>(null);
  const checkingPayment = useRef(false);
  const resultDialog = useRef<HTMLDialogElement>(null);
  const planDialog = useRef<HTMLDialogElement>(null);
  const billingDialog = useRef<HTMLDialogElement>(null);
  const mounted = useRef(false);
  const plans = data?.plans
    .filter((plan): plan is PlanTier & { key: UpgradeKey } =>
      plan.key !== "free" && !data.renewalQueued && (planOrder.indexOf(plan.key) > planOrder.indexOf(data.plan.key)
        || Boolean(data.renewalEnd)))
    .sort((a, b) => planOrder.indexOf(a.key) - planOrder.indexOf(b.key)) ?? [];
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const dialog = resultDialog.current;
    if (result && dialog && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLElement>("#plan-payment-title")?.focus({ preventScroll: true });
    }
  }, [result]);

  useEffect(() => {
    const dialog = planDialog.current;
    if (compare && plans.length > 0 && dialog && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLElement>("#upgrade-title")?.focus({ preventScroll: true });
    }
  }, [compare, plans.length]);

  useEffect(() => {
    const dialog = billingDialog.current;
    if (billingOpen && dialog && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLElement>("#billing-title")?.focus({ preventScroll: true });
    }
  }, [billingOpen]);

  const reviewDialog = useRef<HTMLDialogElement>(null);
  const sending = useRef(false);

  useEffect(() => {
    const dialog = reviewDialog.current;
    if (review && dialog && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLElement>("#plan-billing-review-title")?.focus({ preventScroll: true });
    }
  }, [review]);

  useEffect(() => {
    let ignore = false;
    (async () => {
      const snapshot = await auth.tenantPlan(tenantId);
      if (!snapshot.canRequest || !snapshot.checkoutAvailable) return { snapshot, reconciliation: null };
      try {
        const reconciliation = await auth.reconcilePlanPayments(tenantId);
        return { snapshot: reconciliation.activated || reconciliation.status === "refunded" || reconciliation.status === "review"
          ? await auth.tenantPlan(tenantId) : snapshot, reconciliation };
      } catch {
        if (!ignore) setNotice("Payment status could not be checked right now. Refresh to try again.");
        return { snapshot, reconciliation: null };
      }
    })().then(({ snapshot, reconciliation }) => {
      if (ignore) return;
      setData(snapshot);
      setLoadError("");
      if (reconciliation) setPaymentState(reconciliation.status === "checking" || reconciliation.status === "failed" ? reconciliation.status : null);
      if (reconciliation?.activated && snapshot.plan.key !== "free") {
        window.dispatchEvent(new Event("stockspace:billing-updated"));
        setCelebrationPlan(snapshot.plan.key);
        setNotice(snapshot.renewalQueued ? "Payment confirmed for your next billing period." : `${snapshot.plan.name} is now active for this workspace.`);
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
    if (paymentState === "checking" && lastAttempt.current) {
      void checkPayment(lastAttempt.current, [0]);
      return;
    }
    setLoading(true);
    setLoadError("");
    setSubmitError("");
    setNotice("");
    setCelebrationPlan(null);
    setRefresh((current) => current + 1);
  }

  async function checkPayment(attempt: CheckoutAttempt, waits: number[], wasDismissed = () => false) {
    if (!mounted.current || checkingPayment.current) return;
    checkingPayment.current = true;
    lastAttempt.current = attempt;
    setResult({ ...attempt, status: "checking" });
    setPaymentState("checking");
    let outcome: PaymentResult["status"] = "unavailable";
    let sawProcessing = false;
    for (const wait of waits) {
      if (wait) {
        setNextCheckAt(Date.now() + wait);
        await new Promise((resolve) => window.setTimeout(resolve, wait));
      }
      if (!mounted.current) return;
      try {
        setNextCheckAt(null);
        const { status } = await auth.reconcilePlanPayments(tenantId, attempt.orderId);
        if (!mounted.current) return;
        if (status === "checking") sawProcessing = true;
        if (status === "paid" || status === "failed" || status === "review" || status === "refunded") {
          outcome = status;
          if (status !== "failed") {
            window.dispatchEvent(new Event("stockspace:billing-updated"));
            try {
              const snapshot = await auth.tenantPlan(tenantId);
              if (mounted.current) {
                setData(snapshot);
                const payment = snapshot.history?.find((item) => item.razorpay_order_id === attempt.orderId);
                if (payment?.status === "refunded") outcome = "refunded";
                else if (payment?.refund_review) outcome = "review";
                setLoadError("");
              }
            } catch {
              if (mounted.current) setLoadError("Could not refresh plan and usage. Try again.");
            }
          }
          break;
        }
        outcome = wasDismissed() && status === "pending" && !sawProcessing ? "cancelled" : "unavailable";
      } catch {
        outcome = "unavailable";
      }
    }
    if (!mounted.current) return;
    checkingPayment.current = false;
    if (outcome === "cancelled" && !wasDismissed()) outcome = "unavailable";
    if (outcome === "paid") setNotice("Payment confirmed for " + attempt.plan.name + ". See billing history for the covered period.");
    if (outcome === "review") setNotice("This payment needs refund review. Contact support before paying again.");
    if (outcome === "refunded") setNotice("Razorpay reports this payment was refunded.");
    setPaymentState(outcome === "failed" ? "failed" : outcome === "unavailable" ? "checking" : null);
    setResult((current) => current?.orderId === attempt.orderId ? { ...attempt, status: outcome } : current);
  }

  async function upgrade(plan: PaidPlan) {
    if (!canCheckout || !data || sending.current || checkingPayment.current) return;
    sending.current = true;
    lastAttempt.current = null;
    setSavingPlan(plan.key);
    setSubmitError("");
    setNotice("");
    setPaymentState(null);
    try {
      await loadRazorpay();
      const Razorpay = window.Razorpay;
      if (!Razorpay) throw new Error("checkout_unavailable");
      const order = await auth.createPlanPaymentOrder(tenantId, plan.key, "", {
        expectedAmount: plan.monthlyPrice * 100,
        expectedStart: data.renewalEnd ? data.paidThrough ?? null : null,
      });
      if (!mounted.current) return;
      await new Promise<void>((resolve) => {
        const attempt = { plan, orderId: order.order_id, amount: order.amount,
          renewal: Boolean(data.renewalEnd && plan.key === data.plan.key) };
        let receivedCallback = false;
        let finished = false;
        async function finish(payment?: RazorpayPayment) {
          const matchingPayment = payment?.razorpay_order_id === attempt.orderId ? payment : undefined;
          if (matchingPayment) receivedCallback = true;
          if (finished) return;
          if (!mounted.current) { resolve(); return; }
          finished = true;
          try {
            if (matchingPayment) {
              setResult({ ...attempt, status: "checking" });
              setPaymentState("checking");
              try {
                await auth.verifyPlanPayment(tenantId, matchingPayment);
              } catch {
                // Reconciliation checks the original order directly with Razorpay.
              }
            }
            await checkPayment(attempt, payment ? [0, 700, 1400, 2800, 5000] : [0, 1200, 3000], () => !payment && !receivedCallback);
          } finally {
            resolve();
          }
        }
        const checkout = new Razorpay({
          key: order.key_id, amount: order.amount, currency: order.currency, order_id: order.order_id,
          name: "StockSpace", description: plan.name + " · one month", theme: { color: "#174d3c" },
          handler: finish,
          modal: { ondismiss: () => { void finish(); } },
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
      } else if (code === "payment_status_updated" || code === "renewal_already_paid" || code === "billing_quote_changed") {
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
  const comparedPlans = data ? [...plans].sort((a, b) => Number(b.key === data.plan.key) - Number(a.key === data.plan.key)) : [];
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

  const free = data?.plans.find((plan) => plan.key === "free");
  const grace = data?.billingState === "grace" && data.graceEndsAt;
  const expired = data?.billingState === "expired";
  const renewing = plans.find((plan) => plan.key === data?.plan.key);
  const restoring = expired ? plans.find((plan) => plan.key === data?.lastPaidPlan) : undefined;
  const inProgress = paymentState === "checking";
  const action = renewing ?? restoring;
  const attempts = data?.history ?? [];
  const retry = plans.find((plan) => plan.key === attempts.find((payment) => payment.status === "created" && !payment.replaced)?.plan_key);
  const dateLabel = (value: string, withTime = true) => billingDate(value, data?.billingTimezone, withTime);
  const closeReview = () => reviewDialog.current?.close();
  const closeResult = () => resultDialog.current?.close();
  const closePlanDialog = () => planDialog.current?.close();
  const closeBillingDialog = () => billingDialog.current?.close();
  const reviewRetry = (plan: PaidPlan, chooseDifferentMethod = false) => {
    setChooseMethod(chooseDifferentMethod);
    closeResult();
    setReview(plan);
  };
  const openHistory = () => {
    closeResult();
    window.requestAnimationFrame(() => setBillingOpen(true));
  };
  const canCheckout = Boolean(data?.canRequest && data.checkoutAvailable && !loading && !savingPlan && !inProgress);
  const resultRetry = canCheckout && (result?.status === "cancelled" || result?.status === "failed")
    ? plans.find((plan) => plan.key === result.plan.key) : undefined;
  const reviewPeriod = data && review && data.paidThrough && data.renewalEnd
    ? [data.paidThrough, data.renewalEnd] : null;

  useEffect(() => {
    const cutoff = data?.billingState === "grace" ? data.graceEndsAt : data?.billingState === "active" ? data.paidThrough : null;
    if (!cutoff) return;
    const remaining = Date.parse(cutoff) - Date.now();
    const timer = window.setTimeout(() => setRefresh((value) => value + 1), Math.max(1000, Math.min(remaining + 100, 86400000)));
    return () => window.clearTimeout(timer);
  }, [data]);

  return <main className="plan-usage-page">
    <header className="dash-page-heading">
      <div><h1>Plan and usage</h1><p>See your plan, what you’ve used and your payments.</p></div>
      <Button type="button" variant="outline" onClick={reload} disabled={loading || Boolean(savingPlan)}><RotateCw size={14} />Refresh</Button>
    </header>
    {loadError && <p className="plan-usage-error" role="alert">{loadError}</p>}
    {submitError && <p className="plan-usage-error" role="alert">{submitError}</p>}
    {notice && <div className={`plan-usage-payment-status${celebrationPlan ? " is-success" : ""}`} role="status" aria-live="polite">
      {celebrationPlan && <span className="plan-usage-success-mark" aria-hidden="true">✓</span>}{notice}
    </div>}
    {loading && !data && <ContentSkeleton label="Loading plan and usage" layout="plan" rows={5} />}
    {data && <>
      <section className="plan-usage-summary" aria-labelledby="current-plan-title">
        <div className="plan-usage-current">
          <span>Current plan</span>
          <div><h2 id="current-plan-title">{data.plan.name}</h2>
            <p>{data.plan.key === "free" ? "₹0 forever" : data.billingState === "base" ? "Existing plan" : `₹${number.format(data.plan.monthlyPrice)} / month`}</p></div>
          {!grace && !expired && data.paidThrough && <p className="plan-billing-date">Paid through {dateLabel(data.paidThrough)}.</p>}
          {data.renewalQueued && <p className="plan-billing-date"><strong>Next month already paid.</strong>{data.nextPlan && data.nextPlan !== data.plan.key && data.paidThrough
            ? ` Your workspace switches to ${data.plans.find((plan) => plan.key === data.nextPlan)?.name} on ${dateLabel(data.paidThrough)}.` : ""}</p>}
          {expired && data.graceEndsAt && <p className="plan-billing-date">Your workspace moved to {data.plan.name} on {dateLabel(data.graceEndsAt, false)}. Your data is still available.</p>}
          <div className="plan-billing-actions">
            {data.canRequest && <Button type="button" variant="outline" onClick={() => setBillingOpen(true)}>Billing</Button>}
            {action && data.canRequest && data.checkoutAvailable && <Button disabled={!canCheckout} onClick={() => setReview(action)}>Renew {action.name}</Button>}
            {plans.some((plan) => plan.key !== data.plan.key) && <Button type="button" aria-expanded={compare} onClick={() => setCompare(true)}>{!data.canRequest ? "View plans" : action ? "Change plan" : "Upgrade"}</Button>}
          </div>
        </div>
      </section>
      {inProgress ? <aside className="plan-billing-callout" role="status">
        <div><h3>We’re checking your payment with Razorpay.</h3><p>{grace ? `Your ${data.plan.name} access continues until ${dateLabel(grace)}.` : "Your billing details will update when the payment is confirmed."}</p></div>
        {data.canRequest && <Button onClick={reload} disabled={loading || Boolean(savingPlan)}>Check payment status</Button>}
      </aside> : paymentState === "failed" && retry ? <aside className="plan-billing-callout" role="status">
        <div><h3>Payment failed</h3><p>Razorpay didn’t capture this payment.</p></div>
        {data.canRequest && <Button disabled={!canCheckout} onClick={() => setReview(retry)}>Retry payment</Button>}
      </aside> : grace || expired ? <aside className={`plan-billing-callout${grace ? " is-grace" : ""}`}>
        <div>{grace ? <><h3>Your paid period ended{data.paidThrough ? ` on ${dateLabel(data.paidThrough, false)}` : ""}.</h3>
          <p>{data.plan.name} access continues until {dateLabel(grace)}.</p><strong>{graceTimeLeft(grace)}</strong></>
          : <><h3>{data.plan.name} limits now apply</h3><p>You can keep your existing data and add items where you’re still within your plan limits.</p></>}
          {!data.canRequest && <p>Contact your workspace owner to renew.</p>}</div>
        {action && data.canRequest && data.checkoutAvailable && <Button disabled={!canCheckout} onClick={() => setReview(action)}>{expired ? "Restore" : "Renew"} {action.name}</Button>}
      </aside> : null}
      {(grace || expired) && !inProgress && plans.some((plan) => plan.key !== data.plan.key && plan.key !== restoring?.key) &&
        <Button className="plan-billing-change" variant="link" aria-expanded={compare} onClick={() => setCompare(true)}>Choose a different plan</Button>}
      {request && <section className="plan-usage-advice has-request">
        <div aria-live="polite">
            <h3>{requestedPlan ? `${requestedPlan} upgrade request` : "Upgrade request"} · {requestLabel}</h3>
            <p>Our team will coordinate with the workspace owner.</p>
        </div>
      </section>}

      {preferredPlan && !plans.some((plan) => plan.key === preferredPlan) && <p role="status">Your workspace already has {preferredPlan === "business" ? "Business" : "Starter"} or a higher plan.</p>}
      <section className="plan-usage-section" aria-labelledby="usage-title">
        <div className="plan-usage-section-heading"><h2 id="usage-title">What you’ve used</h2><p>Totals cover the whole workspace.</p></div>
        <ul className="plan-usage-list">
          {usage.map(({ key, limit, label, detail, icon: Icon, used, max }) => {
            const overLimit = max !== null && used > max;
            const atLimit = max !== null && used >= max;
            const nearLimit = max !== null && max > 0 && !atLimit && used / max >= 0.8;
            const freeLimit = free?.[limit];
            const overFree = data.plan.key !== "free" && freeLimit != null && used > freeLimit;
            const status = overFree ? `Free allows ${number.format(freeLimit)}` : max === null ? "No limit" : overLimit ? "Over the plan limit"
              : atLimit ? "Limit reached" : `${number.format(max - used)} left`;
            const tone = atLimit ? " is-at-limit" : nearLimit ? " is-near-limit" : "";
            return <li key={key} className={`plan-usage-row${tone}`}>
              <div className="plan-usage-resource">
                <span className="plan-usage-icon"><Icon size={18} aria-hidden="true" /></span>
                <div><strong>{label}</strong><small>{key === "invoicesThisMonth" && resetLabel ? `Resets ${resetLabel}` : detail}</small></div>
              </div>
              {max !== null && <div className="plan-usage-track" aria-hidden="true">
                <span style={{ width: `${max === 0 ? (atLimit ? 100 : 0) : Math.min(100, Math.max(0, used / max * 100))}%` }} />
              </div>}
              <div className="plan-usage-amount">
                <div className="plan-usage-count"><strong>{number.format(used)}</strong> {max === null ? "" : used > max ? `active · ${data.plan.name} allows ${number.format(max)}` : `of ${number.format(max)}`}</div>
                <span className="plan-usage-status">{status}</span>
              </div>
            </li>;
          })}
        </ul>
      </section>
    </>}
    {data && <dialog ref={planDialog} className="plan-billing-dialog plan-choice-dialog" aria-labelledby="upgrade-title" onClose={() => setCompare(false)}>
      <div className="plan-billing-sheet-handle" aria-hidden="true" />
      <Button className="plan-dialog-close" type="button" variant="ghost" aria-label="Close plan choices" onClick={closePlanDialog}><X size={20} /></Button>
      <h2 id="upgrade-title" tabIndex={-1}>{data.paidThrough ? "Renew or change plan" : "Choose your plan"}</h2>
      <p>Each payment covers one month. New paid plans start when payment is confirmed.</p>
      {loadError && <p className="plan-usage-error" role="alert">{loadError}</p>}
      {submitError && <p className="plan-usage-error" role="alert">{submitError}</p>}
      {data.canRequest && !data.checkoutAvailable && <p className="plan-choice-unavailable" role="status">Online checkout is currently unavailable. <Button type="button" variant="link" onClick={reload} disabled={loading}>Check again</Button></p>}
      <div className="plan-usage-options">
        {comparedPlans.map((plan) => {
          const isCurrent = plan.key === data.plan.key;
          const isSmaller = planOrder.indexOf(plan.key) < planOrder.indexOf(data.plan.key);
          const unlocked = priority.filter(({ used, max, limit }) => addsCapacity(used, max, plan[limit]));
          const overLimit = usage.filter(({ used, limit }) => plan[limit] !== null && used > Number(plan[limit]));
          const fullAtPlan = usage.filter(({ used, limit }) => plan[limit] !== null && used >= Number(plan[limit]));
          const effectiveDate = data.renewalEnd && data.paidThrough ? dateLabel(data.paidThrough) : null;
          return <article key={plan.key} className={`plan-usage-option${isCurrent ? " is-current" : ""}${plan.key === suggested?.key || preferredPlan === plan.key ? " plan-usage-option--preferred" : ""}`}>
            <p className="plan-choice-eyebrow">{isCurrent && <CircleCheck size={15} aria-hidden="true" />}{isCurrent ? "Your current plan" : isSmaller ? "A smaller plan" : "More capacity"}</p>
            <h3>{plan.name}{plan.key === suggested?.key && <span>Best fit for you</span>}{preferredPlan === plan.key && plan.key !== suggested?.key && <span>Selected plan</span>}</h3>
            <p className="plan-usage-price"><strong>₹{number.format(plan.monthlyPrice)}</strong> per month</p>
            <p className="plan-choice-note">
              {isCurrent && data.paidThrough ? `Paid through ${dateLabel(data.paidThrough)}.`
                : plan.key === "starter" ? "Good for one location." : "For teams managing multiple branches."}
            </p>
            <dl className="plan-choice-limits">{usage.map(({ key, limit, label, used }) => {
              const next = plan[limit];
              const opensLimit = unlocked.some((resource) => resource.key === key);
              const atLimit = next !== null && used >= next;
              const currentLimit = data.plan[limit];
              const comparison = isCurrent || currentLimit === next ? limitText(next) : `${limitText(currentLimit)} → ${limitText(next)}`;
              const usedLabel = isCurrent
                ? `${number.format(used)} ${key === "invoicesThisMonth" ? "this month" : key === "activeProducts" ? "in use" : "used"}`
                : `you use ${number.format(used)}${atLimit ? used === next ? ", full" : ", over" : ""}`;
              return <div key={key} className={opensLimit ? "is-highlighted" : undefined}>
                <dt>{label === "Invoices this month" ? "Invoices per month" : label}</dt>
                <dd><strong>{comparison}{next === null && limit === "monthlyInvoices" ? "*" : ""}</strong><small className={atLimit ? "is-full" : undefined}>{usedLabel}</small></dd>
              </div>;
            })}</dl>
            <div className="plan-choice-message">
              {isCurrent && data.renewalEnd && <>Renewing adds one month. You will be paid through <strong>{dateLabel(data.renewalEnd)}</strong>.</>}
              {!isCurrent && <>
                {overLimit.length ? `Current use exceeds ${plan.name} limits for ${list.format(overLimit.map(({ label }) => label.toLowerCase()))}. `
                  : fullAtPlan.length ? `Your current use fits ${plan.name}, but you would have no room left for ${list.format(fullAtPlan.map(({ label }) => label.toLowerCase()))}. `
                  : plan.key === suggested?.key && unlocked.length > 0 ? `Adds capacity for ${list.format(unlocked.map(({ label }) => label.toLowerCase()))}. ` : ""}
                {effectiveDate ? <>It starts <strong>{effectiveDate}</strong>, and you keep {data.plan.name} until then.</> : "Your new plan starts when payment is confirmed."}
              </>}
            </div>
            {data.canRequest && data.checkoutAvailable && <Button variant={isSmaller ? "outline" : "primary"} className="plan-usage-upgrade" type="button"
              aria-busy={savingPlan === plan.key} disabled={!canCheckout} onClick={() => { closePlanDialog(); setReview(plan); }}>
              {savingPlan === plan.key ? "Waiting for payment…" : isCurrent ? `Renew ${plan.name}` : isSmaller ? `Switch to ${plan.name}` : `Choose ${plan.name}`}
              <ArrowUpRight size={15} aria-hidden="true" />
            </Button>}
          </article>;
        })}
      </div>
      <footer className="plan-choice-footer">
        <p>{!data.canRequest ? "Only workspace owners can change the plan. " : ""}Prices shown before GST. Secure payment with Razorpay. {plans.some((plan) => plan.monthlyInvoices === null) && "*Unlimited invoices are subject to fair use."}</p>
        {data.canRequest && <Button type="button" variant="link" className="plan-choice-billing" onClick={() => { closePlanDialog(); setBillingOpen(true); }}>Billing <ArrowUpRight size={13} aria-hidden="true" /></Button>}
      </footer>
    </dialog>}
    {data && data.canRequest && <dialog ref={billingDialog} className="plan-billing-dialog plan-history-dialog" aria-labelledby="billing-title" onClose={() => setBillingOpen(false)}>
      <div className="plan-billing-sheet-handle" aria-hidden="true" />
      <Button className="plan-dialog-close" type="button" variant="ghost" aria-label="Close billing" onClick={closeBillingDialog}><X size={20} /></Button>
      <h2 id="billing-title" tabIndex={-1}>Billing</h2>
      <p>Your plan, payment provider and payment history.</p>
      <dl className="plan-billing-overview">
        <div><dt>Current plan</dt><dd><strong>{data.plan.name}</strong><span>{data.plan.key === "free" ? "₹0 forever" : data.billingState === "base" ? "Existing plan" : `₹${number.format(data.plan.monthlyPrice)} per month`}</span></dd></div>
        <div><dt>Payments</dt><dd><strong>Razorpay</strong><span>Prices shown before GST</span></dd></div>
      </dl>
      <section className="plan-billing-history-section" aria-labelledby="billing-history-title">
        <h3 id="billing-history-title">Payment history</h3>
        {attempts.length ? <div className="plan-billing-table-scroll"><table className="plan-billing-history">
          <thead><tr><th scope="col">Date</th><th scope="col">Plan</th><th scope="col">Period covered</th><th scope="col">Amount</th><th scope="col">Status</th></tr></thead>
          <tbody>{attempts.map((payment) => {
            const open = payment.status === "created" && !payment.replaced;
            const status = payment.refund_review ? "Refund review needed" : payment.status === "refunded" ? "Refunded" : payment.status === "paid" ? "Paid" : payment.replaced ? "Replaced"
              : open && payment.id === attempts.find((item) => item.status === "created" && !item.replaced)?.id && paymentState ? (inProgress ? "Checking" : "Failed") : "Checkout started";
            return <tr key={payment.id}>
              <td>{dateLabel(payment.paid_at ?? payment.created_at, false)}</td><td>{payment.plan_key === "business" ? "Business" : "Starter"}</td>
              <td>{payment.period_start && payment.period_end ? `${dateLabel(payment.period_start, false)} → ${dateLabel(payment.period_end, false)}` : "—"}</td>
              <td>₹{number.format(payment.amount / 100)}</td><td><span className={`plan-billing-status is-${status.toLowerCase().replaceAll(" ", "-")}`}>{status}</span></td>
            </tr>;
          })}</tbody>
        </table></div> : <p className="plan-usage-footnote">No billing records yet. Future payments will appear here.</p>}
      </section>
      <div className="plan-billing-dialog-footer">
        <p>Questions about a payment? Contact your workspace administrator.</p>
        {data.canRequest && plans.some((plan) => plan.key !== data.plan.key) && <Button type="button" onClick={() => { closeBillingDialog(); setCompare(true); }}>Upgrade</Button>}
      </div>
    </dialog>}
    {result && <dialog ref={resultDialog} className="plan-billing-dialog plan-payment-result"
      data-status={result.status} aria-labelledby="plan-payment-title" onClose={() => setResult(null)}>
      <div className="plan-billing-sheet-handle" aria-hidden="true" />
      <PaymentResultDetails result={result} data={data} />
      <div className="plan-payment-actions">
        {result.status === "checking" || result.status === "unavailable" ? <>
          {result.status === "checking" ? <PaymentCheckStatus nextCheckAt={nextCheckAt} /> :
            <Button className="plan-billing-pay" variant="outline" disabled={Boolean(savingPlan)}
              onClick={() => void checkPayment(result, [0])}>Check payment status</Button>}
          <Button className="plan-billing-link" variant="link" onClick={closeResult}>Back to Plan and usage</Button>
        </> : resultRetry ? <>
          <Button className="plan-billing-pay" onClick={() => reviewRetry(resultRetry)}>Try again</Button>
          <div className={"plan-payment-links" + (result.status === "failed" ? " plan-payment-links-split" : "")}>
            {result.status === "failed" && <Button className="plan-billing-link" variant="link"
              onClick={() => reviewRetry(resultRetry, true)}>Use a different method</Button>}
            <Button className="plan-billing-link" variant="link" onClick={closeResult}>Back to Plan and usage</Button>
          </div>
        </> : <>
          <Button className="plan-billing-pay" onClick={closeResult}>
            {result.status === "paid" ? "Go to Plan and usage" : "Back to Plan and usage"}
          </Button>
          {(result.status === "paid" || result.status === "refunded" || result.status === "review") && data?.canRequest &&
            <Button className="plan-billing-link" variant="link" onClick={openHistory}>View billing history</Button>}
        </>}
      </div>
    </dialog>}
    {review && <dialog ref={reviewDialog} className="plan-billing-dialog plan-billing-review" aria-labelledby="plan-billing-review-title" onClose={() => { setReview(null); setChooseMethod(false); }}>
      <div className="plan-billing-sheet-handle" aria-hidden="true" />
      <Button className="plan-billing-review-close" variant="ghost" type="button" aria-label="Close renewal review" onClick={closeReview}><X size={20} /></Button>
      <h2 id="plan-billing-review-title" tabIndex={-1}>{review.key === data?.plan.key ? "Renew" : restoring?.key === review.key ? "Restore" : "Choose"} {review.name}</h2>
      <p>{chooseMethod ? "Choose a different payment method when Razorpay opens." : "Check the details before you pay."}</p>
      <dl>
        <div><dt>Plan</dt><dd>{review.name} · {review.key === data?.plan.key && data?.renewalEnd ? "monthly renewal" : "monthly plan"}</dd></div>
        <div><dt>Amount due</dt><dd><strong>₹{number.format(review.monthlyPrice)}</strong></dd></div>
        <div><dt>Period covered</dt><dd>{reviewPeriod ? `${dateLabel(reviewPeriod[0])} → ${dateLabel(reviewPeriod[1])}` : "One month from payment confirmation"}</dd></div>
        <div><dt>Renewal method</dt><dd>Manual renewal</dd></div>
      </dl>
      {grace && <p className="plan-billing-review-note">Renew by {dateLabel(grace)} to keep uninterrupted access.</p>}
      <Button className="plan-billing-pay" disabled={!canCheckout} onClick={() => { closeReview(); void upgrade(review); }}>Pay ₹{number.format(review.monthlyPrice)}</Button>
      <div className="plan-billing-review-links"><Button className="plan-billing-link plan-billing-muted-link" variant="link" onClick={closeReview}>Cancel</Button>
        {plans.some((plan) => plan.key !== review.key) && <Button className="plan-billing-link" variant="link" onClick={() => {
          closeReview();
          setCompare(true);
          window.requestAnimationFrame(() => document.getElementById("upgrade-title")?.focus());
        }}>Choose a different plan</Button>}</div>
      <small>Secure payment with Razorpay.</small>
    </dialog>}
  </main>;
}
