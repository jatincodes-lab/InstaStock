import { ContentSkeleton, WorkspaceSkeleton } from "./components/ui/skeleton";
import { useEffect, useState, type FormEvent } from "react";
import { Activity, ArrowUpRight, Building2, CreditCard, LogOut, RefreshCw, Users } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { AuthError, createAuthClient, type PlatformAdminUser, type PlatformAdminWorkspace, type PlanTier, type UpgradeRequest } from "./lib/auth.mjs";
import "./platform-admin.css";

const auth = createAuthClient();
type Section = "Overview" | "Workspaces" | "Users" | "Plans" | "Upgrade requests" | "Admin activity";
const sections: Array<{ name: Section; icon: typeof Building2 }> = [
  { name: "Overview", icon: Activity }, { name: "Workspaces", icon: Building2 }, { name: "Users", icon: Users },
  { name: "Plans", icon: CreditCard }, { name: "Upgrade requests", icon: ArrowUpRight }, { name: "Admin activity", icon: RefreshCw },
];
const planLabels: Record<string, string> = { free: "Free", starter: "Starter", business: "Business" };
const statusNext: Record<UpgradeRequest["status"], UpgradeRequest["status"][]> = { new: ["contacted", "closed"], contacted: ["offer_sent", "upgraded", "closed"], offer_sent: ["upgraded", "closed"], upgraded: [], closed: [] };
const money = (value: number) => value === 0 ? "Free" : `₹${value.toLocaleString("en-IN")}`;
const formatDate = (value: string | null) => value ? new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "Never";

