import { ContentSkeleton } from "./components/ui/skeleton";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronLeft, ChevronRight, Ellipsis, Filter, MapPin, Plus, RotateCcw, Search, UserRound, Users, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { useConfirmDialog } from "./components/ConfirmDialog";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { AuthError } from "./lib/auth.mjs";
import { indiaStates } from "./lib/indiaStates";
import "./product-categories.css";
import "./contacts.css";

export type ContactRole = "supplier" | "customer";
export type ContactAddress = { label: string; address: string; city: string; state: string; stateCode: string; postalCode: string; countryCode: string };
export type ContactInput = { name: string; roles: ContactRole[]; email: string; mobile: string; gstin: string; customerDiscountPercent: string | null; address: ContactAddress | null };
export type Contact = { id: string; name: string; roles: ContactRole[]; email?: string; mobile?: string; gstin?: string; customerDiscountPercent?: string | null; active: boolean; address?: Partial<ContactAddress> };
export type ContactFilters = { q: string; role: "all" | ContactRole; status: "all" | "active" | "archived"; limit: number; offset: number };

const emptyInput = (): ContactInput => ({ name: "", roles: ["customer"], email: "", mobile: "", gstin: "", customerDiscountPercent: null, address: null });
const validGstin = (value: string) => /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(value.trim().toUpperCase());

function errorMessage(error: unknown) {
  if (error instanceof AuthError && error.fields.customerDiscountPercent) return error.fields.customerDiscountPercent;
  const code = error instanceof AuthError ? error.code : "";
  if (code === "unauthenticated") return "Your session expired. Sign in again to manage contacts.";
  if (code === "forbidden" || code === "not_found") return "You do not have permission to manage contacts.";
  if (code === "conflict") return "This contact conflicts with an existing record.";
  if (code === "csrf_rejected") return "Refresh the page and try that contact change again.";
  if (code === "validation_failed") return "Check the contact details and try again.";
  return "The contact could not be saved. Check your connection and try again.";
}

