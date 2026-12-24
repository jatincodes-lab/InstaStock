import { ContentSkeleton } from "./components/ui/skeleton";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AlertCircle, Check, Eye, RotateCcw, Undo2, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { AuthError, createAuthClient } from "./lib/auth.mjs";
import "./returns.css";

export type ReturnKind = "customer" | "supplier";
export type ReturnSource = {
  id: string; documentNumber: string; businessDate: string; contact: string; warehouseId: string; warehouse: string;
  lines: Array<{ id: string; productId: string; product: string; sku: string; unit: string; allowsFraction: boolean; batchId: string | null; batch: string | null; originalQuantity: string; returnedQuantity: string; remainingQuantity: string; unitCost: string | null }>;
};
export type StockReturnInput = { idempotencyKey: string; businessDate: string; reason: string; kind: ReturnKind; sourceDocumentId: string; lines: Array<{ originalDocumentLineId: string; quantity: string; disposition: "sellable" | "quarantine" | "damaged" }> };
export type StockReturn = { id: string; documentNumber: string; replay: boolean };
export type StockReturnRecord = { id: string; documentNumber: string; businessDate: string; postedAt: string; contact: string; warehouse: string; sourceDocumentId: string; sourceDocumentNumber: string; lineCount: number; quantity: string; lines: Array<{ product: string; sku: string; unit: string; batch: string | null; quantity: string; disposition: "sellable" | "quarantine" | "damaged" }>; reversed: boolean; reversalReason: string | null; canReverse: boolean };

const auth = createAuthClient();
const permissionFor: Record<ReturnKind, string> = { customer: "customer_returns.post", supplier: "supplier_returns.post" };
const kindLabel: Record<ReturnKind, string> = { customer: "Customer returns", supplier: "Supplier returns" };
const errorCopy: Record<string, string> = {
  return_quantity_exceeded: "The remaining returnable quantity changed. Refresh the source and try again.",
  insufficient_stock: "There is not enough unreserved sellable stock in this warehouse to return that quantity.",
  stock_valuation_conflict: "This return would make inventory valuation negative. Ask an administrator to reconcile stock costs.",
  idempotency_conflict: "This request key was already used for different return details. Refresh and submit again.",
  return_already_reversed: "This return has already been reversed.",
  return_reversal_stock_unavailable: "Some returned units have since been used or moved. The return cannot be reversed until the stock is available.",
  return_not_reversible: "This return has no stock movements to reverse.",
  forbidden: "You do not have permission to perform this return action.",
  not_found: "The source document is unavailable or outside your assigned locations.",
  unauthenticated: "Your session expired. Sign in again.",
};

