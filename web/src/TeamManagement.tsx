import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Check, ChevronDown, KeyRound, Mail, MailPlus, RefreshCw, ShieldCheck, UserPlus, Users } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { useConfirmDialog } from "./components/ConfirmDialog";
import { AuthError, createAuthClient, type TeamInvitation, type TeamMember, type TeamRole } from "./lib/auth.mjs";
import "./team-management.css";

const auth = createAuthClient();
const permissionGroups = [
  { title: "Inventory", items: [["catalog.read", "Products and categories"], ["catalog.manage", "Manage products"], ["stock.read", "Stock and opening quantities"], ["adjustments.post", "Adjust stock"], ["transfers.create", "Create transfers"], ["transfers.ship", "Ship transfers"], ["transfers.receive", "Receive transfers"], ["counts.create", "Create stock counts"], ["counts.enter", "Enter counts"], ["counts.approve", "Approve counts"]] },
  { title: "Purchases", items: [["purchases.read", "View purchases"], ["purchases.create", "Create purchases"], ["purchases.confirm", "Confirm purchases"], ["purchases.cost.manage", "View and enter costs"], ["receipts.post", "Post receipts"]] },
  { title: "Sales", items: [["sales.read", "View sales"], ["sales.create", "Create sales"], ["sales.confirm", "Confirm sales"], ["dispatches.post", "Dispatch orders"], ["invoices.read", "View invoices"], ["invoices.issue", "Issue invoices"], ["payments.record", "Record and reverse payments"]] },
  { title: "Contacts and reports", items: [["contacts.read", "View customers and suppliers"], ["contacts.manage", "Manage contacts"], ["reports.read", "View reports"], ["reports.cost.read", "View inventory costs in reports"], ["exports.create", "Export reports"]] },
  { title: "Workspace", items: [["locations.read", "View branches and warehouses"], ["locations.manage", "Manage locations"], ["settings.manage", "Manage invoice and sales settings"], ["members.read", "View team members"]] },
];
const prerequisites: Record<string, string> = {
  "catalog.manage": "catalog.read", "contacts.manage": "contacts.read", "purchases.create": "purchases.read", "purchases.confirm": "purchases.read", "purchases.cost.manage": "purchases.read", "receipts.post": "purchases.read",
  "sales.create": "sales.read", "sales.confirm": "sales.read", "dispatches.post": "sales.read", "invoices.read": "sales.read", "invoices.issue": "sales.read", "payments.record": "sales.read",
  "transfers.create": "stock.read", "transfers.ship": "stock.read", "transfers.receive": "stock.read", "counts.create": "stock.read", "counts.enter": "stock.read", "counts.approve": "stock.read", "adjustments.post": "stock.read",
  "reports.cost.read": "reports.read", "exports.create": "reports.read", "locations.manage": "locations.read",
};

type Location = { id: string; name: string; warehouses: Array<{ id: string; name: string }> };
type TeamData = { members: TeamMember[]; roles: TeamRole[]; permissions: Array<{ key: string; description: string }>; canManage: boolean };
type MemberDraft = { member: TeamMember; role: string; status: "active" | "suspended"; branches: string[]; warehouses: string[] };

