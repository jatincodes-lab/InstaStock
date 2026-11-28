import { useEffect, useMemo, useRef, useState } from "react";
import "./stock-desk.css";

type StockItem = { sku: string; name: string; quantity: number; price: number };
type ReceiptLine = { name: string; quantity: number; price: number };

const startingItems: StockItem[] = [
  { sku: "SKU-4821", name: "Basmati rice 5 kg", quantity: 120, price: 640 },
  { sku: "SKU-3307", name: "Cotton tee, navy", quantity: 48, price: 499 },
  { sku: "SKU-1190", name: "USB-C cable 1 m", quantity: 9, price: 299 },
  { sku: "SKU-5562", name: "Steel bolts M8, box", quantity: 210, price: 180 },
  { sku: "SKU-2045", name: "LED desk lamp", quantity: 0, price: 1250 },
];
const firstReceiptQuantities = [24, 40, 60, 30];
const secondReceiptQuantities = [12, 18, 10];
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const receiptMoney = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });

function statusFor(quantity: number) {
  return quantity === 0 ? ["Out of stock", "is-out"] : quantity <= 15 ? ["Low stock", "is-low"] : ["In stock", "is-in"];
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, ms));
}

function AnimatedNumber({ value, reduced, format }: { value: number; reduced: boolean; format: (number: number) => string }) {
  const [shown, setShown] = useState(value);
  const shownRef = useRef(value);
  const targetRef = useRef(value);
  const elapsedRef = useRef(0);
  useEffect(() => {
    if (targetRef.current !== value) { targetRef.current = value; elapsedRef.current = 0; }
    if (reduced) { shownRef.current = value; setShown(value); elapsedRef.current = 0; return; }
    if (shownRef.current === value) return;
    let frame = 0;
    let previous = 0;
    const start = shownRef.current;
    const tick = (time: number) => {
      if (previous) elapsedRef.current += Math.min(time - previous, 50);
      previous = time;
      const progress = Math.min(elapsedRef.current / 900, 1);
      const eased = 1 - (1 - progress) ** 3;
      const next = Math.round(start + (value - start) * eased);
      shownRef.current = next; setShown(next);
      if (progress < 1) frame = requestAnimationFrame(tick);
      else { shownRef.current = value; setShown(value); elapsedRef.current = 0; }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, reduced]);
  return <>{format(shown)}</>;
}

function barcodeMarkup(seed: number) {
  let state = seed >>> 0;
  const bars: { x: number; width: number }[] = [];
  let x = 0;
  while (x < 284) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const width = 1 + (state % 4);
    if (state & 4) bars.push({ x, width });
    x += width + 1 + ((state >>> 4) % 2);
  }
  return bars;
}