function today() { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`; }
function errorMessage(error: unknown) { return error instanceof AuthError ? errorCopy[error.code] || (error.code === "validation_failed" ? "Check the return details and quantities." : "Returns could not be loaded. Check your connection and try again.") : "Returns could not be loaded. Check your connection and try again."; }
function quantityText(value: string) { return Number(value).toLocaleString(undefined, { maximumFractionDigits: 3 }); }
function key() { return crypto.randomUUID(); }
function cleanReason(value: string) { return [...value.replace(/[\u0000-\u001f\u007f]/g, " ")].slice(0, 500).join(""); }

const condition = { sellable: "Sellable", damaged: "Damaged", quarantine: "Quarantined" };
function displayDate(date: string) {
  return date ? new Date(date + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "Choose date";
}
function validQuantity(value: string, line: ReturnSource["lines"][number]) {
  return /^\d+(?:\.\d{1,3})?$/.test(value) && Number(value) > 0 && Number(value) <= Number(line.remainingQuantity) && (line.allowsFraction || Number.isInteger(Number(value)));
}

export default function Returns({ tenantId, permissions, onPurchases }: { onPurchases: () => void; tenantId: string; permissions: string[] }) {
  const kinds = (Object.keys(permissionFor) as ReturnKind[]).filter((kind) => permissions.includes(permissionFor[kind]));
  const [kind, setKind] = useState<ReturnKind>(kinds[0] || "customer");
  const [sources, setSources] = useState<ReturnSource[]>([]);
  const [records, setRecords] = useState<StockReturnRecord[]>([]);
  const [sourceId, setSourceId] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [dispositions, setDispositions] = useState<Record<string, "sellable" | "quarantine" | "damaged">>({});
  const [businessDate, setBusinessDate] = useState(today);
  const [selectedReason, setSelectedReason] = useState("");
  const [reason, setReason] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(key);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const [reversing, setReversing] = useState<StockReturnRecord | null>(null);
  const [reversalReason, setReversalReason] = useState("");
  const [reversalKey, setReversalKey] = useState(key);
  const [reverseBusy, setReverseBusy] = useState(false);
  const [reverseError, setReverseError] = useState("");
  const [viewing, setViewing] = useState<StockReturnRecord | null>(null);

  useEffect(() => { if (kinds.length && !kinds.includes(kind)) setKind(kinds[0]); }, [kinds.join(","), kind]);
  useEffect(() => {
    if (!kinds.includes(kind)) { setLoading(false); return; }
    let active = true;
    setLoading(true); setError("");
    Promise.all([auth.returnSources(tenantId, kind), auth.returns(tenantId, kind)]).then(([nextSources, nextRecords]) => {
      if (!active) return;
      setSources(nextSources); setRecords(nextRecords);
      setSourceId((current) => nextSources.some((source) => source.id === current) ? current : nextSources[0]?.id || "");
    }).catch((reason) => { if (active) setError(errorMessage(reason)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [tenantId, kind, reload]);

  const source = useMemo(() => sources.find((item) => item.id === sourceId) || null, [sources, sourceId]);
  const enteredLines = source?.lines.filter((line) => quantities[line.id]?.trim()) || [];
  const customer = kind === "customer";
  const supplierEmpty = !customer && !loading && !error && !sources.length;
  const quantityReady = enteredLines.length > 0 && enteredLines.length <= 100 && enteredLines.every(line => validQuantity(quantities[line.id], line));
  const returnReason = [selectedReason, reason.trim()].filter(Boolean).join(" — ");
  const ready = !busy && !loading && !!source && !!businessDate && quantityReady && !!selectedReason && returnReason.length <= 500;


  function resetForm() {
    changeForm(() => {
      setQuantities({}); setDispositions({}); setSelectedReason(""); setReason(""); setBusinessDate(today()); setError("");
    });
  }

  function setQuantity(id: string, value: string) {
    changeForm(() => setQuantities(current => ({ ...current, [id]: value })));
  }

  useEffect(() => {
    if (!reversing && !viewing) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape" && !reverseBusy) { setReversing(null); setViewing(null); }
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [reversing, viewing, reverseBusy]);

  function changeForm(update: () => void) { update(); setIdempotencyKey(key()); setNotice(""); }
  async function postReturn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || !source) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await auth.createReturn(tenantId, { idempotencyKey, businessDate, reason: returnReason, kind, sourceDocumentId: source.id, lines: enteredLines.map((line) => ({ originalDocumentLineId: line.id, quantity: quantities[line.id], disposition: dispositions[line.id] || "sellable" })) });
      setNotice(`${result.documentNumber} ${result.replay ? "was already posted" : "posted"}.`);
      setQuantities({}); setDispositions({}); setSelectedReason(""); setReason(""); setIdempotencyKey(key()); setReload((value) => value + 1);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function reverseReturn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reversing || !reversalReason.trim() || reverseBusy) return;
    setReverseBusy(true); setReverseError("");
    try {
      const result = await auth.reverseReturn(tenantId, reversing.id, { idempotencyKey: reversalKey, reason: reversalReason.trim() });
      setNotice(`${result.documentNumber} ${result.replay ? "was already posted" : "posted"} to reverse ${reversing.documentNumber}.`);
      setReversing(null); setReversalReason(""); setReversalKey(key()); setReload((value) => value + 1);
    } catch (reason) { setReverseError(errorMessage(reason)); }
    finally { setReverseBusy(false); }
  }

  if (!kinds.length) return <section className="returns-empty"><AlertCircle size={22} /><h2>No return permission</h2><p>Ask your workspace administrator for access.</p></section>;

  return <div className="returns-page">
    <header className="returns-heading"><div><h1>Returns</h1><p>Record customer goods received and supplier goods sent back against posted documents.</p></div><Button variant="outline" onClick={() => setReload((value) => value + 1)} disabled={loading || busy}>Refresh</Button></header>
    {kinds.length > 1 && <div className="returns-tabs" role="tablist" aria-label="Return type">{kinds.map((item) => <Button variant="unstyled" type="button" role="tab" aria-selected={kind === item} className={kind === item ? "active" : ""} key={item} disabled={busy} onClick={() => { if (kind !== item) { resetForm(); setSources([]); setRecords([]); setLoading(true); setKind(item); } }}>{kindLabel[item]}</Button>)}</div>}
    {notice && <div className="returns-notice" role="status"><Check size={16} />{notice}</div>}
    {error && <div className="returns-error" role="alert"><AlertCircle size={16} />{error}<Button variant="unstyled" type="button" onClick={() => setReload((value) => value + 1)}>Retry</Button></div>}
    <div className={supplierEmpty ? "returns-supplier-grid" : "returns-grid"}>
      {supplierEmpty ? <section className="returns-card returns-supplier">
        <RotateCcw size={64} />
        <h2>Nothing to send back to suppliers yet</h2>
        <p>You can return goods against purchase receipts you have already posted. Once you receive stock from a supplier, it will show up here.</p>
        <div className="returns-help-actions">
          {permissions.includes("purchases.read") && <Button onClick={onPurchases}>Go to Purchases</Button>}
          <Button variant="outline" onClick={() => document.getElementById("supplier-steps")?.focus()}>How supplier returns work</Button>
        </div>
        <ol id="supplier-steps" tabIndex={-1}>
          <li><strong>Receive goods</strong>Post a purchase receipt from your supplier.</li>
          <li><strong>Open Returns</strong>Pick the receipt and the items going back.</li>
          <li><strong>Post the return</strong>Stock goes down and the document is kept.</li>
        </ol>
      </section> : <section className="returns-card returns-create" aria-labelledby="return-create-title">
        <h2 id="return-create-title">New {kind} return</h2>
        {loading ? <ContentSkeleton label="Loading returnable documents" layout="list" rows={3} /> : !source ? <p className="returns-muted">{error ? "Unable to load documents." : "No posted documents have remaining quantities to return."}</p> : <form onSubmit={postReturn}><fieldset disabled={busy}>
          <h3>Which {customer ? "dispatch" : "receipt"} is it from? <small>Only posted {customer ? "dispatches" : "receipts"} can be returned.</small></h3>
          <div className="returns-form-grid">
            <label className="returns-picker"><span><strong>{source.documentNumber} · {source.contact}</strong><small>{source.warehouse} · {customer ? "dispatched" : "received"} {displayDate(source.businessDate)}</small></span>
              <b>Change ▾</b>
              <select aria-label={customer ? "Posted dispatch" : "Posted receipt"} value={sourceId} onChange={event => changeForm(() => { setSourceId(event.target.value); setQuantities({}); setDispositions({}); })}>
                {sources.map(item => <option value={item.id} key={item.id}>{item.documentNumber} · {item.contact} · {item.warehouse} · {displayDate(item.businessDate)}</option>)}
              </select>
            </label>
            <label className="returns-picker">{displayDate(businessDate)}<small>▾</small>
              <input aria-label="Return date" type="date" value={businessDate} onChange={event => changeForm(() => setBusinessDate(event.target.value))} required />
            </label>
          </div>
          <h3>What is {customer ? "coming" : "going"} back?</h3>
            {enteredLines.length > 100 && <p className="returns-validation" role="alert">Post up to 100 product lines at a time. Clear some quantities to continue.</p>}
            <div className="returns-lines"><div className="returns-lines-head"><span>Item</span><span>Can return</span><span>Return quantity</span><span>Condition</span></div>
              {source.lines.map(line => {
                const value = quantities[line.id] || "";
                const max = Number(line.remainingQuantity);
                const amount = Number(value);
                function adjust(delta: number) {
                  const next = Math.min(max, Math.max(0, amount + delta));
                  setQuantity(line.id, next ? String(Number(next.toFixed(3))) : "");
                }
                return <div className="returns-line" key={line.id}>
                  <div className="returns-product"><strong>{line.product}</strong><small>{line.sku}{line.batch && " · " + line.batch}<span className="returns-mobile-label"> · {quantityText(line.remainingQuantity)} {line.unit} can be returned</span></small></div>
                  <span className="returns-remaining">{quantityText(line.remainingQuantity)} {line.unit}</span>
                  <div><span className="returns-mobile-label">Quantity</span>
                    <div className="returns-stepper">
                      <Button variant="unstyled" type="button" aria-label={"Decrease " + line.product} disabled={amount <= 0} onClick={() => adjust(-1)}>−</Button>
                      <Input aria-label={"Return quantity for " + line.product} type="number" inputMode={line.allowsFraction ? "decimal" : "numeric"} min={line.allowsFraction ? "0.001" : "1"} max={max} step={line.allowsFraction ? "0.001" : "1"} value={value} onChange={event => setQuantity(line.id, event.target.value)} placeholder="0" aria-invalid={!!value && !validQuantity(value, line)} />
                      <Button variant="unstyled" type="button" aria-label={"Increase " + line.product} disabled={amount >= max} onClick={() => adjust(1)}>+</Button>
                    </div>
                    <small>of {quantityText(line.remainingQuantity)} · <Button variant="unstyled" type="button" onClick={() => setQuantity(line.id, line.remainingQuantity)}>Return all</Button></small>
                  </div>
                  <div><span className="returns-mobile-label">Condition</span><select aria-label={`Condition for ${line.product}`} value={dispositions[line.id] || "sellable"} onChange={(event) => changeForm(() => setDispositions((current) => ({ ...current, [line.id]: event.target.value as "sellable" | "quarantine" | "damaged" })))}><option value="sellable">Sellable</option><option value="quarantine">Quarantined</option><option value="damaged">Damaged</option></select></div>
                </div>;
              })}
            </div>
            <p className="returns-muted">{customer ? "Sellable goes back on the shelf. Damaged and quarantined units stay outside sellable stock." : "Only unreserved sellable stock can be sent back as sellable."}</p>
          <h3>Why is it {customer ? "coming" : "going"} back? <b>*</b> <small>Needed for your inventory records</small></h3>
          <div className="returns-reasons">{(kind === "customer" ? ["Damaged", "Wrong item", "Customer changed mind", "Other"] : ["Damaged", "Wrong item", "Quality issue", "Other"]).map((item) => <Button key={item} variant="outline" type="button" aria-pressed={selectedReason === item} className={selectedReason === item ? "selected" : ""} onClick={() => changeForm(() => setSelectedReason((current) => current === item ? "" : item))}>{selectedReason === item && <Check size={16} strokeWidth={3} />}{item}</Button>)}</div>
          <textarea aria-label="Additional note" id="return-reason" rows={2} maxLength={500} value={reason} onChange={(event) => changeForm(() => setReason(cleanReason(event.target.value)))} placeholder="Additional note (optional)" />
          {returnReason.length > 500 && <p className="returns-validation" role="alert">Shorten the note by {returnReason.length - 500} characters to include the reason.</p>}
          <div className="returns-stock-effect" aria-live="polite">
            <small>Stock effect · {source.warehouse}</small>
            {quantityReady ? enteredLines.map(line => <strong key={line.id}>
              {customer ? "+" : "−"}{quantityText(quantities[line.id])} {line.unit} · {line.product}{line.batch && " · " + line.batch} {customer ? "→" : "from"} {condition[dispositions[line.id] || "sellable"]} stock
            </strong>) : <strong className="pending">{enteredLines.length ? "Check the return quantities" : customer ? "Choose how many are coming back" : "Choose how many are going back"}</strong>}
            <p>{!quantityReady ? "We’ll show what changes in stock here." : enteredLines.some(line => !dispositions[line.id] || dispositions[line.id] === "sellable") ? customer ? "Sellable stock increases." : "Sellable stock decreases." : "Sellable stock does not change."}</p>
            <div className="returns-checks">{Object.entries({ Quantity: quantityReady, Reason: !!selectedReason }).map(([label, done]) =>
              <span key={label}><i aria-label={done ? "Complete" : "Incomplete"}>{done && <Check size={13} />}</i>{label}</span>)}</div>
          </div>
          <div className="returns-submit-row">
            <Button variant="outline" type="button" onClick={resetForm}>Cancel</Button>
            <Button type="submit" disabled={!ready}>{busy ? "Posting…" : "Post return"}</Button>
          </div>

        </fieldset></form>}
      </section>}
      {supplierEmpty && !records.length ? <p className="returns-muted">Recent supplier returns: none posted yet.</p> : <section className="returns-card returns-recent" aria-labelledby="return-history-title">
        <div className="returns-card-heading"><h2 id="return-history-title">Recent returns</h2><small>Latest 200</small></div>
        {loading ? <ContentSkeleton label="Loading return history" layout="list" rows={3} /> : records.length ? <div className="returns-history">{records.map((item) => <article className="returns-history-item" key={item.id}><div><div className="returns-history-title"><strong>{item.documentNumber}</strong>{item.reversed && <span className="returns-reversed">Reversed</span>}<time>{displayDate(item.businessDate)}</time></div><span>{item.contact} · {item.warehouse}</span><ul className="returns-history-lines">{item.lines.map((line,index)=><li key={`${line.sku}-${index}`}>{line.product}{line.batch ? ` · ${line.batch}` : ""} · <strong>{quantityText(line.quantity)} {line.unit}</strong> · {condition[line.disposition]}</li>)}</ul><small>From <strong>{item.sourceDocumentNumber}</strong></small>{item.reversalReason && <small>Reversal reason: {item.reversalReason}</small>}</div><div className="returns-history-actions"><Button variant="ghost" type="button" onClick={() => setViewing(item)}>View</Button>{item.canReverse && !item.reversed && <Button variant="ghost" type="button" className="returns-reverse-action" onClick={() => { setReversing(item); setReversalReason(""); setReversalKey(key()); setReverseError(""); }}>Reverse</Button>}</div></article>)}</div> : <p className="returns-muted">No returns have been posted yet.</p>}
        {!!records.length && <p className="returns-muted">Reversing a return {customer ? "takes the goods back out of stock" : "adds the goods back to stock"}. It stays in this list, marked Reversed.</p>}
      </section>}
    </div>
    {viewing && <div className="returns-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setViewing(null); }}><section className="returns-modal returns-detail-modal" role="dialog" aria-modal="true" aria-labelledby="return-detail-title"><header><span className="returns-step"><Eye size={15} /></span><h2 id="return-detail-title">{viewing.documentNumber}</h2><Button variant="ghost" type="button" aria-label="Close return details" onClick={() => setViewing(null)}><X size={17} /></Button></header><p>{viewing.contact} · {viewing.warehouse} · {viewing.businessDate}</p><p>From {viewing.sourceDocumentNumber}{viewing.reversed ? " · Reversed" : ""}</p><ul className="returns-detail-lines">{viewing.lines.map((line,index)=><li key={`${line.sku}-${index}`}><div><strong>{line.product}</strong><small>{line.sku}{line.batch ? ` · ${line.batch}` : ""}</small></div><span>{quantityText(line.quantity)} {line.unit}</span><span>{line.disposition}</span></li>)}</ul>{viewing.reversalReason && <p>Reversal reason: {viewing.reversalReason}</p>}<footer><Button variant="outline" type="button" onClick={() => setViewing(null)}>Close</Button>{viewing.canReverse && !viewing.reversed && <Button variant="destructive" type="button" onClick={() => { setReversing(viewing); setViewing(null); setReversalReason(""); setReversalKey(key()); setReverseError(""); }}>Reverse return</Button>}</footer></section></div>}
    {reversing && <div className="returns-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !reverseBusy) setReversing(null); }}><section className="returns-modal" role="dialog" aria-modal="true" aria-labelledby="reverse-return-title"><header><span className="returns-step"><Undo2 size={15} /></span><h2 id="reverse-return-title">Reverse {reversing.documentNumber}?</h2></header><p>{customer ? "This removes the returned units from stock. The stock must still be available." : "This restores the returned units to stock."} You cannot undo a reversal.</p><div className="returns-reversal-summary"><span>Stock after reversing</span><strong>{reversing.lines.map((line) => `${customer ? "−" : "+"}${quantityText(line.quantity)} ${line.unit} ${line.disposition}`).join(" · ")}</strong></div>{reverseError && <div className="returns-error" role="alert">{reverseError}<Button variant="unstyled" type="button" onClick={() => setReload((value) => value + 1)}>Refresh returns</Button></div>}<form onSubmit={reverseReturn}><div className="returns-field"><Label htmlFor="reversal-reason">Reversal reason</Label><textarea id="reversal-reason" rows={3} maxLength={500} value={reversalReason} onChange={(event) => { setReversalReason(cleanReason(event.target.value)); setReversalKey(key()); }} required /></div><footer><Button type="button" variant="outline" disabled={reverseBusy} onClick={() => setReversing(null)}>Cancel</Button><Button variant="destructive" type="submit" disabled={reverseBusy || !reversalReason.trim()}>{reverseBusy ? "Reversing…" : "Reverse return"}</Button></footer></form></section></div>}
  </div>;
}
