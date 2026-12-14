import { Button } from "./components/ui/button";
import { useState, type ComponentProps } from "react";
import { FileText, Percent, MapPin, ShieldCheck } from "lucide-react";
import AccountSecuritySettings from "./AccountSecuritySettings";
import InvoiceSettings from "./InvoiceSettings";
import Locations from "./Locations";
import SalesDiscountSettings from "./SalesDiscountSettings";
import "./settings-page.css";

type LocationsProps = Omit<ComponentProps<typeof Locations>, "onBack" | "showBackButton">;
type SettingsPageProps = {
  tenantId: string;
  onBusinessNameChange?: (name: string) => void;
  permissions: string[] | null;
  locationProps: LocationsProps;
};

export default function SettingsPage({ tenantId, onBusinessNameChange, permissions, locationProps }: SettingsPageProps) {
  const canReadLocations = permissions?.includes("locations.read") ?? false;
  const canManageSettings = permissions?.includes("settings.manage") ?? false;
  const sections = [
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
        {canManageSettings && permissions?.includes("invoices.read") && <section className="settings-section" aria-label="Invoice details" hidden={currentSection !== "invoice-settings"}><InvoiceSettings key={tenantId} tenantId={tenantId} onBusinessNameChange={onBusinessNameChange} /></section>}
        {canManageSettings && permissions?.includes("sales.read") && <section className="settings-section" aria-label="Sales defaults" hidden={currentSection !== "sales-settings"}><SalesDiscountSettings tenantId={tenantId} /></section>}
        {canReadLocations && <section className="settings-section settings-locations" aria-label="Locations" hidden={currentSection !== "location-settings"}><Locations {...locationProps} showBackButton={false} /></section>}
        <section className="settings-section" aria-label="Account security" hidden={currentSection !== "security-settings"}><AccountSecuritySettings /></section>
      </div>
    </div>
  </div>;
}
