import { ContentSkeleton, Skeleton, WorkspaceSkeleton } from "./components/ui/skeleton";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownLeft, ArrowRight, ArrowUpRight, BarChart3, Building2, Check, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, ClipboardList, CreditCard, FileText, Filter, LayoutDashboard, Menu, Package, RotateCcw, Settings, ShoppingBag, ShoppingCart, Users, Warehouse, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader } from "./components/ui/sidebar";
import { useConfirmDialog } from "./components/ConfirmDialog";
import ProductCatalog, { type Product, type ProductUnit } from "./ProductCatalog";
import Reports from "./Reports";
import StockStatementReport from "./StockStatementReport";
import StockMovementLedger from "./StockMovementLedger";
import AuditHistory from "./AuditHistory";
import { PlanLimits } from "./PlanLimits";
import { NotificationCenter, NotificationsPage } from "./Notifications";
import PlanUsage, { BillingReminder } from "./PlanUsage";
import { upgradePlanFromQuery } from "./lib/upgrade-plan";
import CustomerAnalysisReport from "./CustomerAnalysisReport";
import SalesReport from "./SalesReport";
import Categories, { type ProductCategory } from "./Categories";
import OpeningStock, { type OpeningStockRequest, type OpeningStockSnapshot } from "./OpeningStock";
import StockOnHand, { StockOnHandLoading, type StockAdjustmentRequest, type StockMovementPage, type StockOnHandSnapshot } from "./StockOnHand";
import Locations from "./Locations";
import Contacts, { type Contact, type ContactFilters, type ContactInput } from "./Contacts";
import CsvExportButton from "./CsvExportButton";
import ContactImport from "./ContactImport";
import Purchases, { type PurchaseFilters, type PurchaseOrderInput, type PurchaseReceiptInput, type PurchaseSummary } from "./Purchases";
import Sales, { type SalesDispatchInput, type SalesFilters, type SalesLinePriceInput, type SalesOrderInput, type SalesSummary } from "./Sales";
import TeamManagement from "./TeamManagement";
import SettingsPage from "./SettingsPage";
import Transfers from "./Transfers";
import StockCounts from "./StockCounts";
import Returns from "./Returns";
import type { BranchLocation, Workspace } from "./Workspace";
import { AuthError, createAuthClient, type InvoiceProfile, type WorkspaceNotification } from "./lib/auth.mjs";
import "./dashboard.css";

const navigation = [
  { name: "Overview", icon: LayoutDashboard },
  { name: "Purchases", icon: ShoppingCart }, { name: "Sales", icon: ShoppingBag }, { name: "Returns", icon: RotateCcw },
  { name: "Contacts", icon: Users },
  { name: "Team", icon: Users }, { name: "Settings", icon: Settings },
];
const sidebarPreferenceKey = (tenantId: string) => `stockroom.sidebar-collapsed:${tenantId}`;
function readSidebarPreference(tenantId: string) {
  try { return typeof window !== "undefined" && window.localStorage.getItem(sidebarPreferenceKey(tenantId)) === "true"; }
  catch { return false; }
}
function writeSidebarPreference(tenantId: string, collapsed: boolean) {
  try { window.localStorage.setItem(sidebarPreferenceKey(tenantId), String(collapsed)); }
  catch { /* Storage may be blocked; the current session still uses React state. */ }
}
const auth = createAuthClient();
const DashboardSalesChart = lazy(() => import("./DashboardSalesChart"));
const setupPages = ["Locations", "Categories", "Products", "Opening stock"];
const inventoryPages = ["Stock on hand", "Stock counts", "Transfers"];
const reportPages = ["Sales report", "Category reports", "Stock statement", "Stock movement ledger", "Audit history", "Customer analysis"];
const workspacePages = ["Overview", ...setupPages, ...inventoryPages, ...reportPages, "Purchases", "Sales", "Returns", "Contacts", "Team", "Settings", "Plan & usage", "Notifications"];
const demoPages = ["Overview", "Products", "Stock on hand", "Sales", "Sales report"];
const pageSlug = (page: string) => page.toLowerCase().replaceAll(" & ", " ").replaceAll(" ", "-");
type WorkspaceHistoryEntry = { group: string; index: number };

function readWorkspacePage(demo: boolean, tenantId: string) {
  const query = new URLSearchParams(window.location.search);
  if (query.has("google_linked") || query.has("google_link_error")) return "Settings";
  const queryPage = !demo && workspacePages.find((item) => pageSlug(item) === query.get("workspace"));
  if (queryPage) return queryPage;
  try {
    const savedPage = localStorage.getItem(`stockspace:last-workspace-page:${tenantId}`);
    return !demo && workspacePages.find((item) => item === savedPage) || "Overview";
  } catch {
    return "Overview";
  }
}

function writeWorkspaceEntry(method: "pushState" | "replaceState", page: string, entry: WorkspaceHistoryEntry) {
  const query = new URLSearchParams({ workspace: pageSlug(page) });
  if (page === "Plan & usage") {
    const plan = upgradePlanFromQuery(window.location.search);
    if (plan) query.set("plan", plan);
  }
  if (page === "Settings") {
    const previousQuery = new URLSearchParams(window.location.search);
    for (const key of ["google_linked", "google_link_error"]) {
      const value = previousQuery.get(key);
      if (value !== null) query.set(key, value);
    }
  }
  window.history[method]({ workspaceEntry: entry }, "", `/?${query}`);
}