export default function Contacts({ csvActions, contacts, total, filters, loading, loadError, onSearch, onReload, onSave, onSetActive, onSupplierClose }: {
  onSupplierClose?: () => void;
  csvActions?: import("react").ReactNode;
  contacts: Contact[]; total: number; filters: ContactFilters; loading: boolean; loadError: string;
  onSearch: (filters: ContactFilters) => void; onReload: () => void;
  onSave: (input: ContactInput, contactId?: string) => Promise<void>;
  onSetActive: (contactId: string, active: boolean) => Promise<void>;
}) {
  const { confirm } = useConfirmDialog();
  const [dialogOpen, setDialogOpen] = useState(Boolean(onSupplierClose));
  const [editing, setEditing] = useState<Contact | null>(null);
  const [form, setForm] = useState<ContactInput>(() => ({ ...emptyInput(), roles: onSupplierClose ? ["supplier"] : ["customer"] }));
  const [gstinTouched, setGstinTouched] = useState(false);
  const [formError, setFormError] = useState("");
  const [pageError, setPageError] = useState("");
  const [saving, setSaving] = useState(false);
  const [queryDraft, setQueryDraft] = useState(filters.q);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [csvMenuOpen, setCsvMenuOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const csvMenuRef = useRef<HTMLDivElement>(null);
  const csvToggleRef = useRef<HTMLButtonElement>(null);
  const filterToggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialogOpen && dialog && !dialog.open) dialog.showModal();
    if (!dialogOpen && dialog?.open) dialog.close();
  }, [dialogOpen]);

  useEffect(() => setQueryDraft(filters.q), [filters.q]);

  useEffect(() => {
    if (!csvMenuOpen) return;
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (event.target instanceof Node && !csvMenuRef.current?.contains(event.target)) setCsvMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || csvMenuRef.current?.querySelector("dialog[open]")) return;
      setCsvMenuOpen(false);
      csvToggleRef.current?.focus();
    };
    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [csvMenuOpen]);

  function openNew() {
    setEditing(null); setForm(emptyInput()); setGstinTouched(false); setFormError(""); setDialogOpen(true);
  }

  function openEdit(contact: Contact) {
    setEditing(contact);
    setForm({
      name: contact.name, roles: contact.roles, email: contact.email || "", mobile: contact.mobile || "", gstin: contact.gstin || "",
      customerDiscountPercent: contact.customerDiscountPercent ?? null,
      address: contact.address ? { label: contact.address.label || "Primary", address: contact.address.address || "", city: contact.address.city || "", state: contact.address.state || "", stateCode: contact.address.stateCode || "", postalCode: contact.address.postalCode || "", countryCode: contact.address.countryCode || "IN" } : null,
    });
    setGstinTouched(false); setFormError(""); setDialogOpen(true);
  }

  function changeAddress(key: keyof ContactAddress, value: string) {
    setForm((current) => ({ ...current, address: { label: "Primary", address: "", city: "", state: "", stateCode: "", postalCode: "", countryCode: "IN", ...current.address, [key]: value } }));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (!form.roles.length) { setFormError("Choose supplier, customer, or both."); return; }
    if (form.gstin.trim() && !validGstin(form.gstin)) { setGstinTouched(true); document.getElementById("contact-gstin")?.focus(); return; }
    setSaving(true); setFormError("");
    try {
      const addressHasValue = Boolean(form.address && [form.address.address, form.address.city, form.address.state, form.address.postalCode].some((value) => value.trim()));
      await onSave({ ...form, address: addressHasValue ? form.address : null }, editing?.id);
      setDialogOpen(false);
    } catch (error) { setFormError(errorMessage(error)); }
    finally { setSaving(false); }
  }

  async function changeStatus(contact: Contact) {
    if (saving) return;
    const active = !contact.active;
    if (!active && !await confirm({ title: `Archive ${contact.name}?`, message: "Existing purchase and sales records will keep this contact.", confirmLabel: "Archive contact", danger: true })) return;
    setSaving(true); setPageError("");
    try { await onSetActive(contact.id, active); }
    catch (error) { setPageError(errorMessage(error)); }
    finally { setSaving(false); }
  }

  const start = total ? filters.offset + 1 : 0;
  const end = Math.min(filters.offset + filters.limit, total);
  const hasFilters = Boolean(filters.q.trim()) || filters.role !== "all" || filters.status !== "active";
  const filterLabel = filtersOpen ? "Close contact filters" : "Filter contacts";

  return <>
    {!onSupplierClose && <>
    <div className="dash-page-heading product-heading contacts-heading">
      <div><p className="dash-eyebrow">BUSINESS DIRECTORY</p><h1>Contacts</h1><p>Manage the suppliers and customers your team works with.</p></div>
      <div className="product-heading-actions">
        {csvActions && <div ref={csvMenuRef} className={`product-compact-actions${csvMenuOpen ? " is-open" : ""}`}>
          <Button ref={csvToggleRef} type="button" variant="outline" className="product-more-actions-toggle"
            aria-label={csvMenuOpen ? "Close CSV actions" : "More CSV actions"} title="CSV actions"
            aria-expanded={csvMenuOpen} aria-controls="contacts-csv-actions" onClick={() => setCsvMenuOpen((open) => !open)}>
            <Ellipsis size={17} aria-hidden="true" />
          </Button>
          <div id="contacts-csv-actions" className="product-compact-actions-panel">{csvActions}</div>
        </div>}
        <Button ref={filterToggleRef} type="button" variant="outline" className={`product-filter-toggle${filtersOpen ? " is-open" : ""}`}
          aria-label={hasFilters ? `${filterLabel} (active filters)` : filterLabel} title={filterLabel}
          aria-expanded={filtersOpen} aria-controls="contacts-filters" onClick={() => setFiltersOpen((open) => !open)}>
          {filtersOpen ? <X size={16} aria-hidden="true" /> : <Filter size={16} aria-hidden="true" />}
          {hasFilters && <span className="product-filter-indicator" aria-hidden="true" />}
        </Button>
        <Button type="button" className="product-mobile-action" disabled={saving} onClick={openNew} aria-label="Add contact" title="Add contact">
          <Plus size={15} aria-hidden="true" /><span className="product-action-label">Add contact</span>
        </Button>
      </div>
    </div>
    <form id="contacts-filters" className={`contacts-filters${filtersOpen ? " is-open" : ""}`}
      onKeyDown={(event) => {
        if (event.key === "Escape" && filtersOpen && filterToggleRef.current?.getClientRects().length) {
          event.preventDefault();
          setFiltersOpen(false);
          filterToggleRef.current.focus();
        }
      }} onSubmit={(event) => { event.preventDefault(); onSearch({ ...filters, q: queryDraft.trim(), offset: 0 }); }}>
      <label className="contacts-search"><Search size={16} /><Input aria-label="Search contacts" maxLength={100} placeholder="Search name, email, phone, or GSTIN" value={queryDraft} onChange={(event) => setQueryDraft(event.target.value)} /></label>
      <label><span>Type</span><select value={filters.role} onChange={(event) => onSearch({ ...filters, role: event.target.value as ContactFilters["role"], offset: 0 })}><option value="all">All types</option><option value="supplier">Suppliers</option><option value="customer">Customers</option></select></label>
      <label><span>Status</span><select value={filters.status} onChange={(event) => onSearch({ ...filters, status: event.target.value as ContactFilters["status"], offset: 0 })}><option value="active">Active</option><option value="archived">Archived</option><option value="all">All contacts</option></select></label>
      <Button type="submit" variant="ghost">Search</Button>
    </form>
    {pageError && <p className="product-error" role="alert">{pageError}</p>}
    {loading ? <ContentSkeleton label="Loading contacts" layout="table" rows={5} /> : loadError ? <section className="dash-card product-no-results" role="alert"><h2>Could not load contacts</h2><p>{loadError}</p><Button variant="ghost" onClick={onReload}>Try again</Button></section> : contacts.length === 0 ? <section className="dash-card contacts-empty">
      <Users size={27} aria-hidden="true" />
      <h2><span className="contacts-empty-desktop-title">No contacts found</span><span className="contacts-empty-mobile-title">{hasFilters ? "No matching contacts" : "No contacts yet"}</span></h2>
      <p>{hasFilters ? "Try changing your search or filters." : "Add a supplier or customer to get started."}</p>
      {!filters.q && filters.role === "all" && <Button type="button" onClick={openNew}><Plus size={15} />Add contact</Button>}
    </section> : <>
      <section className="contacts-mobile-list" aria-label="Contacts">{contacts.map((contact) => <article className={`contacts-mobile-card${contact.active ? "" : " is-archived"}`} key={contact.id}>
        <div className="contacts-mobile-main"><span className="contact-avatar" aria-hidden="true">{contact.name.trim().charAt(0).toUpperCase()}</span><div className="contacts-mobile-identity"><h2>{contact.name}</h2><div className="contact-badges">{contact.roles.map((role) => <span className={`contact-role is-${role}`} key={role}>{role}</span>)}<span className={`location-status ${contact.active ? "is-active" : ""}`}>{contact.active ? "Active" : "Archived"}</span></div></div></div>
        <div className="contacts-mobile-discount"><span>Discount</span><strong>{contact.roles.includes("customer") && contact.customerDiscountPercent !== undefined ? contact.customerDiscountPercent === null ? "Default" : `${contact.customerDiscountPercent}%` : "—"}</strong></div>
        {contact.address && <p className="contacts-mobile-location"><MapPin size={12} aria-hidden="true" />{[contact.address.address, contact.address.city, contact.address.state, contact.address.postalCode].filter(Boolean).join(", ")}</p>}
        <details className="contacts-mobile-actions"><summary aria-label={`Actions for ${contact.name}`}><Ellipsis size={17} aria-hidden="true" /></summary><div><Button variant="unstyled" type="button" className="contacts-edit-action" disabled={saving} onClick={() => openEdit(contact)}>Edit</Button><Button variant="unstyled" type="button" className="contacts-status-action" aria-label={contact.active ? `Archive ${contact.name}` : `Reactivate ${contact.name}`} title={contact.active ? "Archive" : "Reactivate"} disabled={saving} onClick={() => changeStatus(contact)}>{contact.active ? <UserRound size={15} /> : <RotateCcw size={15} />}{contact.active ? "Archive" : "Reactivate"}</Button></div></details>
      </article>)}</section>
      <div className="contacts-table-wrap"><table className="contacts-table" aria-label="Contacts"><thead><tr><th scope="col">Contact</th><th scope="col">Phone and email</th><th scope="col">GSTIN</th><th scope="col">Discount</th><th scope="col">Location</th><th scope="col">Actions</th></tr></thead><tbody>{contacts.map((contact) => <tr className={contact.active ? "" : "is-archived"} key={contact.id}>
        <td><div className="contacts-table-person"><span className="contact-avatar" aria-hidden="true">{contact.name.trim().charAt(0).toUpperCase()}</span><div><strong>{contact.name}</strong><div className="contact-badges">{contact.roles.map((role) => <span className={`contact-role is-${role}`} key={role}>{role}</span>)}<span className={`location-status ${contact.active ? "is-active" : ""}`}>{contact.active ? "Active" : "Archived"}</span></div></div></div></td>
        <td><div className="contacts-table-stack">{contact.mobile && <span>{contact.mobile}</span>}{contact.email && <span>{contact.email}</span>}{!contact.mobile && !contact.email && <span>—</span>}</div></td>
        <td>{contact.gstin || "—"}</td>
        <td>{contact.roles.includes("customer") && contact.customerDiscountPercent !== undefined ? <span className="contacts-discount-pill">{contact.customerDiscountPercent === null ? "Default" : `${contact.customerDiscountPercent}%`}</span> : "—"}</td>
        <td><span className="contacts-table-location">{contact.address ? [contact.address.address, contact.address.city, contact.address.state, contact.address.postalCode].filter(Boolean).join(", ") : "—"}</span></td>
        <td><div className="contacts-table-actions"><Button variant="unstyled" type="button" className="contacts-edit-action" disabled={saving} onClick={() => openEdit(contact)}>Edit</Button><Button variant="unstyled" type="button" className="contacts-status-action" aria-label={contact.active ? `Archive ${contact.name}` : `Reactivate ${contact.name}`} title={contact.active ? "Archive" : "Reactivate"} disabled={saving} onClick={() => changeStatus(contact)}>{contact.active ? <UserRound size={15} /> : <RotateCcw size={15} />}</Button></div></td>
      </tr>)}</tbody></table></div>
      <div className="contacts-pagination"><span>Showing {start}–{end} of {total}</span><div><Button variant="ghost" disabled={loading || filters.offset === 0} onClick={() => onSearch({ ...filters, offset: Math.max(0, filters.offset - filters.limit) })}><ChevronLeft size={15} />Previous</Button><Button variant="ghost" disabled={loading || end >= total} onClick={() => onSearch({ ...filters, offset: filters.offset + filters.limit })}>Next<ChevronRight size={15} /></Button></div></div>
    </>}

    </>}
    <dialog ref={dialogRef} className="product-dialog contact-dialog" aria-labelledby="contact-dialog-title" onCancel={(event) => { event.preventDefault(); if (!saving) setDialogOpen(false); }} onClose={() => { setDialogOpen(false); onSupplierClose?.(); }}>
      <form className="product-dialog-form" onSubmit={save}>
        <header className="product-dialog-header"><div><p className="dash-eyebrow">BUSINESS DIRECTORY</p><h2 id="contact-dialog-title">{editing ? "Edit contact" : onSupplierClose ? "Add supplier" : "Add contact"}</h2><p>Use this record as a supplier, customer, or both.</p></div></header>
        <div className="product-dialog-body contact-form-body">
          <div className="product-field"><Label htmlFor="contact-name">Name <span aria-hidden="true">*</span></Label><Input id="contact-name" maxLength={150} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required /></div>
          {!onSupplierClose && <fieldset className="contact-role-field"><legend>Contact type <span aria-hidden="true">*</span></legend>{(["supplier", "customer"] as const).map((role) => <label key={role}><input type="checkbox" checked={form.roles.includes(role)} onChange={(event) => setForm((current) => ({ ...current, roles: event.target.checked ? [...current.roles, role] : current.roles.filter((item) => item !== role), ...(role === "customer" && !event.target.checked ? { customerDiscountPercent: null } : {}) }))} />{role}</label>)}</fieldset>}
          {form.roles.includes("customer") && <div className="product-field"><Label htmlFor="contact-customer-discount">Sales discount (%)</Label><Input id="contact-customer-discount" type="number" min="0" max="100" step="0.01" value={form.customerDiscountPercent ?? ""} onChange={(event) => setForm((current) => ({ ...current, customerDiscountPercent: event.target.value === "" ? null : event.target.value }))} placeholder="Use workspace default" /><span className="field-hint">Leave blank to use the workspace default. Enter 0 to disable the discount for this customer.</span></div>}
          <div className="contact-form-grid"><div className="product-field"><Label htmlFor="contact-email">Email</Label><Input id="contact-email" type="email" maxLength={254} value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></div><div className="product-field"><Label htmlFor="contact-mobile">Mobile</Label><Input id="contact-mobile" type="tel" inputMode="numeric" pattern="[0-9]{10}" maxLength={10} title="Enter a 10-digit mobile number using digits only." value={form.mobile} onChange={(event) => setForm({ ...form, mobile: event.target.value.replace(/\D/g, "").slice(0, 10) })} /></div><div className="product-field"><Label htmlFor="contact-gstin">GSTIN</Label><Input id="contact-gstin" maxLength={15} value={form.gstin} aria-invalid={gstinTouched && Boolean(form.gstin.trim()) && !validGstin(form.gstin)} aria-describedby={gstinTouched && form.gstin.trim() && !validGstin(form.gstin) ? "contact-gstin-error" : undefined} onBlur={() => setGstinTouched(true)} onChange={(event) => { setForm((current) => ({ ...current, gstin: event.target.value.toUpperCase() })); if (gstinTouched) setGstinTouched(true); }} />{gstinTouched && form.gstin.trim() && !validGstin(form.gstin) && <span id="contact-gstin-error" className="field-error">Enter a valid 15-character GSTIN starting with the 2-digit state code.</span>}</div></div>
          <fieldset className="contact-address-field"><legend>Primary address <span className="field-optional">Optional</span></legend><div className="product-field"><Label htmlFor="contact-address">Address</Label><Input id="contact-address" maxLength={300} value={form.address?.address || ""} onChange={(event) => changeAddress("address", event.target.value)} /></div><div className="contact-form-grid"><div className="product-field"><Label htmlFor="contact-city">City</Label><Input id="contact-city" maxLength={100} value={form.address?.city || ""} onChange={(event) => changeAddress("city", event.target.value)} /></div><div className="product-field"><Label htmlFor="contact-state">State</Label><select id="contact-state" value={form.address?.stateCode || ""} onChange={(event) => { const [stateCode, state] = indiaStates.find(([code]) => code === event.target.value) || ["", ""]; setForm((current) => ({ ...current, address: { label: "Primary", address: "", city: "", postalCode: "", countryCode: "IN", ...current.address, stateCode, state } })); }}><option value="">Choose state</option>{indiaStates.map(([code, state]) => <option key={code} value={code}>{state}</option>)}</select></div><div className="product-field"><Label htmlFor="contact-postal">Postal code</Label><Input id="contact-postal" maxLength={20} value={form.address?.postalCode || ""} onChange={(event) => changeAddress("postalCode", event.target.value)} /></div></div></fieldset>
          {formError && <p className="product-error" role="alert">{formError}</p>}
        </div>
        <footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={saving} onClick={() => setDialogOpen(false)}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? "Saving…" : editing ? "Save changes" : "Add contact"}<Plus size={15} /></Button></footer>
      </form>
    </dialog>
  </>;
}
