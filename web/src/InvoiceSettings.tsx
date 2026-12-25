import { ContentSkeleton } from "./components/ui/skeleton";
import { useEffect, useState, type FormEvent } from "react";
import { Building2, Save } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { AuthError, createAuthClient } from "./lib/auth.mjs";
import { indiaStates } from "./lib/indiaStates";
import "./invoice.css";

type InvoiceProfile = { legalName: string; address: string; city: string; state: string; postalCode: string; stateCode: string; email: string; phone: string; gstin: string; taxRegime: "regular" | "composition" | "unregistered"; invoicePrefix: string; footerNote: string };
const blank: InvoiceProfile = { legalName: "", address: "", city: "", state: "", postalCode: "", stateCode: "", email: "", phone: "", gstin: "", taxRegime: "regular", invoicePrefix: "INV", footerNote: "Thank you for your business." };
const auth = createAuthClient();

export default function InvoiceSettings({ tenantId, onBusinessNameChange, setup }: {
  setup?: { name: string; onSaved: (profile: InvoiceProfile) => void; onCancel: () => void; onSaving: (saving: boolean) => void };
  tenantId: string; onBusinessNameChange?: (name: string) => void }) {
  const [profile, setProfile] = useState({ ...blank, legalName: setup?.name ?? "" });
  const [loading, setLoading] = useState(true); const [saving, setSaving] = useState(false);
  const [canManage, setCanManage] = useState(false); const [error, setError] = useState(""); const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    setLoading(true); setError("");
    let active = true;
    auth.invoiceProfile(tenantId).then((result) => { if (active) { setCanManage(result.canManage); if (result.profile) setProfile(result.profile); } })
      .catch(() => { if (active) setError("Invoice settings could not be loaded. Check your permissions and try again."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [tenantId, reload]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (saving) return;
    if (missingRequiredFields.length) {
      setError("Complete " + missingRequiredFields.join(", ") + ".");
      return;
    }
    setup?.onSaving(true);
    setErrors({});
    setSaving(true); setError(""); setSaved(false);
    try {
      const result = await auth.updateInvoiceProfile(tenantId, profile);
      setProfile(result.profile);
      onBusinessNameChange?.(result.profile.legalName);
      setSaved(true);
      setup?.onSaving(false);
      setup?.onSaved(result.profile);
    }
    catch (cause) { setup?.onSaving(false); const authError = cause instanceof AuthError ? cause : null; setErrors(authError?.fields ?? {}); setError(authError?.fields.profile || authError?.fields.gstin || authError?.fields.email || "Invoice settings could not be saved. Check the details and try again."); }
    finally { setSaving(false); }
  }

  const [errors, setErrors] = useState<Record<string, string>>({});
  const field = (key: keyof InvoiceProfile, label: string, required = false, maxLength?: number) => <div className="invoice-settings-field" key={key}><Label htmlFor={`invoice-profile-${key}`}>{label}{required && <span aria-hidden="true"> *</span>}</Label><Input id={`invoice-profile-${key}`} maxLength={maxLength} pattern={key === "invoicePrefix" ? "[A-Za-z0-9]{1,3}" : required ? ".*\\S.*" : undefined} value={profile[key]} required={required} disabled={loading || saving || !canManage} onChange={(event) => { setSaved(false); setProfile((value) => ({ ...value, [key]: event.target.value })); }} />{errors[key] && <small role="alert">{errors[key]}</small>}</div>;
  const missingRequiredFields = [
    !profile.legalName.trim() && "business name",
    !profile.invoicePrefix.trim() && "invoice prefix",
    !profile.address.trim() && "address",
    !profile.city.trim() && "city",
    !profile.stateCode && "state",
    !profile.postalCode.trim() && "postal code",
    profile.taxRegime !== "unregistered" && !profile.gstin.trim() && "GSTIN",
  ].filter((field): field is string => Boolean(field));

  return <section className="dash-card invoice-settings-card"><header><span className="location-icon"><Building2 size={18} /></span><div><h2 id={setup ? "sales-dialog-title" : undefined}>Invoice details</h2><p>These business details are saved on each invoice when it is issued.</p></div></header>
    {loading ? <ContentSkeleton label="Loading invoice settings" layout="form" rows={4} /> : !canManage && error ? <div role="alert">{error} <Button onClick={() => setReload(n => n + 1)}>Retry loading</Button></div> : <form className="invoice-settings-form" onSubmit={save}>
      {!setup && canManage && missingRequiredFields.length > 0 && <div className="invoice-settings-warning" role="status"><strong>{missingRequiredFields.length} required {missingRequiredFields.length === 1 ? "field is" : "fields are"} missing.</strong><span> Complete {missingRequiredFields.join(", ")} before issuing invoices.</span></div>}
      <h3 className="invoice-settings-section-title">Business</h3>
      <div className="invoice-settings-grid">{field("legalName", "Legal business name", true, 150)}{field("invoicePrefix", "Invoice prefix", true, 3)}</div>

      <h3 className="invoice-settings-section-title">Registered address</h3>
      <div className="invoice-settings-field"><Label htmlFor="invoice-profile-address">Address <span aria-hidden="true">*</span></Label><textarea id="invoice-profile-address" value={profile.address} maxLength={500} required disabled={saving || !canManage} onChange={(event) => setProfile((value) => ({ ...value, address: event.target.value.replace(/[\r\n]+/g, " ") }))} /></div>
      <div className="invoice-settings-grid"><div className="invoice-settings-field"><Label htmlFor="invoice-profile-city">City <span aria-hidden="true">*</span></Label><Input id="invoice-profile-city" value={profile.city} maxLength={100} required disabled={saving || !canManage} onChange={(event) => setProfile((value) => ({ ...value, city: event.target.value }))} /></div>
        <div className="invoice-settings-field"><Label htmlFor="invoice-profile-state">State <span aria-hidden="true">*</span></Label><select id="invoice-profile-state" value={profile.stateCode} required disabled={saving || !canManage} onChange={(event) => { const [stateCode, state] = indiaStates.find(([code]) => code === event.target.value) || ["", ""]; setProfile((value) => ({ ...value, stateCode, state })); }}>{<option value="">Choose state</option>}{indiaStates.map(([code, state]) => <option key={code} value={code}>{state}</option>)}</select></div>
      </div>
      <div className="invoice-settings-grid invoice-settings-grid-single"><div className="invoice-settings-field"><Label htmlFor="invoice-profile-postal">Postal code <span aria-hidden="true">*</span></Label><Input id="invoice-profile-postal" value={profile.postalCode} maxLength={20} required disabled={saving || !canManage} onChange={(event) => setProfile((value) => ({ ...value, postalCode: event.target.value }))} /></div></div>
      <h3 className="invoice-settings-section-title">Tax</h3>
      <div className="invoice-settings-grid"><div className="invoice-settings-field"><Label htmlFor="invoice-profile-tax-regime">Tax registration <span aria-hidden="true">*</span></Label><select id="invoice-profile-tax-regime" value={profile.taxRegime} required disabled={saving || !canManage} onChange={(event) => setProfile((value) => ({ ...value, taxRegime: event.target.value as InvoiceProfile["taxRegime"], gstin: event.target.value === "unregistered" ? "" : value.gstin }))}><option value="regular">Regular GST registration</option><option value="composition">Composition scheme</option><option value="unregistered">Unregistered</option></select></div>
        {profile.taxRegime !== "unregistered" && <div className="invoice-settings-field"><Label htmlFor="invoice-profile-gstin">GSTIN <span aria-hidden="true">*</span></Label><Input id="invoice-profile-gstin" value={profile.gstin} aria-invalid={Boolean(errors.gstin)} maxLength={15} required disabled={saving || !canManage} onChange={(event) => setProfile((value) => ({ ...value, gstin: event.target.value.toUpperCase() }))} />{errors.gstin && <small role="alert">{errors.gstin}</small>}</div>}
      </div>
      <details open={!setup || Boolean(errors.email || errors.phone || errors.footerNote)}>
        <summary>Additional details (optional)</summary>
        <div className="invoice-settings-grid">{field("email", "Business email", false, 254)}{field("phone", "Business phone", false, 30)}</div>
        {field("footerNote", "Footer note", false, 240)}
      </details>
      {!canManage && <p className="field-hint">You can view this profile, but only workspace administrators can change it.</p>}
      {error && <p className="product-error" role="alert">{error}</p>}{saved && <p className="invoice-settings-saved" role="status">Invoice details saved.</p>}
      {(canManage || setup) && <div className="invoice-settings-actions">
        {setup && <Button type="button" variant="ghost" disabled={saving} onClick={setup.onCancel}>Cancel</Button>}
        {canManage && <Button type="submit" disabled={saving}>{saving ? "Saving?" : setup ? "Save & continue" : "Save invoice details"}<Save size={14} /></Button>}
      </div>}
    </form>}
  </section>;
}
