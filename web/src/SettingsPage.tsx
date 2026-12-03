import { useState, type MouseEvent } from "react";
import { Building2, FileText, MapPin, Percent, ShieldCheck, ArrowRight } from "lucide-react";
import { Button } from "./components/ui/button";
import AccountSecuritySettings from "./AccountSecuritySettings";
import InvoiceSettings from "./InvoiceSettings";
import SalesDiscountSettings from "./SalesDiscountSettings";
import "./settings-page.css";

type SettingsPageProps = {
  tenantId: string;
  businessName: string;
  permissions: string[] | null;
  onOpenLocations: () => void;
};

export default function SettingsPage({ tenantId, businessName, permissions, onOpenLocations }: SettingsPageProps) {
  const canReadLocations = permissions?.includes("locations.read") ?? false;
  const canManageSettings = permissions?.includes("settings.manage") ?? false;
  const sections = [
    ...(canManageSettings && permissions?.includes("invoices.read") ? [{ id: "invoice-settings", label: "Invoice details", icon: FileText }] : []),
    ...(canManageSettings && permissions?.includes("sales.read") ? [{ id: "sales-settings", label: "Sales defaults", icon: Percent }] : []),
    ...(canReadLocations ? [{ id: "location-settings", label: "Locations", icon: MapPin }] : []),
    { id: "security-settings", label: "Account security", icon: ShieldCheck },
  ];
  const [activeSection, setActiveSection] = useState(sections[0]?.id || "security-settings");

  function openSection(event: MouseEvent<HTMLAnchorElement>, id: string) {
    event.preventDefault();
    setActiveSection(id);
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return <div className="settings-page">
    <header className="dash-page-heading settings-page-heading"><div><p className="dash-eyebrow">WORKSPACE</p><h1>Settings</h1><p>Manage your business details, sales defaults, locations and sign-in.</p></div></header>
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="Settings sections">
        {sections.map(({ id, label, icon: Icon }) => <a key={id} href={`#${id}`} aria-current={activeSection === id ? "location" : undefined} onClick={(event) => openSection(event, id)}><Icon size={17} /><span>{label}</span></a>)}
      </nav>
      <div className="settings-content">
        {canManageSettings && permissions?.includes("invoices.read") && <section id="invoice-settings" className="settings-section" aria-label="Invoice details"><InvoiceSettings tenantId={tenantId} businessName={businessName} /></section>}
        {canManageSettings && permissions?.includes("sales.read") && <section id="sales-settings" className="settings-section" aria-label="Sales defaults"><SalesDiscountSettings tenantId={tenantId} /></section>}
        {canReadLocations && <section id="location-settings" className="settings-section settings-location-section" aria-label="Locations"><article className="dash-card location-settings-card"><div><span className="location-icon"><Building2 size={18} /></span><div><h2>Branches and warehouses</h2><p>Add branches and the warehouses where you keep stock.</p></div></div><Button onClick={onOpenLocations}>{permissions?.includes("locations.manage") ? "Manage locations" : "View locations"}<ArrowRight size={15} /></Button></article></section>}
        <section id="security-settings" className="settings-section" aria-label="Account security"><AccountSecuritySettings /></section>
      </div>
    </div>
  </div>;
}
