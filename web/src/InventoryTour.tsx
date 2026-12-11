import { Button } from "./components/ui/button";
import { useEffect, useState } from "react";
import { ArrowDown, ArrowUpRight, Box, PackageOpen, RotateCcw } from "lucide-react";
import "./inventory-tour.css";

const stages = [
  { action: "", main: 80, branch: 0, event: "Opening stock recorded" },
  { action: "Receive 40 packs", main: 120, branch: 0, event: "Received 40 packs at Main Warehouse" },
  { action: "Transfer 20 packs", main: 100, branch: 20, event: "Transferred 20 packs from Main to Branch" },
  { action: "Dispatch 12 packs", main: 88, branch: 20, event: "Dispatched 12 packs from Main for sale SR-018" },
];
const signup = "/?screen=signup";

export default function InventoryTour() {
  const [step, setStep] = useState(0);
  const record = stages[step];
  useEffect(() => {
    const previous = document.title;
    document.title = "Inventory software for shops and distributors | StockSpace";
    return () => { document.title = previous; };
  }, []);
  return <main className="inventory-tour">
    <header className="it-nav"><a href="/" className="it-brand"><Box/> StockSpace.</a><nav aria-label="Page navigation"><a href="#movement">Stock movement</a><a href="#plans">Pricing</a></nav><a href="/?screen=signin">Sign in ↗</a></header>
    <section className="it-hero">
      <div><small>Inventory software for shops and distributors</small><h1>Know what’s in stock.<br/><em>See what’s ready to ship.</em></h1><p>Follow each product from the receiving shelf to the customer invoice, across every warehouse.</p><div className="it-actions"><a className="it-primary" href={signup}>Start free <ArrowUpRight/></a><a href="#movement">Explore a stock movement <ArrowDown/></a></div></div>
      <aside className="it-label"><div className="it-label-top"><PackageOpen size={38}/><code>SKU / BC-042</code></div><small>Opening stock · Shelf A-04</small><h2>Masala Banana Chips</h2><div className="it-quantity">80 <span>packs</span></div><div className="it-ticket"><span>Main Warehouse</span><i aria-hidden="true"/></div></aside>
    </section>
    <section id="movement" className="it-demo"><small>Interactive stock record · Sample data</small><h2>Follow the packs.</h2><p>Receive a delivery, move stock between warehouses, then ship a sale.</p>
      <div className="it-ledger"><div className="it-ledger-title"><strong>Masala Banana Chips</strong><code>BC-042</code></div>
      <div className="it-balances" aria-live="polite">{[["Main Warehouse",record.main],["Branch",record.branch],["Total on hand",record.main+record.branch]].map(([label,value])=><div key={label}><span>{label}</span><b>{value}</b> packs</div>)}</div>
      <div className="it-controls"><Button variant="unstyled" className="it-primary" disabled={step===3} onClick={()=>setStep(s=>Math.min(3,s+1))}>{stages[step+1]?.action ?? "Dispatch complete"}</Button><Button variant="unstyled" disabled={!step} onClick={()=>setStep(0)}><RotateCcw size={15}/> Reset</Button></div>
      <ol aria-label="Movement history" aria-live="polite">{stages.slice(0,step+1).map(s=><li key={s.event}>{s.event}</li>)}</ol>
      {step===3 && <details><summary>Inspect sale SR-018</summary><p>Masala Banana Chips · BC-042<br/>12 packs dispatched from Main Warehouse.</p></details>}</div>
    </section>
    <section className="it-proof"><small>Inside StockSpace</small><h2>Trace a movement back to its sale.</h2><div>{[["Stock movement history","stock-on-hand.png"],["Sale and invoice details","sales-detail.png"]].map(([title,file])=><figure key={file}><a href={"/"+file}><img loading="lazy" src={"/"+file} alt={title+" in StockSpace"}/></a><figcaption>{title} · <a href={"/"+file}>View full size ↗</a></figcaption></figure>)}</div></section>
    <section id="plans"><small>Pricing</small><h2>Choose your warehouse capacity.</h2><div className="it-plans">{[["Free","₹0","2 users · 1 warehouse","Start free"],["Starter","₹499 / month","5 users · 3 warehouses","Coming soon"],["Business","₹1,499 / month","20 users · 10 warehouses","Coming soon"]].map(([name,price,limit,status])=><article key={name}><small>{name}</small><h3>{price}</h3><p>{limit}</p>{name==="Free"?<a href={signup}>{status} ↗</a>:<span>{status}</span>}</article>)}</div><p>Prices exclude GST.</p></section>
    <section className="it-faq"><h2>Getting started</h2><details><summary>Can I bring products from Excel?</summary><p>Save your sheet as CSV and import up to 250 products at a time. Enter opening stock separately.</p></details><details><summary>Can I export my records?</summary><p>Yes. Supported StockSpace records can be exported as CSV files.</p></details></section>
    <footer><h2>Set up your first warehouse.</h2><p>Bring your product list and start with your opening stock.</p><a className="it-primary" href={signup}>Start free <ArrowUpRight/></a><div className="it-signature" aria-hidden="true">StockSpace.</div></footer>
  </main>;
}
