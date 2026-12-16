import { ContentSkeleton } from "./components/ui/skeleton";
import { usePlanLimits } from "./PlanLimits";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Check, KeyRound, Mail, MailPlus, PencilLine, Plus, RefreshCw, Search, ShieldCheck, Trash2, Users, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "./components/ui/drawer";
import { useConfirmDialog } from "./components/ConfirmDialog";
import { AuthError, createAuthClient, type TeamInvitation, type TeamMember, type TeamRole } from "./lib/auth.mjs";
import "./team-management.css";

const auth = createAuthClient();
const permissionGroups: Array<{ title: string; items: Array<[string, string]> }> = [
  { title: "Inventory", items: [["catalog.read", "Products and categories"], ["catalog.manage", "Manage products"], ["stock.read", "Stock and opening quantities"], ["adjustments.post", "Adjust stock"], ["transfers.create", "Create transfers"], ["transfers.ship", "Ship transfers"], ["transfers.receive", "Receive transfers"], ["counts.create", "Create stock counts"], ["counts.enter", "Enter counts"], ["counts.approve", "Approve counts"]] },
  { title: "Purchases", items: [["purchases.read", "View purchases"], ["purchases.create", "Create purchases"], ["purchases.confirm", "Confirm purchases"], ["purchases.cost.manage", "View and enter costs"], ["receipts.post", "Post receipts"], ["supplier_returns.post", "Post supplier returns"], ["supplier_returns.reverse", "Reverse supplier returns"]] },
  { title: "Sales", items: [["sales.read", "View sales"], ["sales.create", "Create sales"], ["sales.confirm", "Confirm sales"], ["dispatches.post", "Dispatch orders"], ["invoices.read", "View invoices"], ["invoices.issue", "Issue invoices"], ["payments.record", "Record and reverse payments"], ["customer_returns.post", "Post customer returns"], ["customer_returns.reverse", "Reverse customer returns"]] },
  { title: "Contacts and reports", items: [["contacts.read", "View customers and suppliers"], ["contacts.manage", "Manage contacts"], ["reports.read", "View reports"], ["reports.cost.read", "View inventory costs in reports"], ["exports.create", "Export reports"]] },
  { title: "Workspace", items: [["locations.read", "View branches and warehouses"], ["locations.manage", "Manage locations"], ["settings.manage", "Manage invoice and sales settings"], ["members.read", "View team members"]] },
];
const prerequisites: Record<string, string> = {
  "catalog.manage": "catalog.read", "contacts.manage": "contacts.read", "purchases.create": "purchases.read", "purchases.confirm": "purchases.read", "purchases.cost.manage": "purchases.read", "receipts.post": "purchases.read",
  "sales.create": "sales.read", "sales.confirm": "sales.read", "dispatches.post": "sales.read", "invoices.read": "sales.read", "invoices.issue": "sales.read", "payments.record": "sales.read",
  "transfers.create": "stock.read", "transfers.ship": "stock.read", "transfers.receive": "stock.read", "counts.create": "stock.read", "counts.enter": "stock.read", "counts.approve": "stock.read", "adjustments.post": "stock.read",
  "reports.cost.read": "reports.read", "exports.create": "reports.read", "locations.manage": "locations.read",
};
const roleDescriptions: Record<string, string> = {
  branch_manager: "Manage daily operations within assigned locations.",
  warehouse_operator: "Handle stock counts, transfers, and adjustments.",
  sales_staff: "Create and process customer orders and invoices.",
  purchasing_staff: "Create purchase orders and record receipts.",
  viewer: "View the workspace pages you assign.",
};

type Location = { id: string; name: string; warehouses: Array<{ id: string; name: string }> };
type TeamData = { members: TeamMember[]; roles: TeamRole[]; permissions: Array<{ key: string; description: string }>; canManage: boolean };
type MemberDraft = { member: TeamMember; role: string; status: "active" | "suspended"; branches: string[]; warehouses: string[] };
type TeamTab = "members" | "roles" | "invitations";

