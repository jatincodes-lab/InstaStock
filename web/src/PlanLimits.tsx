import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "./components/ui/button";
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
type Resource = keyof typeof resources;
type Snapshot = Awaited<ReturnType<typeof api.tenantPlan>>;
type Prompt = { resource: Resource; used: number; limit: number; requested: number; plan: string; soft?: boolean };
const pages: Record<string, Resource[]> = {
  Locations: ["branches", "warehouses"], Settings: ["branches", "warehouses"], Team: ["teamMembers"],
  Products: ["activeProducts"], Sales: ["monthlyInvoices"], "Plan & usage": Object.keys(resources) as Resource[],
};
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
        <small className="quota-plan">{snapshot?.plan.name || prompt.plan} plan</small>
        <h2 id="quota-title">{fitsNow ? "Capacity is available" : prompt.soft ? "Plan ahead for " + resources[prompt.resource][0] : "More room for " + resources[prompt.resource][0]}</h2>
        <p>{fitsNow ? "Close this message and retry your action." : `You’re using ${prompt.used} of ${prompt.limit} ${resources[prompt.resource][0]}.`}</p>
        {prompt.resource === "monthlyInvoices" && snapshot?.invoiceResetOn && <p>Your allowance resets on {snapshot.invoiceResetOn}.</p>}
        {prompt.resource === "teamMembers" && <p>Pending invitations reserve a seat until they expire.</p>}
        {!fitsNow && nextPlan && <div className="quota-option"><strong>{nextPlan.name}</strong><span>{nextPlan[prompt.resource] ?? "Unlimited"} {resources[prompt.resource][0]}</span><small>₹{nextPlan.monthlyPrice.toLocaleString("en-IN")} / month before GST</small></div>}
        {!fitsNow && snapshot && !nextPlan && <p>No higher published plan covers this quantity.</p>}
        {snapshot?.request ? <p role="status">Your {snapshot.request.plan} request is {snapshot.request.status.replaceAll("_", " ")}.</p> :
          !fitsNow && nextPlan && (snapshot?.canRequest
            ? <Button disabled={busy || feedback === "Upgrade request sent."} onClick={() => void request()}>{busy ? "Sending…" : "Request " + nextPlan.name + " upgrade"}</Button>
            : <p>Ask your workspace owner to request an upgrade.</p>)}
        {feedback && <p role="status">{feedback}</p>}
        <Button variant="ghost" disabled={busy} onClick={() => setPrompt(null)}>Close</Button>
      </div>
    </dialog>}
  </Context.Provider>;
}

export function CapacityNotice({ page }: { page: string }) {
  const { snapshot, promptFor } = usePlanLimits();
  if (!snapshot) return null;
  return <>{pages[page]?.map(key => {
    const cap = snapshot.plan[key];
    const used = snapshot.usage[resources[key][1] as keyof PlanUsage];
    if (cap === null || used < cap * 0.8) return null;
    return <p className="quota-notice" key={key}><strong>{used} of {cap} {resources[key][0]} used</strong>
      <span>{Math.max(0, cap - used)} remaining{key === "monthlyInvoices" && snapshot.invoiceResetOn ? " · Resets " + snapshot.invoiceResetOn : ""}</span>
      <button type="button" onClick={() => promptFor(key)}>See plans</button></p>;
  })}</>;
}