export default function PlatformAdmin() {
  const [admin, setAdmin] = useState<{ id: string; email: string } | null>(null);
  const [checking, setChecking] = useState(true); const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState(""); const [pending, setPending] = useState(false);
  const [section, setSection] = useState<Section>("Overview"); const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(false); const [error, setError] = useState(""); const [search, setSearch] = useState(""); const [status, setStatus] = useState("");
  const [overview, setOverview] = useState<Record<string, number> | null>(null);
  const [workspaces, setWorkspaces] = useState<PlatformAdminWorkspace[]>([]); const [users, setUsers] = useState<PlatformAdminUser[]>([]);
  const [plans, setPlans] = useState<PlanTier[]>([]); const [requests, setRequests] = useState<UpgradeRequest[]>([]);
  const [events, setEvents] = useState<Array<{ id: string; admin_email: string; workspace: string | null; action: string; entity_type: string; details: Record<string, unknown>; occurred_at: string }>>([]);
  const [notes, setNotes] = useState<Record<string, string>>({}); const [savingId, setSavingId] = useState("");

  useEffect(() => { let active = true; auth.platformAdminSession().then((value) => { if (active) setAdmin(value); }).catch(() => {}).finally(() => { if (active) setChecking(false); }); return () => { active = false; }; }, []);

  useEffect(() => {
    if (!admin) return;
    let active = true; setLoading(true); setError("");
    const filters = { q: search.trim(), status, limit: 50, offset: 0 };
    const task = async () => {
      try {
        if (section === "Overview") {
          const [summary, latest, tiers] = await Promise.all([auth.platformAdminOverview(), auth.platformAdminUpgradeRequests({ limit: 6 }), auth.platformAdminPlans()]);
          if (active) { setOverview(summary); setRequests(latest); setPlans(tiers); }
        } else if (section === "Workspaces") {
          const [value, tiers] = await Promise.all([auth.platformAdminWorkspaces(filters), auth.platformAdminPlans()]); if (active) { setWorkspaces(value); setPlans(tiers); }
        } else if (section === "Users") {
          const value = await auth.platformAdminUsers(filters); if (active) setUsers(value);
        } else if (section === "Plans") {
          const value = await auth.platformAdminPlans(); if (active) setPlans(value);
        } else if (section === "Upgrade requests") {
          const value = await auth.platformAdminUpgradeRequests(filters); if (active) setRequests(value);
        } else {
          const value = await auth.platformAdminActivity({ limit: 100 }); if (active) setEvents(value);
        }
      } catch { if (active) setError("Could not load this section. Refresh and try again."); }
      finally { if (active) setLoading(false); }
    };
    void task(); return () => { active = false; };
  }, [admin, section, reload, search, status]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setPending(true); setLoginError("");
    try { await auth.login(email.trim(), password); const value = await auth.platformAdminSession(); setAdmin(value); setPassword(""); }
    catch (cause) {
      try { await auth.logout(); } catch { /* Keep the sign-in message if the session could not be cleared. */ }
      setLoginError(cause instanceof AuthError && cause.code === "invalid_credentials" ? "Email or password is incorrect." : "This account cannot access the platform admin portal.");
    } finally { setPending(false); }
  }

  async function signOut() { try { await auth.logout(); } finally { setAdmin(null); setSection("Overview"); } }

  async function updateRequest(item: UpgradeRequest, next: UpgradeRequest["status"]) {
    if (next === "upgraded" && !window.confirm(`Assign the ${planLabels[item.requestedPlan]} plan to ${item.workspace}?`)) return;
    setSavingId(item.id); setError("");
    try { await auth.platformAdminUpdateUpgradeRequest(item.id, next, notes[item.id] ?? item.adminNotes); setReload((value) => value + 1); }
    catch { setError("Could not update this request. Refresh and try again."); }
    finally { setSavingId(""); }
  }

  async function setPlan(workspace: PlatformAdminWorkspace, planKey: PlanTier["key"]) {
    if (workspace.plan === planKey || !window.confirm(`Change ${workspace.name} from ${planLabels[workspace.plan]} to ${planLabels[planKey]}?`)) return;
    setSavingId(workspace.id); setError("");
    try { await auth.platformAdminSetPlan(workspace.id, planKey); setReload((value) => value + 1); }
    catch { setError("Could not change the workspace plan. Refresh and try again."); }
    finally { setSavingId(""); }
  }

  if (checking) return <WorkspaceSkeleton label="Checking platform access" />;
  if (!admin) return <main className="platform-admin-login"><section className="platform-admin-login-card"><a className="platform-admin-brand" href="/">StockSpace<span>.</span></a><p className="platform-admin-eyebrow">RESTRICTED ACCESS</p><h1>Platform admin</h1><p>Sign in with an enabled platform admin account.</p><form onSubmit={(event) => void signIn(event)}><div><Label htmlFor="platform-admin-email">Email</Label><Input id="platform-admin-email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required /></div><div><Label htmlFor="platform-admin-password">Password</Label><Input id="platform-admin-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></div>{loginError && <p className="platform-admin-error" role="alert">{loginError}</p>}<Button type="submit" disabled={pending}>{pending ? "Signing in…" : "Sign in"}</Button></form></section></main>;

  return <main className="platform-admin-shell">
    <aside className="platform-admin-sidebar"><a className="platform-admin-brand" href="/">StockSpace<span>.</span></a><p className="platform-admin-eyebrow">PLATFORM</p><nav aria-label="Platform admin navigation">{sections.map(({ name, icon: Icon }) => <Button variant="unstyled" type="button" key={name} className={section === name ? "is-active" : ""} onClick={() => { setSection(name); setSearch(""); setStatus(""); }}><Icon size={17} />{name}{name === "Upgrade requests" && overview?.new_requests ? <span>{overview.new_requests}</span> : null}</Button>)}</nav><div className="platform-admin-account"><span>{admin.email.slice(0, 1).toUpperCase()}</span><div><strong>{admin.email}</strong><small>Platform admin</small></div><Button variant="unstyled" type="button" onClick={() => void signOut()} aria-label="Sign out"><LogOut size={16} /></Button></div></aside>
    <section className="platform-admin-main"><header className="platform-admin-topbar"><div><span>StockSpace</span><b>/</b><strong>{section}</strong></div><Button type="button" variant="ghost" onClick={() => setReload((value) => value + 1)} disabled={loading}><RefreshCw size={14} />Refresh</Button></header>
      <div className="platform-admin-content"><div className="platform-admin-title"><div><p className="platform-admin-eyebrow">SUPER ADMIN</p><h1>{section}</h1><p>Manage workspaces, plans, and upgrade interest.</p></div>{["Workspaces", "Users", "Upgrade requests"].includes(section) && <Input aria-label={`Search ${section.toLowerCase()}`} placeholder={section === "Users" ? "Search email" : "Search business or email"} value={search} onChange={(event) => setSearch(event.target.value)} />}</div>
        {error && <p className="platform-admin-error" role="alert">{error}</p>}{loading && <ContentSkeleton label="Loading" layout="table" rows={5} />}
        {section === "Overview" && overview && <>
          <div className="platform-admin-metrics">{[["Workspaces", overview.workspaces], ["Active workspaces", overview.active_workspaces], ["Active users", overview.active_users], ["Open upgrade requests", overview.open_requests]].map(([label, value]) => <article className="platform-admin-card" key={label}><span>{label}</span><strong>{Number(value).toLocaleString("en-IN")}</strong></article>)}</div>
          <section className="platform-admin-card platform-admin-plan-summary"><div><h2>Plan distribution</h2><p>Current workspace assignments</p></div><div>{[["Free", overview.free_workspaces], ["Starter", overview.starter_workspaces], ["Business", overview.business_workspaces]].map(([name, value]) => <span key={name}>{name}<strong>{Number(value).toLocaleString("en-IN")}</strong></span>)}</div></section>
          <section className="platform-admin-card"><div className="platform-admin-section-head"><div><h2>Recent upgrade requests</h2><p>{overview.new_requests} new requests need attention.</p></div><Button type="button" variant="ghost" onClick={() => setSection("Upgrade requests")}>View requests<ArrowUpRight size={14} /></Button></div><RequestList requests={requests.slice(0, 6)} notes={notes} setNotes={setNotes} savingId={savingId} onUpdate={updateRequest} /></section>
        </>}
        {section === "Workspaces" && <section className="platform-admin-card platform-admin-table-wrap"><table><thead><tr><th>Workspace</th><th>Owner</th><th>Status</th><th>Plan</th><th>Usage</th><th>Joined</th></tr></thead><tbody>{workspaces.map((workspace) => <tr key={workspace.id}><td><strong>{workspace.name}</strong><small>{workspace.id}</small></td><td>{workspace.ownerEmail || "—"}</td><td><span className={`platform-status status-${workspace.status}`}>{workspace.status}</span></td><td><select aria-label={`Plan for ${workspace.name}`} value={workspace.plan} disabled={savingId === workspace.id} onChange={(event) => void setPlan(workspace, event.target.value as PlanTier["key"])}>{plans.map((plan) => <option key={plan.key} value={plan.key}>{plan.name}</option>)}</select></td><td>{workspace.usage.activeMembers} team · {workspace.usage.activeProducts} products</td><td>{formatDate(workspace.createdAt)}</td></tr>)}</tbody></table>{!workspaces.length && !loading && <p className="platform-admin-empty">No workspaces found.</p>}</section>}
        {section === "Users" && <section className="platform-admin-card platform-admin-table-wrap"><table><thead><tr><th>User</th><th>Status</th><th>Workspaces</th><th>Last login</th><th>Failed logins / 30d</th><th>Active sessions</th></tr></thead><tbody>{users.map((user) => <tr key={user.id}><td><strong>{user.email}</strong><small>{user.googleConnected ? "Password + Google sign-in" : "Password sign-in"}</small></td><td><span className={`platform-status status-${user.status}`}>{user.status}</span></td><td>{user.memberships.map((membership) => `${membership.workspace} · ${membership.role.replaceAll("_", " ")}`).join(", ") || "No active workspace"}</td><td>{formatDate(user.lastLogin)}</td><td>{user.failedLogins30d}</td><td>{user.activeSessions}</td></tr>)}</tbody></table>{!users.length && !loading && <p className="platform-admin-empty">No users found.</p>}</section>}
        {section === "Plans" && <div className="platform-admin-plan-grid">{plans.map((plan) => <article className="platform-admin-card" key={plan.key}><p className="platform-admin-eyebrow">{plan.key === "business" ? "POPULAR" : "PLAN"}</p><h2>{plan.name}</h2><strong className="platform-admin-price">{money(plan.monthlyPrice)}<small>{plan.monthlyPrice ? " / month" : " forever"}</small></strong><p>{plan.monthlyPrice ? `${money(plan.annualPrice)} per year · before GST` : "For shops getting started"}</p><ul><li>{plan.teamMembers} team members</li><li>{plan.activeProducts === null ? "Unlimited" : plan.activeProducts.toLocaleString("en-IN")} active products</li><li>{plan.monthlyInvoices === null ? "Unlimited" : plan.monthlyInvoices.toLocaleString("en-IN")} invoices / month</li><li>{plan.branches} branches · {plan.warehouses} warehouses</li></ul></article>)}</div>}
        {section === "Upgrade requests" && <section className="platform-admin-card"><div className="platform-admin-request-filters"><label>Status<select value={status} onChange={(event) => setStatus(event.target.value)}><option value="">All statuses</option>{["new", "contacted", "offer_sent", "upgraded", "closed"].map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}</select></label><span>{requests.length} requests</span></div><RequestList requests={requests} notes={notes} setNotes={setNotes} savingId={savingId} onUpdate={updateRequest} /></section>}
        {section === "Admin activity" && <section className="platform-admin-card platform-admin-table-wrap"><table><thead><tr><th>Admin</th><th>Action</th><th>Workspace</th><th>Details</th><th>Date</th></tr></thead><tbody>{events.map((event) => <tr key={event.id}><td>{event.admin_email}</td><td>{event.action.replaceAll(".", " ")}</td><td>{event.workspace || "Platform"}</td><td>{JSON.stringify(event.details)}</td><td>{formatDate(event.occurred_at)}</td></tr>)}</tbody></table>{!events.length && !loading && <p className="platform-admin-empty">No admin activity yet.</p>}</section>}
      </div>
    </section>
  </main>;
}

