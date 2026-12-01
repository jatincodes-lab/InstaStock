import { useEffect, useState, type FormEvent } from "react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { AuthError, createAuthClient } from "./lib/auth.mjs";

const auth = createAuthClient();

export default function SalesDiscountSettings({ tenantId }: { tenantId: string }) {
  const [percent, setPercent] = useState("0");
  const [canManage, setCanManage] = useState(false);
  const [canReadPrices, setCanReadPrices] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let current = true;
    auth.salesDiscountSettings(tenantId).then((settings) => {
      if (current) { setPercent(settings.defaultDiscountPercent); setCanManage(settings.canManage); setCanReadPrices(settings.canReadPrices); }
    }).catch(() => { if (current) setError("Could not load sales discount settings."); });
    return () => { current = false; };
  }, [tenantId]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canManage) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await auth.updateSalesDiscountSettings(tenantId, percent);
      setPercent(result.defaultDiscountPercent); setMessage("Workspace discount saved.");
    } catch (cause) {
      const code = cause instanceof AuthError ? cause.code : "";
      setError(code === "validation_failed" ? "Enter a percentage from 0 to 100 with up to 2 decimal places." : "Could not save the workspace discount. Try again.");
    } finally { setBusy(false); }
  }

  return <section className="dash-card sales-discount-settings">
    <div><h2>Default customer discount</h2><p>Applied to customers without an individual discount. Existing sales orders keep their saved discount.</p></div>
    {error && <p className="product-error" role="alert">{error}</p>}
    {canManage ? <form onSubmit={save}>
      <div className="product-field"><Label htmlFor="workspace-sales-discount">Discount (%)</Label><Input id="workspace-sales-discount" type="number" min="0" max="100" step="0.01" value={percent} onChange={(event) => setPercent(event.target.value)} required /></div>
      <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save default"}</Button>
    </form> : !error && <p className="field-hint">{canReadPrices ? `Only workspace administrators can change this setting. Current default: ${percent}%.` : "Your account cannot view sales pricing settings."}</p>}
    {message && <p role="status" className="field-hint">{message}</p>}
  </section>;
}
