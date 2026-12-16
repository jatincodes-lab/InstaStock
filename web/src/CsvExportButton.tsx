import { useRef, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "./components/ui/button";

export function downloadCsv(content: Blob, filename: string) {
  const url = URL.createObjectURL(content);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export default function CsvExportButton({ tenantId, resource, filters, ariaLabel }: {
  tenantId: string;
  resource: "products" | "contacts" | "purchases" | "sales";
  filters: Record<string, string>;
  ariaLabel?: string;
}) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function runExport() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    try {
      const query = new URLSearchParams({ ...filters, format: "csv" });
      const response = await fetch("/api/v1/tenants/" + encodeURIComponent(tenantId) + "/" + resource + "?" + query, {
        credentials: "same-origin",
      });
      if (response.status === 422) setMessage("More than 5,000 rows match. Narrow your filters and try again.");
      else if (response.status === 401) setMessage("Your session expired. Sign in and try again.");
      else if (response.status === 403 || response.status === 404) setMessage("You don’t have access to export this list.");
      else if (!response.ok || !response.headers.get("Content-Type")?.startsWith("text/csv")) throw new Error();
      else downloadCsv(await response.blob(), resource + ".csv");
    } catch {
      setMessage("Could not export this list. Try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <div>
    <Button type="button" variant="outline" className={ariaLabel ? "product-mobile-action" : undefined} aria-label={ariaLabel} title={ariaLabel} onClick={() => void runExport()} disabled={busy}>
      <Download size={15} /><span className={ariaLabel ? "product-action-label" : undefined}>{busy ? "Preparing CSV…" : "Export CSV"}</span>
    </Button>
    {message && <p role="alert">{message}</p>}
  </div>;
}
