import { Button } from "./components/ui/button";
import { useRef, useState, type ComponentProps, type FormEvent } from "react";
import { Building2, FileText, Percent, MapPin, ShieldCheck } from "lucide-react";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { AuthError, createAuthClient } from "./lib/auth.mjs";
import AccountSecuritySettings from "./AccountSecuritySettings";
import InvoiceSettings from "./InvoiceSettings";
import Locations from "./Locations";
import SalesDiscountSettings from "./SalesDiscountSettings";
import "./settings-page.css";

type LocationsProps = Omit<ComponentProps<typeof Locations>, "onBack" | "showBackButton">;
type SettingsPageProps = {
  tenantId: string;
  businessName: string;
  onBusinessNameChange?: (name: string) => void;
  permissions: string[] | null;
  locationProps: LocationsProps;
};

const auth = createAuthClient();

function BusinessDetails({ tenantId, businessName, onBusinessNameChange }: { tenantId: string; businessName: string; onBusinessNameChange: (name: string) => void }) {
  const [name, setName] = useState(businessName);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = name.trim();
    if (sending.current || value === businessName) return;
    if (!value) { setError("Enter a business name."); return; }
    sending.current = true;
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const updated = await auth.renameWorkspace(tenantId, value);
      setName(updated);
      onBusinessNameChange(updated);
      setSaved(true);
    } catch (failure) {
      const code = failure instanceof AuthError ? failure.code : "";
      if (code === "unauthenticated") setError("Your session expired. Sign in again to save the name.");
      else if (code === "forbidden" || code === "not_found") setError("You no longer have permission to rename this workspace.");
      else setError(failure instanceof AuthError && failure.fields.businessName || "Could not save the business name. Please try again.");
    } finally {
      sending.current = false;
      setSaving(false);
    }
  }

  return <section className="invoice-settings-card" aria-labelledby="business-details-title">
    <header><div className="location-icon"><Building2 size={18} /></div><div><h2 id="business-details-title">Business details</h2><p>This name appears in your workspace header and account menu.</p></div></header>
    <form className="invoice-settings-form" onSubmit={save}>
      <div className="invoice-settings-field">
        <Label htmlFor="workspace-business-name">Business name</Label>
        <Input id="workspace-business-name" value={name} maxLength={150} autoComplete="off" required disabled={saving}
          onChange={(event) => { setName(event.target.value); setError(""); setSaved(false); }} />
      </div>
      {error && <p className="product-error" role="alert">{error}</p>}
      {saved && <p className="invoice-settings-saved" role="status">Business name saved.</p>}
      <div className="invoice-settings-actions"><Button type="submit" disabled={saving || name.trim() === businessName}>{saving ? "Saving…" : "Save business name"}</Button></div>
    </form>
  </section>;
}

export default function SettingsPage({ tenantId, businessName, onBusinessNameChange, permissions, locationProps }: SettingsPageProps) {
  const canReadLocations = permissions?.includes("locations.read") ?? false;
  const canManageSettings = permissions?.includes("settings.manage") ?? false;
  const sections = [
    ...(canManageSettings && onBusinessNameChange ? [{ id: "business-settings", label: "Business details", icon: Building2 }] : []),
    ...(canManageSettings && permissions?.includes("invoices.read") ? [{ id: "invoice-settings", label: "Invoice details", icon: FileText }] : []),
    ...(canManageSettings && permissions?.includes("sales.read") ? [{ id: "sales-settings", label: "Sales defaults", icon: Percent }] : []),
    ...(canReadLocations ? [{ id: "location-settings", label: "Locations", icon: MapPin }] : []),
    { id: "security-settings", label: "Account security", icon: ShieldCheck },
  ];
  const [activeSection, setActiveSection] = useState(sections[0]?.id || "security-settings");
  const currentSection = sections.some((section) => section.id === activeSection) ? activeSection : sections[0]?.id || "security-settings";

  return <div className="settings-page">
    <header className="dash-page-heading settings-page-heading"><div><p className="dash-eyebrow">WORKSPACE</p><h1>Settings</h1><p>Manage your business details, sales defaults, locations and sign-in.</p></div></header>
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="Settings sections">
        {sections.map(({ id, label, icon: Icon }) => <Button variant="unstyled" key={id} type="button" aria-current={currentSection === id ? "page" : undefined} onClick={() => setActiveSection(id)}><Icon size={17} /><span>{label}</span></Button>)}
      </nav>
      <div className="settings-content">
        {canManageSettings && onBusinessNameChange && <section className="settings-section" aria-label="Business details" hidden={currentSection !== "business-settings"}><BusinessDetails key={tenantId} tenantId={tenantId} businessName={businessName} onBusinessNameChange={onBusinessNameChange} /></section>}
        {canManageSettings && permissions?.includes("invoices.read") && <section className="settings-section" aria-label="Invoice details" hidden={currentSection !== "invoice-settings"}><InvoiceSettings tenantId={tenantId} businessName={businessName} /></section>}
        {canManageSettings && permissions?.includes("sales.read") && <section className="settings-section" aria-label="Sales defaults" hidden={currentSection !== "sales-settings"}><SalesDiscountSettings tenantId={tenantId} /></section>}
        {canReadLocations && <section className="settings-section settings-locations" aria-label="Locations" hidden={currentSection !== "location-settings"}><Locations {...locationProps} showBackButton={false} /></section>}
        <section className="settings-section" aria-label="Account security" hidden={currentSection !== "security-settings"}><AccountSecuritySettings /></section>
      </div>
    </div>
  </div>;
}