function pageAllowed(page: string, permissions: string[]) {
  if (page === "Settings") return true;
  if (page === "Plan & usage") return true;
  if (page === "Notifications") return true;
  if (page === "Overview") return ["catalog.read", "stock.read", "purchases.read", "sales.read"].some((key) => permissions.includes(key));
  const required: Record<string, string> = {
    Products: "catalog.read", Categories: "catalog.read", "Opening stock": "stock.read", "Stock on hand": "stock.read", "Stock counts": "stock.read", Transfers: "stock.read",
    Purchases: "purchases.read", Sales: "sales.read", Returns: "customer_returns.post", Contacts: "contacts.read", "Sales report": "reports.read", "Category reports": "reports.read", "Stock statement": "reports.read", "Stock movement ledger": "reports.read", "Audit history": "audit.read", "Customer analysis": "reports.read", Team: "members.read", Locations: "locations.read",
  };
  if (page === "Returns") return permissions.some((key) => ["customer_returns.post", "supplier_returns.post"].includes(key));
  if (page === "Stock statement") return permissions.includes("reports.read") && permissions.includes("stock.read");
  if (page === "Stock movement ledger") return permissions.includes("reports.read") && permissions.includes("stock.read");
  if (page === "Customer analysis") return permissions.includes("reports.read") && permissions.includes("sales.read") && permissions.includes("invoices.read");
  if (page === "Sales report") return permissions.includes("reports.read") && permissions.includes("sales.read") && permissions.includes("invoices.read");
  if (page === "Category reports") return permissions.includes("reports.read") && ["stock.read", "sales.read", "purchases.read"].some((key) => permissions.includes(key));
  return Boolean(required[page] && permissions.includes(required[page]));
}
type OverviewMode = "owner" | "manager" | "warehouse" | "sales" | "purchasing" | "viewer" | "workspace";
function getOverviewMode(permissions: string[]): OverviewMode {
  const has = (permission: string) => permissions.includes(permission);
  if (has("members.manage")) return "owner";
  const canWrite = ["catalog.manage", "contacts.manage", "purchases.create", "purchases.confirm", "receipts.post", "sales.create", "sales.confirm", "invoices.issue", "payments.record", "dispatches.post", "customer_returns.post", "supplier_returns.post", "adjustments.post", "transfers.create", "transfers.ship", "transfers.receive", "counts.create", "counts.enter", "counts.approve"].some(has);
  const hasStock = has("stock.read");
  const hasSales = has("sales.read");
  const hasPurchases = has("purchases.read");
  if (hasStock && hasSales && hasPurchases) return canWrite ? "manager" : "viewer";
  if (hasStock && (has("transfers.create") || has("transfers.ship") || has("transfers.receive") || has("counts.create") || has("counts.enter"))) return "warehouse";
  if (hasPurchases && !hasSales) return "purchasing";
  if (hasSales && !hasPurchases) return "sales";
  return "workspace";
}
const overviewCopy: Record<OverviewMode, { eyebrow: string; title: string; description: string }> = {
  owner: { eyebrow: "BUSINESS PULSE", title: "Your business, at a glance.", description: "Sales, stock, and orders that need attention." },
  manager: { eyebrow: "LOCATION PULSE", title: "Your operations, at a glance.", description: "Sales, stock, and deliveries across your assigned locations." },
  warehouse: { eyebrow: "WAREHOUSE PULSE", title: "Stock and movement, at a glance.", description: "Inventory tasks and transfers for your assigned locations." },
  sales: { eyebrow: "SALES PULSE", title: "Your sales, at a glance.", description: "Customer orders, dispatches, and collections that need attention." },
  purchasing: { eyebrow: "PURCHASING PULSE", title: "Your purchasing, at a glance.", description: "Incoming orders and stock receipts that need attention." },
  viewer: { eyebrow: "WORKSPACE PULSE", title: "Your workspace, at a glance.", description: "Recent sales, stock, and purchase activity you can access." },
  workspace: { eyebrow: "WORKSPACE PULSE", title: "Your workspace, at a glance.", description: "The latest activity available to your account." },
};
function formatMoney(value: string | null) {
  return value === null ? "—" : new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", notation: "compact", maximumFractionDigits: 1 }).format(Number(value));
}
function formatShortDate(value: string | null) {
  return value ? new Date(`${value}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : "No date set";
}
function formatMonthToDate() {
  const parts = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? "";
  const day = Number(part("day"));
  return `${day > 1 ? `1–${day}` : day} ${part("month")} ${part("year")}`;
}
const movementLabels: Record<string, string> = { receipt: "Stock received", issue: "Stock dispatched", transfer_ship: "Transfer sent", transfer_receive: "Transfer received", adjustment: "Stock adjusted", return: "Stock returned", reversal: "Stock movement reversed" };

export default function Dashboard({ workspace, onSignOut, signingOut, signOutError, onBusinessNameChange, demo = false }: { workspace: Workspace; onSignOut: () => void; signingOut?: boolean; signOutError?: string; onBusinessNameChange?: (name: string) => void; demo?: boolean }) {
  const { confirm } = useConfirmDialog();
  const [requestedPage, setRequestedPage] = useState(() => readWorkspacePage(demo, workspace.tenantId));
  const historyEntry = useRef<WorkspaceHistoryEntry | null>(window.history.state?.workspaceEntry ?? null);
  const confirmingHistory = useRef(false);
  const [overviewFiltersOpen, setOverviewFiltersOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const locationPickerRef = useRef<HTMLDetailsElement>(null);
  const profileMenuRef = useRef<HTMLDetailsElement>(null);
  const [sidebarPreference, setSidebarPreference] = useState(() => ({ tenantId: workspace.tenantId, collapsed: readSidebarPreference(workspace.tenantId) }));
  const sidebarCollapsed = sidebarPreference.tenantId === workspace.tenantId ? sidebarPreference.collapsed : readSidebarPreference(workspace.tenantId);
  const sidebarFlyoutsEnabled = sidebarCollapsed && !navOpen;
  const [setupOpen, setSetupOpen] = useState(true);
  const [inventoryOpen, setInventoryOpen] = useState(true);
  const [reportsOpen, setReportsOpen] = useState(true);
  const [collapsedFlyout, setCollapsedFlyout] = useState<"setup" | "inventory" | "reports" | null>(null);
  const [collapsedFlyoutPosition, setCollapsedFlyoutPosition] = useState<{ left: number; top: number } | null>(null);
  const [permissionKeys, setPermissionKeys] = useState<string[] | null>(null);
  const [permissionsError, setPermissionsError] = useState(false);
  const [overviewAllLocations, setOverviewAllLocations] = useState(false);
  const allowedPages = demo ? demoPages : workspacePages;
  const page = permissionKeys === null ? "Overview"
    : allowedPages.includes(requestedPage) && pageAllowed(requestedPage, permissionKeys) ? requestedPage
    : allowedPages.find((item) => pageAllowed(item, permissionKeys)) ?? "Settings";
  useEffect(() => {
    let active = true;
    setPermissionKeys(null); setPermissionsError(false);
    auth.permissions(workspace.tenantId).then((result) => { if (active) setPermissionKeys(result); }).catch(() => { if (active) { setPermissionKeys([]); setPermissionsError(true); } });
    return () => { active = false; };
  }, [workspace.tenantId]);
  useEffect(() => { if (permissionKeys !== null) setOverviewAllLocations(permissionKeys.includes("members.manage")); }, [permissionKeys, workspace.tenantId]);
  useEffect(() => {
    if (sidebarPreference.tenantId !== workspace.tenantId) setSidebarPreference({ tenantId: workspace.tenantId, collapsed: readSidebarPreference(workspace.tenantId) });
  }, [sidebarPreference.tenantId, workspace.tenantId]);
  useEffect(() => {
    const key = sidebarPreferenceKey(workspace.tenantId);
    const syncPreference = (event: StorageEvent) => {
      if (event.key !== key && event.key !== null) return;
      setSidebarPreference({ tenantId: workspace.tenantId, collapsed: event.key === key && event.newValue === "true" });
    };
    window.addEventListener("storage", syncPreference);
    return () => window.removeEventListener("storage", syncPreference);
  }, [workspace.tenantId]);
  const visibleNavigation = permissionKeys === null ? [] : navigation.filter(({ name }) => pageAllowed(name, permissionKeys) && allowedPages.includes(name));
  const visibleSetupPages = permissionKeys === null ? [] : setupPages.filter((item) => pageAllowed(item, permissionKeys) && allowedPages.includes(item));
  const visibleInventoryPages = permissionKeys === null ? [] : inventoryPages.filter((item) => pageAllowed(item, permissionKeys) && allowedPages.includes(item));
  const visibleReportPages = permissionKeys === null ? [] : reportPages.filter((item) => pageAllowed(item, permissionKeys) && allowedPages.includes(item));
  function toggleSidebar() {
    const collapsed = !sidebarCollapsed;
    setSidebarPreference({ tenantId: workspace.tenantId, collapsed });
    writeSidebarPreference(workspace.tenantId, collapsed);
    setCollapsedFlyout(null);
  }
  useEffect(() => {
    if (!navOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setNavOpen(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => { document.body.style.overflow = previousOverflow; window.removeEventListener("keydown", closeOnEscape); };
  }, [navOpen]);
  const [products, setProducts] = useState<Product[]>([]);
  const [productUnits, setProductUnits] = useState<ProductUnit[]>([]);
  const [productsLoading, setProductsLoading] = useState(true);
  const [productsLoadError, setProductsLoadError] = useState("");
  const [productsReload, setProductsReload] = useState(0);
  const [productLaunchAction, setProductLaunchAction] = useState<"add" | "import" | null>(null);
  const [productCategories, setProductCategories] = useState<ProductCategory[]>([]);
  const [categoriesCanManage, setCategoriesCanManage] = useState(false);
  const [categoriesLoading, setCategoriesLoading] = useState(true);
  const [categoriesLoadError, setCategoriesLoadError] = useState("");
  const [categoriesReload, setCategoriesReload] = useState(0);
  const [openingStockSnapshot, setOpeningStockSnapshot] = useState<OpeningStockSnapshot | null>(null);
  const [openingStockLoadedWarehouse, setOpeningStockLoadedWarehouse] = useState("");
  const [openingStockLoadError, setOpeningStockLoadError] = useState("");
  const [openingStockReload, setOpeningStockReload] = useState(0);
  const [openingStockDirty, setOpeningStockDirty] = useState(false);
  const [stockSnapshot, setStockSnapshot] = useState<StockOnHandSnapshot | null>(null);
  const [stockLoadedWarehouse, setStockLoadedWarehouse] = useState("");
  const [stockError, setStockError] = useState("");
  const [stockReload, setStockReload] = useState(0);
  const [stockMovements, setStockMovements] = useState<StockMovementPage | null>(null);
  const [stockMovementLoading, setStockMovementLoading] = useState(false);
  const [stockMovementError, setStockMovementError] = useState("");
  const [branches, setBranches] = useState<BranchLocation[]>(workspace.branches);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [contactsTotal, setContactsTotal] = useState(0);
  const [contactFilters, setContactFilters] = useState<ContactFilters>({ q: "", role: "all", status: "active", limit: 50, offset: 0 });
  const [contactsLoading, setContactsLoading] = useState(false);
  const [contactsError, setContactsError] = useState("");
  const [contactsReload, setContactsReload] = useState(0);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseSummary[]>([]);
  const [purchaseTotal, setPurchaseTotal] = useState(0);
  const [purchaseFilters, setPurchaseFilters] = useState<PurchaseFilters>({ status: "all", limit: 50, offset: 0 });
  const [purchaseCanManageCosts, setPurchaseCanManageCosts] = useState(false);
  const [purchaseLoading, setPurchaseLoading] = useState(false);
  const [purchaseError, setPurchaseError] = useState("");
  const [purchaseReload, setPurchaseReload] = useState(0);
  const [salesOrders, setSalesOrders] = useState<SalesSummary[]>([]);
  const [salesTotal, setSalesTotal] = useState(0);
  const [salesFilters, setSalesFilters] = useState<SalesFilters>({ status: "all", q: "", limit: 50, offset: 0 });
  const [attentionDestination, setAttentionDestination] = useState<{ stockQuery?: string; lowStock?: boolean; purchaseId?: string; reorder?: { productId: string; warehouseId: string }; dispatch?: boolean; receive?: boolean; unpaid?: boolean; invoiceId?: string }>({});
  const [pendingSalesOrderId, setPendingSalesOrderId] = useState<string | null>(null);
  const [popupOrder, setPopupOrder] = useState<{ id: string; orderId: string; invoiceId: string; action: "open" } | null>(null);
  const [pendingSalesInvoice, setPendingSalesInvoice] = useState<{ id: string; orderId: string; invoiceId: string; action: "open" | "print" | "payment" } | null>(null);
  const [salesPermissions, setSalesPermissions] = useState({ canReadPrices: false, canCreate: false, canConfirm: false, canDispatch: false });
  const [salesDefaultDiscountPercent, setSalesDefaultDiscountPercent] = useState("0");
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [salesInvoiceProfile, setSalesInvoiceProfile] = useState<InvoiceProfile | null>(null);
  const [salesLoading, setSalesLoading] = useState(false);
  const [salesError, setSalesError] = useState("");
  const [salesReload, setSalesReload] = useState(0);
  const [overviewMetrics, setOverviewMetrics] = useState<Awaited<ReturnType<typeof auth.overviewMetrics>> | null>(null);
  const [overviewMetricsLoading, setOverviewMetricsLoading] = useState(true);
  const [overviewMetricsError, setOverviewMetricsError] = useState("");
  const [overviewMetricsReload, setOverviewMetricsReload] = useState(0);
  const [overviewTrendDays, setOverviewTrendDays] = useState<14 | 30 | 90>(14);
  const [overviewTrend, setOverviewTrend] = useState<Awaited<ReturnType<typeof auth.overviewMetrics>>["salesTrend"]>([]);
  const [overviewTrendLoading, setOverviewTrendLoading] = useState(true);
  const [overviewTrendError, setOverviewTrendError] = useState("");
  const [overviewTrendReload, setOverviewTrendReload] = useState(0);
  const [activeBranchId, setActiveBranchId] = useState(workspace.activeBranchId);
  const [activeWarehouseId, setActiveWarehouseId] = useState(workspace.activeWarehouseId);
  const currentBranch = branches.find((branch) => branch.id === activeBranchId) ?? branches[0];
  const currentWarehouse = currentBranch.warehouses.find((warehouse) => warehouse.id === activeWarehouseId && warehouse.active) ?? currentBranch.warehouses.find((warehouse) => warehouse.active)!;
  const activeWarehouseRef = useRef(currentWarehouse.id);
  activeWarehouseRef.current = currentWarehouse.id;
  const overviewContextRef = useRef("");
  const locationLabels = Object.fromEntries(branches.flatMap((branch) => branch.warehouses.map((warehouse) => [warehouse.id, `${branch.name} / ${warehouse.name}`])));
  useEffect(() => {
    let current = true;
    setProductsLoading(true); setProductsLoadError("");
    auth.products(workspace.tenantId).then((result) => { if (current) { setProducts(result.products); setProductUnits(result.units); } }).catch((error: unknown) => {
      if (!current) return;
      const code = error instanceof AuthError ? error.code : "";
      setProductsLoadError(code === "unauthenticated" ? "Your session expired. Sign in again to access this catalog." : code === "not_found" || code === "forbidden" ? "You do not have permission to read this workspace catalog." : "Check your connection and try again.");
    }).finally(() => { if (current) setProductsLoading(false); });
    return () => { current = false; };
  }, [workspace.tenantId, productsReload]);
  useEffect(() => {
    let current = true;
    setCategoriesLoading(true); setCategoriesLoadError("");
    auth.productCategories(workspace.tenantId).then((result) => {
      if (current) { setProductCategories(result.categories); setCategoriesCanManage(result.canManage); }
    }).catch((error: unknown) => {
      if (!current) return;
      const code = error instanceof AuthError ? error.code : "";
      setCategoriesLoadError(code === "unauthenticated" ? "Your session expired. Sign in again to read categories." : code === "forbidden" || code === "not_found" ? "You do not have permission to read this catalog." : "Check your connection and try again.");
    }).finally(() => { if (current) setCategoriesLoading(false); });
    return () => { current = false; };
  }, [workspace.tenantId, categoriesReload]);
  useEffect(() => {
    if (page !== "Opening stock" || productsLoading) return;
    let current = true;
    if (productsLoadError) { setOpeningStockLoadError("Load the product catalog before opening stock."); return; }
    setOpeningStockLoadError("");
    auth.openingStock(workspace.tenantId, currentWarehouse.id).then((snapshot) => { if (current) { setOpeningStockSnapshot(snapshot); setOpeningStockLoadedWarehouse(currentWarehouse.id); } }).catch((error: unknown) => {
      if (!current) return;
      const code = error instanceof AuthError ? error.code : "";
      setOpeningStockLoadedWarehouse("");
      setOpeningStockLoadError(code === "unauthenticated" ? "Your session expired. Sign in again to read stock." : code === "not_found" || code === "forbidden" ? "You do not have permission to read stock at this location, or it is no longer active." : "Check your connection and try again.");
    });
    return () => { current = false; };
  }, [page, workspace.tenantId, currentWarehouse.id, productsLoading, productsLoadError, openingStockReload]);
  useEffect(() => {
    setStockMovements(null);
    setStockMovementError("");
    setStockMovementLoading(false);
  }, [currentWarehouse.id]);
  useEffect(() => {
    if (page !== "Stock on hand") return;
    let current = true;
    setStockError("");
    auth.stockOnHand(workspace.tenantId, currentWarehouse.id).then((snapshot) => { if (current) { setStockSnapshot(snapshot); setStockLoadedWarehouse(currentWarehouse.id); } }).catch((error: unknown) => {
      if (!current) return;
      const code = error instanceof AuthError ? error.code : "";
      setStockLoadedWarehouse("");
      setStockError(code === "unauthenticated" ? "Your session expired. Sign in again to read stock." : code === "not_found" || code === "forbidden" ? "You do not have permission to read stock at this location, or it is no longer active." : "Check your connection and try again.");
    });
    return () => { current = false; };
  }, [page, workspace.tenantId, currentWarehouse.id, stockReload]);
  useEffect(() => {
    if (page !== "Contacts") return;
    let current = true;
    setContactsLoading(true); setContactsError("");
    auth.contacts(workspace.tenantId, contactFilters).then((result) => {
      if (current) { setContacts(result.contacts); setContactsTotal(result.total); }
    }).catch((error: unknown) => {
      if (!current) return;
      const code = error instanceof AuthError ? error.code : "";
      setContactsError(code === "unauthenticated" ? "Your session expired. Sign in again to read contacts." : code === "not_found" || code === "forbidden" ? "You do not have permission to read contacts in this workspace." : "Check your connection and try again.");
    }).finally(() => { if (current) setContactsLoading(false); });
    return () => { current = false; };
  }, [page, workspace.tenantId, contactFilters, contactsReload]);
  useEffect(() => {
    if (page !== "Purchases") return;
    let current = true;
    setPurchaseLoading(true); setPurchaseError("");
    auth.purchases(workspace.tenantId, purchaseFilters).then((result) => {
      if (current) { setPurchaseOrders(result.orders); setPurchaseTotal(result.total); setPurchaseCanManageCosts(result.canManageCosts); }
    }).catch((error: unknown) => {
      if (!current) return;
      const code = error instanceof AuthError ? error.code : "";
      setPurchaseError(code === "unauthenticated" ? "Your session expired. Sign in again to read purchases." : code === "not_found" || code === "forbidden" ? "You do not have permission to read purchases in this workspace." : "Check your connection and try again.");
    }).finally(() => { if (current) setPurchaseLoading(false); });
    return () => { current = false; };
  }, [page, workspace.tenantId, purchaseFilters, purchaseReload]);
  useEffect(() => {
    if (page !== "Sales") return;
    let current = true;
    setSalesLoading(true); setSalesError("");
    auth.salesDiscountSettings(workspace.tenantId).then((settings) => { if (current) setSalesDefaultDiscountPercent(settings.defaultDiscountPercent); }).catch(() => { if (current) setSalesDefaultDiscountPercent("0"); });
    auth.invoiceProfile(workspace.tenantId).then((result) => { if (current) { setSalesInvoiceProfile(result.profile); setProfileLoaded(true); } }).catch(() => { if (current) setProfileLoaded(false); });
    auth.sales(workspace.tenantId, salesFilters).then((result) => {
      if (current) { setSalesOrders(result.orders); setSalesTotal(result.total); setSalesPermissions({ canReadPrices: result.canReadPrices, canCreate: result.canCreate, canConfirm: result.canConfirm, canDispatch: result.canDispatch }); }
    }).catch((error: unknown) => {
      if (!current) return;
      const code = error instanceof AuthError ? error.code : "";
      setSalesError(code === "unauthenticated" ? "Your session expired. Sign in again to read sales." : code === "not_found" || code === "forbidden" ? "You do not have permission to read sales in this workspace." : "Check your connection and try again.");
    }).finally(() => { if (current) setSalesLoading(false); });
    return () => { current = false; };
  }, [page, workspace.tenantId, salesFilters, salesReload]);
  useEffect(() => {
    if (page !== "Overview") return;
    let current = true;
    const context = `${workspace.tenantId}:${overviewAllLocations && permissionKeys?.includes("members.manage") ? "all" : currentWarehouse.id}`;
    if (overviewContextRef.current !== context) { overviewContextRef.current = context; setOverviewMetrics(null); }
    setOverviewMetricsLoading(true); setOverviewMetricsError("");
    auth.overviewMetrics(workspace.tenantId, overviewAllLocations && permissionKeys?.includes("members.manage") ? undefined : currentWarehouse.id, 14).then((result) => { if (current) setOverviewMetrics(result); }).catch((error: unknown) => {
      if (!current) return;
      const code = error instanceof AuthError ? error.code : "";
      setOverviewMetricsError(code === "unauthenticated" ? "Your session expired. Sign in again to load the overview." : code === "not_found" || code === "forbidden" ? "You do not have permission to view this business overview." : "Could not load the latest overview. Check your connection or database migration and try again.");
    }).finally(() => { if (current) setOverviewMetricsLoading(false); });
    return () => { current = false; };
  }, [page, workspace.tenantId, currentWarehouse.id, overviewAllLocations, permissionKeys, productsReload, purchaseReload, salesReload, stockReload, overviewMetricsReload]);
  useEffect(() => {
    if (page !== "Overview" || !permissionKeys?.includes("invoices.read")) return;
    let current = true;
    setOverviewTrendLoading(true); setOverviewTrendError("");
    auth.overviewTrend(workspace.tenantId, overviewAllLocations && permissionKeys.includes("members.manage") ? undefined : currentWarehouse.id, overviewTrendDays).then((result) => { if (current) setOverviewTrend(result); }).catch((error: unknown) => {
      if (!current) return;
      const code = error instanceof AuthError ? error.code : "";
      setOverviewTrendError(code === "unauthenticated" ? "Your session expired. Sign in again to load sales activity." : code === "not_found" || code === "forbidden" ? "You do not have permission to view sales activity." : "Sales activity could not be loaded. Check your connection and retry.");
    }).finally(() => { if (current) setOverviewTrendLoading(false); });
    return () => { current = false; };
  }, [page, workspace.tenantId, currentWarehouse.id, overviewAllLocations, permissionKeys, overviewTrendDays, overviewTrendReload, salesReload]);
  const loadPurchaseOrder = useCallback((orderId: string) => auth.purchaseOrder(workspace.tenantId, orderId), [workspace.tenantId]);
  const searchPurchaseSuppliers = useCallback(async (filters: Partial<ContactFilters>) => (await auth.contacts(workspace.tenantId, filters)).contacts, [workspace.tenantId]);
  const loadSalesOrder = useCallback((orderId: string) => auth.salesOrder(workspace.tenantId, orderId), [workspace.tenantId]);
  const loadSalesInvoices = useCallback((orderId: string) => auth.salesInvoices(workspace.tenantId, orderId), [workspace.tenantId]);
  const setSalesLinePrices = useCallback((orderId: string, input: SalesLinePriceInput) => auth.setSalesLinePrices(workspace.tenantId, orderId, input), [workspace.tenantId]);
  const issueSalesInvoice = useCallback((orderId: string, input: { idempotencyKey: string; dispatchId: string; issuedOn: string; dueOn?: string; expectedTotal?: string }) => auth.issueSalesInvoice(workspace.tenantId, orderId, input), [workspace.tenantId]);
  const loadSalesInvoice = useCallback((invoiceId: string) => auth.salesInvoice(workspace.tenantId, invoiceId), [workspace.tenantId]);
  const recordSalesInvoicePayment = useCallback((invoiceId: string, input: { idempotencyKey: string; amount: string; method: string; paidOn: string; reference?: string }) => auth.recordInvoicePayment(workspace.tenantId, invoiceId, input), [workspace.tenantId]);
  const reverseSalesInvoicePayment = useCallback((invoiceId: string, paymentId: string, reason: string) => auth.reverseInvoicePayment(workspace.tenantId, invoiceId, paymentId, reason), [workspace.tenantId]);
  const searchSalesCustomers = useCallback(async (filters: Partial<ContactFilters>) => (await auth.contacts(workspace.tenantId, filters)).contacts, [workspace.tenantId]);
  const confirmPageLeave = useCallback(() => confirm({ title: "Leave opening stock?", message: "Your unsaved opening stock changes will be lost.", confirmLabel: "Leave page", danger: true }), [confirm]);
  const openingStockHasChanges = page === "Opening stock" && openingStockDirty;
  const showPage = useCallback((next: string) => {
    setPopupOrder(null);
    if (next !== page) {
      setOpeningStockDirty(false);
      setAttentionDestination({});
    }
    setRequestedPage(next); setNavOpen(false); setCollapsedFlyout(null); if (setupPages.includes(next)) setSetupOpen(true); if (inventoryPages.includes(next)) setInventoryOpen(true); if (reportPages.includes(next)) setReportsOpen(true);
  }, [page]);

  const replaceWorkspaceEntry = useCallback((next: string) => {
    const entry = window.history.state?.workspaceEntry ?? { group: crypto.randomUUID(), index: 0 };
    historyEntry.current = entry;
    writeWorkspaceEntry("replaceState", next, entry);
  }, []);

  useEffect(() => {
    if (demo || permissionKeys === null) return;
    replaceWorkspaceEntry(page);
    if (requestedPage !== page) setRequestedPage(page);
  }, [demo, page, permissionKeys, replaceWorkspaceEntry, requestedPage]);

  useEffect(() => {
    if (demo) return;
    async function onPopState() {
      if (confirmingHistory.current) return;
      const previous = historyEntry.current;
      const workspaceRoute = () => new URLSearchParams(window.location.search).has("workspace");
      if (!workspaceRoute()) {
        replaceWorkspaceEntry(page);
        return;
      }
      if (openingStockHasChanges && readWorkspacePage(false, workspace.tenantId) !== page) {
        confirmingHistory.current = true;
        const leave = await confirmPageLeave();
        confirmingHistory.current = false;
        if (!leave) {
          const target: WorkspaceHistoryEntry | undefined = window.history.state?.workspaceEntry;
          if (previous && target?.group === previous.group && target.index !== previous.index) {
            // The browser already moved, so cancellation restores the original history entry.
            window.history.go(previous.index - target.index);
          } else {
            replaceWorkspaceEntry(page);
          }
          return;
        }
      }
      if (workspaceRoute()) {
        historyEntry.current = window.history.state?.workspaceEntry ?? null;
        showPage(readWorkspacePage(false, workspace.tenantId));
      } else {
        replaceWorkspaceEntry(page);
      }
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [confirmPageLeave, demo, openingStockHasChanges, page, replaceWorkspaceEntry, showPage, workspace.tenantId]);

  useEffect(() => {
    if (!openingStockHasChanges) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [openingStockHasChanges]);

  async function navigate(next: string) {
    if (permissionKeys === null || !pageAllowed(next, permissionKeys) || !allowedPages.includes(next)) return false;
    if (next !== page && openingStockHasChanges && !await confirmPageLeave()) return false;
    if (!demo && next !== page) {
      try { localStorage.setItem(`stockspace:last-workspace-page:${workspace.tenantId}`, next); } catch { /* Storage may be unavailable in private browsing. */ }
      const current = historyEntry.current;
      const entry = current ? { group: current.group, index: current.index + 1 } : { group: crypto.randomUUID(), index: 0 };
      writeWorkspaceEntry("pushState", next, entry);
      historyEntry.current = entry;
    }
    showPage(next);
    return true;
  }
  async function openProductAction(action: "add" | "import") {
    if (await navigate("Products")) setProductLaunchAction(action);
  }
  async function openSalesOrderFromDashboard(orderId: string, dispatch = false) {
    setSalesFilters((current) => ({ ...current, status: "all", q: "", offset: 0 }));
    if (await navigate("Sales")) {
      setAttentionDestination({ dispatch });
      setPendingSalesOrderId(orderId);
    }
  }
  async function openInvoiceFromSalesReport(orderId: string, invoiceId: string, action: "open" | "print" | "payment") {
    setSalesFilters((current) => ({ ...current, status: "all", q: "", offset: 0 }));
    if (await navigate("Sales")) {
      setPendingSalesOrderId(orderId);
      setPendingSalesInvoice({ id: crypto.randomUUID(), orderId, invoiceId, action });
    }
  }
  async function openInvoiceFromCustomerAnalysis(invoiceId: string, orderId: string | undefined, signal: AbortSignal) {
    const targetOrderId = orderId ?? (await loadSalesInvoice(invoiceId)).order.id;
    if (!signal.aborted) setPopupOrder({ id: invoiceId, orderId: targetOrderId, invoiceId, action: "open" });
  }
  async function selectLocation(branchId: string, warehouseId: string) {
    if (warehouseId === currentWarehouse.id) return true;
    if (page === "Opening stock" && openingStockDirty && !await confirm({ title: "Switch warehouse?", message: "Your unsaved opening stock changes will be lost.", confirmLabel: "Switch warehouse", danger: true })) return false;
    setOpeningStockDirty(false);
    setActiveBranchId(branchId); setActiveWarehouseId(warehouseId);
    return true;
  }
  async function openAttentionStock(product?: { name: string; warehouseId?: string }) {
    if (product?.warehouseId && product.warehouseId !== currentWarehouse.id) {
      const branch = branches.find((item) => item.active && item.warehouses.some((warehouse) => warehouse.active && warehouse.id === product.warehouseId));
      if (!branch || !await selectLocation(branch.id, product.warehouseId)) return;
    }
    const useReport = !product && visibleReportPages.includes("Stock statement");
    if (await navigate(useReport ? "Stock statement" : "Stock on hand")) {
      setAttentionDestination({ stockQuery: product?.name, lowStock: useReport });
    }
  }

  async function openAttentionOrders(pageName: "Sales" | "Purchases", purchaseId?: string) {
    if (!await navigate(pageName)) return;
    if (pageName === "Sales") setSalesFilters((current) => ({ ...current, q: "", status: "open", offset: 0 }));
    else {
      setPurchaseFilters((current) => ({ ...current, status: "open", offset: 0 }));
      setAttentionDestination({ purchaseId, receive: Boolean(purchaseId && permissionKeys?.includes("receipts.post")) });
    }
  }

  async function openUnpaidInvoices(invoiceId?: string) {
    if (await navigate("Sales report")) setAttentionDestination({ unpaid: true, invoiceId });
  }

  async function handleNotificationAction(action: WorkspaceNotification["action"]) {
    if (action.type === "renewal") {
      await navigate("Plan & usage");
      return;
    }
    if (action.type === "stock" || action.type === "dispatch") {
      const branch = branches.find((item) => item.active && item.warehouses.some((warehouse) => warehouse.active && warehouse.id === action.warehouseId));
      if (branch && !await selectLocation(branch.id, action.warehouseId)) return;
    }
    if (action.type === "stock") await navigate("Stock on hand");
    else if (action.type === "dispatch") await openSalesOrderFromDashboard(action.orderId);
    else if (action.type === "sales") {
      const destination = pageAllowed("Sales", permissionKeys || []) ? "Sales" : pageAllowed("Sales report", permissionKeys || []) ? "Sales report" : null;
      if (destination) await navigate(destination);
    }
  }
  async function createProduct(input: Parameters<typeof auth.createProduct>[1]) {
    const product = await auth.createProduct(workspace.tenantId, input);
    setProducts((items) => [...items.filter((item) => item.id !== product.id), product].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)));
    setProductsReload((version) => version + 1);
    setCategoriesReload((version) => version + 1);
    return product;
  }
  async function importProducts(input: Parameters<typeof auth.importProducts>[1]) {
    const result = await auth.importProducts(workspace.tenantId, input);
    setProductsReload((version) => version + 1);
    setCategoriesReload((version) => version + 1);
    return result;
  }
  async function updateProduct(productId: string, input: Parameters<typeof auth.updateProduct>[2]) {
    const product = await auth.updateProduct(workspace.tenantId, productId, input);
    setProducts((items) => items.map((item) => item.id === productId ? {
      ...item, ...product, stockByLocation: item.stockByLocation,
      reorderPointsByLocation: input.reorderPoint === null
        ? (item.reorderPointsByLocation ?? []).filter((setting) => setting.warehouseId !== input.warehouseId)
        : [...(item.reorderPointsByLocation ?? []).filter((setting) => setting.warehouseId !== input.warehouseId), { warehouseId: input.warehouseId, reorderPoint: input.reorderPoint }],
    } : item));
    setProductsReload((version) => version + 1);
    setCategoriesReload((version) => version + 1);
  }
  async function deleteProduct(productId: string) {
    await auth.deleteProduct(workspace.tenantId, productId);
    setProducts((items) => items.filter((item) => item.id !== productId));
    setProductsReload((version) => version + 1);
    setCategoriesReload((version) => version + 1);
  }
  async function createProductCategory(input: { name: string; parentId: string | null }) {
    await auth.createProductCategory(workspace.tenantId, input);
    setCategoriesReload((version) => version + 1);
    setProductsReload((version) => version + 1);
  }
  async function updateProductCategory(categoryId: string, input: { name: string; parentId: string | null; status: "active" | "archived" }) {
    await auth.updateProductCategory(workspace.tenantId, categoryId, input);
    setCategoriesReload((version) => version + 1);
    setProductsReload((version) => version + 1);
  }
  async function saveOpeningStock(input: OpeningStockRequest) {
    const result = await auth.postOpeningStock(workspace.tenantId, currentWarehouse.id, input);
    setProductsReload((version) => version + 1);
    setProducts((items) => items.map((product) => {
      const newStocks = result.stocks.filter((stock) => stock.productId === product.id);
      return newStocks.length ? { ...product, stockByLocation: [...product.stockByLocation.filter((stock) => stock.warehouseId !== currentWarehouse.id), ...newStocks] } : product;
    }));
    setOpeningStockSnapshot((current) => current ? {
      ...current,
      stocks: [...current.stocks.filter((stock) => !result.stocks.some((saved) => saved.id === stock.id)), ...result.stocks],
      lockedProductIds: [...new Set([...current.lockedProductIds, ...result.lockedProductIds])],
      canReadCosts: result.canReadCosts,
    } : result);
    return result;
  }
  async function loadStockMovements(cursor?: string) {
    const warehouseId = currentWarehouse.id;
    setStockMovementLoading(true); setStockMovementError("");
    try {
      const result = await auth.stockMovements(workspace.tenantId, warehouseId, cursor);
      if (activeWarehouseRef.current === warehouseId) setStockMovements((current) => cursor && current ? { ...result, movements: [...current.movements, ...result.movements] } : result);
    } catch (error) {
      if (activeWarehouseRef.current !== warehouseId) return;
      const code = error instanceof AuthError ? error.code : "";
      setStockMovementError(code === "unauthenticated" ? "Your session expired. Sign in again to read movement history." : code === "not_found" || code === "forbidden" ? "You do not have permission to read movements at this location." : "Check your connection and try again.");
    } finally { if (activeWarehouseRef.current === warehouseId) setStockMovementLoading(false); }
  }
  async function saveStockAdjustment(input: StockAdjustmentRequest) {
    const result = await auth.postStockAdjustment(workspace.tenantId, currentWarehouse.id, input);
    setProductsReload((version) => version + 1);
    return result;
  }
  async function createBranch(input: { name: string; code?: string; address?: string }) {
    const branch = await auth.createBranch(workspace.tenantId, input);
    setBranches((current) => [...current, branch].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)));
  }
  async function createWarehouse(branchId: string, input: { name: string; code?: string; address?: string }) {
    const warehouse = await auth.createWarehouse(workspace.tenantId, branchId, input);
    setBranches((current) => current.map((branch) => branch.id === branchId
      ? { ...branch, warehouses: [...branch.warehouses, warehouse].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)) }
      : branch));
  }
  async function setBranchActive(branchId: string, active: boolean) {
    await auth.setBranchActive(workspace.tenantId, branchId, active);
    setBranches((current) => current.map((branch) => branch.id === branchId ? { ...branch, active } : branch));
  }
  async function setWarehouseActive(branchId: string, warehouseId: string, active: boolean) {
    await auth.setWarehouseActive(workspace.tenantId, branchId, warehouseId, active);
    setBranches((current) => current.map((branch) => branch.id === branchId ? {
      ...branch, warehouses: branch.warehouses.map((warehouse) => warehouse.id === warehouseId ? { ...warehouse, active } : warehouse),
    } : branch));
  }
  async function saveContact(input: ContactInput, contactId?: string) {
    if (contactId) await auth.updateContact(workspace.tenantId, contactId, input);
    else await auth.createContact(workspace.tenantId, input);
    setContactsReload((version) => version + 1);
  }
  async function setContactActive(contactId: string, active: boolean) {
    await auth.setContactActive(workspace.tenantId, contactId, active);
    setContactsReload((version) => version + 1);
  }
  async function savePurchaseOrder(input: PurchaseOrderInput, orderId?: string) {
    if (orderId) await auth.updatePurchaseOrder(workspace.tenantId, orderId, input);
    else if (input.idempotencyKey) await auth.createPurchaseOrder(workspace.tenantId, input as PurchaseOrderInput & { idempotencyKey: string });
    else throw new Error("Purchase request key is missing.");
  }
  async function setPurchaseStatus(orderId: string, status: "confirmed" | "cancelled" | "closed") {
    const order = await auth.setPurchaseOrderStatus(workspace.tenantId, orderId, status);
    setPurchaseReload((version) => version + 1);
    return order;
  }
  async function receivePurchase(orderId: string, input: PurchaseReceiptInput) {
    await auth.receivePurchaseOrder(workspace.tenantId, orderId, input);
    setProductsReload((version) => version + 1); setStockReload((version) => version + 1);
  }
  async function saveSalesOrder(input: SalesOrderInput, orderId?: string) {
    if (orderId) return auth.updateSalesOrder(workspace.tenantId, orderId, input);
    else if (input.idempotencyKey) return auth.createSalesOrder(workspace.tenantId, input as SalesOrderInput & { idempotencyKey: string });
    else throw new Error("Sales request key is missing.");
  }
  const loadSalesStock = useCallback((warehouseId: string) => auth.stockOnHand(workspace.tenantId, warehouseId), [workspace.tenantId]);
  async function setSalesStatus(orderId: string, status: "confirmed" | "cancelled" | "closed") {
    const order = await auth.setSalesOrderStatus(workspace.tenantId, orderId, status);
    setSalesReload((version) => version + 1);
    return order;
  }
  async function postSalesDispatch(orderId: string, input: SalesDispatchInput) {
    await auth.dispatchSalesOrder(workspace.tenantId, orderId, input);
    setProductsReload((version) => version + 1); setStockReload((version) => version + 1); setSalesReload((version) => version + 1);
  }

  const openingStockPage = productsLoading ? <ContentSkeleton label="Loading product catalog" layout="table" rows={5} /> : productsLoadError ? <section className="dash-card product-no-results" role="alert"><h2>Product catalog unavailable</h2><p>Load the catalog before recording opening stock.</p><Button variant="ghost" onClick={() => setProductsReload((version) => version + 1)}>Try again</Button></section> : openingStockLoadError ? <section className="dash-card product-no-results" role="alert"><h2>Could not load stock</h2><p>{openingStockLoadError}</p><Button variant="ghost" onClick={() => setOpeningStockReload((version) => version + 1)}>Try again</Button></section> : openingStockLoadedWarehouse !== currentWarehouse.id ? <ContentSkeleton label={`Loading stock for ${currentWarehouse.name}`} layout="list" rows={5} /> : openingStockSnapshot ? <OpeningStock key={currentWarehouse.id} products={products} snapshot={openingStockSnapshot} warehouseId={currentWarehouse.id} branchName={currentBranch.name} warehouseName={currentWarehouse.name} onSave={saveOpeningStock} onAddProducts={() => navigate("Products")} onReload={() => setOpeningStockReload((version) => version + 1)} onDirtyChange={setOpeningStockDirty} /> : null;

  const overviewMode = getOverviewMode(permissionKeys || []);
  const currentOverviewCopy = overviewCopy[overviewMode];
  const overviewMonthLabel = formatMonthToDate();
  const overviewCardOrder: Record<OverviewMode, string[]> = {
    owner: ["Sales invoiced", "Collected", "Unpaid balance", "Stock value", "Active products"],
    manager: ["Sales invoiced", "Collected", "Unpaid balance", "Stock value", "Active products"],
    warehouse: ["Active products", "Stock value", "Sales invoiced", "Collected", "Unpaid balance"],
    sales: ["Sales invoiced", "Collected", "Unpaid balance", "Active products", "Stock value"],
    purchasing: ["Active products", "Stock value", "Sales invoiced", "Collected", "Unpaid balance"],
    viewer: ["Active products", "Sales invoiced", "Collected", "Stock value", "Unpaid balance"],
    workspace: ["Active products", "Sales invoiced", "Collected", "Stock value", "Unpaid balance"],
  };
  const overviewCards = [
    { title: "Sales invoiced", detail: overviewMonthLabel, icon: ArrowUpRight, destination: "Sales", permission: "invoices.read", value: formatMoney(overviewMetrics?.salesThisMonth ?? null) },
    { title: "Collected", detail: "Payments · " + overviewMonthLabel, icon: Check, destination: "Sales", permission: "invoices.read", value: formatMoney(overviewMetrics?.paymentsThisMonth ?? null) },
    { title: "Unpaid balance", detail: "Outstanding on issued invoices", icon: CircleHelp, destination: "Sales", permission: "invoices.read", value: formatMoney(overviewMetrics?.outstandingInvoices ?? null) },
    { title: "Stock value", detail: "On-hand inventory cost", icon: Package, destination: "Stock statement", permission: "reports.cost.read", value: formatMoney(overviewMetrics?.stockValue ?? null) },
    { title: "Active products", detail: "Products in the catalog", icon: Package, destination: "Products", permission: "catalog.read", value: overviewMetrics?.productsCount?.toLocaleString("en-IN") ?? "—" },
  ].filter(({ destination, permission }) => pageAllowed(destination, permissionKeys || []) && permissionKeys?.includes(permission))
    .sort((left, right) => overviewCardOrder[overviewMode].indexOf(left.title) - overviewCardOrder[overviewMode].indexOf(right.title));
  const overviewAlertOrder: Record<OverviewMode, string[]> = {
    owner: ["To dispatch", "To receive", "Low stock", "Outstanding invoices"],
    manager: ["To dispatch", "To receive", "Low stock", "Outstanding invoices"],
    warehouse: ["Low stock", "To dispatch", "To receive", "Outstanding invoices"],
    sales: ["To dispatch", "Outstanding invoices", "Low stock", "To receive"],
    purchasing: ["To receive", "Low stock", "To dispatch", "Outstanding invoices"],
    viewer: ["Low stock", "To dispatch", "To receive", "Outstanding invoices"],
    workspace: ["Low stock", "To dispatch", "To receive", "Outstanding invoices"],
  };
  const overviewAlerts = [
    { title: "To dispatch", detail: "Sales orders with goods due", icon: ArrowUpRight, destination: "Sales", permission: "sales.read", value: overviewMetrics?.toDispatchCount?.toLocaleString("en-IN") ?? "—" },
    { title: "To receive", detail: "Purchase orders with goods due", icon: ArrowDownLeft, destination: "Purchases", permission: "purchases.read", value: overviewMetrics?.toReceiveCount?.toLocaleString("en-IN") ?? "—" },
    { title: "Low stock", detail: "At or below reorder point", icon: BarChart3, destination: "Stock on hand", permission: "stock.read", value: overviewMetrics?.lowStockCount?.toLocaleString("en-IN") ?? "—" },
    { title: "Outstanding invoices", detail: "Balance still to collect", icon: CircleHelp, destination: "Sales", permission: "invoices.read", value: formatMoney(overviewMetrics?.outstandingInvoices ?? null) },
  ].filter(({ destination, permission }) => pageAllowed(destination, permissionKeys || []) && permissionKeys?.includes(permission))
    .sort((left, right) => overviewAlertOrder[overviewMode].indexOf(left.title) - overviewAlertOrder[overviewMode].indexOf(right.title));
  const overviewInitialLoading = overviewMetricsLoading && !overviewMetrics;
  const canOpenSales = visibleNavigation.some(({ name }) => name === "Sales");
  const canOpenPurchases = visibleNavigation.some(({ name }) => name === "Purchases");
  const canRecordAttentionPayment = !demo && permissionKeys?.includes("payments.record");
  const canOpenSalesReport = visibleReportPages.includes("Sales report");
  const unpaidPreview = overviewMetrics?.attention.unpaidInvoices ?? [];
  const canReorder = !demo && canOpenPurchases && permissionKeys?.includes("purchases.create");
  const canDispatchAttention = Boolean(permissionKeys?.includes("dispatches.post"));
  const canReceiveAttention = permissionKeys?.includes("receipts.post");
  type AttentionRow = {
    key: string;
    title: string;
    detail: string;
    action: string;
    open?: () => void;
    invoice?: string;
    customer?: string;
    amount?: string;
  };
  const attentionGroups = [
    {
      title: "Low stock", permission: "stock.read", icon: Package,
      count: overviewMetrics?.lowStockCount,
      viewAll: () => void openAttentionStock(),
      rows: overviewMetrics?.attention.lowStock.map((item) => ({
        key: `${item.id}:${item.warehouseId ?? `${item.branch}:${item.warehouse}`}`,
        title: item.name,
        detail: `${item.branch} · ${item.warehouse} · ${Number(item.quantity).toLocaleString("en-IN")} on hand, reorder at ${Number(item.reorderPoint).toLocaleString("en-IN")}`,
        action: canReorder && item.warehouseId ? "Reorder" : "View stock",
        open: async () => {
          if (!canReorder || !item.warehouseId) return openAttentionStock(item);
          if (await navigate("Purchases")) setAttentionDestination({ reorder: { productId: item.id, warehouseId: item.warehouseId } });
        },
      })),
    },
    {
      title: "Unpaid invoices", permission: "invoices.read", icon: FileText,
      count: overviewMetrics ? unpaidPreview.length > 4 ? "4+" : unpaidPreview.length : undefined,
      viewAll: canOpenSalesReport ? () => void openUnpaidInvoices() : undefined,
      rows: unpaidPreview.map((item) => {
        const orderId = item.orderId;
        return {
          key: item.id, title: [item.number, item.party].filter(Boolean).join(" · "),
          invoice: item.number, customer: item.party,
          amount: Number(item.balanceDue).toLocaleString("en-IN", {
            style: "currency", currency: "INR", minimumFractionDigits: Number.isInteger(Number(item.balanceDue)) ? 0 : 2
          }),
          detail: item.overdue ? "Overdue" : item.date ? `Due ${formatShortDate(item.date)}` : "No due date",
          action: canRecordAttentionPayment && canOpenSales && orderId ? "Record payment" : "View invoice",
          open: canOpenSales && orderId
            ? () => void openInvoiceFromSalesReport(orderId, item.id, canRecordAttentionPayment ? "payment" : "open")
            : canOpenSalesReport ? () => void openUnpaidInvoices(item.id) : undefined,
        };
      }),
    },
    {
      title: "To dispatch", permission: "sales.read", icon: ArrowUpRight,
      count: overviewMetrics?.toDispatchCount,
      viewAll: canOpenSales ? () => void openAttentionOrders("Sales") : undefined,
      rows: overviewMetrics?.attention.toDispatch.map((item) => ({
        key: item.id, title: [item.number, item.party].filter(Boolean).join(" · "),
        detail: item.pendingLines ? `${item.pendingLines} item${item.pendingLines === 1 ? "" : "s"} ? goods due` : `${item.warehouse} · ${item.date ? `Ordered ${formatShortDate(item.date)}` : "No order date"}`,
        action: canDispatchAttention ? "Dispatch" : "View order",
        open: canOpenSales ? () => void openSalesOrderFromDashboard(item.id, canDispatchAttention) : undefined,
      })),
    },
    {
      title: "To receive", permission: "purchases.read", icon: ArrowDownLeft,
      count: overviewMetrics?.toReceiveCount,
      viewAll: canOpenPurchases ? () => void openAttentionOrders("Purchases") : undefined,
      rows: overviewMetrics?.attention.toReceive.map((item) => ({
        key: item.id, title: [item.number, item.party].filter(Boolean).join(" · "),
        detail: item.pendingLines ? `${item.pendingLines} item${item.pendingLines === 1 ? "" : "s"} ? goods due` : `${item.warehouse} · ${item.date ? `Expected ${formatShortDate(item.date)}` : "No expected date"}`,
        action: canReceiveAttention ? "Receive" : "View purchase",
        open: canOpenPurchases ? () => void openAttentionOrders("Purchases", item.id) : undefined,
      })),
    },
  ].filter((group) => permissionKeys?.includes(group.permission));
  const activeAreas = attentionGroups.filter(group => group.rows?.length);
  const clearAreas = attentionGroups.filter(group => !group.rows?.length);
  const areaCount = overviewMetricsError ? 0 : activeAreas.length;
  const branchSalesMaximum = Math.max(1, ...(overviewMetrics?.branches || []).map((branch) => Number(branch.sales)));

  const salesView = <Sales key={popupOrder?.invoiceId ?? "sales"} onOrderClosed={popupOrder ? () => setPopupOrder(null) : undefined} csvActions={permissionKeys?.includes("exports.create") && <CsvExportButton tenantId={workspace.tenantId} resource="sales" filters={{ q: salesFilters.q, status: salesFilters.status }} ariaLabel="Export sales as CSV" />} orders={salesOrders} total={salesTotal} filters={salesFilters} loading={salesLoading} loadError={salesError} products={products} productsLoading={productsLoading} productsLoadError={productsLoadError} warehouses={branches.flatMap((branch) => branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name, branchName: branch.name })) : [])} defaultDiscountPercent={salesDefaultDiscountPercent} invoiceProfile={salesInvoiceProfile} profileLoaded={profileLoaded}
    tenantId={workspace.tenantId} businessName={workspace.businessName} canManageSettings={Boolean(permissionKeys?.includes("settings.manage"))}
    canEditInvoiceCustomer={Boolean(permissionKeys?.includes("contacts.manage"))}
    canEditInvoiceProduct={Boolean(permissionKeys?.includes("catalog.manage"))}
    onInvoiceProductSaved={product => {
      setProducts(current => current.map(item => item.id === product.id ? { ...item, taxTreatment: product.taxTreatment, hsnCode: product.hsnCode, gstRate: product.gstRate, cess: product.cess } : item));
    }}
    onProfileSaved={profile => { setSalesInvoiceProfile(profile); setProfileLoaded(true); onBusinessNameChange?.(profile.legalName); }}
    onPreviewInvoice={(orderId, input) => auth.previewSalesInvoice(workspace.tenantId, orderId, input)} canReadInvoices={permissionKeys?.includes("invoices.read") ?? false} initialDispatch={attentionDestination.dispatch} initialOrderId={popupOrder?.orderId ?? pendingSalesOrderId} onInitialOrderOpened={() => { if (!popupOrder) setPendingSalesOrderId(null); }} initialInvoiceRequest={popupOrder ?? pendingSalesInvoice} onInitialInvoiceOpened={() => setPendingSalesInvoice(null)} onLoadStock={loadSalesStock} {...salesPermissions} onFilter={setSalesFilters} onReload={() => setSalesReload((version) => version + 1)} onLoadOrder={loadSalesOrder} onLoadInvoices={loadSalesInvoices} onSetLinePrices={setSalesLinePrices} onIssueInvoice={issueSalesInvoice} onLoadInvoice={loadSalesInvoice} onRecordPayment={recordSalesInvoicePayment} onReversePayment={reverseSalesInvoicePayment} onSearchCustomers={searchSalesCustomers} onSaveOrder={saveSalesOrder} onSetStatus={setSalesStatus} onDispatch={postSalesDispatch} />;
  if (permissionKeys === null) return <WorkspaceSkeleton />;

  const content = <main className="dashboard-frame">
    <a className="dash-skip" href="#dashboard-content" onClick={(event) => {
      event.preventDefault();
      document.getElementById("dashboard-content")?.focus();
    }}>Skip to content</a>
    <div className={`dashboard-shell ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      {navOpen && <Button variant="unstyled" className="dash-mobile-backdrop" type="button" aria-label="Close navigation" onClick={() => setNavOpen(false)} />}
      <Sidebar className={`dash-sidebar ${navOpen ? "is-open" : ""}`} collapsed={sidebarCollapsed} mobileOpen={navOpen} id="workspace-navigation" aria-label="Workspace navigation">
        <SidebarHeader className="dash-sidebar-head"><div className="dash-brand"><img className="dash-mark" src="/stockspace-mark-small.svg" alt="" width={27} height={27} /><span className="dash-brand-name">StockSpace<span className="dash-brand-dot">.</span></span></div><Button variant="unstyled" className="dash-mobile-drawer-close" type="button" aria-label="Close navigation" onClick={() => setNavOpen(false)}><X size={19} /></Button></SidebarHeader>
        <Button variant="unstyled" className="dash-sidebar-toggle" type="button" aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} aria-controls="workspace-navigation" aria-expanded={!sidebarCollapsed} onClick={toggleSidebar}>{sidebarCollapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}</Button>
        <SidebarContent className="dash-sidebar-content"><nav aria-label="Main navigation">
          {visibleNavigation.some(({ name }) => name === "Overview") && <Button variant="unstyled" type="button" className="sidebar-link" title={sidebarCollapsed ? "Overview" : undefined} aria-label={sidebarCollapsed ? "Overview" : undefined} onClick={() => navigate("Overview")} aria-current={page === "Overview" ? "page" : undefined}><LayoutDashboard size={17} strokeWidth={1.7} /><span>Overview</span>{page === "Overview" && <span className="nav-active-dot" />}</Button>}
          {visibleSetupPages.length > 0 && <>
            <p className="nav-caption">SETUP</p>
            <div className="inventory-nav-group" data-flyout-open={sidebarFlyoutsEnabled && collapsedFlyout === "setup"}
              onMouseEnter={(event) => { const rect = event.currentTarget.getBoundingClientRect(); const height = Math.min(window.innerHeight - 16, visibleSetupPages.length * 30 + 16); setCollapsedFlyoutPosition({ left: rect.right + 8, top: Math.max(8, Math.min(rect.top, window.innerHeight - height - 8)) }); }}
              onFocus={(event) => { const rect = event.currentTarget.getBoundingClientRect(); const height = Math.min(window.innerHeight - 16, visibleSetupPages.length * 30 + 16); setCollapsedFlyoutPosition({ left: rect.right + 8, top: Math.max(8, Math.min(rect.top, window.innerHeight - height - 8)) }); }}>
              <Button variant="unstyled" className={`inventory-trigger ${setupPages.includes(page) ? "is-active" : ""}`} type="button" title={sidebarFlyoutsEnabled ? "Catalogue & stock" : undefined} aria-label={sidebarFlyoutsEnabled ? "Catalogue & stock" : undefined} aria-expanded={sidebarFlyoutsEnabled ? collapsedFlyout === "setup" : setupOpen} aria-controls="setup-submenu" onClick={() => sidebarFlyoutsEnabled ? setCollapsedFlyout((open) => open === "setup" ? null : "setup") : setSetupOpen((open) => !open)}><ClipboardList size={18} strokeWidth={1.7} /><span>Catalogue &amp; stock</span>{setupPages.includes(page) && <span className="nav-active-dot" />}<ChevronDown className={`inventory-chevron ${setupOpen ? "is-open" : ""}`} size={14} /></Button>
              {(sidebarFlyoutsEnabled || setupOpen) && <div className={`inventory-submenu ${sidebarFlyoutsEnabled ? "collapsed-flyout" : ""}`} id="setup-submenu" role={sidebarFlyoutsEnabled ? "menu" : undefined} style={sidebarFlyoutsEnabled && collapsedFlyoutPosition ? collapsedFlyoutPosition : undefined}>
                {visibleSetupPages.map((item, index) => <Button variant="unstyled" key={item} type="button" role={sidebarFlyoutsEnabled ? "menuitem" : undefined} onClick={() => navigate(item)} aria-current={page === item ? "page" : undefined}>{index + 1}. {item === "Locations" ? "Review locations" : item === "Categories" ? "Add categories" : item === "Products" ? "Add products" : "Add opening stock"}{page === item && <span className="nav-active-dot" />}</Button>)}
              </div>}
            </div>
          </>}
          {visibleInventoryPages.length > 0 && <>
            <p className="nav-caption">INVENTORY</p>
            <div className="inventory-nav-group" data-flyout-open={sidebarFlyoutsEnabled && collapsedFlyout === "inventory"}
              onMouseEnter={(event) => { const rect = event.currentTarget.getBoundingClientRect(); const height = Math.min(window.innerHeight - 16, visibleInventoryPages.length * 30 + 16); setCollapsedFlyoutPosition({ left: rect.right + 8, top: Math.max(8, Math.min(rect.top, window.innerHeight - height - 8)) }); }}
              onFocus={(event) => { const rect = event.currentTarget.getBoundingClientRect(); const height = Math.min(window.innerHeight - 16, visibleInventoryPages.length * 30 + 16); setCollapsedFlyoutPosition({ left: rect.right + 8, top: Math.max(8, Math.min(rect.top, window.innerHeight - height - 8)) }); }}>
              <Button variant="unstyled" className={`inventory-trigger ${inventoryPages.includes(page) ? "is-active" : ""}`} type="button" title={sidebarFlyoutsEnabled ? "Inventory" : undefined} aria-label={sidebarFlyoutsEnabled ? "Inventory" : undefined} aria-expanded={sidebarFlyoutsEnabled ? collapsedFlyout === "inventory" : inventoryOpen} aria-controls="inventory-submenu" onClick={() => sidebarFlyoutsEnabled ? setCollapsedFlyout((open) => open === "inventory" ? null : "inventory") : setInventoryOpen((open) => !open)}><Package size={18} strokeWidth={1.7} /><span>Inventory</span>{inventoryPages.includes(page) && <span className="nav-active-dot" />}<ChevronDown className={`inventory-chevron ${inventoryOpen ? "is-open" : ""}`} size={14} /></Button>
              {(sidebarFlyoutsEnabled || inventoryOpen) && <div className={`inventory-submenu ${sidebarFlyoutsEnabled ? "collapsed-flyout" : ""}`} id="inventory-submenu" role={sidebarFlyoutsEnabled ? "menu" : undefined} style={sidebarFlyoutsEnabled && collapsedFlyoutPosition ? collapsedFlyoutPosition : undefined}>{visibleInventoryPages.map((item) => <Button variant="unstyled" key={item} type="button" role={sidebarFlyoutsEnabled ? "menuitem" : undefined} onClick={() => navigate(item)} aria-current={page === item ? "page" : undefined}>{item}{page === item && <span className="nav-active-dot" />}</Button>)}</div>}
            </div>
          </>}
          {visibleNavigation.some(({ name }) => ["Purchases", "Sales", "Returns", "Contacts"].includes(name)) && <p className="nav-caption">OPERATIONS</p>}
          {visibleNavigation.filter(({ name }) => ["Purchases", "Sales", "Returns", "Contacts"].includes(name)).map(({ name, icon: Icon }) => <Button variant="unstyled" key={name} type="button" className="sidebar-link" title={sidebarCollapsed ? name : undefined} aria-label={sidebarCollapsed ? name : undefined} onClick={() => navigate(name)} aria-current={page === name ? "page" : undefined}><Icon size={17} strokeWidth={1.7} /><span>{name}</span>{page === name && <span className="nav-active-dot" />}</Button>)}
          {visibleReportPages.length > 0 && <>
            <p className="nav-caption">INSIGHTS</p>
            <div className="inventory-nav-group" data-flyout-open={sidebarFlyoutsEnabled && collapsedFlyout === "reports"}
              onMouseEnter={(event) => { const rect = event.currentTarget.getBoundingClientRect(); const height = Math.min(window.innerHeight - 16, visibleReportPages.length * 30 + 16); setCollapsedFlyoutPosition({ left: rect.right + 8, top: Math.max(8, Math.min(rect.top, window.innerHeight - height - 8)) }); }}
              onFocus={(event) => { const rect = event.currentTarget.getBoundingClientRect(); const height = Math.min(window.innerHeight - 16, visibleReportPages.length * 30 + 16); setCollapsedFlyoutPosition({ left: rect.right + 8, top: Math.max(8, Math.min(rect.top, window.innerHeight - height - 8)) }); }}>
              <Button variant="unstyled" className={`inventory-trigger ${reportPages.includes(page) ? "is-active" : ""}`} type="button" title={sidebarFlyoutsEnabled ? "Reports" : undefined} aria-label={sidebarFlyoutsEnabled ? "Reports" : undefined} aria-expanded={sidebarFlyoutsEnabled ? collapsedFlyout === "reports" : reportsOpen} aria-controls="reports-submenu" onClick={() => sidebarFlyoutsEnabled ? setCollapsedFlyout((open) => open === "reports" ? null : "reports") : setReportsOpen((open) => !open)}><BarChart3 size={18} strokeWidth={1.7} /><span>Reports</span>{reportPages.includes(page) && <span className="nav-active-dot" />}<ChevronDown className={`inventory-chevron ${reportsOpen ? "is-open" : ""}`} size={14} /></Button>
              {(sidebarFlyoutsEnabled || reportsOpen) && <div className={`inventory-submenu ${sidebarFlyoutsEnabled ? "collapsed-flyout" : ""}`} id="reports-submenu" role={sidebarFlyoutsEnabled ? "menu" : undefined} style={sidebarFlyoutsEnabled && collapsedFlyoutPosition ? collapsedFlyoutPosition : undefined}>{visibleReportPages.map((item) => <Button variant="unstyled" key={item} type="button" role={sidebarFlyoutsEnabled ? "menuitem" : undefined} onClick={() => navigate(item)} aria-current={page === item ? "page" : undefined}>{item}{page === item && <span className="nav-active-dot" />}</Button>)}</div>}
            </div>
          </>}
          {visibleNavigation.some(({ name }) => name === "Team") && <><p className="nav-caption">WORKSPACE</p><Button variant="unstyled" type="button" className="sidebar-link" title={sidebarCollapsed ? "Team" : undefined} aria-label={sidebarCollapsed ? "Team" : undefined} onClick={() => navigate("Team")} aria-current={page === "Team" ? "page" : undefined}><Users size={17} strokeWidth={1.7} /><span>Team</span>{page === "Team" && <span className="nav-active-dot" />}</Button></>}
        </nav></SidebarContent>
        <SidebarFooter className="sidebar-bottom">
          <Button variant="unstyled" type="button" className="sidebar-link" title={sidebarCollapsed ? "Plan & usage" : undefined} aria-label={sidebarCollapsed ? "Plan & usage" : undefined} onClick={() => navigate("Plan & usage")} aria-current={page === "Plan & usage" ? "page" : undefined}><CreditCard size={17} strokeWidth={1.7} /><span>Plan &amp; usage</span>{page === "Plan & usage" && <span className="nav-active-dot" />}</Button>
          {visibleNavigation.some(({ name }) => name === "Settings") && <Button variant="unstyled" type="button" className="sidebar-link" title={sidebarCollapsed ? "Settings" : undefined} aria-label={sidebarCollapsed ? "Settings" : undefined} onClick={() => navigate("Settings")} aria-current={page === "Settings" ? "page" : undefined}><Settings size={17} strokeWidth={1.7} /><span>Settings</span>{page === "Settings" && <span className="nav-active-dot" />}</Button>}
        </SidebarFooter>
      </Sidebar>
      <div className="dash-workspace-main">
        <header className="dash-topbar">
          <Button variant="unstyled" className="dash-mobile-menu" type="button" aria-label={navOpen ? "Close navigation" : "Open navigation"} aria-controls="workspace-navigation" aria-expanded={navOpen} onClick={() => setNavOpen(!navOpen)}>{navOpen ? <X size={20} /> : <Menu size={20} />}</Button>
          <span className="dash-breadcrumb">{workspace.businessName} <span>/</span> <strong>{page}</strong></span>
          <div className="dash-top-actions"><details ref={locationPickerRef} className="location-picker"><summary aria-label={`Current stock location: ${currentBranch.name}, ${currentWarehouse.name}`} onClick={() => profileMenuRef.current?.removeAttribute("open")}><Building2 size={15} /><span><strong>{currentBranch.name}</strong><small>{currentWarehouse.name}</small></span><ChevronDown size={13} /></summary><div className="location-picker-menu">{branches.filter((branch) => branch.active && branch.warehouses.some((warehouse) => warehouse.active)).map((branch) => <section key={branch.id}><h3>{branch.name}</h3>{branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => <Button variant="unstyled" key={warehouse.id} type="button" aria-pressed={warehouse.id === currentWarehouse.id} onClick={(event) => { selectLocation(branch.id, warehouse.id); event.currentTarget.closest("details")?.removeAttribute("open"); }}><Warehouse size={14} />{warehouse.name}{warehouse.id === currentWarehouse.id && <span>Current</span>}</Button>)}</section>)}</div></details>{!demo && <NotificationCenter tenantId={workspace.tenantId} onViewAll={() => void navigate("Notifications")} onAction={(action) => void handleNotificationAction(action)} />}<span className="top-divider" /><details ref={profileMenuRef} className="profile-menu"><summary aria-label="Account menu" onClick={() => locationPickerRef.current?.removeAttribute("open")}><span className="profile-avatar">{workspace.businessName.charAt(0).toUpperCase()}</span><ChevronDown size={13} /></summary><div><strong>{workspace.businessName}</strong>{!demo && <Button variant="unstyled" type="button" onClick={() => navigate("Settings")}>Workspace settings</Button>}<Button variant="unstyled" type="button" onClick={onSignOut} disabled={signingOut}>{demo ? "Reset demo" : signingOut ? "Signing out…" : "Sign out"}</Button>{signOutError && <p className="profile-signout-error" role="alert">{signOutError}</p>}</div></details></div>
        </header>
        <section className="dash-content" id="dashboard-content" tabIndex={-1}>
          {page !== "Plan & usage" && <BillingReminder key={workspace.tenantId} tenantId={workspace.tenantId} onOpen={() => void navigate("Plan & usage")} />}
          {permissionsError && <p className="team-feedback is-error" role="alert">Workspace access could not be loaded. Only account settings are available until you refresh.</p>}
          {page === "Notifications" ? <NotificationsPage tenantId={workspace.tenantId} onAction={(action) => void handleNotificationAction(action)} /> : page === "Transfers" ? <Transfers tenantId={workspace.tenantId} warehouses={branches.flatMap((branch) => branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name, branchName: branch.name })) : [])} /> : page === "Overview" ? <>
            <div className="overview-heading"><div className="dash-page-heading"><div><p className="dash-eyebrow">{currentOverviewCopy.eyebrow}</p><h1>{currentOverviewCopy.title}</h1></div></div><Button type="button" variant="outline" size="icon" className="overview-filter-toggle" aria-label="Overview filters" aria-controls="overview-filters" aria-expanded={overviewFiltersOpen} onClick={() => setOverviewFiltersOpen((open) => !open)}><Filter size={18} aria-hidden="true" /></Button><div id="overview-filters" data-open={overviewFiltersOpen} className={`overview-actions${permissionKeys?.includes("members.manage") ? " has-location-scope" : ""}`}>{permissionKeys?.includes("members.manage") && <label className="overview-scope-control"><span className="sr-only">Dashboard location scope</span><select value={overviewAllLocations ? "all" : "selected"} onChange={(event) => setOverviewAllLocations(event.target.value === "all")} aria-label="Dashboard location scope"><option value="all">All locations</option><option value="selected">Selected warehouse</option></select><small>{overviewAllLocations ? `${branches.filter((branch) => branch.active).length} active ${branches.filter((branch) => branch.active).length === 1 ? "branch" : "branches"} included` : currentWarehouse.name}</small></label>}<span className="overview-period"><span>Month to date</span><strong>{overviewMonthLabel}</strong></span></div></div>
            {!demo && !productsLoading && !productsLoadError && products.length === 0 && permissionKeys?.includes("catalog.manage") && <section className="overview-first-product"><div><h2>Set up your product catalog</h2><p>Add products individually or import a CSV. You can enter opening stock next.</p></div><div><Button onClick={() => void openProductAction("add")}>Add your first product<ArrowRight size={15} /></Button><Button variant="link" onClick={() => void openProductAction("import")}>Import products instead</Button></div></section>}
            {overviewMetricsError && <div className="overview-metrics-error" role="alert"><span>{overviewMetricsError}</span><Button variant="ghost" onClick={() => setOverviewMetricsReload((version) => version + 1)}>Try again</Button></div>}
            <div className="overview-alerts">
              {overviewAlerts.map(({ title, detail, icon: Icon, destination, value }) => <Button variant="unstyled" type="button" key={title} onClick={() => navigate(destination)} className="overview-alert" aria-busy={overviewMetricsLoading}><span className="overview-alert-count">{overviewInitialLoading ? <Skeleton className="overview-skeleton overview-count-skeleton" aria-label="Loading" /> : value}</span><span className="overview-alert-copy"><strong>{title}</strong><small>{detail}</small></span><Icon size={16} /></Button>)}
            </div>
            <div className="dash-metrics overview-financial">
              {overviewCards.map(({ title, detail, icon: Icon, destination, value }) => <Button variant="unstyled" type="button" key={title} onClick={() => navigate(destination)} className="metric" aria-busy={overviewMetricsLoading}><span className="metric-label">{title}<Icon size={17} /></span><strong>{overviewInitialLoading ? <Skeleton className="overview-skeleton overview-value-skeleton" aria-label="Loading" /> : value}</strong><span className="metric-description">{detail}<ArrowRight size={13} /></span></Button>)}
            </div>
            <div className="dash-panels overview-panels">
              {permissionKeys?.includes("invoices.read") && <section className="dash-card overview-trend" aria-busy={overviewTrendLoading}><div className="card-heading"><h2>Sales and collections</h2><div className="overview-chart-ranges" role="group" aria-label="Sales chart date range">{([14, 30, 90] as const).map((days) => <Button variant="unstyled" type="button" key={days} aria-pressed={overviewTrendDays === days} onClick={() => setOverviewTrendDays(days)}>{days} days</Button>)}</div></div><p className="card-description">Select a date to see invoices and payments.</p><div className="overview-chart-legend"><span><i className="sales-legend" />Sales invoiced</span><span><i className="payments-legend" />Payments received</span></div><Suspense fallback={<ContentSkeleton label="Loading chart tools" layout="chart" rows={4} />}><DashboardSalesChart revision={salesReload} tenantId={workspace.tenantId} warehouseId={overviewAllLocations && permissionKeys.includes("members.manage") ? undefined : currentWarehouse.id} location={overviewAllLocations && permissionKeys.includes("members.manage") ? "All locations" : currentWarehouse.name} canOpenOrder={permissionKeys.includes("sales.read")} onOrder={(orderId, invoiceId) => setPopupOrder({ id: invoiceId, orderId, invoiceId, action: "open" })} data={overviewTrend} days={overviewTrendDays} loading={overviewTrendLoading} error={overviewTrendError} onRetry={() => setOverviewTrendReload((version) => version + 1)} /></Suspense></section>}
              {permissionKeys?.includes("stock.read") && <section className="dash-card activity-card"><div className="card-heading"><h2>Recent stock activity</h2><span className="quiet-pill">{overviewAllLocations ? "All locations" : currentWarehouse.name}</span></div>{overviewInitialLoading ? <div className="overview-activity-skeleton" role="status" aria-label="Loading recent stock activity">{[0, 1, 2, 3].map((row) => <div key={row}><Skeleton className="overview-skeleton" /><span><Skeleton className="overview-skeleton overview-activity-line" /><Skeleton className="overview-skeleton overview-activity-meta" /></span></div>)}</div> : overviewMetrics?.recentActivity.length ? <ul className="overview-activity-list">{overviewMetrics.recentActivity.map((activity) => <li key={activity.id}><span className="activity-mark"><Package size={15} /></span><div><strong>{movementLabels[activity.event] || "Stock movement"}</strong><span>{activity.product} · {activity.branch} / {activity.warehouse}</span><small>{activity.actor} · {new Date(activity.at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</small></div><b className={Number(activity.quantity) < 0 ? "quantity-out" : "quantity-in"}>{Number(activity.quantity) > 0 ? "+" : ""}{Number(activity.quantity).toLocaleString("en-IN")}</b></li>)}</ul> : <p className="overview-activity-empty">Stock receipts, dispatches, and adjustments will appear here.</p>}</section>}
            </div>
            {attentionGroups.length > 0 && <section className="dash-card overview-attention" aria-labelledby="overview-attention-title" aria-busy={overviewInitialLoading}>
              <div className="card-heading">
                <div><h2 id="overview-attention-title">Needs attention</h2><p>Open items that may need action.</p></div>
                {areaCount > 0 && <span>{areaCount} {areaCount === 1 ? "area needs" : "areas need"} action</span>}
              </div>
              {overviewInitialLoading ? <div className="overview-attention-skeleton">{[0, 1, 2].map(item => <Skeleton className="overview-skeleton" key={item} />)}</div>
                : !overviewMetrics || overviewMetricsError ? <p className="overview-attention-empty">Attention items are unavailable.</p>
                : !areaCount ? <div className="attention-caught-up">
                  <Check size={28} aria-hidden="true" />
                  <strong>You?re all caught up</strong>
                  <p>{attentionGroups.length === 4 ? "No low stock, nothing waiting to dispatch or receive, and no unpaid invoices." : "No items need attention in your available areas."}</p>
                </div>
                : <>
                  <div className="overview-attention-grid">
                    {activeAreas.map(({ title, count, icon: Icon, viewAll, rows }) => (
                      <section className="overview-attention-group" key={title} data-area={title}>
                        <header className="overview-attention-heading">
                          <h3>{title} <span>{count?.toLocaleString("en-IN") ?? rows?.length}</span></h3>
                          {viewAll && <Button variant="link" type="button" className="overview-attention-action" aria-label={`View all: ${title}`} onClick={viewAll}>View all <ChevronRight size={14} aria-hidden="true" /></Button>}
                        </header>
                        <ul>{rows?.slice(0, 4).map((row: AttentionRow) => (
                          <li className="overview-attention-row" key={row.key}>
                            <span className="overview-attention-icon"><Icon size={17} aria-hidden="true" /></span>
                            {row.invoice ? <div className="attention-invoice">
                              <strong>{row.invoice}</strong><span>{row.customer}</span>
                              <span className="attention-due">{row.detail}</span><b>{row.amount}</b>
                            </div> : <div className="overview-attention-copy"><strong>{row.title}</strong><span>{row.detail}</span></div>}
                            {row.open && <Button variant="outline" type="button" className="overview-attention-action" aria-label={`${row.action}: ${row.title}`} onClick={row.open}>{row.action}</Button>}
                          </li>
                        ))}</ul>
                      </section>
                    ))}
                  </div>
                  {clearAreas.length > 0 && <div className="attention-clear">All clear:
                    {clearAreas.map(group => <span key={group.title}><Check size={16} aria-hidden="true" />{group.title}</span>)}
                  </div>}
                </>}
            </section>}
            {overviewAllLocations && overviewInitialLoading ? <section className="dash-card overview-branches" role="status" aria-label="Loading branch performance"><div className="card-heading"><h2>Branch performance</h2><span>{overviewMonthLabel} · active branches</span></div><div className="overview-branch-skeleton">{[0, 1].map((row) => <div key={row}><Skeleton className="overview-skeleton" /><Skeleton className="overview-skeleton" /><Skeleton className="overview-skeleton" /><Skeleton className="overview-skeleton" /></div>)}</div></section> : overviewAllLocations && overviewMetrics?.branches.length ? <section className="dash-card overview-branches"><div className="card-heading"><h2>Branch performance</h2><span>{overviewMonthLabel} · active branches</span></div><div className="overview-branches-table-wrap"><table><thead><tr><th>Branch</th><th>Sales invoiced</th><th>Low stock</th><th>To receive</th><th>To dispatch</th></tr></thead><tbody>{overviewMetrics.branches.map((branch) => <tr key={branch.id}><th scope="row">{branch.name}<div className="branch-sales-track"><i style={{ width: `${Number(branch.sales) / branchSalesMaximum * 100}%` }} /></div></th><td>{formatMoney(branch.sales)}</td><td>{branch.lowStock.toLocaleString("en-IN")}</td><td>{branch.toReceive.toLocaleString("en-IN")}</td><td>{branch.toDispatch.toLocaleString("en-IN")}</td></tr>)}</tbody></table></div></section> : null}
          </> : page === "Products" ? <ProductCatalog readOnly={demo} initialAction={productLaunchAction} onInitialActionHandled={() => setProductLaunchAction(null)} csvTenantId={permissionKeys?.includes("exports.create") ? workspace.tenantId : undefined} products={products} units={productUnits} categories={productCategories} categoriesLoading={categoriesLoading} categoriesLoadError={categoriesLoadError} onReloadCategories={() => setCategoriesReload((version) => version + 1)} onAdd={createProduct} onImport={importProducts} onUpdate={updateProduct} onDelete={deleteProduct} loading={productsLoading} loadError={productsLoadError} onReload={() => setProductsReload((version) => version + 1)} warehouseId={currentWarehouse.id} branchName={currentBranch.name} warehouseName={currentWarehouse.name} locationLabels={locationLabels} /> : page === "Categories" ? <Categories categories={productCategories} canManage={categoriesCanManage} loading={categoriesLoading} loadError={categoriesLoadError} onReload={() => setCategoriesReload((version) => version + 1)} onCreate={createProductCategory} onUpdate={updateProductCategory} /> : page === "Opening stock" ? openingStockPage : page === "Stock on hand" ? stockError ? <section className="dash-card product-no-results" role="alert"><h2>Could not load stock</h2><p>{stockError}</p><Button variant="ghost" onClick={() => setStockReload((version) => version + 1)}>Try again</Button></section> : stockLoadedWarehouse !== currentWarehouse.id ? <StockOnHandLoading warehouseName={currentWarehouse.name} /> : stockSnapshot ? <StockOnHand initialQuery={attentionDestination.stockQuery} key={currentWarehouse.id} snapshot={stockSnapshot} movements={stockMovements} movementLoading={stockMovementLoading} movementError={stockMovementError} branchName={currentBranch.name} warehouseName={currentWarehouse.name} onReload={() => setStockReload((version) => version + 1)} onLoadMovements={loadStockMovements} onAdjust={saveStockAdjustment} /> : null : page === "Stock counts" ? <StockCounts onOpenOrder={orderId => setPopupOrder({ id: orderId, orderId, invoiceId: "", action: "open" })} tenantId={workspace.tenantId} warehouses={branches.flatMap((branch) => branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name, branchName: branch.name })) : [])} products={products} currentWarehouseId={currentWarehouse.id} productsLoading={productsLoading} productsLoadError={productsLoadError} onReloadProducts={() => setProductsReload((version) => version + 1)} canCreate={permissionKeys?.includes("counts.create") ?? false} canEnter={permissionKeys?.includes("counts.enter") ?? false} canApprove={permissionKeys?.includes("counts.approve") ?? false} /> : page === "Locations" ? <Locations branches={branches} products={products} currentWarehouseId={currentWarehouse.id} canManage={permissionKeys?.includes("locations.manage") ?? false} onAddBranch={createBranch} onAddWarehouse={createWarehouse} onSetBranchActive={setBranchActive} onSetWarehouseActive={setWarehouseActive} onSelectLocation={selectLocation} /> : page === "Purchases" ? <Purchases onAddSupplier={permissionKeys?.includes("contacts.manage") ? async input => {
    const supplier = await auth.createContact(workspace.tenantId, input);
    setContactsReload(n => n + 1);
    return supplier;
  } : undefined} reorder={attentionDestination.reorder} initialReceive={attentionDestination.receive} initialOrderId={attentionDestination.purchaseId} csvActions={permissionKeys?.includes("exports.create") && <CsvExportButton tenantId={workspace.tenantId} resource="purchases" filters={{ status: purchaseFilters.status }} ariaLabel="Export purchases as CSV" />} orders={purchaseOrders} total={purchaseTotal} filters={purchaseFilters} loading={purchaseLoading} loadError={purchaseError} products={products} warehouses={branches.flatMap((branch) => branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name, branchName: branch.name })) : [])} canManageCosts={purchaseCanManageCosts} onFilter={setPurchaseFilters} onReload={() => setPurchaseReload((version) => version + 1)} onLoadOrder={loadPurchaseOrder} onSearchSuppliers={searchPurchaseSuppliers} onSaveOrder={savePurchaseOrder} onSetStatus={setPurchaseStatus} onReceive={receivePurchase} /> : page === "Sales" ? salesView : page === "Returns" ? <Returns onPurchases={() => void navigate("Purchases")} tenantId={workspace.tenantId} permissions={permissionKeys || []} /> : page === "Category reports" ? <Reports tenantId={workspace.tenantId} warehouses={branches.flatMap((branch) => branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name, branchName: branch.name })) : [])} currentWarehouseId={currentWarehouse.id} /> : page === "Stock statement" ? <StockStatementReport initialView={attentionDestination.lowStock ? "attention" : "all"} tenantId={workspace.tenantId} warehouses={branches.flatMap((branch) => branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name, branchName: branch.name })) : [])} currentWarehouseId={currentWarehouse.id} /> : page === "Stock movement ledger" ? <StockMovementLedger tenantId={workspace.tenantId} warehouses={branches.flatMap((branch) => branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name, branchName: branch.name })) : [])} currentWarehouseId={currentWarehouse.id} /> : page === "Audit history" ? <AuditHistory tenantId={workspace.tenantId} onOpenSection={(section) => void navigate(section)} /> : page === "Sales report" ? <SalesReport initialInvoiceId={attentionDestination.invoiceId} initiallyUnpaid={attentionDestination.unpaid} tenantId={workspace.tenantId} warehouses={branches.flatMap((branch) => branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name, branchName: branch.name })) : [])} currentWarehouseId={currentWarehouse.id} canRecordPayments={permissionKeys?.includes("payments.record") ?? false} onOpenInvoice={(orderId, invoiceId, action) => void openInvoiceFromSalesReport(orderId, invoiceId, action)} /> : page === "Customer analysis" ? <CustomerAnalysisReport tenantId={workspace.tenantId} warehouses={branches.flatMap((branch) => branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name, branchName: branch.name })) : [])} currentWarehouseId={currentWarehouse.id} onOpenInvoice={openInvoiceFromCustomerAnalysis} orderOpen={Boolean(popupOrder)} paymentRevision={salesReload} /> : page === "Contacts" ? <Contacts csvActions={(permissionKeys?.includes("contacts.manage") || permissionKeys?.includes("exports.create")) && <>{permissionKeys?.includes("contacts.manage") && <ContactImport key={workspace.tenantId} tenantId={workspace.tenantId} onImported={() => { setContactFilters((current) => ({ ...current, offset: 0 })); setContactsReload((version) => version + 1); }} />}{permissionKeys?.includes("exports.create") && <CsvExportButton tenantId={workspace.tenantId} resource="contacts" filters={{ q: contactFilters.q, role: contactFilters.role, status: contactFilters.status }} ariaLabel="Export contacts as CSV" />}</>} contacts={contacts} total={contactsTotal} filters={contactFilters} loading={contactsLoading} loadError={contactsError} onSearch={setContactFilters} onReload={() => setContactsReload((version) => version + 1)} onSave={saveContact} onSetActive={setContactActive} /> : page === "Team" ? <TeamManagement tenantId={workspace.tenantId} locations={branches.filter((branch) => branch.active).map((branch) => ({ id: branch.id, name: branch.name, warehouses: branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name })) }))} /> : page === "Plan & usage" ? <PlanUsage key={workspace.tenantId} tenantId={workspace.tenantId} /> : page === "Settings" ? <SettingsPage tenantId={workspace.tenantId} onBusinessNameChange={onBusinessNameChange} permissions={permissionKeys} locationProps={{ branches, products, currentWarehouseId: currentWarehouse.id, canManage: permissionKeys?.includes("locations.manage") ?? false, onAddBranch: createBranch, onAddWarehouse: createWarehouse, onSetBranchActive: setBranchActive, onSetWarehouseActive: setWarehouseActive, onSelectLocation: selectLocation }} /> : <><div className="dash-page-heading"><div><p className="dash-eyebrow">YOUR WORKSPACE</p><h1>{page}</h1><p>{workspace.businessName} Â· {currentBranch.name}</p></div></div><section className="dash-card section-preview"><Package size={32} strokeWidth={1.3} /><h2>{page} is coming next</h2><p>This section is part of the planned workspace. Its tools are not connected yet.</p><Button variant="ghost" onClick={() => navigate("Overview")}>Back to overview<ArrowRight size={15} /></Button></section></>}
          {(page === "Overview" || page === "Customer analysis" || page === "Stock counts") && popupOrder && salesView}
          <footer className="dash-footer">StockSpace<span>Keep every location in view.</span></footer>
        </section>
      </div>
    </div>
  </main>;
  return demo ? content : <PlanLimits tenantId={workspace.tenantId} key={workspace.tenantId} onViewPlans={() => void navigate("Plan & usage")}>{content}</PlanLimits>;
}
