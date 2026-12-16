import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ChevronDown, ClipboardList, Info, Plus, Search, Trash2, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { type Product, type ProductStock } from "./ProductCatalog";

export type OpeningStockSnapshot = { stocks: ProductStock[]; lockedProductIds: string[]; canReadCosts: boolean };
export type OpeningStockRequest = {
  idempotencyKey: string;
  entries: { productId: string; stocks: { quantity: string; unitCost?: string; mrp?: string; batchNumber?: string; manufacturedAt?: string; expiresAt?: string }[] }[];
};
type OpeningRow = { id: string; productId: string; stockId?: string; batchNumber: string; quantity: string; unitCost: string; mrp: string; manufacturedAt: string; expiresAt: string };
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });

function makeRow(productId: string, stock?: ProductStock): OpeningRow {
  return { id: stock?.id ?? crypto.randomUUID(), productId, stockId: stock?.id, batchNumber: stock?.batchNumber ?? "", quantity: stock ? String(stock.quantity) : "", unitCost: stock?.unitCost === undefined ? "" : String(stock.unitCost), mrp: stock?.mrp === undefined ? "" : String(stock.mrp), manufacturedAt: stock?.manufacturedAt ?? "", expiresAt: stock?.expiresAt ?? "" };
}

export default function OpeningStock({ products, snapshot, warehouseId, branchName, warehouseName, onSave, onAddProducts, onReload, onDirtyChange }: { products: Product[]; snapshot: OpeningStockSnapshot; warehouseId: string; branchName: string; warehouseName: string; onSave: (input: OpeningStockRequest) => Promise<OpeningStockSnapshot & { documentId: string; documentNumber: string }>; onAddProducts: () => void; onReload: () => void; onDirtyChange: (dirty: boolean) => void }) {
  const [query, setQuery] = useState("");
  const [locationInfoOpen, setLocationInfoOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<OpeningRow[]>(() => products.flatMap((product) => {
    const current = snapshot.stocks.filter((stock) => stock.productId === product.id && stock.warehouseId === warehouseId);
    return current.length ? current.map((stock) => makeRow(product.id, stock)) : [makeRow(product.id)];
  }));
  const [expanded, setExpanded] = useState<string[]>(() => {
    const firstUnrecorded = products.find((product) => !snapshot.lockedProductIds.includes(product.id));
    return firstUnrecorded ? [firstUnrecorded.id] : [];
  });
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [reloadRequired, setReloadRequired] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const recordedProducts = useMemo(() => products.filter((product) => snapshot.lockedProductIds.includes(product.id)).length, [products, snapshot.lockedProductIds]);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? products.filter((product) => `${product.name} ${product.sku}`.toLowerCase().includes(term)) : products;
  }, [products, query]);
  useEffect(() => {
    if (mobileSearchOpen) searchInputRef.current?.focus();
  }, [mobileSearchOpen]);

  function update(rowId: string, field: keyof OpeningRow, value: string) {
    setRows((current) => current.map((row) => row.id === rowId ? { ...row, [field]: value } : row));
    setDirty(true);
    setReloadRequired(false);
    onDirtyChange(true);
    setError("");
    setSaved("");
  }

  function addBatch(productId: string) {
    setRows((current) => [...current, makeRow(productId)]);
    setExpanded((current) => current.includes(productId) ? current : [...current, productId]);
    setDirty(true);
    setReloadRequired(false);
    onDirtyChange(true);
  }

  function removeBatch(rowId: string) {
    setRows((current) => current.filter((row) => row.id !== rowId));
    setDirty(true);
    setReloadRequired(false);
    onDirtyChange(true);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const entries: OpeningStockRequest["entries"] = [];
    const pendingRowIds: string[] = [];
    const lockedProducts = new Set(snapshot.lockedProductIds);
    for (const product of products) {
      if (lockedProducts.has(product.id)) continue;
      const productRows = rows.filter((row) => row.productId === product.id);
      const stocks: OpeningStockRequest["entries"][number]["stocks"] = [];
      const seenBatches = new Set<string>();
      for (const row of productRows) {
        if (row.stockId) continue;
        if (!row.quantity.trim()) {
          if (row.batchNumber.trim() || row.unitCost.trim() || row.mrp.trim() || row.manufacturedAt || row.expiresAt) return setError(`Enter a quantity for ${product.name}, or clear the unfinished row.`);
          continue;
        }
        const quantity = Number(row.quantity);
        const unitCost = row.unitCost.trim() ? Number(row.unitCost) : undefined;
        const mrpValue = row.mrp.trim() ? Number(row.mrp) : undefined;
        if (!/^\d+(?:\.\d{1,3})?$/.test(row.quantity.trim()) || !Number.isFinite(quantity) || quantity <= 0) return setError(`Enter a quantity greater than zero with up to 3 decimal places for ${product.name}.`);
        if (["Piece", "Box"].includes(product.unit) && !Number.isInteger(quantity)) return setError(`${product.name} is measured in ${product.unit}; enter a whole quantity.`);
        if (unitCost !== undefined && (!/^\d+(?:\.\d{1,4})?$/.test(row.unitCost.trim()) || !Number.isFinite(unitCost) || unitCost < 0)) return setError(`Enter a unit cost with up to 4 decimal places for ${product.name}.`);
        if (mrpValue !== undefined && (!/^\d+(?:\.\d{1,4})?$/.test(row.mrp.trim()) || !Number.isFinite(mrpValue) || mrpValue < 0)) return setError(`Enter an MRP with up to 4 decimal places for ${product.name}.`);
        if (product.trackBatches && !row.batchNumber.trim()) return setError(`Enter a batch number for ${product.name}.`);
        if (product.trackBatches && seenBatches.has(row.batchNumber.trim().toLowerCase())) return setError(`Batch numbers for ${product.name} must be unique.`);
        if (product.trackBatches) seenBatches.add(row.batchNumber.trim().toLowerCase());
        if (!product.trackBatches && (row.manufacturedAt || row.expiresAt || row.batchNumber.trim())) return setError(`Batch details are not available for ${product.name}.`);
        if (row.manufacturedAt && row.expiresAt && row.expiresAt < row.manufacturedAt) return setError(`Expiry date must be after the manufacturing date for ${product.name}.`);
        stocks.push({ quantity: row.quantity.trim(), ...(row.unitCost.trim() ? { unitCost: row.unitCost.trim() } : {}), ...(row.mrp.trim() ? { mrp: row.mrp.trim() } : {}), ...(product.trackBatches ? { batchNumber: row.batchNumber.trim(), ...(row.manufacturedAt ? { manufacturedAt: row.manufacturedAt } : {}), ...(row.expiresAt ? { expiresAt: row.expiresAt } : {}) } : {}) });
        pendingRowIds.push(row.id);
      }
      if (stocks.length) entries.push({ productId: product.id, stocks });
    }
    if (!entries.length) return setError("Enter a positive quantity for at least one product.");
    if (pendingRowIds.length > 500) return setError("Save at most 500 stock rows at a time.");
    setSaving(true);
    try {
      const result = await onSave({ idempotencyKey, entries });
      const savedRows = new Map(pendingRowIds.map((rowId, index) => [rowId, result.stocks[index]]));
      setRows((current) => current.map((row) => {
        const stock = savedRows.get(row.id);
        return stock ? { ...row, id: stock.id, stockId: stock.id, batchNumber: stock.batchNumber ?? "", quantity: String(stock.quantity), unitCost: stock.unitCost === undefined ? "" : String(stock.unitCost), mrp: stock.mrp === undefined ? "" : String(stock.mrp), manufacturedAt: stock.manufacturedAt ?? "", expiresAt: stock.expiresAt ?? "" } : row;
      }));
      setIdempotencyKey(crypto.randomUUID());
      setDirty(false); setReloadRequired(false); onDirtyChange(false); setError(""); setSaved(`Opening stock ${result.documentNumber} saved.`);
    } catch (cause) {
      const code = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "";
      const fieldErrors = cause && typeof cause === "object" && "fields" in cause ? cause.fields : null;
      const fields = fieldErrors && typeof fieldErrors === "object" && !Array.isArray(fieldErrors) ? Object.values(fieldErrors as Record<string, string>) : [];
      const refresh = code === "opening_stock_exists" || code === "idempotency_conflict";
      setReloadRequired(refresh);
      setError(code === "network_error" ? "Connection lost. Retry the same entries; duplicate stock will not be posted." : code === "unauthenticated" ? "Your session expired. Sign in again before posting." : code === "not_found" || code === "forbidden" ? "You do not have permission to post stock at this location, or it is no longer active." : code === "opening_stock_exists" ? "Stock was already posted for one or more products. Reload this location to see the saved quantities." : code === "batch_conflict" ? "A batch number already exists with different dates or MRP. Reload and correct the batch details." : code === "idempotency_conflict" ? "This save key was already used for different entries. Reload the page before trying again." : code === "validation_failed" ? fields.join(" ") || "Some quantities or batch details are invalid." : "Could not post opening stock. Try again.");
    } finally { setSaving(false); }
  }

  function toggleExpanded(productId: string, open: boolean) {
    setExpanded((current) => open ? [...new Set([...current, productId])] : current.filter((id) => id !== productId));
  }

  return <>
    <div className="dash-page-heading product-heading opening-stock-heading"><div><p className="dash-eyebrow">INVENTORY</p><h1>Opening stock</h1><p>Record what you already have at this location.</p></div><div className="opening-stock-heading-actions"><Button type="button" variant="outline" className={`opening-stock-mobile-toggle${locationInfoOpen ? " is-open" : ""}`} aria-label={locationInfoOpen ? "Hide stock location" : "Show stock location"} title={locationInfoOpen ? "Hide stock location" : "Show stock location"} aria-expanded={locationInfoOpen} aria-controls="opening-stock-location-card" onClick={() => setLocationInfoOpen((open) => !open)}>{locationInfoOpen ? <X size={16} /> : <Info size={16} />}</Button>{products.length > 0 && <Button type="button" variant="outline" className={`opening-stock-mobile-toggle${mobileSearchOpen ? " is-open" : ""}`} aria-label={mobileSearchOpen ? "Close product search" : "Search products"} title={mobileSearchOpen ? "Close product search" : "Search products"} aria-expanded={mobileSearchOpen} aria-controls="opening-stock-search" onClick={() => setMobileSearchOpen((open) => !open)}>{mobileSearchOpen ? <X size={16} /> : <Search size={16} />}{query.trim() && <span className="opening-stock-search-indicator" aria-hidden="true" />}</Button>}</div></div>
    <div id="opening-stock-location-card" className={`opening-stock-page-location${locationInfoOpen ? " is-open" : ""}`}><span className="opening-stock-location-icon"><ClipboardList size={17} /></span><div><small>STOCK LOCATION</small><strong>{branchName} · {warehouseName}</strong></div><span className="opening-stock-count">{recordedProducts} of {products.length} already stocked</span></div>
    {products.length > 0 && <label id="opening-stock-search" className={`product-search opening-stock-search${mobileSearchOpen ? " is-open" : ""}`}><Search size={16} /><Input ref={searchInputRef} aria-label="Search products" placeholder="Search products or SKU" value={query} onChange={(event) => setQuery(event.target.value)} /></label>}
    {products.length === 0 ? <section className="dash-card opening-stock-empty"><span className="empty-illustration"><ClipboardList size={25} /></span><h2>Add products first</h2><p>Once your products are in the catalog, you can enter their starting quantities here.</p><Button type="button" variant="ghost" onClick={onAddProducts}>Go to products</Button></section> : filtered.length === 0 ? <section className="dash-card product-no-results"><h2>No matching products</h2><p>Try another name or SKU.</p></section> : <form onSubmit={save}>
      <div className="opening-product-list">{filtered.map((product) => {
        const productRows = rows.filter((row) => row.productId === product.id);
        const lockedProduct = snapshot.lockedProductIds.includes(product.id);
        const filledRows = productRows.filter((row) => row.quantity.trim() !== "");
        const totalQuantity = filledRows.reduce((sum, row) => sum + Number(row.quantity), 0);
        const valueKnown = snapshot.canReadCosts && filledRows.length > 0 && filledRows.every((row) => row.unitCost.trim() !== "");
        const totalValue = filledRows.reduce((sum, row) => sum + Number(row.quantity) * Number(row.unitCost || 0), 0);
        const hasSaved = productRows.some((row) => row.stockId);
        const hasDraft = productRows.some((row) => !row.stockId && (row.quantity.trim() || row.batchNumber.trim() || row.unitCost.trim() || row.mrp.trim() || row.manufacturedAt || row.expiresAt));
        const status = hasDraft ? "Unsaved" : hasSaved ? "Recorded" : lockedProduct ? "Stock exists" : "Not entered";
        const warningRows = productRows.filter((row) => Number(row.unitCost) > 0 && Number(row.mrp) > Number(row.unitCost) * 10);
        const warningDetails = warningRows.map((row) => `${product.trackBatches ? `Batch ${row.batchNumber || "unnamed"}: ` : ""}MRP ${money.format(Number(row.mrp))} is ${(Number(row.mrp) / Number(row.unitCost)).toFixed(1)}× unit cost ${money.format(Number(row.unitCost))}. Check for an extra zero.`).join("\n");
        const step = ["Piece", "Box"].includes(product.unit) ? "1" : "0.001";
        return <details className="opening-product" key={product.id} open={expanded.includes(product.id)} onToggle={(event) => toggleExpanded(product.id, event.currentTarget.open)}>
          <summary className="opening-product-summary"><ChevronDown className="opening-product-chevron" size={16} /><span className="opening-product-identity"><strong>{product.name}</strong><small className="sku">{product.sku}</small></span><span className="opening-product-unit">{product.unit}</span>{product.trackBatches && <span className="opening-product-badge">Batch tracked</span>}<span className={`opening-product-status ${status === "Recorded" ? "is-recorded" : status === "Unsaved" ? "is-unsaved" : ""}`}>{status}</span><span className="opening-product-summary-total">{filledRows.length ? <>{product.trackBatches && `${filledRows.length} ${filledRows.length === 1 ? "batch" : "batches"} · `}{totalQuantity.toLocaleString(undefined, { maximumFractionDigits: 3 })} {product.unit} · {valueKnown ? money.format(totalValue) : "Value not set"}</> : product.trackBatches ? "No batches yet" : "Quantity empty"}</span>{warningRows.length > 0 && <span className="opening-product-warning" title={warningDetails} aria-label={`${warningRows.length} warning${warningRows.length > 1 ? "s" : ""}. ${warningDetails.replaceAll("\n", " ")}`} tabIndex={0}>{warningRows.length} warning{warningRows.length > 1 ? "s" : ""}</span>}</summary>
          <div className="opening-product-fields">
            {product.trackBatches ? <>
              <div className="opening-batch-header"><span>Batch / lot</span><span>Quantity</span><span>{snapshot.canReadCosts ? "Unit cost (₹)" : "Cost hidden"}</span><span>MRP (₹)</span><span>Manufactured</span><span>Expires</span><span>Value</span><span /></div>
              {productRows.map((row) => {
                const unitCostValue = Number(row.unitCost);
                const mrpValue = Number(row.mrp);
                const unusualPrice = unitCostValue > 0 && mrpValue > unitCostValue * 10;
                return <Fragment key={row.id}>
                  <div className="opening-batch-row">
                    <Input aria-label={`Batch number for ${product.name}`} maxLength={80} placeholder="e.g. BAT-001" value={row.batchNumber} disabled={saving || lockedProduct || Boolean(row.stockId)} onChange={(event) => update(row.id, "batchNumber", event.target.value)} />
                    <Input aria-label={`Quantity for ${product.name}, batch ${row.batchNumber || "new"}`} type="number" inputMode="decimal" min={step === "1" ? "1" : "0.001"} step={step} placeholder="0" value={row.quantity} disabled={saving || lockedProduct || Boolean(row.stockId)} onChange={(event) => update(row.id, "quantity", event.target.value)} />
                    {snapshot.canReadCosts ? <Input aria-label={`Unit cost for ${product.name}, batch ${row.batchNumber || "new"}`} type="number" inputMode="decimal" min="0" step="0.0001" placeholder="Optional" value={row.unitCost} disabled={saving || lockedProduct || Boolean(row.stockId)} onChange={(event) => update(row.id, "unitCost", event.target.value)} /> : <span className="opening-batch-value">Hidden</span>}
                    <div className="opening-price-field"><Input aria-label={`MRP for ${product.name}, batch ${row.batchNumber || "new"}`} type="number" inputMode="decimal" min="0" step="0.0001" placeholder="Optional" value={row.mrp} disabled={saving || lockedProduct || Boolean(row.stockId)} onChange={(event) => update(row.id, "mrp", event.target.value)} />{unusualPrice && <small role="status">MRP is {(mrpValue / unitCostValue).toFixed(1)}× cost. Check for an extra zero?</small>}</div>
                    <Input aria-label={`Manufacturing date for ${product.name}`} type="date" value={row.manufacturedAt} disabled={saving || lockedProduct || Boolean(row.stockId)} onChange={(event) => update(row.id, "manufacturedAt", event.target.value)} />
                    <Input aria-label={`Expiry date for ${product.name}`} type="date" value={row.expiresAt} disabled={saving || lockedProduct || Boolean(row.stockId)} onChange={(event) => update(row.id, "expiresAt", event.target.value)} />
                    <span className="opening-batch-value">{snapshot.canReadCosts ? row.quantity && row.unitCost ? money.format(Number(row.quantity) * Number(row.unitCost)) : "—" : "Hidden"}</span>
                    <Button variant="unstyled" className="opening-batch-remove" type="button" aria-label={`Remove batch row for ${product.name}`} disabled={saving || lockedProduct || Boolean(row.stockId)} onClick={() => removeBatch(row.id)}><Trash2 size={15} /></Button>
                  </div>
                </Fragment>;
              })}
              {!lockedProduct && !hasSaved && <Button variant="unstyled" className="opening-add-batch" type="button" disabled={saving} onClick={() => addBatch(product.id)}><Plus size={14} />Add batch</Button>}
            </> : <div className="opening-simple-stock"><label><span>Quantity</span><Input aria-label={`Quantity for ${product.name}`} type="number" inputMode="decimal" min={step === "1" ? "1" : "0.001"} step={step} placeholder="Empty" value={productRows[0]?.quantity ?? ""} disabled={saving || lockedProduct || Boolean(productRows[0]?.stockId)} onChange={(event) => productRows[0] && update(productRows[0].id, "quantity", event.target.value)} /></label>{snapshot.canReadCosts ? <label><span>Unit cost (₹)</span><Input aria-label={`Unit cost for ${product.name}`} type="number" inputMode="decimal" min="0" step="0.0001" placeholder="Optional" value={productRows[0]?.unitCost ?? ""} disabled={saving || lockedProduct || Boolean(productRows[0]?.stockId)} onChange={(event) => productRows[0] && update(productRows[0].id, "unitCost", event.target.value)} /></label> : <div className="opening-simple-value"><span>Unit cost</span><strong>Hidden</strong></div>}<label><span>MRP (₹)</span><Input aria-label={`MRP for ${product.name}`} type="number" inputMode="decimal" min="0" step="0.0001" placeholder="Optional" value={productRows[0]?.mrp ?? ""} disabled={saving || lockedProduct || Boolean(productRows[0]?.stockId)} onChange={(event) => productRows[0] && update(productRows[0].id, "mrp", event.target.value)} /></label><div className="opening-simple-value"><span>Value</span><strong>{snapshot.canReadCosts ? productRows[0]?.quantity && productRows[0]?.unitCost ? money.format(Number(productRows[0].quantity) * Number(productRows[0].unitCost)) : "—" : "Hidden"}</strong></div></div>}
          </div>
        </details>;
      })}</div>
      <div className="opening-stock-savebar">{error ? <div className="product-error" role="alert"><span>{error}</span>{reloadRequired && <Button type="button" variant="ghost" disabled={saving} onClick={onReload}>Reload stock</Button>}</div> : <p role="status">{saved || "Existing opening stock is locked. Blank quantities are not recorded."}</p>}<Button type="submit" disabled={saving || !dirty}>{saving ? "Posting…" : "Save quantities"}</Button></div>
    </form>}
  </>;
}