function RequestList({ requests, notes, setNotes, savingId, onUpdate }: { requests: UpgradeRequest[]; notes: Record<string, string>; setNotes: (next: Record<string, string> | ((current: Record<string, string>) => Record<string, string>)) => void; savingId: string; onUpdate: (request: UpgradeRequest, status: UpgradeRequest["status"]) => void }) {
  if (!requests.length) return <p className="platform-admin-empty">No upgrade requests yet.</p>;
  return <div className="platform-request-list">{requests.map((request) => <article className="platform-request" key={request.id}><div className="platform-request-head"><div><p className="platform-admin-eyebrow">{request.workspace}</p><h3>{planLabels[request.currentPlan]} <span>→</span> {planLabels[request.requestedPlan]}</h3><p>{request.requester} · {formatDate(request.createdAt)}</p></div><span className={`platform-status status-${request.status}`}>{request.status.replaceAll("_", " ")}</span></div>{request.message && <blockquote>{request.message}</blockquote>}<div className="platform-request-usage"><span>{request.usage.activeMembers} team members</span><span>{request.usage.activeProducts.toLocaleString("en-IN")} products</span><span>{request.usage.invoicesThisMonth.toLocaleString("en-IN")} invoices this month</span><span>{request.usage.activeBranches} branches · {request.usage.activeWarehouses} warehouses</span></div>{!(["closed", "upgraded"].includes(request.status)) && <><label className="platform-admin-note-label">Internal note<textarea maxLength={2000} value={notes[request.id] ?? request.adminNotes} onChange={(event) => setNotes((current) => ({ ...current, [request.id]: event.target.value }))} /></label><div className="platform-request-actions">{statusNext[request.status].map((next) => <Button key={next} type="button" variant={next === "upgraded" ? "primary" : "ghost"} disabled={savingId === request.id} onClick={() => onUpdate(request, next)}>{savingId === request.id ? "Saving…" : next === "upgraded" ? "Mark upgraded" : next === "offer_sent" ? "Mark offer sent" : next === "contacted" ? "Mark contacted" : "Close request"}</Button>)}</div></>}</article>)}</div>;
}
