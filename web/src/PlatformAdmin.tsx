import { ContentSkeleton, WorkspaceSkeleton } from "./components/ui/skeleton";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Activity, ArrowRight, ArrowUpRight, Building2, ChevronLeft, ChevronRight, ClipboardList, CreditCard, LogOut, Menu, RefreshCw, Search, Users, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { ConfirmDialogProvider, useConfirmDialog } from "./components/ConfirmDialog";
import { AuthError, createAuthClient, type PlatformAdminPayment, type PlatformAdminPaymentSummary, type PlatformAdminUser, type PlatformAdminWorkspace, type PlanTier, type UpgradeRequest } from "./lib/auth.mjs";
import "./platform-admin.css";
import { reports, DirectoryFilters, Report, WorkspaceDetails } from "./AdminDirectory";

const auth = createAuthClient();
type Section = typeof reports[number] | "Overview" | "Workspaces" | "Users" | "Payments" | "Plans" | "Upgrade requests" | "Admin activity";
const sections: Array<{ name: Section; icon: typeof Building2 }> = [
  { name: "Overview", icon: Activity }, { name: "Workspaces", icon: Building2 }, { name: "Users", icon: Users },
  ...reports.map(name=>({name,icon:ClipboardList})),
  { name: "Payments", icon: CreditCard }, { name: "Upgrade requests", icon: ClipboardList }, { name: "Plans", icon: CreditCard }, { name: "Admin activity", icon: Activity },
];
const descriptions: Partial<Record<Section, string>> = {
  Overview: "Monitor workspace activity and see which upgrade requests need attention.",
  Workspaces: "Find a workspace, check its usage, and manage its plan.",
  Users: "Find users and review their workspace access and sign-in activity.",
  Payments: "Review StockSpace plan payments recorded through Razorpay.",
  Plans: "Compare pricing and limits across the available plans.",
  "Upgrade requests": "Review customer requests, record follow-ups, and assign upgrades.",
  "Admin activity": "Review actions taken by platform admins.",
};
const pageSize = 25;
const planLabels: Record<string, string> = { free: "Free", starter: "Starter", business: "Business" };
const statusNext: Record<UpgradeRequest["status"], UpgradeRequest["status"][]> = { new: ["contacted", "closed"], contacted: ["offer_sent", "upgraded", "closed"], offer_sent: ["upgraded", "closed"], upgraded: [], closed: [] };
const money = (value: number) => value === 0 ? "Free" : `₹${value.toLocaleString("en-IN")}`;
const paymentMoney = (amount: number, currency: string) => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount / 100);
const formatDate = (value: string | null) => value ? new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "Never";

export default function PlatformAdmin() {
  return <ConfirmDialogProvider><PlatformAdminPanel /></ConfirmDialogProvider>;
}

