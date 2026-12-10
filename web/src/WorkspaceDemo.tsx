import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, BarChart3, Boxes, LayoutDashboard, Package, Receipt, RotateCcw, ShoppingCart, Warehouse } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import "./workspace-demo.css";

const products = [
  { sku: "PAN-101", name: "Masala banana chips", opening: 96, price: 4500, reorder: 15 },
  { sku: "PAN-102", name: "Sea salt banana chips", opening: 54, price: 4000, reorder: 15 },
  { sku: "PAN-103", name: "Roasted cashews", opening: 38, price: 12000, reorder: 10 },
  { sku: "PAN-104", name: "Millet crackers", opening: 8, price: 6500, reorder: 10 },
];
const customers = ["Northside Market", "Cedar Pantry", "Fern Corner Store"];
const stages = ["Ready to dispatch", "Dispatched", "Awaiting payment", "Paid"] as const;
type Stage = 0 | 1 | 2 | 3;
type Order = { id: number; product: number; customer: number; quantity: number; stage: Stage; dispatch?: number };
const sampleOrders: Order[] = [
  { id: 101, product: 0, customer: 2, quantity: 24, stage: 3, dispatch: 1 },
  { id: 102, product: 1, customer: 1, quantity: 12, stage: 2, dispatch: 2 },
  { id: 103, product: 0, customer: 0, quantity: 16, stage: 0 },
];
const views = [
  { name: "Overview", icon: LayoutDashboard },
  { name: "Stock on hand", icon: Boxes },
  { name: "Sales orders", icon: ShoppingCart },
  { name: "Stock ledger", icon: BarChart3 },
  { name: "Sales report", icon: Receipt },
] as const;
type View = typeof views[number]["name"];
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2, minimumFractionDigits: 0 });
const amount = (order: Order) => order.quantity * products[order.product].price;
const orderNumber = (id: number) => `SO-${id}`;

