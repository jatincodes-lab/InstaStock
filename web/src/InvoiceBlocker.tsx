import { useState, type FormEvent } from "react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { AuthError, createAuthClient } from "./lib/auth.mjs";
import { indiaStates } from "./lib/indiaStates";
import type { Product } from "./ProductCatalog";

const auth = createAuthClient();
type Treatment = NonNullable<Parameters<typeof auth.updateProductTax>[2]["taxTreatment"]>;

export default function InvoiceBlocker({
  tenantId, blocker, customer, product, canEditCustomer, canEditProduct, onBusy, onCancel, onContinue, onProductSaved,
}: {
  tenantId: string;
  blocker: AuthError;
  customer: { id: string; name: string };
  product?: Product;
  canEditCustomer: boolean;
  canEditProduct: boolean;
  onBusy: (busy: boolean) => void;
  onCancel: () => void;
  onContinue: () => void;
  onProductSaved: (product: Product) => void;
}) {
  const isCustomer = blocker.code === "invoice_customer_state_required";
  const canEdit = isCustomer ? canEditCustomer : canEditProduct && Boolean(product);
  const [stateCode, setStateCode] = useState("");
  const [treatment, setTreatment] = useState<Treatment | "">(product?.taxTreatment || "");
  const [hsn, setHsn] = useState(product?.hsnCode ?? "");
  const [gst, setGst] = useState(String(product?.gstRate ?? ""));
  const [cess, setCess] = useState(String(product?.cess ?? ""));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEdit || saving) return;
    setSaving(true);
    setError("");
    onBusy(true);
    try {
      if (isCustomer) {
        const state = indiaStates.find(([code]) => code === stateCode)?.[1];
        if (!state) { setError("Choose the customer's billing state."); return; }
        await auth.updateCustomerInvoiceState(tenantId, customer.id, { stateCode, state });
      } else {
        if (!product || !treatment) return;
        onProductSaved(await auth.updateProductTax(tenantId, product.id, {
          taxTreatment: treatment, hsnCode: hsn,
          ...(treatment === "taxable" ? { gstRate: Number(gst), cess: cess === "" ? undefined : Number(cess) } : {}),
        }));
      }
    } catch (cause) {
      setError(cause instanceof AuthError
        ? Object.values(cause.fields)[0] || "Could not save. Check your access and try again."
        : "Could not save. Check your connection and try again.");
      return;
    } finally {
      setSaving(false);
      onBusy(false);
    }
    onContinue();
  }

  return <form className="product-dialog-form invoice-setup" onSubmit={save}>
    <header className="product-dialog-header">
      <div><h2 id="sales-dialog-title">{isCustomer ? "Add customer billing state" : "Complete product tax details"}</h2>
        <p>{isCustomer ? customer.name : blocker.fields.product || product?.name}</p></div>
    </header>
    <div className="product-dialog-body">
      {!canEdit ? <p>{!isCustomer && canEditProduct
        ? "This product is unavailable in the catalog. Check the product record before issuing."
        : "Ask a workspace administrator to update these details, then try issuing again."}</p>
      : <fieldset disabled={saving} style={{ display: "grid", gap: 12, padding: 0, border: 0 }}>
        {isCustomer ? <label className="product-field">Billing state
          <select required value={stateCode} onChange={event => setStateCode(event.target.value)}>
            <option value="">Choose state</option>
            {indiaStates.map(([code, state]) => <option key={code} value={code}>{state}</option>)}
          </select>
        </label> : <>
          <label className="product-field">Tax treatment
            <select required value={treatment} onChange={event => setTreatment(event.target.value as Treatment | "")}>
              <option value="">Choose tax treatment</option>
              <option value="taxable">Taxable</option><option value="exempt">Exempt</option>
              <option value="nil-rated">Nil rated</option><option value="non-gst">Non GST</option>
            </select>
          </label>
          <label className="product-field">HSN code
            <Input value={hsn} onChange={event => setHsn(event.target.value)} required pattern="[0-9]{2,8}" maxLength={8} inputMode="numeric" />
          </label>
          {treatment === "taxable" && <>
            <label className="product-field">GST rate (%)
              <Input type="number" required min="0" max="100" step="0.01" value={gst} onChange={event => setGst(event.target.value)} />
            </label>
            <label className="product-field">Cess (%) · Optional
              <Input type="number" min="0" max="100" step="0.01" value={cess} onChange={event => setCess(event.target.value)} />
            </label>
          </>}
        </>}
      </fieldset>}
      {error && <p className="product-error" role="alert">{error}</p>}
    </div>
    <footer className="product-dialog-actions">
      <Button type="button" variant="ghost" disabled={saving} onClick={onCancel}>Back to order</Button>
      {canEdit && <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save & review invoice"}</Button>}
    </footer>
  </form>;
}