function readableError(error: unknown) {
  if (!(error instanceof AuthError)) return "Something went wrong. Please try again.";
  const messages: Record<string, string> = {
    account_exists: "This email already has a StockSpace account. Invite it here without changing its password.",
    invitation_exists: "A pending invitation already exists for this email. Resend or revoke it in Invitations.",
    membership_exists: "This person is already a member of this workspace.",
    membership_removed: "This account was removed from this workspace. Restore it from the Members list.",
    protected_member: "Owner, administrator, and your own access are protected.",
    location_scope_required: "Choose at least one branch or warehouse for this role.",
    invalid_location_scope: "A selected location is no longer active. Refresh and choose again.",
    email_delivery_unavailable: "Email delivery is unavailable. The member was not created.",
    forbidden: "Your role cannot perform this action.",
    rate_limited: "Too many changes were attempted. Wait a little and try again.",
    password_unchanged: "Choose a password different from the initial password.",
    permission_dependency: "Enable the page permission before enabling one of its actions.",
  };
  return messages[error.code] || "The request could not be completed. Please try again.";
}

function toggle(values: string[], value: string) {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

function LocationScopes({ locations, branches, warehouses, onBranches, onWarehouses }: {
  locations: Location[]; branches: string[]; warehouses: string[];
  onBranches: (value: string[]) => void; onWarehouses: (value: string[]) => void;
}) {
  return <fieldset className="team-scope-field"><legend>Branch and warehouse access <span aria-hidden="true">*</span></legend>
    <p>Choose at least one. Branch access includes its warehouses.</p>
    {locations.length ? <div className="team-scope-grid">{locations.map((branch) => <div className="team-scope-branch" key={branch.id}>
      <label className="team-scope-branch-option"><input type="checkbox" checked={branches.includes(branch.id)} onChange={() => onBranches(toggle(branches, branch.id))} /><span>{branch.name}</span><small>All warehouses</small></label>
      {branch.warehouses.map((warehouse) => <label className="team-scope-warehouse" key={warehouse.id}><input type="checkbox" checked={warehouses.includes(warehouse.id)} onChange={() => onWarehouses(toggle(warehouses, warehouse.id))} />{warehouse.name}</label>)}
    </div>)}</div> : <p className="team-scope-empty">No active locations are available for this workspace.</p>}
  </fieldset>;
}

function generatedPassword() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function scopeLabel(member: TeamMember, locations: Location[]) {
  const assigned = [
    ...member.branches.map((id) => locations.find((branch) => branch.id === id)?.name).filter((name): name is string => Boolean(name)),
    ...member.warehouses.map((id) => locations.flatMap((branch) => branch.warehouses).find((warehouse) => warehouse.id === id)?.name).filter((name): name is string => Boolean(name)),
  ];
  return assigned.length ? assigned.join(", ") : member.role === "tenant_owner" || member.role === "administrator" ? "All locations" : "No active location";
}

export default function TeamManagement({ tenantId, locations }: { tenantId: string; locations: Location[] }) {
  const { blocked } = usePlanLimits();
  const { confirm } = useConfirmDialog();
  const [data, setData] = useState<TeamData | null>(null);
  const [invitations, setInvitations] = useState<TeamInvitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [activeTab, setActiveTab] = useState<TeamTab>("members");
  const [createOpen, setCreateOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchToggleRef = useRef<HTMLButtonElement>(null);
  const [fallbackInvite, setFallbackInvite] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", mobile: "", password: "", role: "viewer", branches: [] as string[], warehouses: [] as string[] });
  const [selectedRole, setSelectedRole] = useState("");
  const [savedRolePermissions, setSavedRolePermissions] = useState<Record<string, string[]>>({});
  const [editing, setEditing] = useState<MemberDraft | null>(null);

  const reload = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [team, inviteRows] = await Promise.all([auth.team(tenantId), auth.invitations(tenantId)]);
      setData(team); setInvitations(inviteRows);
      setSavedRolePermissions(Object.fromEntries(team.roles.map((role) => [role.key, [...role.permissions].sort()])));
      setSelectedRole((current) => team.roles.some((role) => role.key === current) ? current : team.roles[0]?.key || "tenant_owner");
      setForm((current) => ({ ...current, role: team.roles.some((role) => role.key === current.role) ? current.role : team.roles[0]?.key || "" }));
    } catch (caught) { setError(readableError(caught)); }
    finally { setLoading(false); }
  }, [tenantId]);

  useEffect(() => { void reload(); }, [reload]);
  const roleRows = useMemo(() => data ? [
    ...data.roles,
    { key: "tenant_owner", name: "Owner", permissions: [...data.permissions.map((permission) => permission.key), "members.manage", "ownership.transfer"].sort(), protected: true },
  ] : [], [data]);
  const currentRole = useMemo(() => roleRows.find((role) => role.key === selectedRole), [roleRows, selectedRole]);
  const hasRoleChanges = Boolean(currentRole && !currentRole.protected && JSON.stringify([...currentRole.permissions].sort()) !== JSON.stringify(savedRolePermissions[currentRole.key] || []));
  const visibleMembers = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return data?.members || [];
    return (data?.members || []).filter((member) => `${member.name} ${member.email} ${member.mobile || ""}`.toLowerCase().includes(query));
  }, [data, search]);
  const selectedFormRole = data?.roles.find((role) => role.key === form.role);

  function closeCreate() {
    if (busy === "create" || busy === "invite") return;
    setCreateOpen(false); setFallbackInvite(false);
    setForm((current) => ({ ...current, password: "" }));
  }

  async function submitMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.role) { setError("Choose a role before creating the account."); return; }
    setBusy("create"); setError(""); setMessage(""); setFallbackInvite(false);
    try {
      await auth.createTeamMember(tenantId, form);
      setMessage(`Created ${form.name}. Share the initial password securely; they must replace it at first sign-in.`);
      setForm((current) => ({ ...current, name: "", email: "", mobile: "", password: "", branches: [], warehouses: [] }));
      setCreateOpen(false);
      await reload();
    } catch (caught) {
      setError(readableError(caught));
      setFallbackInvite(caught instanceof AuthError && caught.code === "account_exists");
    } finally { setBusy(""); }
  }

  async function inviteExisting() {
    setBusy("invite"); setError(""); setMessage("");
    try {
      await auth.createInvitation(tenantId, { email: form.email, role: form.role, branches: form.branches, warehouses: form.warehouses });
      setMessage(`Invitation sent to ${form.email}. Their existing password stays unchanged.`);
      setFallbackInvite(false);
      setForm((current) => ({ ...current, password: "" }));
      setCreateOpen(false);
      await reload();
    } catch (caught) { setError(readableError(caught)); }
    finally { setBusy(""); }
  }

  function updateRolePermissions(keys: string[]) {
    if (!currentRole || currentRole.protected) return;
    setData((current) => current ? { ...current, roles: current.roles.map((role) => role.key === currentRole.key ? { ...role, permissions: [...new Set(keys)].sort() } : role) } : current);
  }

  function togglePermission(permission: string, enabled: boolean) {
    if (!currentRole || currentRole.protected) return;
    const next = new Set(currentRole.permissions);
    if (enabled) {
      next.add(permission);
      if (prerequisites[permission]) next.add(prerequisites[permission]);
    } else {
      next.delete(permission);
      for (const [dependent, prerequisite] of Object.entries(prerequisites)) if (prerequisite === permission) next.delete(dependent);
    }
    updateRolePermissions([...next]);
  }

  function togglePermissionGroup(items: Array<[string, string]>) {
    if (!currentRole || currentRole.protected) return;
    const keys = items.map(([key]) => key);
    const allSelected = keys.every((key) => currentRole.permissions.includes(key));
    const next = new Set(currentRole.permissions);
    if (allSelected) {
      for (const key of keys) {
        next.delete(key);
        for (const [dependent, prerequisite] of Object.entries(prerequisites)) if (prerequisite === key) next.delete(dependent);
      }
    } else {
      for (const key of keys) {
        next.add(key);
        if (prerequisites[key]) next.add(prerequisites[key]);
      }
    }
    updateRolePermissions([...next]);
  }

  async function saveRole() {
    if (!currentRole || currentRole.protected || !hasRoleChanges) return;
    setBusy("role"); setError(""); setMessage("");
    try {
      const saved = await auth.updateRolePermissions(tenantId, currentRole.key, currentRole.permissions);
      setData((current) => current ? { ...current, roles: current.roles.map((role) => role.key === saved.key ? saved : role) } : current);
      setSavedRolePermissions((current) => ({ ...current, [saved.key]: [...saved.permissions].sort() }));
      setMessage(`${saved.name} access was updated and will apply on the next request.`);
    } catch (caught) { setError(readableError(caught)); await reload(); }
    finally { setBusy(""); }
  }

  function discardRoleChanges() {
    if (!currentRole || currentRole.protected) return;
    updateRolePermissions(savedRolePermissions[currentRole.key] || []);
  }

  function beginEdit(member: TeamMember) {
    setEditing({ member, role: member.role, status: member.status === "suspended" ? "suspended" : "active", branches: [...member.branches], warehouses: [...member.warehouses] });
  }

  async function saveMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!editing) return;
    setBusy(`member:${editing.member.id}`); setError(""); setMessage("");
    try {
      await auth.updateTeamMember(tenantId, editing.member.id, { role: editing.role, status: editing.status, branches: editing.branches, warehouses: editing.warehouses });
      setEditing(null); setMessage(editing.member.status === "removed" ? `Restored workspace access for ${editing.member.name}.` : `Access updated for ${editing.member.name}.`); await reload();
    } catch (caught) { setError(readableError(caught)); }
    finally { setBusy(""); }
  }

  async function removeMember(member: TeamMember) {
    if (!await confirm({
      title: `Remove ${member.name} from this workspace?`,
      message: "They will lose access here immediately. Their activity history stays, and access can be restored later.",
      confirmLabel: "Remove member", danger: true,
    })) return;
    setBusy(`remove:${member.id}`); setError(""); setMessage("");
    try {
      await auth.removeTeamMember(tenantId, member.id);
      if (editing?.member.id === member.id) setEditing(null);
      setMessage(`${member.name} was removed from this workspace.`);
      await reload();
    } catch (caught) { setError(readableError(caught)); }
    finally { setBusy(""); }
  }

  async function inviteAction(invitation: TeamInvitation, action: "resend" | "revoke") {
    if (action === "revoke" && !await confirm({ title: "Revoke this invitation?", message: `The invitation for ${invitation.email} will stop working.`, confirmLabel: "Revoke invitation", danger: true })) return;
    setBusy(`${action}:${invitation.id}`); setError(""); setMessage("");
    try {
      await auth.invitationAction(tenantId, invitation.id, action);
      setMessage(action === "resend" ? `Invitation resent to ${invitation.email}.` : `Invitation for ${invitation.email} was revoked.`);
      await reload();
    } catch (caught) { setError(readableError(caught)); }
    finally { setBusy(""); }
  }

  if (loading && !data) return <ContentSkeleton label="Loading team and access" layout="list" rows={4} />;
  if (error && !data) return <section className="dash-card team-error" role="alert"><p>{error}</p><Button variant="ghost" onClick={() => void reload()}>Try again</Button></section>;
  if (!data) return null;

  const activeCount = data.members.filter((member) => member.status === "active").length;
  const canSeeAdminTabs = data.canManage;
  const currentTab = canSeeAdminTabs ? activeTab : "members";
  const searchLabel = mobileSearchOpen ? "Close member search" : "Search team members";
  const tabs: Array<{ key: TeamTab; label: string; count?: number }> = [
    { key: "members", label: "Members", count: data.members.length },
    ...(canSeeAdminTabs ? [{ key: "roles" as const, label: "Roles and access" }, { key: "invitations" as const, label: "Invitations", count: invitations.filter((item) => item.status === "pending").length }] : []),
  ];

  return <div className="team-management-page">
    <header className="team-page-heading">
      <div><p className="dash-eyebrow">WORKSPACE ACCESS</p><h1>Team</h1><p>Add staff and control what each person can use.</p></div>
      <div className="team-page-actions">
        <span className="team-count team-heading-count"><Users size={15} aria-hidden="true" /><strong>{activeCount}</strong> active</span>
        {currentTab === "members" && <Button ref={searchToggleRef} type="button" variant="outline" className="team-mobile-action team-search-toggle"
          aria-label={search.trim() ? `${searchLabel} (search active)` : searchLabel} title={searchLabel}
          aria-controls="team-member-search" aria-expanded={mobileSearchOpen} onClick={() => setMobileSearchOpen((open) => !open)}>
          {mobileSearchOpen ? <X size={17} aria-hidden="true" /> : <Search size={17} aria-hidden="true" />}
          {search.trim() && <span className="team-search-indicator" aria-hidden="true" />}
        </Button>}
        <Button type="button" variant="outline" className="team-mobile-action" aria-label="Refresh team" title="Refresh team" onClick={() => void reload()} disabled={loading || Boolean(busy)}>
          <RefreshCw size={17} aria-hidden="true" />
        </Button>
        {data.canManage && <Button id="team-add-member" type="button" aria-label="Add team member" title="Add team member" onClick={() => { if (!blocked("teamMembers")) { setError(""); setCreateOpen(true); } }}><Plus size={16} aria-hidden="true" /><span>Add team member</span></Button>}
      </div>
    </header>
    <nav className="team-tabs" aria-label="Team sections" role="tablist">{tabs.map((tab) => <Button variant="unstyled" key={tab.key} className="team-tab" type="button" role="tab" aria-selected={currentTab === tab.key} onClick={() => { setActiveTab(tab.key); setError(""); }}>{tab.label}{tab.count !== undefined && <span>{tab.count}</span>}</Button>)}</nav>
    {error && <p className="team-feedback is-error" role="alert">{error}</p>}{message && <p className="team-feedback" role="status">{message}</p>}

    {currentTab === "members" && <section className="team-tab-content" role="tabpanel" aria-label="Members">
      <div className={`team-list-toolbar${mobileSearchOpen ? " is-search-open" : ""}`}>
        <span className="team-count team-list-count"><Users size={15} aria-hidden="true" /><strong>{activeCount}</strong> active</span>
        <label id="team-member-search" className="team-search"><Search size={15} aria-hidden="true" /><Input type="search" aria-label="Search team members" placeholder="Search by name, email or mobile" value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => {
          if (event.key === "Escape" && mobileSearchOpen && searchToggleRef.current?.getClientRects().length) {
            event.preventDefault();
            setMobileSearchOpen(false);
            searchToggleRef.current.focus();
          }
        }} /></label>
        <Button variant="ghost" size="icon" aria-label="Refresh team" onClick={() => void reload()} disabled={Boolean(busy)}><RefreshCw size={15} /></Button>
      </div>
      <div className="team-table-wrap"><table className="team-table"><thead><tr><th>Member</th><th>Mobile</th><th>Role</th><th>Access</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{visibleMembers.map((member) => <Fragment key={member.id}>
          <tr className={`team-table-row ${member.status === "active" ? "" : `is-${member.status}`}`}>
            <td><div className="team-member-identity"><span className="team-member-avatar">{member.name.trim().charAt(0).toUpperCase()}</span><span><strong>{member.name}</strong><small>{member.email}</small></span></div></td>
            <td className="team-mobile-cell">{member.mobile || "—"}</td>
            <td><span className="team-role-pill">{member.roleName || member.role.replaceAll("_", " ")}</span></td>
            <td className="team-scope-cell" title={scopeLabel(member, locations)}>{scopeLabel(member, locations)}</td>
            <td><span className={`team-member-status is-${member.status}`}>{member.status}</span></td>
            <td><div className="team-row-actions">{data.canManage && member.canEdit && <>
              <Button type="button" variant="ghost" size="icon" className={`team-edit-button ${editing?.member.id === member.id ? "is-open" : ""}`} title={editing?.member.id === member.id ? "Cancel editing" : member.status === "removed" ? "Restore access" : "Edit access"} aria-label={editing?.member.id === member.id ? `Cancel editing ${member.name}` : member.status === "removed" ? `Restore access for ${member.name}` : `Edit access for ${member.name}`} disabled={busy === `member:${member.id}`} onClick={() => editing?.member.id === member.id ? setEditing(null) : beginEdit(member)}>{editing?.member.id === member.id ? <X size={16} /> : <PencilLine size={15} />}</Button>
              {member.status !== "removed" && <Button type="button" variant="ghost" size="icon" className="team-remove-button" title="Remove from workspace" aria-label={`Remove ${member.name} from workspace`} disabled={Boolean(busy)} onClick={() => void removeMember(member)}><Trash2 size={16} /></Button>}
            </>}</div></td>
          </tr>
          {editing?.member.id === member.id && <tr className="team-editor-row"><td colSpan={6}><form className="team-member-editor" onSubmit={saveMember}>
            <div className="team-edit-fields"><div className="team-field"><Label htmlFor={`edit-role-${member.id}`}>Role</Label><select id={`edit-role-${member.id}`} value={editing.role} onChange={(event) => setEditing({ ...editing, role: event.target.value })}>{data.roles.map((role) => <option key={role.key} value={role.key}>{role.name}</option>)}</select></div><div className="team-field"><Label htmlFor={`edit-status-${member.id}`}>Account access</Label><select id={`edit-status-${member.id}`} value={editing.status} onChange={(event) => setEditing({ ...editing, status: event.target.value as MemberDraft["status"] })}><option value="active">Active</option><option value="suspended">Suspended</option></select></div></div>
            <LocationScopes locations={locations} branches={editing.branches} warehouses={editing.warehouses} onBranches={(branches) => setEditing({ ...editing, branches })} onWarehouses={(warehouses) => setEditing({ ...editing, warehouses })} />
            <div className="team-form-actions"><Button type="submit" disabled={Boolean(busy)}>{busy === `member:${member.id}` ? "Saving…" : member.status === "removed" ? "Restore access" : "Save access"}<Check size={15} /></Button></div>
          </form></td></tr>}
        </Fragment>)}</tbody></table>
        {!visibleMembers.length && <div className="team-empty"><Users size={25} /><strong>{search ? "No matching members" : "No team members yet"}</strong><span>{search ? "Try another name, email, or mobile number." : "Add a staff account to get started."}</span></div>}
      </div>
      <p className="team-table-caption">Showing {visibleMembers.length} of {data.members.length} members</p>
    </section>}

    {currentTab === "roles" && <section className="team-role-layout" role="tabpanel" aria-label="Roles and access">
      <aside className="team-role-sidebar"><p className="team-side-caption">ROLES</p>{roleRows.map((role) => <Button variant="unstyled" key={role.key} type="button" className={`team-role-choice ${currentRole?.key === role.key ? "is-selected" : ""}`} aria-current={currentRole?.key === role.key ? "true" : undefined} onClick={() => setSelectedRole(role.key)}><strong>{role.name}</strong><small>{role.protected ? "Full access · locked" : `${role.permissions.length} permissions`}</small></Button>)}</aside>
      <div className="team-role-main">
        <div className="team-role-heading"><div><h2>{currentRole?.name}</h2><p>{currentRole?.protected ? "Owner access is protected across the workspace." : "Decide what this role can see and do. Changes apply to every member with this role."}</p></div><span className="team-permission-count">{currentRole?.permissions.length || 0} permissions enabled</span></div>
        {currentRole?.protected && <p className="team-locked-note"><ShieldCheck size={15} /> Full owner access is locked and cannot be changed here.</p>}
        <div className="team-permission-grid">{permissionGroups.map((group) => {
          const items = group.items.filter(([key]) => data.permissions.some((permission) => permission.key === key));
          if (!items.length) return null;
          const allSelected = items.every(([key]) => currentRole?.permissions.includes(key));
          return <fieldset className="team-permission-group" key={group.title} disabled={Boolean(currentRole?.protected) || Boolean(busy)}><legend>{group.title}</legend><Button variant="unstyled" className="team-select-all" type="button" onClick={() => togglePermissionGroup(items)}>{allSelected ? "Clear all" : "Select all"}</Button><div className="team-permission-subheading">PAGES</div>{items.filter(([key]) => key.endsWith(".read")).map(([key, label]) => <label className="team-permission-option" key={key}><input type="checkbox" checked={Boolean(currentRole?.permissions.includes(key))} onChange={(event) => togglePermission(key, event.target.checked)} /><span>{label}</span></label>)}<div className="team-permission-subheading">ACTIONS</div>{items.filter(([key]) => !key.endsWith(".read")).map(([key, label]) => <label className="team-permission-option" key={key}><input type="checkbox" checked={Boolean(currentRole?.permissions.includes(key))} onChange={(event) => togglePermission(key, event.target.checked)} /><span>{label}</span></label>)}</fieldset>;
        })}</div>
        <footer className="team-role-footer"><p><KeyRound size={14} /> Role changes are enforced by the API. Owner and administrator access stays protected.</p><div><Button variant="ghost" type="button" onClick={discardRoleChanges} disabled={!hasRoleChanges || Boolean(busy)}>Discard</Button><Button type="button" onClick={() => void saveRole()} disabled={!hasRoleChanges || Boolean(busy) || Boolean(currentRole?.protected)}>{busy === "role" ? "Saving…" : "Save role access"}<Check size={15} /></Button></div></footer>
      </div>
    </section>}

    {currentTab === "invitations" && <section className="team-tab-content" role="tabpanel" aria-label="Invitations">
      <div className="team-invitation-heading"><div><h2>Existing account invitations</h2><p>Invite an existing StockSpace user to this workspace without changing their password.</p></div><MailPlus size={19} /></div>
      {invitations.length ? <div className="team-invitation-list">{invitations.map((invitation) => <article className="team-invitation-row" key={invitation.id}><span className="team-invitation-icon"><Mail size={16} /></span><div><strong>{invitation.email}</strong><small>{invitation.role.replaceAll("_", " ")} · {invitation.status}{invitation.status === "pending" || invitation.status === "expired" ? ` · expires ${new Date(invitation.expiresAt).toLocaleDateString()}` : ""}</small></div>{(invitation.status === "pending" || invitation.status === "expired") && <div className="team-invitation-actions"><Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => void inviteAction(invitation, "resend")}>{busy === `resend:${invitation.id}` ? "Sending…" : "Resend"}</Button><Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => void inviteAction(invitation, "revoke")}>{busy === `revoke:${invitation.id}` ? "Revoking…" : "Revoke"}</Button></div>}</article>)}</div> : <div className="team-empty"><MailPlus size={24} /><strong>No invitations yet</strong><span>Invitations to existing accounts will appear here.</span></div>}
    </section>}

    {data.canManage && <Drawer open={createOpen} onOpenChange={(open) => { if (open) setCreateOpen(true); else closeCreate(); }} direction="right" handleOnly repositionInputs>
      <DrawerContent className="team-drawer" aria-describedby="team-drawer-description" onCloseAutoFocus={(event) => { event.preventDefault(); document.getElementById("team-add-member")?.focus(); }}>
      <form className="team-drawer-form" onSubmit={submitMember}>
        <DrawerHeader className="team-drawer-header"><div><DrawerTitle id="team-drawer-title">Add team member</DrawerTitle><DrawerDescription id="team-drawer-description">They’ll be asked to set a new password at first sign-in.</DrawerDescription></div><DrawerClose asChild><Button variant="unstyled" type="button" className="team-drawer-close" aria-label="Close add team member" disabled={Boolean(busy)}><X size={17} /></Button></DrawerClose></DrawerHeader>
        <div className="team-drawer-content">
          <div className="team-field"><Label htmlFor="team-member-name">Full name <span aria-hidden="true">*</span></Label><Input id="team-member-name" autoComplete="name" maxLength={150} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required /></div>
          <div className="team-drawer-pair"><div className="team-field"><Label htmlFor="team-member-email">Email <span aria-hidden="true">*</span></Label><Input id="team-member-email" type="email" autoComplete="email" maxLength={254} value={form.email} onChange={(event) => { setForm({ ...form, email: event.target.value }); setFallbackInvite(false); }} required /></div><div className="team-field"><Label htmlFor="team-member-mobile">Mobile <span aria-hidden="true">*</span></Label><Input id="team-member-mobile" type="tel" autoComplete="tel" maxLength={25} value={form.mobile} onChange={(event) => setForm({ ...form, mobile: event.target.value })} required /></div></div>
          <div className="team-field"><Label htmlFor="team-member-role">Role <span aria-hidden="true">*</span></Label><select id="team-member-role" value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })} required>{data.roles.map((role) => <option value={role.key} key={role.key}>{role.name}</option>)}</select>{selectedFormRole && <p className="team-role-summary">{roleDescriptions[selectedFormRole.key] || "Access is limited to the pages assigned to this role."} <Button variant="unstyled" type="button" onClick={() => { setActiveTab("roles"); closeCreate(); }}>View permissions</Button></p>}</div>
          <div className="team-field"><Label htmlFor="team-member-password">Initial password <span aria-hidden="true">*</span></Label><div className="team-password-row"><Input id="team-member-password" type="password" autoComplete="new-password" minLength={15} maxLength={128} value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} required /><Button type="button" variant="ghost" onClick={() => setForm({ ...form, password: generatedPassword() })}>Generate</Button></div><span className="team-field-hint">At least 15 characters. Share it securely.</span></div>
          <LocationScopes locations={locations} branches={form.branches} warehouses={form.warehouses} onBranches={(branches) => setForm({ ...form, branches })} onWarehouses={(warehouses) => setForm({ ...form, warehouses })} />
          {error && <p className="team-feedback is-error" role="alert">{error}</p>}
          {fallbackInvite && <div className="team-existing-account"><Mail size={16} /><span>This email already has a StockSpace account. Send an invitation instead; their password stays unchanged.</span><Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => void inviteExisting()}>{busy === "invite" ? "Sending…" : "Send invitation"}<MailPlus size={14} /></Button></div>}
        </div>
        <DrawerFooter className="team-drawer-footer"><Button type="button" variant="ghost" onClick={closeCreate} disabled={Boolean(busy)}>Cancel</Button><Button type="submit" disabled={Boolean(busy) || !data.roles.length || !locations.length}>{busy === "create" ? "Creating…" : "Create account"}</Button></DrawerFooter>
      </form>
      </DrawerContent>
    </Drawer>}
  </div>;
}