function readableError(error: unknown) {
  if (!(error instanceof AuthError)) return "Something went wrong. Please try again.";
  const messages: Record<string, string> = {
    account_exists: "This email already has a Stockroom account. You can invite that account to this workspace without changing its password.",
    invitation_exists: "A pending invitation already exists for this email. Resend or revoke it below, then try again.",
    membership_exists: "This person is already a member of this workspace.",
    membership_removed: "This account was removed from this workspace. Restore it from the Members list below.",
    location_scope_required: "Choose at least one branch or warehouse for this role.",
    invalid_location_scope: "One of the selected locations is no longer active. Refresh the page and choose again.",
    email_delivery_unavailable: "Email delivery is unavailable. The team member was not created.",
    forbidden: "Your role cannot perform this action.",
    rate_limited: "Too many changes were attempted. Wait a little and try again.",
    password_unchanged: "Choose a password different from the initial password.",
    permission_dependency: "Enable the page's view permission before enabling one of its actions.",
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
  return <fieldset className="team-scope-field"><legend>Branch and warehouse access</legend>
    <p>Choose at least one. Branch access includes all warehouses in that branch.</p>
    <div className="team-scope-grid">{locations.map((branch) => <div className="team-scope-branch" key={branch.id}>
      <label><input type="checkbox" checked={branches.includes(branch.id)} onChange={() => onBranches(toggle(branches, branch.id))} />{branch.name}<span>Branch</span></label>
      {branch.warehouses.map((warehouse) => <label className="team-scope-warehouse" key={warehouse.id}><input type="checkbox" checked={warehouses.includes(warehouse.id)} onChange={() => onWarehouses(toggle(warehouses, warehouse.id))} />{warehouse.name}</label>)}
    </div>)}</div>
  </fieldset>;
}

export default function TeamManagement({ tenantId, locations }: { tenantId: string; locations: Location[] }) {
  const { confirm } = useConfirmDialog();
  const [data, setData] = useState<TeamData | null>(null);
  const [invitations, setInvitations] = useState<TeamInvitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [fallbackInvite, setFallbackInvite] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", mobile: "", password: "", role: "viewer", branches: [] as string[], warehouses: [] as string[] });
  const [selectedRole, setSelectedRole] = useState("");
  const [editing, setEditing] = useState<MemberDraft | null>(null);

  const reload = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [team, inviteRows] = await Promise.all([auth.team(tenantId), auth.invitations(tenantId)]);
      setData(team); setInvitations(inviteRows);
      setSelectedRole((current) => team.roles.some((role) => role.key === current) ? current : team.roles[0]?.key || "");
      setForm((current) => ({ ...current, role: team.roles.some((role) => role.key === current.role) ? current.role : team.roles[0]?.key || "" }));
    } catch (caught) { setError(readableError(caught)); }
    finally { setLoading(false); }
  }, [tenantId]);

  useEffect(() => { void reload(); }, [reload]);

  const currentRole = useMemo(() => data?.roles.find((role) => role.key === selectedRole), [data, selectedRole]);

  async function submitMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.role) { setError("Choose a role before creating the account."); return; }
    setBusy("create"); setError(""); setMessage(""); setFallbackInvite(false);
    try {
      await auth.createTeamMember(tenantId, form);
      setMessage(`Created ${form.name}. Give them the initial password securely; Stockroom will require a new password on first sign-in.`);
      setForm((current) => ({ ...current, name: "", email: "", mobile: "", password: "", branches: [], warehouses: [] }));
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
      setMessage(`Invitation sent to ${form.email}. Their existing password will stay unchanged.`);
      setFallbackInvite(false);
      setForm((current) => ({ ...current, password: "" }));
      await reload();
    } catch (caught) { setError(readableError(caught)); }
    finally { setBusy(""); }
  }

  function togglePermission(permission: string, enabled: boolean) {
    if (!currentRole) return;
    const next = new Set(currentRole.permissions);
    if (enabled) {
      next.add(permission);
      if (prerequisites[permission]) next.add(prerequisites[permission]);
    } else {
      next.delete(permission);
      for (const [dependent, prerequisite] of Object.entries(prerequisites)) if (prerequisite === permission) next.delete(dependent);
    }
    setData((current) => current ? { ...current, roles: current.roles.map((role) => role.key === currentRole.key ? { ...role, permissions: [...next].sort() } : role) } : current);
  }

  async function saveRole() {
    if (!currentRole) return;
    setBusy("role"); setError(""); setMessage("");
    try {
      const saved = await auth.updateRolePermissions(tenantId, currentRole.key, currentRole.permissions);
      setData((current) => current ? { ...current, roles: current.roles.map((role) => role.key === saved.key ? saved : role) } : current);
      setMessage(`${saved.name} page access was updated. Changes take effect on the next request; team members may need to refresh their page.`);
    } catch (caught) { setError(readableError(caught)); await reload(); }
    finally { setBusy(""); }
  }

  function beginEdit(member: TeamMember) {
    setEditing({ member, role: member.role, status: member.status === "suspended" ? "suspended" : "active", branches: [...member.branches], warehouses: [...member.warehouses] });
  }

  async function saveMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!editing) return;
    setBusy(`member:${editing.member.id}`); setError(""); setMessage("");
    try {
      await auth.updateTeamMember(tenantId, editing.member.id, { role: editing.role, status: editing.status, branches: editing.branches, warehouses: editing.warehouses });
      setEditing(null); setMessage(`Access updated for ${editing.member.name}.`); await reload();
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

  if (loading && !data) return <section className="dash-card team-loading" role="status">Loading team and access…</section>;
  if (error && !data) return <section className="dash-card team-error" role="alert"><p>{error}</p><Button variant="ghost" onClick={() => void reload()}>Try again</Button></section>;
  if (!data) return null;

  return <div className="team-management-page">
    <div className="dash-page-heading team-page-heading"><div><p className="dash-eyebrow">WORKSPACE ACCESS</p><h1>Team</h1><p>Create staff accounts and control which parts of {data ? "this workspace" : "your workspace"} they can use.</p></div><div className="team-count"><Users size={17} /><strong>{data.members.filter((member) => member.status === "active").length}</strong><span>active members</span></div></div>
    {error && <p className="team-feedback is-error" role="alert">{error}</p>}{message && <p className="team-feedback" role="status">{message}</p>}

    {data.canManage && <section className="dash-card team-create-card">
      <div className="team-section-heading"><span className="team-section-icon"><UserPlus size={17} /></span><div><h2>Create a team member</h2><p>Set up a staff login. They’ll replace the initial password at first sign-in.</p></div></div>
      <form className="team-create-form" onSubmit={submitMember}>
        <div className="team-create-grid">
          <div className="product-field"><Label htmlFor="team-member-name">Full name</Label><Input id="team-member-name" autoComplete="name" maxLength={150} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required /></div>
          <div className="product-field"><Label htmlFor="team-member-email">Email address</Label><Input id="team-member-email" type="email" autoComplete="email" maxLength={254} value={form.email} onChange={(event) => { setForm({ ...form, email: event.target.value }); setFallbackInvite(false); }} required /></div>
          <div className="product-field"><Label htmlFor="team-member-mobile">Mobile number</Label><Input id="team-member-mobile" type="tel" autoComplete="tel" maxLength={25} value={form.mobile} onChange={(event) => setForm({ ...form, mobile: event.target.value })} required /></div>
          <div className="product-field"><Label htmlFor="team-member-password">Initial password</Label><Input id="team-member-password" type="password" autoComplete="new-password" minLength={15} maxLength={128} value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} required /><span className="field-hint">At least 15 characters. The member must replace it.</span></div>
          <div className="product-field"><Label htmlFor="team-member-role">Role</Label><select id="team-member-role" value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })} required>{data.roles.map((role) => <option value={role.key} key={role.key}>{role.name}</option>)}</select></div>
        </div>
        {form.role && <LocationScopes locations={locations} branches={form.branches} warehouses={form.warehouses} onBranches={(branches) => setForm({ ...form, branches })} onWarehouses={(warehouses) => setForm({ ...form, warehouses })} />}
        {fallbackInvite && <div className="team-existing-account"><Mail size={16} /><span>This email already has an account. Invite them to this workspace without changing their password.</span><Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => void inviteExisting()}>{busy === "invite" ? "Sending…" : "Send invitation"}<MailPlus size={14} /></Button></div>}
        <div className="team-form-actions"><Button type="submit" disabled={Boolean(busy) || !data.roles.length}>{busy === "create" ? "Creating account…" : "Create account"}<UserPlus size={15} /></Button></div>
      </form>
    </section>}

    <section className="dash-card team-members-card"><div className="team-section-heading"><span className="team-section-icon"><Users size={17} /></span><div><h2>Members</h2><p>Roles and location access for this workspace.</p></div><Button variant="ghost" size="icon" aria-label="Refresh team" onClick={() => void reload()} disabled={Boolean(busy)}><RefreshCw size={15} /></Button></div>
      {data.members.length ? <div className="team-member-list">{data.members.map((member) => <article className={`team-member-row ${member.status === "active" ? "" : `is-${member.status}`}`} key={member.id}>
        <span className="team-member-avatar">{member.name.trim().charAt(0).toUpperCase()}</span><div className="team-member-identity"><strong>{member.name}</strong><span>{member.email}</span><small>{member.mobile || "No mobile number"}</small></div><span className="team-role-pill">{member.roleName || member.role.replaceAll("_", " ")}</span><span className={`team-member-status is-${member.status}`}>{member.status}</span>
        {data.canManage && member.canEdit && <div className="team-member-actions"><Button type="button" variant="ghost" onClick={() => beginEdit(member)}>{editing?.member.id === member.id ? "Editing" : member.status === "removed" ? "Restore access" : "Edit access"}<ChevronDown size={14} /></Button></div>}
        {editing?.member.id === member.id && <form className="team-member-editor" onSubmit={saveMember}>
          <div className="team-edit-fields"><div className="product-field"><Label htmlFor={`edit-role-${member.id}`}>Role</Label><select id={`edit-role-${member.id}`} value={editing.role} onChange={(event) => setEditing({ ...editing, role: event.target.value })}>{data.roles.map((role) => <option key={role.key} value={role.key}>{role.name}</option>)}</select></div><div className="product-field"><Label htmlFor={`edit-status-${member.id}`}>Account access</Label><select id={`edit-status-${member.id}`} value={editing.status} onChange={(event) => setEditing({ ...editing, status: event.target.value as MemberDraft["status"] })}><option value="active">Active</option><option value="suspended">Suspended</option></select></div></div>
          <LocationScopes locations={locations} branches={editing.branches} warehouses={editing.warehouses} onBranches={(branches) => setEditing({ ...editing, branches })} onWarehouses={(warehouses) => setEditing({ ...editing, warehouses })} />
          <div className="team-form-actions"><Button type="button" variant="ghost" onClick={() => setEditing(null)} disabled={Boolean(busy)}>Cancel</Button><Button type="submit" disabled={Boolean(busy)}>{busy === `member:${member.id}` ? "Saving…" : "Save access"}<Check size={15} /></Button></div>
        </form>}
      </article>)}</div> : <div className="team-empty"><Users size={24} /><strong>No other team members yet</strong><span>Create an account above to give someone workspace access.</span></div>}
    </section>

    {data.canManage && <section className="dash-card team-invitations-card"><div className="team-section-heading"><span className="team-section-icon"><MailPlus size={17} /></span><div><h2>Existing account invitations</h2><p>Invitations let an existing Stockroom user join without changing their password.</p></div></div>
      {invitations.length ? <div className="team-invitation-list">{invitations.map((invitation) => <div className="team-invitation-row" key={invitation.id}><span className="team-invitation-icon"><Mail size={15} /></span><div><strong>{invitation.email}</strong><small>{invitation.role.replaceAll("_", " ")} · {invitation.status}{invitation.status === "pending" || invitation.status === "expired" ? ` · expires ${new Date(invitation.expiresAt).toLocaleDateString()}` : ""}</small></div>{(invitation.status === "pending" || invitation.status === "expired") && <div className="team-invitation-actions"><Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => void inviteAction(invitation, "resend")}>{busy === `resend:${invitation.id}` ? "Sending…" : "Resend"}</Button><Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => void inviteAction(invitation, "revoke")}>{busy === `revoke:${invitation.id}` ? "Revoking…" : "Revoke"}</Button></div>}</div>)}</div> : <p className="team-no-invitations">No account invitations have been sent.</p>}
    </section>}

    {data.canManage && <section className="dash-card team-role-access-card"><div className="team-section-heading"><span className="team-section-icon"><ShieldCheck size={17} /></span><div><h2>Role and page access</h2><p>Choose what each role can see and do. Access is enforced by the API as well as the menu.</p></div></div>
      {data.roles.length ? <>
        <div className="team-role-toolbar"><Label htmlFor="role-access-select">Role</Label><select id="role-access-select" value={selectedRole} onChange={(event) => setSelectedRole(event.target.value)}>{data.roles.map((role) => <option key={role.key} value={role.key}>{role.name}</option>)}</select><span>{currentRole?.permissions.length || 0} permissions enabled</span></div>
        <div className="team-permission-grid">{permissionGroups.map((group) => {
          const items = group.items.filter(([key]) => data.permissions.some((permission) => permission.key === key));
          return items.length ? <fieldset className="team-permission-group" key={group.title}><legend>{group.title}</legend>{items.map(([key, label]) => <label className="team-permission-option" key={key}><input type="checkbox" checked={Boolean(currentRole?.permissions.includes(key))} onChange={(event) => togglePermission(key, event.target.checked)} /><span><strong>{label}</strong><small>{key.endsWith(".read") ? "Page access" : "Action access"}</small></span></label>)}</fieldset> : null;
        })}</div>
        <div className="team-role-footer"><p><KeyRound size={14} /> Owner and administrator access stays protected. Sensitive role-management permissions can’t be granted to staff roles.</p><Button type="button" onClick={() => void saveRole()} disabled={Boolean(busy) || !currentRole}>{busy === "role" ? "Saving permissions…" : "Save role access"}<Check size={15} /></Button></div>
      </> : <p className="team-no-invitations">No staff roles are available.</p>}
    </section>}
  </div>;
}
