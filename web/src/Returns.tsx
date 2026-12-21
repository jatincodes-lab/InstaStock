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

export default function Returns({ tenantId, permissions }: { tenantId: string; permissions: string[] }) {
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
  const validQuantities = enteredLines.every((line) => {
    const value = quantities[line.id];
    return /^\d+(?:\.\d{1,3})?$/.test(value) && Number(value) > 0 && Number(value) <= Number(line.remainingQuantity) && (line.allowsFraction || Number.isInteger(Number(value)));
  });
  const withinLineLimit = enteredLines.length <= 100;
  const returnReason = [selectedReason, reason.trim()].filter(Boolean).join(" — ").slice(0, 500);
  const stockEffect = [...enteredLines.reduce((totals, line) => {
    const disposition = dispositions[line.id] || "sellable";
    const bucket = `${line.unit}:${disposition}`;
    const current = totals.get(bucket) || { quantity: 0, unit: line.unit, disposition };
    current.quantity += Number(quantities[line.id]);
    totals.set(bucket, current);
    return totals;
  }, new Map<string, { quantity: number; unit: string; disposition: string }>())]
    .map(([, value]) => `${kind === "customer" ? "+" : "−"}${quantityText(String(value.quantity))} ${value.unit} ${value.disposition}`).join(" · ");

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
    if (busy || !source || !enteredLines.length || !withinLineLimit || !validQuantities || !returnReason) return;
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
    <header className="returns-heading"><div><h1>Returns</h1><p>Record customer goods received and supplier goods sent back against posted documents.</p></div><Button variant="outline" onClick={() => setReload((value) => value + 1)} disabled={loading}><RotateCcw size={15} />Refresh</Button></header>
    {kinds.length > 1 && <div className="returns-tabs" role="tablist" aria-label="Return type">{kinds.map((item) => <Button variant="unstyled" type="button" role="tab" aria-selected={kind === item} className={kind === item ? "active" : ""} key={item} onClick={() => { setKind(item); setQuantities({}); setDispositions({}); setSelectedReason(""); setReason(""); }}>{kindLabel[item]}</Button>)}</div>}
    {notice && <div className="returns-notice" role="status"><Check size={16} />{notice}</div>}
    {error && <div className="returns-error" role="alert"><AlertCircle size={16} />{error}<Button variant="unstyled" type="button" onClick={() => setReload((value) => value + 1)}>Retry</Button></div>}
    <div className="returns-grid">
      <section className="returns-card returns-create" aria-labelledby="return-create-title">
        <div className="returns-card-heading"><div><span className="returns-step">01</span><h2 id="return-create-title">New {kind} return</h2></div><small>Only posted documents can be returned.</small></div>
        {loading ? <ContentSkeleton label="Loading returnable documents" layout="list" rows={3} /> : !sources.length ? <p className="returns-muted">No posted documents have remaining returnable quantities.</p> : <form onSubmit={postReturn}>
          <div className="returns-form-grid"><div className="returns-field"><Label htmlFor="return-source">{kind === "customer" ? "Posted dispatch" : "Posted receipt"}</Label><select id="return-source" value={sourceId} onChange={(event) => changeForm(() => { setSourceId(event.target.value); setQuantities({}); setDispositions({}); })}><option value="">Choose a source document</option>{sources.map((item) => <option value={item.id} key={item.id}>{item.documentNumber} · {item.contact} · {item.warehouse}</option>)}</select></div><div className="returns-field"><Label htmlFor="return-date">Return date</Label><Input id="return-date" type="date" value={businessDate} onChange={(event) => changeForm(() => setBusinessDate(event.target.value))} required /></div></div>
          {source && <><div className="returns-source-summary"><div><strong>{source.documentNumber}</strong><span>{source.contact} · {source.warehouse}</span></div><small>Source date {source.businessDate}</small><Button variant="ghost" type="button" onClick={() => { setSourceId(""); setQuantities({}); setDispositions({}); }}>Change</Button></div>
          <div className="returns-section-title"><h3>What is coming back?</h3><span>Choose quantities and condition</span></div>
            {enteredLines.length > 100 && <p className="returns-validation" role="alert">Post up to 100 product lines at a time. Clear some quantities to continue.</p>}
            <div className="returns-lines"><div className="returns-lines-head"><span>Item</span><span>Can return</span><span>Quantity</span><span>Condition</span></div>
              {source.lines.map((line) => <div className="returns-line" key={line.id}><div className="returns-product"><strong>{line.product}</strong><small>{line.sku}{line.batch ? ` · ${line.batch}` : ""}</small></div><span className="returns-remaining"><span className="returns-mobile-label">Can return</span>{quantityText(line.remainingQuantity)} {line.unit}</span><div><span className="returns-mobile-label">Return quantity</span><Input aria-label={`Return quantity for ${line.product}`} type="number" inputMode={line.allowsFraction ? "decimal" : "numeric"} min={line.allowsFraction ? "0.001" : "1"} max={line.remainingQuantity} step={line.allowsFraction ? "0.001" : "1"} value={quantities[line.id] || ""} onChange={(event) => changeForm(() => setQuantities((current) => ({ ...current, [line.id]: event.target.value })))} placeholder="0" aria-invalid={Boolean(quantities[line.id] && (!/^\d+(?:\.\d{1,3})?$/.test(quantities[line.id]) || Number(quantities[line.id]) > Number(line.remainingQuantity) || (!line.allowsFraction && !Number.isInteger(Number(quantities[line.id])))))} /></div><div><span className="returns-mobile-label">Condition</span><select aria-label={`Condition for ${line.product}`} value={dispositions[line.id] || "sellable"} onChange={(event) => changeForm(() => setDispositions((current) => ({ ...current, [line.id]: event.target.value as "sellable" | "quarantine" | "damaged" })))}><option value="sellable">Sellable</option><option value="quarantine">Quarantine</option><option value="damaged">Damaged</option></select></div></div>)}
            </div></>}
          <div className="returns-section-title"><h3>Why is it coming back?</h3><span>Required for inventory records</span></div>
          <div className="returns-reasons">{(kind === "customer" ? ["Damaged", "Wrong item", "Customer changed mind", "Other"] : ["Damaged", "Wrong item", "Quality issue", "Other"]).map((item) => <Button key={item} variant="outline" type="button" aria-pressed={selectedReason === item} className={selectedReason === item ? "selected" : ""} onClick={() => changeForm(() => setSelectedReason((current) => current === item ? "" : item))}>{item}</Button>)}</div>
          <div className="returns-field"><Label htmlFor="return-reason">Additional note</Label><textarea id="return-reason" rows={3} maxLength={500} value={reason} onChange={(event) => changeForm(() => setReason(cleanReason(event.target.value)))} placeholder="Add a note about the return" required={!selectedReason} /></div>
          <div className="returns-submit-row"><div className="returns-stock-effect"><small>Stock effect · {source?.warehouse || "Choose a source document"}</small><strong>{stockEffect || "Select return quantities"}</strong><small>{kind === "supplier" ? "Sellable stock cannot include active reservations." : "Damaged and quarantined units stay outside sellable stock."}</small></div><Button type="submit" disabled={busy || loading || !source || !enteredLines.length || !withinLineLimit || !validQuantities || !returnReason}>{busy ? "Posting…" : "Post return"}</Button></div>
        </form>}
      </section>
      <section className="returns-card" aria-labelledby="return-history-title">
        <div className="returns-card-heading"><div><span className="returns-step">02</span><h2 id="return-history-title">Recent {kind} returns</h2></div><small>Latest 200 documents</small></div>
        {loading ? <ContentSkeleton label="Loading return history" layout="list" rows={3} /> : records.length ? <div className="returns-history">{records.map((item) => <article className="returns-history-item" key={item.id}><div><div className="returns-history-title"><strong>{item.documentNumber}</strong>{item.reversed && <span className="returns-reversed">Reversed</span>}<time>{item.businessDate}</time></div><span>{item.contact} · {item.warehouse}</span><small>{item.lineCount} lines</small><small>From <strong>{item.sourceDocumentNumber}</strong></small><ul className="returns-history-lines">{item.lines.map((line,index)=><li key={`${line.sku}-${index}`}>{line.product}{line.batch ? ` · ${line.batch}` : ""}: {quantityText(line.quantity)} {line.unit} · {line.disposition}</li>)}</ul>{item.reversalReason && <small>Reversal reason: {item.reversalReason}</small>}</div><div className="returns-history-actions"><Button variant="ghost" type="button" onClick={() => setViewing(item)}><Eye size={15} />View</Button>{item.canReverse && !item.reversed && <Button variant="ghost" type="button" className="returns-reverse-action" onClick={() => { setReversing(item); setReversalReason(""); setReversalKey(key()); setReverseError(""); }}><Undo2 size={15} />Reverse</Button>}</div></article>)}</div> : <p className="returns-muted">No returns have been posted yet.</p>}
      </section>
    </div>
    {viewing && <div className="returns-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setViewing(null); }}><section className="returns-modal returns-detail-modal" role="dialog" aria-modal="true" aria-labelledby="return-detail-title"><header><span className="returns-step"><Eye size={15} /></span><h2 id="return-detail-title">{viewing.documentNumber}</h2><Button variant="ghost" type="button" aria-label="Close return details" onClick={() => setViewing(null)}><X size={17} /></Button></header><p>{viewing.contact} · {viewing.warehouse} · {viewing.businessDate}</p><p>From {viewing.sourceDocumentNumber}{viewing.reversed ? " · Reversed" : ""}</p><ul className="returns-detail-lines">{viewing.lines.map((line,index)=><li key={`${line.sku}-${index}`}><div><strong>{line.product}</strong><small>{line.sku}{line.batch ? ` · ${line.batch}` : ""}</small></div><span>{quantityText(line.quantity)} {line.unit}</span><span>{line.disposition}</span></li>)}</ul>{viewing.reversalReason && <p>Reversal reason: {viewing.reversalReason}</p>}<footer><Button variant="outline" type="button" onClick={() => setViewing(null)}>Close</Button>{viewing.canReverse && !viewing.reversed && <Button variant="destructive" type="button" onClick={() => { setReversing(viewing); setViewing(null); setReversalReason(""); setReversalKey(key()); setReverseError(""); }}>Reverse return</Button>}</footer></section></div>}
    {reversing && <div className="returns-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !reverseBusy) setReversing(null); }}><section className="returns-modal" role="dialog" aria-modal="true" aria-labelledby="reverse-return-title"><header><span className="returns-step"><Undo2 size={15} /></span><h2 id="reverse-return-title">Reverse {reversing.documentNumber}?</h2></header><p>This removes the returned units from stock. The stock must still be available, and you cannot undo a reversal.</p><div className="returns-reversal-summary"><span>Stock after reversing</span><strong>{reversing.lines.map((line) => `−${quantityText(line.quantity)} ${line.unit} ${line.disposition}`).join(" · ")}</strong></div>{reverseError && <div className="returns-error" role="alert">{reverseError}<Button variant="unstyled" type="button" onClick={() => setReload((value) => value + 1)}>Refresh returns</Button></div>}<form onSubmit={reverseReturn}><div className="returns-field"><Label htmlFor="reversal-reason">Reversal reason</Label><textarea id="reversal-reason" rows={3} maxLength={500} value={reversalReason} onChange={(event) => { setReversalReason(cleanReason(event.target.value)); setReversalKey(key()); }} required /></div><footer><Button type="button" variant="outline" disabled={reverseBusy} onClick={() => setReversing(null)}>Cancel</Button><Button variant="destructive" type="submit" disabled={reverseBusy || !reversalReason.trim()}>{reverseBusy ? "Reversing…" : "Reverse return"}</Button></footer></form></section></div>}
  </div>;
}
