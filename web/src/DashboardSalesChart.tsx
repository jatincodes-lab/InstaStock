import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "./components/ui/button";

type TrendDay = { date: string; sales: string; payments: string };
type ChartDay = TrendDay & { salesAmount: bigint | null; paymentsAmount: bigint | null; salesPlot: number; paymentsPlot: number; label: string };
type Props = { data: TrendDay[]; days: 14 | 30 | 90; loading: boolean; error: string; onRetry: () => void };

const PLOT_MAX = 1_000_000n;
const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const compactCurrency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", notation: "compact", maximumFractionDigits: 1 });
const dateFormat = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

function minorUnits(value: unknown): bigint | null {
  if (typeof value !== "string" || value.length > 80 || !/^\d+(?:\.\d+)?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  let result = BigInt(whole) * 100n + BigInt(fraction.padEnd(3, "0").slice(0, 2));
  if (fraction[2] >= "5") result += 1n;
  return result;
}

function exactMoney(amount: bigint | null) {
  if (amount === null) return "—";
  const rupees = amount / 100n;
  const paise = (amount % 100n).toString().padStart(2, "0");
  return `${currency.format(rupees)}.${paise}`;
}

function compactMoney(amount: bigint) {
  if (amount < 100n) return exactMoney(amount);
  return compactCurrency.format(amount / 100n);
}

function dateLabel(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "Date unavailable";
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? "Date unavailable" : dateFormat.format(date);
}

function normalized(value: bigint | null, maximum: bigint) {
  if (value === null || value === 0n || maximum === 0n) return 0;
  return Math.max(1, Number(value * PLOT_MAX / maximum));
}

export default function DashboardSalesChart({ data, days, loading, error, onRetry }: Props) {
  if (loading) return <div className="overview-chart-skeleton" role="status" aria-label="Loading sales and collections chart">{Array.from({ length: 14 }, (_, index) => <i className="overview-skeleton" key={index} style={{ height: `${25 + (index * 37 % 65)}%` }} />)}</div>;
  if (error) return <div className="overview-chart-empty" role="alert"><span>{error}</span><Button variant="ghost" onClick={onRetry}>Try again</Button></div>;
  const safeData = Array.isArray(data) ? data.filter((day) => day && typeof day === "object") : [];
  if (!safeData.length) return <p className="overview-chart-empty" role="status">No invoice or payment activity in this period.</p>;

  const parsed = safeData.map((day) => {
    const date = typeof day.date === "string" ? day.date : "";
    const sales = typeof day.sales === "string" ? day.sales : "";
    const payments = typeof day.payments === "string" ? day.payments : "";
    return { date, sales, payments, salesAmount: minorUnits(sales), paymentsAmount: minorUnits(payments), label: dateLabel(date) };
  });
  const amounts = parsed.flatMap((day) => [day.salesAmount, day.paymentsAmount]).filter((amount): amount is bigint => amount !== null);
  const maximum = amounts.reduce((max, amount) => amount > max ? amount : max, 0n);
  if (maximum === 0n) return <p className="overview-chart-empty" role="status">{amounts.length === parsed.length * 2 ? "No invoice or payment activity in this period." : "There are no valid amounts to plot in this period."}</p>;

  const chartData: ChartDay[] = parsed.map((day) => ({ ...day, salesPlot: normalized(day.salesAmount, maximum), paymentsPlot: normalized(day.paymentsAmount, maximum) }));
  const ticks = [0, 333_333, 666_667, 1_000_000];
  const interval = Math.max(0, Math.ceil(safeData.length / 14) - 1);
  return <div className="overview-chart-plot" role="group" aria-label={`Grouped bars compare issued invoices with posted customer payments for each day during the last ${days} days. Use the chart keyboard controls to inspect each date.`}>
    <ResponsiveContainer width="100%" height="100%" minHeight={220}>
      <BarChart data={chartData} margin={{ top: 8, right: 6, bottom: 0, left: 0 }} barCategoryGap="22%" accessibilityLayer>
        <CartesianGrid vertical={false} stroke="#e8ece7" />
        <XAxis dataKey="label" interval={interval} tickLine={false} axisLine={{ stroke: "#e3e9e2" }} tick={{ fill: "#849084", fontSize: 9 }} minTickGap={8} />
        <YAxis domain={[0, Number(PLOT_MAX)]} ticks={ticks} tickLine={false} axisLine={false} width={48} tick={{ fill: "#849084", fontSize: 9 }} tickFormatter={(tick: number) => compactMoney(maximum * BigInt(Math.max(0, Math.min(1_000_000, Math.round(tick)))) / PLOT_MAX)} />
        <Tooltip cursor={{ fill: "#f5f8f4" }} wrapperStyle={{ zIndex: 30, pointerEvents: "none" }} content={({ active, payload }) => {
          const point = payload?.[0]?.payload as ChartDay | undefined;
          const rowStyle = { display: "grid", gridTemplateColumns: "8px minmax(0, 1fr) auto", alignItems: "center", gap: 7, color: "#526150", fontSize: 10 } as const;
          const valueStyle = { color: "#273a2b", fontWeight: 650, fontVariantNumeric: "tabular-nums" } as const;
          return active && point ? <div className="overview-chart-tooltip" style={{ display: "grid", gap: 8, minWidth: 190, padding: "10px 12px", border: "1px solid #dfe8dd", borderRadius: 9, background: "#fff", color: "#526150", boxShadow: "0 8px 22px #1f36221f", fontSize: 10 }}><strong style={{ paddingBottom: 5, borderBottom: "1px solid #edf1ec", color: "#25372b", fontSize: 11 }}>{point.label}</strong><span style={rowStyle}><i className="sales-legend" style={{ width: 8, height: 8, borderRadius: 3 }} />Sales invoiced <b style={valueStyle}>{exactMoney(point.salesAmount)}</b></span><span style={rowStyle}><i className="payments-legend" style={{ width: 8, height: 8, borderRadius: 3 }} />Payments received <b style={valueStyle}>{exactMoney(point.paymentsAmount)}</b></span></div> : null;
        }} />
        <Bar dataKey="salesPlot" name="Sales invoiced" fill="#5f8152" maxBarSize={12} radius={[3, 3, 0, 0]} />
        <Bar dataKey="paymentsPlot" name="Payments received" fill="#d6a45f" maxBarSize={12} radius={[3, 3, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  </div>;
}