export default function StockDesk() {
  const [items, setItems] = useState(startingItems);
  const [orders, setOrders] = useState(64);
  const [receiptNumber, setReceiptNumber] = useState(1042);
  const [receiptLines, setReceiptLines] = useState<ReceiptLine[]>([
    { name: startingItems[0].name, quantity: 60, price: startingItems[0].price },
    { name: startingItems[2].name, quantity: 10, price: startingItems[2].price },
  ]);
  const [totalsVisible, setTotalsVisible] = useState(true);
  const [receiptUpdated, setReceiptUpdated] = useState(true);
  const [scanStatus, setScanStatus] = useState<"ready" | "scanning" | "matched">("ready");
  const [matchedItem, setMatchedItem] = useState(startingItems[0]);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [flashes, setFlashes] = useState<Record<number, "received" | "sold">>({});
  const [deltas, setDeltas] = useState<Record<number, { text: string; key: number }>>({});
  const itemsRef = useRef(items);
  const barcode = useMemo(() => barcodeMarkup(4821), []);
  const units = items.reduce((sum, item) => sum + item.quantity, 0);
  const stockValue = items.reduce((sum, item) => sum + item.quantity * item.price, 0);
  const receiptSubtotal = receiptLines.reduce((sum, line) => sum + line.quantity * line.price, 0);
  const cgst = receiptSubtotal * .09;
  const sgst = receiptSubtotal * .09;

  itemsRef.current = items;
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(media.matches);
    update(); media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (reducedMotion) return;
    let cancelled = false;
    const wait = async (duration: number) => {
      await sleep(duration);
      return !cancelled;
    };
    const run = async () => {
      let cycle = 0;
      let previousFirstIndex = -1;
      while (!cancelled) {
        const candidates = startingItems.map((_, index) => index).filter((index) => index !== previousFirstIndex);
        const firstIndex = candidates[Math.floor(Math.random() * candidates.length)];
        previousFirstIndex = firstIndex;
        const secondCandidates = startingItems.map((_, index) => index).filter((index) => index !== firstIndex);
        const secondIndex = secondCandidates[Math.floor(Math.random() * secondCandidates.length)];
        const firstQuantity = firstReceiptQuantities[Math.floor(Math.random() * firstReceiptQuantities.length)];
        const secondQuantity = secondReceiptQuantities[Math.floor(Math.random() * secondReceiptQuantities.length)];
        const lines = [
          { name: startingItems[firstIndex].name, quantity: firstQuantity, price: startingItems[firstIndex].price },
          { name: startingItems[secondIndex].name, quantity: secondQuantity, price: startingItems[secondIndex].price },
        ];
        setScanStatus("scanning");
        if (!await wait(1400 + Math.random() * 850)) break;
        setMatchedItem(startingItems[firstIndex]);
        setScanStatus("matched");
        setReceiptNumber((number) => number + 1);
        setReceiptLines([]);
        setTotalsVisible(false);
        setReceiptUpdated(false);
        if (!await wait(140 + Math.random() * 160)) break;
        setReceiptLines([lines[0]]);
        if (!await wait(500 + Math.random() * 280)) break;
        setReceiptLines(lines);
        setTotalsVisible(true);
        if (!await wait(240 + Math.random() * 220)) break;
        setReceiptUpdated(true);
        setItems((current) => current.map((item, index) => index === firstIndex ? { ...item, quantity: item.quantity + firstQuantity } : index === secondIndex ? { ...item, quantity: item.quantity + secondQuantity } : item));
        setFlashes({ [firstIndex]: "received", [secondIndex]: "received" });
        setDeltas({ [firstIndex]: { text: "+" + firstQuantity, key: cycle }, [secondIndex]: { text: "+" + secondQuantity, key: cycle } });
        if (!await wait(760 + Math.random() * 280)) break;
        setFlashes({});
        const eligible = itemsRef.current.map((item, index) => ({ item, index })).filter(({ item }) => item.quantity > 10);
        if (eligible.length) {
          const { item: saleItem, index: saleIndex } = eligible[Math.floor(Math.random() * eligible.length)];
          const saleQuantity = Math.min(saleItem.quantity - 10, 2 + Math.floor(Math.random() * 5));
          if (saleQuantity > 0) {
            setItems((current) => current.map((item, index) => index === saleIndex ? { ...item, quantity: item.quantity - saleQuantity } : item));
            setOrders((current) => current + 1 + Math.floor(Math.random() * 3));
            setFlashes({ [saleIndex]: "sold" });
            setDeltas({ [saleIndex]: { text: "−" + saleQuantity, key: cycle + 1000 } });
            setScanStatus("ready");
          }
        }
        if (!await wait(2100 + Math.random() * 1100)) break;
        setFlashes({});
        cycle += 1;
      }
    };
    void run();
    return () => { cancelled = true; };
  }, [reducedMotion]);

  const date = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" }).format(new Date());
  return <>
  <div className="desk-wrap" aria-hidden="true">
    <div className="desk-columns">
      <div className="desk-left">
        <article className="desk-card stock-card">
          <header className="stock-card-heading"><strong>Stock</strong><span>Mumbai warehouse</span></header>
          <div className="stock-table-scroll"><table className="desk-stock-table"><thead><tr><th>SKU</th><th>Item</th><th className="quantity-heading">Qty</th><th>Status</th></tr></thead><tbody>
            {items.map((item, index) => {
              const [label, className] = statusFor(item.quantity);
              return <tr key={item.sku} className={flashes[index] ? "row-" + flashes[index] : ""}><td className="desk-sku">{item.sku}</td><td className="desk-item-name">{item.name}</td><td className="desk-quantity"><AnimatedNumber value={item.quantity} reduced={reducedMotion} format={(number) => number.toLocaleString("en-IN")} />{deltas[index] && <span className={"desk-delta " + (flashes[index] === "sold" ? "delta-sold" : "")} key={deltas[index].key}>{deltas[index].text}</span>}</td><td><span className={"desk-status " + className}>{label}</span></td></tr>;
            })}
          </tbody></table></div>
        </article>
        <div className="desk-metrics">
          <article className="desk-card desk-metric"><span>Stock value</span><strong><AnimatedNumber value={stockValue} reduced={reducedMotion} format={(number) => money.format(number)} /></strong><svg className="desk-sparkline" viewBox="0 0 120 20" aria-hidden="true"><path d="M2 15 18 12 31 14 47 7 60 10 76 4 90 8 104 3 118 5" /></svg></article>
          <article className="desk-card desk-metric"><span>Units on hand</span><strong><AnimatedNumber value={units} reduced={reducedMotion} format={(number) => number.toLocaleString("en-IN")} /></strong></article>
          <article className="desk-card desk-metric"><span>Orders today</span><strong><AnimatedNumber value={orders} reduced={reducedMotion} format={(number) => number.toLocaleString("en-IN")} /></strong></article>
        </div>
        <article className="desk-card transfer-card">
          <div><strong>Transfer TR-208</strong><span> · Warehouse to Pune branch</span><small>42 units in transit · arrives today</small></div>
          <div className="transfer-progress"><i /></div>
        </article>
      </div>
      <div className="desk-right">
        <article className="desk-card receipt-card">
          <header><div><strong>Purchase receipt</strong><small>Sharma Traders, Delhi</small><small>GSTIN 07ABCDE1234F1Z5 · {date}</small></div><b>PR-{receiptNumber}</b></header>
          <div className="receipt-lines">{receiptLines.map((line, index) => <div className="receipt-line" key={line.name + "-" + index}><div><span>{line.name}</span><b>{receiptMoney.format(line.quantity * line.price)}</b></div><small>{line.quantity} × {receiptMoney.format(line.price)}</small></div>)}</div>
          {totalsVisible && <div className="receipt-totals"><div><span>Subtotal</span><b>{receiptMoney.format(receiptSubtotal)}</b></div><div><span>CGST 9%</span><b>{receiptMoney.format(cgst)}</b></div><div><span>SGST 9%</span><b>{receiptMoney.format(sgst)}</b></div><div className="receipt-total"><span>Total</span><b>{receiptMoney.format(receiptSubtotal + cgst + sgst)}</b></div></div>}
          {receiptUpdated && <span className="receipt-updated">Stock updated</span>}
        </article>
        <article className="desk-card barcode-card">
          <div className="barcode-graphic"><svg viewBox="0 0 284 52" role="img" aria-label="Sample product barcode">{barcode.map((bar, index) => <rect key={index} x={bar.x} y="0" width={bar.width} height="52" />)}</svg><i className="barcode-scan-line" /></div>
          <p>{scanStatus === "ready" ? "Ready to scan" : scanStatus === "scanning" ? "Scanning…" : `Matched ${matchedItem.sku} · ${matchedItem.name}`}</p>
        </article>
      </div>
    </div>
  </div>
  </>;
}