export default function WorkspaceDemo({ embedded = false }: { embedded?: boolean }) {
  const [view, setView] = useState<View>("Overview");
  const [orders, setOrders] = useState(sampleOrders);
  const [selected, setSelected] = useState(103);
  const [product, setProduct] = useState(0);
  const [customer, setCustomer] = useState(0);
  const [quantity, setQuantity] = useState("1");
  const [query, setQuery] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [ledgerFilter, setLedgerFilter] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const focusView = useRef(false);
  const id = useId();
  useLayoutEffect(() => {
    if (focusView.current) heading.current?.focus();
    focusView.current = false;
  }, [view]);
  const stock = products.map((item, index) => {
    const lines = orders.filter((order) => order.product === index);
    const onHand = item.opening - lines.filter((order) => order.stage > 0).reduce((sum, order) => sum + order.quantity, 0);
    const reserved = lines.filter((order) => order.stage === 0).reduce((sum, order) => sum + order.quantity, 0);
    return { ...item, onHand, available: onHand - reserved };
  });
  const ready = orders.filter((order) => order.stage === 0);
  const low = stock.filter((item) => item.available <= item.reorder);
  const due = orders.filter((order) => order.stage === 2).reduce((sum, order) => sum + amount(order), 0);
  const collected = orders.filter((order) => order.stage === 3).reduce((sum, order) => sum + amount(order), 0);
  const active = orders.find((order) => order.id === selected) ?? sampleOrders[2];
  const movements = orders.filter((order) => order.dispatch !== undefined).sort((a, b) => (a.dispatch ?? 0) - (b.dispatch ?? 0))
    .map((order, index, dispatched) => ({
      order,
      balance: products[order.product].opening - dispatched.slice(0, index + 1)
        .filter((line) => line.product === order.product).reduce((sum, line) => sum + line.quantity, 0),
    })).reverse();
  const matchingMovements = movements.filter(({ order }) => ledgerFilter === "" || order.product === Number(ledgerFilter));
  const search = query.trim().toLowerCase();
  const matchingStock = (lowOnly ? low : stock).filter((item) => `${item.name} ${item.sku}`.toLowerCase().includes(search));

  function navigate(next: View, orderId?: number, filter = "") {
    if (orderId !== undefined) setSelected(orderId);
    if (next === "Stock ledger") setLedgerFilter(filter);
    if (next === view) heading.current?.focus();
    else focusView.current = true;
    setView(next);
    setError("");
    setMessage("");
  }

  function reset() {
    setOrders(sampleOrders);
    setSelected(103);
    setProduct(0);
    setCustomer(0);
    setQuantity("1");
    setQuery("");
    setLowOnly(false);
    setLedgerFilter("");
    navigate("Overview");
    setMessage("Sample workspace restored.");
  }

  function createOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const units = Number(quantity);
    if (!Number.isInteger(units) || units < 1 || units > stock[product].available) {
      setError("Enter a whole quantity within the available stock.");
      return;
    }
    const nextId = orders[orders.length - 1].id + 1;
    setOrders([...orders, { id: nextId, product, customer, quantity: units, stage: 0 }]);
    setSelected(nextId);
    setQuantity("1");
    setError("");
    setMessage(`${orderNumber(nextId)} created. ${units} units reserved.`);
  }

  function advance(order: Order) {
    if (order.stage === 3) return;
    const stage = (order.stage + 1) as Stage;
    setOrders((current) => current.map((line) => line.id === order.id && line.stage === order.stage
      ? { ...line, stage, dispatch: stage === 1 ? Math.max(...current.map((entry) => entry.dispatch ?? 0)) + 1 : line.dispatch } : line));
    setMessage([
      "",
      `${order.quantity} units dispatched. Stock on hand and the ledger are updated.`,
      `Sample invoice INV-${order.id} issued for ${money.format(amount(order) / 100)}.`,
      `Sample payment of ${money.format(amount(order) / 100)} recorded.`,
    ][stage]);
  }

  const Heading = embedded ? "h3" : "h1";
  return <div className={`workspace-demo${embedded ? " workspace-demo--embedded" : ""}`}>
    <header className="demo-toolbar">
      <span className="demo-brand"><span><Package size={18} aria-hidden="true" /></span>Stockroom</span>
      <span className="demo-mode">Demo workspace</span>
      <div className="demo-toolbar-actions">
        {embedded
          ? <Button variant="outline" size="sm" asChild><a href="/demo">Open full demo <ArrowUpRight size={15} /></a></Button>
          : <><Button variant="ghost" size="sm" asChild><a href="/#try-stockroom"><ArrowLeft size={15} /> Home</a></Button>
            <Button size="sm" asChild><a href="/?screen=signup">Start free <ArrowUpRight size={15} /></a></Button></>}
      </div>
    </header>
    <div className="demo-layout">
      <aside className="demo-sidebar">
        <div className="demo-location"><Warehouse size={17} aria-hidden="true" /><span><strong>Harbor Pantry</strong><small>Main Warehouse</small></span></div>
        <nav aria-label="Demo workspace">
          {views.map(({ name, icon: Icon }) => <Button key={name} type="button" variant="ghost" aria-current={view === name ? "page" : undefined} onClick={() => navigate(name)}><Icon size={16} aria-hidden="true" />{name}</Button>)}
        </nav>
        <Button type="button" variant="ghost" className="demo-reset" onClick={reset}><RotateCcw size={15} aria-hidden="true" /> Reset demo</Button>
      </aside>
      <section className="demo-content" aria-labelledby={id}>
        <div className="demo-heading">
          <Heading ref={heading} id={id} tabIndex={-1}>{view === "Overview" ? "Your inventory at a glance" : view}</Heading>
          <p>{{
            Overview: "Explore with sample data. Changes are temporary and reset when you reload.",
            "Stock on hand": "Compare physical stock with what’s available to sell.",
            "Sales orders": "Create a sample order or take an existing one from dispatch to payment.",
            "Stock ledger": "See how each dispatch changed the warehouse balance.",
            "Sales report": "Review issued invoices and see which ones are paid.",
          }[view]}</p>
        </div>
        <div className="demo-feedback" role="status">{message}</div>
        {view === "Overview" && <>
          <div className="demo-metrics">
            <button type="button" onClick={() => navigate("Sales orders", ready[0]?.id)}><span>Ready to dispatch</span><strong>{ready.length}</strong></button>
            <button type="button" onClick={() => { setQuery(""); setLowOnly(true); navigate("Stock on hand"); }}><span>Low stock products</span><strong>{low.length}</strong></button>
            <button type="button" onClick={() => navigate("Sales report")}><span>Outstanding</span><strong>{money.format(due / 100)}</strong></button>
            <div><span>Payments recorded</span><strong>{money.format(collected / 100)}</strong></div>
          </div>
          <div className="demo-overview-grid">
            <section className="demo-card demo-guide">
              <ShoppingCart size={23} aria-hidden="true" />
              <h4>Try a sale from start to finish</h4>
              <p>Dispatch a sample order, issue its invoice, and record payment. See your stock and balances update as you go.</p>
              <Button type="button" onClick={() => navigate("Sales orders", ready[0]?.id)}>Try a sales order <ArrowRight size={16} /></Button>
            </section>
            <section className="demo-card">
              <h4>Recent stock activity</h4>
              <ul className="demo-activity">{movements.slice(0, 3).map(({ order }) => <li key={order.id}><Package size={16} aria-hidden="true" /><span><strong>{products[order.product].name}</strong><small>Dispatched · {orderNumber(order.id)}</small></span><b>−{order.quantity}</b></li>)}</ul>
              <Button type="button" variant="ghost" onClick={() => navigate("Stock ledger")}>View stock ledger <ArrowRight size={15} /></Button>
            </section>
          </div>
        </>}
        {view === "Stock on hand" && <>
          <div className="demo-stock-filters">
            <label className="demo-field">Find a product<Input type="search" value={query} placeholder="Product name or SKU" onChange={(event) => setQuery(event.target.value)} /></label>
            <label className="demo-checkbox"><input type="checkbox" checked={lowOnly} onChange={(event) => setLowOnly(event.target.checked)} /> Low stock only</label>
          </div>
          <div className="demo-list">
            {matchingStock.map((item) =>
              <article className="demo-list-row" key={item.sku}>
                <span><strong>{item.name}</strong><small>{item.sku}</small></span>
                <span className="demo-quantity"><strong>{item.onHand}</strong><small>On hand</small></span>
                <span className="demo-quantity"><strong>{item.available}</strong><small>{item.available <= item.reorder ? "Available · low" : "Available"}</small></span>
                <Button type="button" variant="outline" size="sm" onClick={() => navigate("Stock ledger", undefined, String(products.findIndex((entry) => entry.sku === item.sku)))}>Movements <ArrowRight size={14} /></Button>
              </article>)}
            {!matchingStock.length && <p className="demo-empty">No products match the current filters.</p>}
          </div>
        </>}
        {view === "Sales orders" && <div className="demo-sales-grid">
          <section className="demo-card">
            <label className="demo-field">Open an order<select value={selected} onChange={(event) => { setSelected(Number(event.target.value)); setMessage(""); }}>
              {[...orders].reverse().map((order) => <option key={order.id} value={order.id}>{orderNumber(order.id)} · {customers[order.customer]}</option>)}
            </select></label>
            <div className="demo-order-summary"><h4>{orderNumber(active.id)}</h4><span>{stages[active.stage]}</span></div>
            <p>{active.quantity} × {products[active.product].name} · <strong>{money.format(amount(active) / 100)}</strong></p>
            {active.stage >= 2 && <p>Invoice INV-{active.id} · Balance due {money.format(active.stage === 3 ? 0 : amount(active) / 100)}</p>}
            {active.stage === 3
              ? <Button type="button" variant="outline" onClick={() => navigate("Stock ledger", undefined, String(active.product))}>View stock movement <ArrowRight size={16} /></Button>
              : <Button type="button" onClick={() => advance(active)}>{["Dispatch order", "Issue invoice", "Record sample payment"][active.stage]} <ArrowRight size={16} /></Button>}
          </section>
          <form className="demo-card demo-form" onSubmit={createOrder}>
            <h4>Create a sample order</h4>
            <label className="demo-field">Customer<select value={customer} onChange={(event) => setCustomer(Number(event.target.value))}>
              {customers.map((name, index) => <option key={name} value={index}>{name}</option>)}
            </select></label>
            <label className="demo-field">Product<select value={product} onChange={(event) => { setProduct(Number(event.target.value)); setError(""); }}>
              {stock.map((item, index) => <option key={item.sku} value={index}>{item.name} · {item.available} available</option>)}
            </select></label>
            <label className="demo-field">Quantity<Input type="number" min={1} step={1} max={stock[product].available || undefined} required value={quantity} onChange={(event) => { setQuantity(event.target.value); setError(""); }} /></label>
            {error && <p role="alert">{error}</p>}
            {stock[product].available === 0 && <p>Choose a product with available stock.</p>}
            <Button type="submit" variant="outline" disabled={stock[product].available === 0}>Create order</Button>
          </form>
        </div>}
        {view === "Stock ledger" && <>
          <label className="demo-field demo-filter">Product<select value={ledgerFilter} onChange={(event) => setLedgerFilter(event.target.value)}>
            <option value="">All products</option>
            {products.map((item, index) => <option value={index} key={item.sku}>{item.name}</option>)}
          </select></label>
          <div className="demo-list">
            {matchingMovements.map(({ order, balance }) => <article className="demo-list-row" key={order.id}>
              <span><strong>{products[order.product].name}</strong><small>Dispatched · Main Warehouse</small></span>
              <span className="demo-quantity"><strong>−{order.quantity}</strong><small>Change</small></span>
              <span className="demo-quantity"><strong>{balance}</strong><small>Balance</small></span>
              <Button type="button" variant="outline" size="sm" onClick={() => navigate("Sales orders", order.id)}>{orderNumber(order.id)} <ArrowRight size={14} /></Button>
            </article>)}
            {!matchingMovements.length && <p className="demo-empty">No dispatches for this product yet.</p>}
          </div>
        </>}
        {view === "Sales report" && <>
          <div className="demo-metrics">
            <div><span>Total invoiced</span><strong>{money.format((due + collected) / 100)}</strong></div>
            <div><span>Payments recorded</span><strong>{money.format(collected / 100)}</strong></div>
            <div><span>Balance due</span><strong>{money.format(due / 100)}</strong></div>
          </div>
          <div className="demo-list">
            {[...orders].reverse().filter((order) => order.stage >= 2).map((order) => <article className="demo-list-row" key={order.id}>
              <span><strong>INV-{order.id}</strong><small>{customers[order.customer]}</small></span>
              <span className="demo-quantity"><strong>{money.format(amount(order) / 100)}</strong><small>Invoiced</small></span>
              <span className="demo-quantity"><strong>{money.format(order.stage === 3 ? 0 : amount(order) / 100)}</strong><small>Balance due</small></span>
              <Button type="button" variant="outline" size="sm" onClick={() => navigate("Sales orders", order.id)}>View order <ArrowRight size={14} /></Button>
            </article>)}
          </div>
        </>}
      </section>
    </div>
  </div>;
}
