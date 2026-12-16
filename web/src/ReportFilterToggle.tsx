import { Filter, X } from "lucide-react";
import { Button } from "./components/ui/button";
import "./report-mobile-toolbar.css";

export default function ReportFilterToggle({ controls, open, active, onToggle }: {
  controls: string;
  open: boolean;
  active: boolean;
  onToggle: () => void;
}) {
  const label = open ? "Close filters" : "Show filters";
  return (
    <Button type="button" variant="outline" className="report-filter-toggle"
      aria-label={active ? `${label} (active filters)` : label} title={label}
      aria-expanded={open} aria-controls={controls} onClick={onToggle}>
      {open ? <X size={17} aria-hidden="true" /> : <Filter size={17} aria-hidden="true" />}
      {active && <span className="report-filter-dot" aria-hidden="true" />}
    </Button>
  );
}