function PlatformAdminPanel() {
  const { confirm } = useConfirmDialog();
  const [admin, setAdmin] = useState<{ id: string; email: string } | null>(null);
  const [checking, setChecking] = useState(true); const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState(""); const [pending, setPending] = useState(false);
  const initial=new URLSearchParams(location.search);
  const [directory,filter]=useState<Record<string,string>>(()=>Object.fromEntries(Array.from(initial.entries()).filter(([k])=>["plan","sort","from","to","payment","idle","usage","status"].includes(k))));
  const [detail,show]=useState<{w:PlatformAdminWorkspace;initial:string}|null>(null);
  const [notice,notify]=useState("");
  const [collapsed,collapse]=useState(false);
  const [section, setSection] = useState<Section>(()=>sections.find(x=>x.name===initial.get("section"))?.name??"Overview"); const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true); const [error, setError] = useState(""); const [search, setSearch] = useState(initial.get("q")||""); const [status, setStatus] = useState("");
  const [paymentFrom, setPaymentFrom] = useState(""); const [paymentTo, setPaymentTo] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [offset, setOffset] = useState(Number(initial.get("offset"))||0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [overview, setOverview] = useState<Record<string, number> | null>(null);
  const [workspaces, setWorkspaces] = useState<PlatformAdminWorkspace[]>([]); const [users, setUsers] = useState<PlatformAdminUser[]>([]);
  const [plans, setPlans] = useState<PlanTier[]>([]); const [requests, setRequests] = useState<UpgradeRequest[]>([]);
  const [payments, setPayments] = useState<PlatformAdminPayment[]>([]); const [paymentSummary, setPaymentSummary] = useState<PlatformAdminPaymentSummary | null>(null);
  const [events, setEvents] = useState<Array<{ id: string; admin_email: string; workspace: string | null; action: string; entity_type: string; details: Record<string, unknown>; occurred_at: string }>>([]);
  const [notes, setNotes] = useState<Record<string, string>>({}); const [savingId, setSavingId] = useState("");

  useEffect(() => { let active = true; auth.platformAdminSession().then((value) => { if (active) setAdmin(value); }).catch(() => {}).finally(() => { if (active) setChecking(false); }); return () => { active = false; }; }, []);

  useEffect(() => {
    if (!admin) return;
    const controller=new AbortController();
    const query=new URLSearchParams({section,q:search,offset:String(offset),...(section==="Workspaces"?directory:{})});
    history.replaceState(null,"","?"+query);
    let active = true; setLoading(true); setError(""); setLoadFailed(false);
    const filters = { q: search.trim(), status, from: paymentFrom, to: paymentTo, limit: pageSize + 1, offset };
    const task = async () => {
      try {
        if (section === "Overview") {
          const [summary, latest, tiers] = await Promise.all([auth.platformAdminOverview(), auth.platformAdminUpgradeRequests({ limit: 6 }), auth.platformAdminPlans()]);
          if (active) { setOverview(summary); setRequests(latest); setPlans(tiers); }
        } else if (section === "Workspaces") {
          const [value, tiers] = await Promise.all([auth.platformAdminWorkspaces({...filters,...directory},controller.signal), auth.platformAdminPlans()]); if (active) { setWorkspaces(value); setPlans(tiers); }
        } else if (section === "Users") {
          const value = await auth.platformAdminUsers(filters); if (active) setUsers(value);
        } else if (section === "Plans") {
          const value = await auth.platformAdminPlans(); if (active) setPlans(value);
        } else if (section === "Payments") {
          const value = await auth.platformAdminPayments(filters); if (active) { setPayments(value.payments); setPaymentSummary(value.summary); }
        } else if (section === "Upgrade requests") {
          const value = await auth.platformAdminUpgradeRequests(filters); if (active) setRequests(value);
        } else {
          if(section!=="Admin activity")return;
          const value = await auth.platformAdminActivity({ limit: pageSize + 1, offset }); if (active) setEvents(value);
        }
      } catch {
        if (active) { setLoadFailed(true); setError("Could not load this section. Refresh and try again."); }
      }
      finally { if (active) setLoading(false); }
    };
    const timer=setTimeout(()=>void task(),search?250:0); return () => { active = false;clearTimeout(timer);controller.abort(); };
  }, [admin, section, reload, search, status, paymentFrom, paymentTo, offset,directory]);

  function openSection(next: Section, requestStatus = "") {
    if (next === section && requestStatus === status) return;
    history.pushState(null,"",location.href);notify("");setSection(next); setSearch(""); setStatus(requestStatus); setPaymentFrom(""); setPaymentTo(""); setOffset(0); setLoading(true);
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setPending(true); setLoginError("");
    try { await auth.login(email.trim(), password); const value = await auth.platformAdminSession(); setAdmin(value); setPassword(""); }
    catch (cause) {
      try { await auth.logout(); } catch { /* Keep the sign-in message if the session could not be cleared. */ }
      setLoginError(cause instanceof AuthError && cause.code === "invalid_credentials" ? "Email or password is incorrect." : "This account cannot access the platform admin portal.");
    } finally { setPending(false); }
  }

  async function signOut() { try { await auth.logout(); } finally { setAdmin(null); openSection("Overview"); } }

  async function updateRequest(item: UpgradeRequest, next: UpgradeRequest["status"]) {
    if (next === "upgraded" && !await confirm({ title: "Upgrade workspace?", message: `Assign the ${planLabels[item.requestedPlan]} plan to ${item.workspace}.`, confirmLabel: "Assign plan" })) return;
    setSavingId(item.id); setError("");
    try {
      await auth.platformAdminUpdateUpgradeRequest(item.id, next, notes[item.id] ?? item.adminNotes);
      if (item.status === "new") setOverview((current) => current && { ...current, new_requests: Math.max(0, current.new_requests - 1) });
      setReload((value) => value + 1);
    }
    catch { setError("Could not update this request. Refresh and try again."); }
    finally { setSavingId(""); }
  }

  async function manageUser(user:PlatformAdminUser,revoke:boolean) {
    if(!await confirm({title:revoke?"Revoke all sessions?":"Send password reset link?",message:user.email,confirmLabel:revoke?"Revoke sessions":"Send link"}))return;
    setSavingId(user.id);setError("");notify("");
    try {
      if(revoke)await auth.revokeUserSessions(user.id);
      else await auth.requestPasswordReset(user.email);
      notify(revoke?"Sessions revoked.":"Password reset requested.");setReload(n=>n+1);
    }catch{setError("Could not complete the request. Check your access and try again.")}
    finally{setSavingId("")}
  }

  async function setPlan(workspace: PlatformAdminWorkspace, planKey: PlanTier["key"]) {
    if (workspace.plan === planKey || !await confirm({ title: "Change workspace plan?", message: `Change ${workspace.name} from ${planLabels[workspace.plan]} to ${planLabels[planKey]}.`, confirmLabel: "Change plan" })) return;
    setSavingId(workspace.id); setError("");
    try { await auth.platformAdminSetPlan(workspace.id, planKey); setReload((value) => value + 1); }
    catch { setError("Could not change the workspace plan. Refresh and try again."); }
    finally { setSavingId(""); }
  }

  useEffect(()=>{const back=()=>location.reload();window.addEventListener("popstate",back);return ()=>window.removeEventListener("popstate",back)},[]);
  if (checking) return <WorkspaceSkeleton label="Checking platform access" />;
  if (!admin) return <main className="platform-admin-login">
    <section className="platform-admin-login-card">
      <a className="platform-admin-brand" href="/"><img src="/stockspace-mark-small.svg" alt="" width="34" height="34" />StockSpace</a>
      <div><h1>Super Admin</h1><p>Sign in with your platform admin account.</p></div>
      <form onSubmit={(event) => void signIn(event)}>
        <div><Label htmlFor="platform-admin-email">Email</Label><Input id="platform-admin-email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required /></div>
        <div><Label htmlFor="platform-admin-password">Password</Label><Input id="platform-admin-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></div>
        {loginError && <p className="platform-admin-error" role="alert">{loginError}</p>}
        <Button type="submit" disabled={pending}>{pending ? "Signing in…" : "Sign in"}<ArrowRight size={16} /></Button>
      </form>
    </section>
  </main>;

  const searchable = section === "Workspaces" || section === "Users" || section === "Payments" || section === "Upgrade requests";
  const rowCount = section === "Workspaces" ? workspaces.length : section === "Users" ? users.length
    : section === "Payments" ? payments.length : section === "Upgrade requests" ? requests.length : section === "Admin activity" ? events.length : 0;
  const hasNextPage = rowCount > pageSize;
  const refresh = () => { setLoading(true); setReload((value) => value + 1); };

  return <div className={collapsed?"platform-admin-shell pa-compact":"platform-admin-shell"}>
    <a className="platform-admin-skip" href="#platform-admin-content">Skip to content</a>
    {menuOpen && <Button className="platform-admin-backdrop" variant="unstyled" type="button" aria-label="Close navigation menu" onClick={() => setMenuOpen(false)} />}
    <aside id="platform-admin-navigation" className={`platform-admin-sidebar${menuOpen ? " is-open" : ""}`}>
      <a className="platform-admin-brand" href="/"><img src="/stockspace-mark-small.svg" alt="" width="34" height="34" /><span>StockSpace<small>Super Admin</small></span></a>
      <Button className="platform-admin-menu-close" variant="unstyled" type="button" aria-label="Close navigation menu" onClick={() => setMenuOpen(false)}><X size={20} /></Button>
      <nav aria-label="Super Admin navigation">
        <Button className="pa-collapse" variant="unstyled" onClick={()=>collapse(!collapsed)} aria-label="Toggle sidebar"><Menu size={18}/><b>Collapse</b></Button>
        {sections.map(({ name, icon: Icon }) => <Button title={name} aria-label={name} variant="unstyled" type="button" key={name} aria-current={section === name ? "page" : undefined} onClick={() => { openSection(name); setMenuOpen(false); }}>
          <Icon size={18} strokeWidth={1.8} /><b>{name==="Admin activity"?"Audit Logs":name}</b>
          {name === "Upgrade requests" && !!overview?.new_requests && <span>{overview.new_requests}</span>}
        </Button>)}
      </nav>
      <div className="platform-admin-account">
        <span aria-hidden="true">{admin.email.charAt(0).toUpperCase()}</span>
        <strong title={admin.email}>{admin.email}</strong>
        <Button variant="unstyled" type="button" onClick={() => void signOut()} aria-label="Sign out" title="Sign out"><LogOut size={17} /></Button>
      </div>
    </aside>
    <main id="platform-admin-content" className="platform-admin-main" tabIndex={-1}>
      <div className="platform-admin-content">
        <header className="platform-admin-title">
          <Button className="platform-admin-menu-open" variant="outline" type="button" aria-label="Open navigation menu" aria-controls="platform-admin-navigation" aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}><Menu size={19} /><span>Menu</span></Button>
          <div><h1>{section}</h1><p>{descriptions[section]}</p></div>
          <Button className="platform-admin-outline" type="button" variant="ghost" aria-label="Refresh" onClick={refresh} disabled={loading}><RefreshCw size={15} /><span>Refresh</span></Button>
        </header>
        {searchable && <div className="platform-admin-toolbar">
          <label className="platform-admin-search"><Search size={17} aria-hidden="true" /><Input type="search" aria-label={`Search ${section.toLowerCase()}`} placeholder={section === "Users" ? "Name, email or user ID" : section === "Payments" ? "Search workspace, email, or Razorpay ID" : "Search by workspace or email"} maxLength={100} value={search} onChange={(event) => { setSearch(event.target.value); setOffset(0); setLoading(true); }} /></label>
          {(section === "Upgrade requests" || section === "Payments") && <label className="platform-admin-filter">Status<select value={status} onChange={(event) => { setStatus(event.target.value); setOffset(0); setLoading(true); }}>
            {section === "Payments" ? <><option value="">All payment statuses</option><option value="created">Pending</option><option value="paid">Paid</option><option value="refunded">Refunded</option></> : <><option value="">All statuses</option><option value="new">New</option><option value="contacted">Contacted</option><option value="offer_sent">Offer sent</option><option value="upgraded">Upgraded</option><option value="closed">Closed</option></>}
          </select></label>}
          {section === "Payments" && <div className="platform-admin-date-range">
            <label>From (UTC)<input type="date" max={paymentTo || undefined} value={paymentFrom} onChange={(event) => { setPaymentFrom(event.target.value); setOffset(0); setLoading(true); }} /></label>
            <label>To (UTC)<input type="date" min={paymentFrom || undefined} value={paymentTo} onChange={(event) => { setPaymentTo(event.target.value); setOffset(0); setLoading(true); }} /></label>
          </div>}
        </div>}
        {notice&&<p role="status">{notice}</p>}
        {section==="Workspaces"&&<DirectoryFilters filters={directory} change={f=>{filter(f);setOffset(0)}}/>}
        {detail&&<WorkspaceDetails {...detail} plan={plans.find(p=>p.key===detail.w.plan)} close={()=>show(null)} updated={m=>{show(null);notify(m);refresh()}}/>}
        {error && <p className="platform-admin-error" role="alert">{error}</p>}
        {loading ? <div className="platform-admin-card"><ContentSkeleton label={`Loading ${section.toLowerCase()}`} rows={5} /></div> : !loadFailed && <>
          {reports.some(n=>n===section)&&<Report key={section} name={section} reload={reload}/>}
          {section === "Overview" && overview && <>
            <section className="platform-admin-attention" aria-label="Upgrade requests">
              <div><span><ClipboardList size={16} />Upgrade requests</span><h2>{overview.new_requests ? `${overview.new_requests.toLocaleString("en-IN")} ${overview.new_requests === 1 ? "request needs" : "requests need"} review` : "No new requests"}</h2><p>{overview.open_requests.toLocaleString("en-IN")} open across all workspaces</p></div>
              <Button className="platform-admin-attention-action" type="button" variant="unstyled" onClick={() => openSection("Upgrade requests", overview.new_requests ? "new" : "")}>{overview.new_requests ? "Review new requests" : "View requests"}<ArrowRight size={17} /></Button>
            </section>
            <div className="platform-admin-metrics">
              {([["Workspaces", overview.workspaces, Building2, "Workspaces"], ["Active workspaces", overview.active_workspaces, Activity, "Workspaces"], ["Active users", overview.active_users, Users, "Users"], ["Open upgrade requests", overview.open_requests, ClipboardList, "Upgrade requests"]] as const).map(([label, value, Icon, destination]) =>
                <button className="platform-admin-card platform-admin-metric" type="button" key={label} onClick={() => openSection(destination)}><span><Icon size={17} />{label}</span><strong>{value.toLocaleString("en-IN")}</strong></button>)}
            </div>
            <div className="platform-admin-overview-grid">
              <section className="platform-admin-card">
                <div className="platform-admin-section-head"><h2>Recent upgrade requests</h2><Button type="button" variant="ghost" onClick={() => openSection("Upgrade requests")}>View all<ArrowUpRight size={15} /></Button></div>
                {requests.length ? <ul className="platform-admin-recent">{requests.map((request) => <li key={request.id}><button type="button" onClick={() => { openSection("Upgrade requests"); setSearch(request.workspace.slice(0, 100)); }}>
                  <span><strong>{request.workspace}</strong><small>{planLabels[request.currentPlan]} → {planLabels[request.requestedPlan]}</small></span><Status value={request.status} /><ChevronRight size={16} aria-hidden="true" />
                </button></li>)}</ul> : <p className="platform-admin-empty">No upgrade requests yet.</p>}
              </section>
              <section className="platform-admin-card">
                <div className="platform-admin-section-head"><h2>Plan distribution</h2><Button type="button" variant="ghost" onClick={() => openSection("Plans")}>View plans<ArrowUpRight size={15} /></Button></div>
                <dl className="platform-admin-distribution">{[["Free", overview.free_workspaces], ["Starter", overview.starter_workspaces], ["Business", overview.business_workspaces]].map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{Number(count).toLocaleString("en-IN")}</dd></div>)}</dl>
              </section>
            </div>
          </>}
          {section === "Workspaces" && <section className="platform-admin-card platform-admin-table-wrap" aria-label="Workspace list" tabIndex={0}>
            <table role="table"><thead><tr><th scope="col">Workspace</th><th scope="col">Owner</th><th scope="col">Status</th><th scope="col">Plan</th><th scope="col">Usage</th><th scope="col">Created</th><th scope="col">Actions</th></tr></thead><tbody role="rowgroup">
              {workspaces.slice(0, pageSize).map((workspace) => <tr role="row" key={workspace.id}>
                <th role="rowheader" scope="row"><Button variant="link" onClick={()=>show({w:workspace,initial:"Overview"})}>{workspace.name}</Button></th>
                <AdminTableCell label="Owner">{workspace.ownerEmail || "—"}</AdminTableCell>
                <AdminTableCell label="Status"><Status value={workspace.archivedFrom?"archived":workspace.status} /></AdminTableCell>
                <AdminTableCell label="Plan"><select aria-label={`Plan for ${workspace.name}`} value={workspace.plan} disabled={!!savingId} onChange={(event) => void setPlan(workspace, event.target.value as PlanTier["key"])}>{plans.map((plan) => <option key={plan.key} value={plan.key}>{plan.name}</option>)}</select></AdminTableCell>
                <AdminTableCell label="Usage">{workspace.usage.activeMembers} / {plans.find(p=>p.key===workspace.plan)?.teamMembers} team · {workspace.usage.activeProducts} products</AdminTableCell>
                <AdminTableCell label="Created"><time dateTime={workspace.createdAt}>{formatDate(workspace.createdAt)}</time></AdminTableCell>
                <AdminTableCell label="Actions"><Button variant="outline" onClick={()=>show({w:workspace,initial:"Danger Zone"})}>Access</Button></AdminTableCell>
              </tr>)}
            </tbody></table>
            {!workspaces.length && !error && <p className="platform-admin-empty">{search ? "No workspaces match your search." : "No workspaces found."}</p>}
          </section>}
          {section === "Users" && <section className="platform-admin-card platform-admin-table-wrap" aria-label="User list" tabIndex={0}>
            <table role="table"><thead><tr><th scope="col">User</th><th scope="col">Status</th><th scope="col">Workspaces</th><th scope="col">Last login</th><th scope="col">Failed logins / 30 days</th><th scope="col">Active sessions</th></tr></thead><tbody role="rowgroup">
              {users.slice(0, pageSize).map((user) => <tr role="row" key={user.id}>
                <th role="rowheader" scope="row"><strong>{user.name||user.email}</strong>{user.name&&<small>{user.email}</small>}<small>{user.googleConnected ? "Google connected" : "Password sign-in"}</small></th>
                <AdminTableCell label="Status"><Status value={user.status} /></AdminTableCell>
                <AdminTableCell label="Workspaces">{user.memberships.map((membership) => `${membership.workspace} · ${membership.role.replaceAll("_", " ")}`).join(", ") || "No active workspace"}</AdminTableCell>
                <AdminTableCell label="Last login">{formatDate(user.lastLogin)}</AdminTableCell>
                <AdminTableCell label="Failed logins / 30 days">{user.failedLogins30d}</AdminTableCell>
                <AdminTableCell label="Active sessions">{user.activeSessions}{!user.privileged&&<div><Button disabled={!!savingId||!user.activeSessions} variant="link" onClick={()=>void manageUser(user,true)}>Revoke sessions</Button>{!user.googleConnected&&<Button variant="link" disabled={!!savingId} onClick={()=>void manageUser(user,false)}>Send reset link</Button>}</div>}</AdminTableCell>
              </tr>)}
            </tbody></table>
            {!users.length && !error && <p className="platform-admin-empty">{search ? "No users match your search." : "No users found."}</p>}
          </section>}
          {section === "Payments" && <>
            {paymentSummary && <div className="platform-admin-metrics platform-admin-payment-metrics" aria-label="All-time plan payment totals">
              <div className="platform-admin-card platform-admin-metric"><span><CreditCard size={17} />Gross captured, before refunds</span><strong>{paymentMoney(Number(paymentSummary.captured_amount), "INR")}</strong></div>
              <div className="platform-admin-card platform-admin-metric"><span>Paid payments</span><strong>{paymentSummary.paid_count.toLocaleString("en-IN")}</strong></div>
              <div className="platform-admin-card platform-admin-metric"><span>Pending payments</span><strong>{paymentSummary.pending_count.toLocaleString("en-IN")}</strong></div>
              <div className="platform-admin-card platform-admin-metric"><span>Refunded payments</span><strong>{paymentSummary.refunded_count.toLocaleString("en-IN")}</strong></div>
            </div>}
            <section className="platform-admin-card platform-admin-table-wrap" aria-label="StockSpace plan payments" tabIndex={0}>
              <table role="table"><thead><tr><th scope="col">Workspace</th><th scope="col">Owner</th><th scope="col">Plan</th><th scope="col">Amount</th><th scope="col">Status</th><th scope="col">Created</th><th scope="col">Paid</th><th scope="col">Razorpay IDs</th></tr></thead><tbody role="rowgroup">
                {payments.slice(0, pageSize).map((payment) => <tr role="row" key={payment.id}>
                  <th role="rowheader" scope="row"><strong>{payment.workspace}</strong><small>{payment.tenant_id}</small></th>
                  <AdminTableCell label="Owner">{payment.owner_email || "No active owner"}</AdminTableCell>
                  <AdminTableCell label="Plan">{planLabels[payment.plan_key]}</AdminTableCell>
                  <AdminTableCell label="Amount">{paymentMoney(payment.amount, payment.currency)}</AdminTableCell>
                  <AdminTableCell label="Status"><Status value={payment.status} /></AdminTableCell>
                  <AdminTableCell label="Created"><time dateTime={payment.created_at}>{formatDate(payment.created_at)}</time></AdminTableCell>
                  <AdminTableCell label="Paid"><time dateTime={payment.paid_at || undefined}>{formatDate(payment.paid_at)}</time></AdminTableCell>
                  <AdminTableCell label="Razorpay IDs"><span className="platform-admin-payment-ids"><small>Order: {payment.razorpay_order_id}</small><small>Payment: {payment.razorpay_payment_id || "Pending"}</small></span></AdminTableCell>
                </tr>)}
              </tbody></table>
              {!payments.length && !error && <p className="platform-admin-empty">{search || status || paymentFrom || paymentTo ? "No payments match these filters." : "No plan payments recorded yet."}</p>}
            </section>
          </>}
          {section === "Plans" && <div className="platform-admin-plan-grid">
            {plans.map((plan) => <article className="platform-admin-card" key={plan.key}><h2>{plan.name}</h2>
              <strong className="platform-admin-price">{money(plan.monthlyPrice)}{plan.monthlyPrice > 0 && <small> / month</small>}</strong>
              {plan.monthlyPrice > 0 && <p>{money(plan.annualPrice)} per year · before GST</p>}
              <dl className="platform-admin-distribution"><div><dt>Team members</dt><dd>{plan.teamMembers}</dd></div><div><dt>Active products</dt><dd>{plan.activeProducts?.toLocaleString("en-IN") ?? "Unlimited"}</dd></div><div><dt>Monthly invoices</dt><dd>{plan.monthlyInvoices?.toLocaleString("en-IN") ?? "Unlimited"}</dd></div><div><dt>Branches</dt><dd>{plan.branches}</dd></div><div><dt>Warehouses</dt><dd>{plan.warehouses}</dd></div></dl>
            </article>)}
          </div>}
          {section === "Upgrade requests" && <RequestList requests={requests.slice(0, pageSize)} notes={notes} setNotes={setNotes} savingId={savingId} onUpdate={updateRequest} />}
          {section === "Admin activity" && <section className="platform-admin-card platform-admin-table-wrap" aria-label="Admin activity log" tabIndex={0}>
            <table role="table"><thead><tr><th scope="col">Action</th><th scope="col">Workspace</th><th scope="col">Admin</th><th scope="col">Date</th><th scope="col">Details</th></tr></thead><tbody role="rowgroup">
              {events.slice(0, pageSize).map((event) => <tr role="row" key={event.id}>
                <th role="rowheader" scope="row"><strong>{event.action.replace(/[._]/g, " ")}</strong></th>
                <AdminTableCell label="Workspace">{event.workspace || "Platform"}</AdminTableCell>
                <AdminTableCell label="Admin">{event.admin_email}</AdminTableCell>
                <AdminTableCell label="Date">{formatDate(event.occurred_at)}</AdminTableCell>
                <AdminTableCell label="Details">{Object.keys(event.details).length ? <details className="platform-admin-audit-details"><summary>View details</summary><dl>{Object.entries(event.details).map(([key, value]) => <div key={key}><dt>{key.replaceAll("_", " ")}</dt><dd>{value != null && typeof value === "object" ? JSON.stringify(value) : String(value ?? "—")}</dd></div>)}</dl></details> : "—"}</AdminTableCell>
              </tr>)}
            </tbody></table>
            {!events.length && !error && <p className="platform-admin-empty">No admin activity yet.</p>}
          </section>}
          {(rowCount > 0 || offset > 0) && <nav className="platform-admin-pagination" aria-label="Results pages">
            <span role="status">{rowCount ? `${offset + 1}–${offset + Math.min(rowCount, pageSize)} shown` : "No results on this page"}</span>
            <Button type="button" variant="ghost" disabled={offset === 0} onClick={() => { setOffset(offset - pageSize); setLoading(true); }}><ChevronLeft size={16} />Previous</Button>
            <Button type="button" variant="ghost" disabled={!hasNextPage || offset >= 100000} onClick={() => { setOffset(offset + pageSize); setLoading(true); }}>Next<ChevronRight size={16} /></Button>
          </nav>}
        </>}
      </div>
    </main>
  </div>;
}

function AdminTableCell({ label, children }: { label: string; children: ReactNode }) {
  return <td role="cell"><span className="platform-admin-cell-label" aria-hidden="true">{label}</span>{children}</td>;
}

function Status({ value }: { value: string }) {
  return <span className={`platform-status status-${value}`}>{value === "suspended" ? "inactive" : value.replaceAll("_", " ")}</span>;
}

function RequestList({ requests, notes, setNotes, savingId, onUpdate }: { requests: UpgradeRequest[]; notes: Record<string, string>; setNotes: (next: (current: Record<string, string>) => Record<string, string>) => void; savingId: string; onUpdate: (request: UpgradeRequest, status: UpgradeRequest["status"]) => void }) {
  if (!requests.length) return <p className="platform-admin-card platform-admin-empty">No upgrade requests match this view.</p>;
  return <div className="platform-request-list">{requests.map((request) => <details className="platform-request platform-admin-card" key={request.id}>
    <summary><span className="platform-request-icon"><ClipboardList size={20} /></span><span><strong>{request.workspace}</strong><small>{request.requester} · {formatDate(request.createdAt)}</small></span><span className="platform-request-plan">{planLabels[request.currentPlan]} → {planLabels[request.requestedPlan]}</span><Status value={request.status} /><ChevronRight className="platform-request-chevron" size={18} aria-hidden="true" /></summary>
    <div className="platform-request-body">
      {request.message && <blockquote>{request.message}</blockquote>}
      <ul className="platform-request-usage"><li>{request.usage.activeMembers} team members</li><li>{request.usage.activeProducts.toLocaleString("en-IN")} products</li><li>{request.usage.invoicesThisMonth.toLocaleString("en-IN")} invoices this month</li><li>{request.usage.activeBranches} branches · {request.usage.activeWarehouses} warehouses</li></ul>
      {statusNext[request.status].length ? <>
        <label className="platform-admin-note-label">Internal note<textarea maxLength={2000} value={notes[request.id] ?? request.adminNotes} onChange={(event) => setNotes((current) => ({ ...current, [request.id]: event.target.value }))} /></label>
        <div className="platform-request-actions">{statusNext[request.status].map((next) => <Button key={next} type="button" variant={next === "closed" ? "ghost" : "primary"} disabled={!!savingId} onClick={() => onUpdate(request, next)}>{savingId === request.id ? "Saving…" : next === "upgraded" ? "Assign requested plan" : next === "offer_sent" ? "Mark offer sent" : next === "contacted" ? "Mark contacted" : "Close request"}</Button>)}</div>
      </> : request.adminNotes && <p><strong>Internal note</strong> {request.adminNotes}</p>}
    </div>
  </details>)}</div>;
}
