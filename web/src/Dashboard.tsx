import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownLeft, ArrowRight, ArrowUpRight, BarChart3, Building2, Check, ChevronDown, CircleHelp, LayoutDashboard, Menu, Package, PanelLeftClose, PanelLeftOpen, Settings, ShoppingBag, ShoppingCart, Users, Warehouse, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { useConfirmDialog } from "./components/ConfirmDialog";
import ProductCatalog, { type Product } from "./ProductCatalog";
import Reports from "./Reports";
import StockStatementReport from "./StockStatementReport";
import Categories, { type ProductCategory } from "./Categories";
import OpeningStock, { type OpeningStockRequest, type OpeningStockSnapshot } from "./OpeningStock";
import StockOnHand, { StockOnHandLoading, type StockAdjustmentRequest, type StockMovementPage, type StockOnHandSnapshot } from "./StockOnHand";
import Locations from "./Locations";
import Contacts, { type Contact, type ContactFilters, type ContactInput } from "./Contacts";
import Purchases, { type PurchaseFilters, type PurchaseOrderInput, type PurchaseReceiptInput, type PurchaseSummary } from "./Purchases";
import Sales, { type SalesDispatchInput, type SalesFilters, type SalesLinePriceInput, type SalesOrderInput, type SalesSummary } from "./Sales";
import TeamManagement from "./TeamManagement";
import SettingsPage from "./SettingsPage";
import Transfers from "./Transfers";
import type { BranchLocation, Workspace } from "./Workspace";
import { AuthError, createAuthClient, type InvoiceProfile } from "./lib/auth.mjs";
import "./dashboard.css";

const navigation = [
  { name: "Overview", icon: LayoutDashboard },
  { name: "Purchases", icon: ShoppingCart }, { name: "Sales", icon: ShoppingBag },
  { name: "Contacts", icon: Users },
  { name: "Team", icon: Users }, { name: "Settings", icon: Settings },
];
const auth = createAuthClient();
const inventoryPages = ["Products", "Categories", "Opening stock", "Stock on hand", "Transfers"];
const reportPages = ["Category reports", "Stock statement"];
function pageAllowed(page: string, permissions: string[]) {
  if (page === "Settings") return true;
  if (page === "Overview") return ["catalog.read", "stock.read", "purchases.read", "sales.read"].some((key) => permissions.includes(key));
  const required: Record<string, string> = {
    Products: "catalog.read", Categories: "catalog.read", "Opening stock": "stock.read", "Stock on hand": "stock.read", Transfers: "stock.read",
    Purchases: "purchases.read", Sales: "sales.read", Contacts: "contacts.read", "Category reports": "reports.read", "Stock statement": "reports.read", Team: "members.read", Locations: "locations.read",
  };
  if (page === "Stock statement") return permissions.includes("reports.read") && permissions.includes("stock.read");
  if (page === "Category reports") return permissions.includes("reports.read") && ["stock.read", "sales.read", "purchases.read"].some((key) => permissions.includes(key));
  return Boolean(required[page] && permissions.includes(required[page]));
}

export default function Dashboard({ workspace, onSignOut }: { workspace: Workspace; onSignOut: () => void }) {
  const { confirm } = useConfirmDialog();
  const [page, setPage] = useState(() => { const query = new URLSearchParams(window.location.search); return query.has("google_linked") || query.has("google_link_error") ? "Settings" : "Overview"; });
  const [navOpen, setNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [inventoryOpen, setInventoryOpen] = useState(true);
  const [reportsOpen, setReportsOpen] = useState(true);
  const [permissionKeys, setPermissionKeys] = useState<string[] | null>(null);
  const [permissionsError, setPermissionsError] = useState(false);
  useEffect(() => {
    let active = true;
    setPermissionKeys(null); setPermissionsError(false);
    auth.permissions(workspace.tenantId).then((result) => { if (active) setPermissionKeys(result); }).catch(() => { if (active) { setPermissionKeys([]); setPermissionsError(true); } });
    return () => { active = false; };
  }, [workspace.tenantId]);
  useEffect(() => {
    if (permissionKeys === null || pageAllowed(page, permissionKeys)) return;
    const next = ["Overview", ...inventoryPages, ...reportPages, "Purchases", "Sales", "Contacts", "Team", "Locations", "Settings"].find((item) => pageAllowed(item, permissionKeys)) || "Settings";
    setPage(next);
  }, [permissionKeys, page]);
  const visibleNavigation = permissionKeys === null ? [] : navigation.filter(({ name }) => pageAllowed(name, permissionKeys));
  const visibleInventoryPages = permissionKeys === null ? [] : inventoryPages.filter((item) => pageAllowed(item, permissionKeys));
  const visibleReportPages = permissionKeys === null ? [] : reportPages.filter((item) => pageAllowed(item, permissionKeys));
  useEffect(() => {
    if (!navOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setNavOpen(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => { document.body.style.overflow = previousOverflow; window.removeEventListener("keydown", closeOnEscape); };
  }, [navOpen]);
  const [products, setProducts] = useState<Product[]>([]);
  const [productsLoading, setProductsLoading] = useState(true);
  const [productsLoadError, setProductsLoadError] = useState("");
  const [productsReload, setProductsReload] = useState(0);
  const [productCategories, setProductCategories] = useState<ProductCategory[]>([]);
  const [categoriesCanManage, setCategoriesCanManage] = useState(false);
  const [categoriesLoading, setCategoriesLoading] = useState(true);
  const [categoriesLoadError, setCategoriesLoadError] = useState("");
  const [categoriesReload, setCategoriesReload] = useState(0);
  const [openingStockSnapshot, setOpeningStockSnapshot] = useState<OpeningStockSnapshot | null>(null);
  const [openingStockLoadedWarehouse, setOpeningStockLoadedWarehouse] = useState("");
  const [openingStockLoading, setOpeningStockLoading] = useState(false);
  const [openingStockLoadError, setOpeningStockLoadError] = useState("");
  const [openingStockReload, setOpeningStockReload] = useState(0);
  const [openingStockDirty, setOpeningStockDirty] = useState(false);
  const [stockSnapshot, setStockSnapshot] = useState<StockOnHandSnapshot | null>(null);
  const [stockLoadedWarehouse, setStockLoadedWarehouse] = useState("");
  const [stockLoading, setStockLoading] = useState(false);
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
  const [salesFilters, setSalesFilters] = useState<SalesFilters>({ status: "all", limit: 50, offset: 0 });
  const [salesPermissions, setSalesPermissions] = useState({ canReadPrices: false, canCreate: false, canConfirm: false, canDispatch: false });
  const [salesDefaultDiscountPercent, setSalesDefaultDiscountPercent] = useState("0");
  const [salesInvoiceProfile, setSalesInvoiceProfile] = useState<InvoiceProfile | null>(null);
  const [salesLoading, setSalesLoading] = useState(false);
  const [salesError, setSalesError] = useState("");
  const [salesReload, setSalesReload] = useState(0);
  const [overviewMetrics, setOverviewMetrics] = useState<Awaited<ReturnType<typeof auth.overviewMetrics>> | null>(null);
  const [overviewMetricsLoading, setOverviewMetricsLoading] = useState(false);
  const [overviewMetricsError, setOverviewMetricsError] = useState("");
  const [overviewMetricsReload, setOverviewMetricsReload] = useState(0);
  const [activeBranchId, setActiveBranchId] = useState(workspace.activeBranchId);
  const [activeWarehouseId, setActiveWarehouseId] = useState(workspace.activeWarehouseId);
  const [helpOpen, setHelpOpen] = useState(false);
  const currentBranch = branches.find((branch) => branch.id === activeBranchId) ?? branches[0];
  const currentWarehouse = currentBranch.warehouses.find((warehouse) => warehouse.id === activeWarehouseId && warehouse.active) ?? currentBranch.warehouses.find((warehouse) => warehouse.active)!;
  const activeWarehouseRef = useRef(currentWarehouse.id);
  activeWarehouseRef.current = currentWarehouse.id;
  const locationLabels = Object.fromEntries(branches.flatMap((branch) => branch.warehouses.map((warehouse) => [warehouse.id, `${branch.name} Â· ${warehouse.name}`])));
  useEffect(() => {
    let current = true;
    setProductsLoading(true); setProductsLoadError("");
    auth.products(workspace.tenantId).then((items) => { if (current) setProducts(items); }).catch((error: unknown) => {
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
    if (productsLoadError) { setOpeningStockLoading(false); setOpeningStockLoadError("Load the product catalog before opening stock."); return; }
    setOpeningStockLoading(true); setOpeningStockLoadError(""); setOpeningStockLoadedWarehouse("");
    auth.openingStock(workspace.tenantId, currentWarehouse.id).then((snapshot) => { if (current) { setOpeningStockSnapshot(snapshot); setOpeningStockLoadedWarehouse(currentWarehouse.id); } }).catch((error: unknown) => {
      if (!current) return;
      const code = error instanceof AuthError ? error.code : "";
      setOpeningStockLoadError(code === "unauthenticated" ? "Your session expired. Sign in again to read stock." : code === "not_found" || code === "forbidden" ? "You do not have permission to read stock at this location, or it is no longer active." : "Check your connection and try again.");
    }).finally(() => { if (current) setOpeningStockLoading(false); });
    return () => { current = false; };
  }, [page, workspace.tenantId, currentWarehouse.id, productsLoading, productsLoadError, openingStockReload]);
  useEffect(() => {
    if (page !== "Stock on hand") return;
    let current = true;
    setStockLoading(true); setStockError(""); setStockLoadedWarehouse(""); setStockMovements(null); setStockMovementError("");
    auth.stockOnHand(workspace.tenantId, currentWarehouse.id).then((snapshot) => { if (current) { setStockSnapshot(snapshot); setStockLoadedWarehouse(currentWarehouse.id); } }).catch((error: unknown) => {
      if (!current) return;
      const code = error instanceof AuthError ? error.code : "";
      setStockError(code === "unauthenticated" ? "Your session expired. Sign in again to read stock." : code === "not_found" || code === "forbidden" ? "You do not have permission to read stock at this location, or it is no longer active." : "Check your connection and try again.");
    }).finally(() => { if (current) setStockLoading(false); });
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
    auth.invoiceProfile(workspace.tenantId).then((result) => { if (current) setSalesInvoiceProfile(result.profile); }).catch(() => { if (current) setSalesInvoiceProfile(null); });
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
    setOverviewMetrics(null); setOverviewMetricsLoading(true); setOverviewMetricsError("");
    auth.overviewMetrics(workspace.tenantId, currentWarehouse.id).then((result) => { if (current) setOverviewMetrics(result); }).catch((error: unknown) => {
      if (!current) return;
      const code = error instanceof AuthError ? error.code : "";
      setOverviewMetricsError(code === "unauthenticated" ? "Your session expired. Sign in again to load the overview." : code === "not_found" || code === "forbidden" ? "You do not have permission to view this location's overview." : "Could not load the latest overview. Check your connection or database migration and try again.");
    }).finally(() => { if (current) setOverviewMetricsLoading(false); });
    return () => { current = false; };
  }, [page, workspace.tenantId, currentWarehouse.id, productsReload, purchaseReload, salesReload, stockReload, overviewMetricsReload]);
  const loadPurchaseOrder = useCallback((orderId: string) => auth.purchaseOrder(workspace.tenantId, orderId), [workspace.tenantId]);
  const searchPurchaseSuppliers = useCallback(async (filters: Partial<ContactFilters>) => (await auth.contacts(workspace.tenantId, filters)).contacts, [workspace.tenantId]);
  const loadSalesOrder = useCallback((orderId: string) => auth.salesOrder(workspace.tenantId, orderId), [workspace.tenantId]);
  const loadSalesInvoices = useCallback((orderId: string) => auth.salesInvoices(workspace.tenantId, orderId), [workspace.tenantId]);
  const setSalesLinePrices = useCallback((orderId: string, input: SalesLinePriceInput) => auth.setSalesLinePrices(workspace.tenantId, orderId, input), [workspace.tenantId]);
  const issueSalesInvoice = useCallback((orderId: string, input: { idempotencyKey: string; dispatchId: string; issuedOn: string; dueOn?: string }) => auth.issueSalesInvoice(workspace.tenantId, orderId, input), [workspace.tenantId]);
  const loadSalesInvoice = useCallback((invoiceId: string) => auth.salesInvoice(workspace.tenantId, invoiceId), [workspace.tenantId]);
  const recordSalesInvoicePayment = useCallback((invoiceId: string, input: { idempotencyKey: string; amount: string; method: string; paidOn: string; reference?: string }) => auth.recordInvoicePayment(workspace.tenantId, invoiceId, input), [workspace.tenantId]);
  const reverseSalesInvoicePayment = useCallback((invoiceId: string, paymentId: string, reason: string) => auth.reverseInvoicePayment(workspace.tenantId, invoiceId, paymentId, reason), [workspace.tenantId]);
  const searchSalesCustomers = useCallback(async (filters: Partial<ContactFilters>) => (await auth.contacts(workspace.tenantId, filters)).contacts, [workspace.tenantId]);
  async function navigate(next: string) {
    if (permissionKeys === null || !pageAllowed(next, permissionKeys)) return;
    if (page === "Opening stock" && next !== page && openingStockDirty && !await confirm({ title: "Leave opening stock?", message: "Your unsaved opening stock changes will be lost.", confirmLabel: "Leave page", danger: true })) return;
    if (next !== page) setOpeningStockDirty(false);
    setPage(next); setNavOpen(false); if (["Products", "Opening stock", "Stock on hand", "Transfers"].includes(next)) setInventoryOpen(true);
  }
  async function selectLocation(branchId: string, warehouseId: string) {
    if (warehouseId === currentWarehouse.id) return;
    if (page === "Opening stock" && openingStockDirty && !await confirm({ title: "Switch warehouse?", message: "Your unsaved opening stock changes will be lost.", confirmLabel: "Switch warehouse", danger: true })) return;
    setOpeningStockDirty(false);
    setActiveBranchId(branchId); setActiveWarehouseId(warehouseId);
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

  const openingStockPage = productsLoading ? <p className="auth-working" role="status">Loading product catalogâ€¦</p> : productsLoadError ? <section className="dash-card product-no-results" role="alert"><h2>Product catalog unavailable</h2><p>Load the catalog before recording opening stock.</p><Button variant="ghost" onClick={() => setProductsReload((version) => version + 1)}>Try again</Button></section> : openingStockLoading || openingStockLoadedWarehouse !== currentWarehouse.id ? <p className="auth-working" role="status">Loading stock for {currentWarehouse.name}â€¦</p> : openingStockLoadError ? <section className="dash-card product-no-results" role="alert"><h2>Could not load stock</h2><p>{openingStockLoadError}</p><Button variant="ghost" onClick={() => setOpeningStockReload((version) => version + 1)}>Try again</Button></section> : openingStockSnapshot ? <OpeningStock key={currentWarehouse.id} products={products} snapshot={openingStockSnapshot} warehouseId={currentWarehouse.id} branchName={currentBranch.name} warehouseName={currentWarehouse.name} onSave={saveOpeningStock} onAddProducts={() => navigate("Products")} onReload={() => setOpeningStockReload((version) => version + 1)} onDirtyChange={setOpeningStockDirty} /> : null;

  const overviewCards = [
    { title: "Sales this month", detail: "Issued invoices this month", icon: ArrowUpRight, destination: "Sales", permission: "invoices.read", value: overviewMetrics?.salesThisMonth === null || !overviewMetrics ? "—" : new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", notation: "compact", maximumFractionDigits: 1 }).format(Number(overviewMetrics.salesThisMonth)) },
    { title: "Low stock", detail: "At or below reorder point", icon: BarChart3, destination: "Stock on hand", permission: "stock.read", value: overviewMetrics?.lowStockCount?.toLocaleString("en-IN") ?? "—" },
    { title: "To receive", detail: "Purchase orders with goods due", icon: ArrowDownLeft, destination: "Purchases", permission: "purchases.read", value: overviewMetrics?.toReceiveCount?.toLocaleString("en-IN") ?? "—" },
    { title: "To dispatch", detail: "Sales orders with goods due", icon: ArrowUpRight, destination: "Sales", permission: "sales.read", value: overviewMetrics?.toDispatchCount?.toLocaleString("en-IN") ?? "—" },
  ].filter(({ destination, permission }) => pageAllowed(destination, permissionKeys || []) && permissionKeys?.includes(permission));

  return <main className="dashboard-frame">
    <a className="dash-skip" href="#dashboard-content">Skip to content</a>
    <div className={`dashboard-shell ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      {navOpen && <button className="dash-mobile-backdrop" type="button" aria-label="Close navigation" onClick={() => setNavOpen(false)} />}
      <aside className={`dash-sidebar ${navOpen ? "is-open" : ""}`} id="workspace-navigation">
        <div className="dash-sidebar-head"><div className="dash-brand"><span className="dash-mark"><Package size={19} /></span><span className="dash-brand-name">stockroom<span className="dash-brand-dot">.</span></span></div><button className="dash-sidebar-toggle" type="button" aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} aria-controls="workspace-navigation" aria-expanded={!sidebarCollapsed} onClick={() => setSidebarCollapsed(!sidebarCollapsed)}>{sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}</button><button className="dash-mobile-drawer-close" type="button" aria-label="Close navigation" onClick={() => setNavOpen(false)}><X size={19} /></button></div>
        <p className="nav-caption">WORKSPACE</p>
        <nav aria-label="Main navigation">{visibleNavigation.filter(({ name }) => name === "Overview").map(({ name, icon: Icon }) => <button key={name} title={sidebarCollapsed ? name : undefined} aria-label={sidebarCollapsed ? name : undefined} type="button" onClick={() => navigate(name)} aria-current={page === name ? "page" : undefined}><Icon size={18} strokeWidth={1.7} /><span>{name}</span>{page === name && <span className="nav-active-dot" />}</button>)}
          {visibleInventoryPages.length > 0 && <div className="inventory-nav-group"><button className={`inventory-trigger ${inventoryPages.includes(page) ? "is-active" : ""}`} type="button" title={sidebarCollapsed ? "Inventory" : undefined} aria-label={sidebarCollapsed ? "Inventory" : undefined} aria-expanded={inventoryOpen} aria-controls="inventory-submenu" onClick={() => { if (sidebarCollapsed) { setSidebarCollapsed(false); setInventoryOpen(true); } else setInventoryOpen((open) => !open); }}><Package size={18} strokeWidth={1.7} /><span>Inventory</span>{inventoryPages.includes(page) && <span className="nav-active-dot" />}<ChevronDown className={`inventory-chevron ${inventoryOpen ? "is-open" : ""}`} size={14} /></button>{inventoryOpen && <div className="inventory-submenu" id="inventory-submenu">{visibleInventoryPages.map((item) => <button key={item} type="button" onClick={() => navigate(item)} aria-current={page === item ? "page" : undefined}>{item === "Opening stock" ? "Fill opening stock" : item}{page === item && <span className="nav-active-dot" />}</button>)}</div>}</div>}
          {visibleReportPages.length > 0 && <div className="inventory-nav-group"><button className={`inventory-trigger ${reportPages.includes(page) ? "is-active" : ""}`} type="button" title={sidebarCollapsed ? "Reports" : undefined} aria-label={sidebarCollapsed ? "Reports" : undefined} aria-expanded={reportsOpen} aria-controls="reports-submenu" onClick={() => { if (sidebarCollapsed) { setSidebarCollapsed(false); setReportsOpen(true); } else setReportsOpen((open) => !open); }}><BarChart3 size={18} strokeWidth={1.7} /><span>Reports</span>{reportPages.includes(page) && <span className="nav-active-dot" />}<ChevronDown className={`inventory-chevron ${reportsOpen ? "is-open" : ""}`} size={14} /></button>{reportsOpen && <div className="inventory-submenu" id="reports-submenu">{visibleReportPages.map((item) => <button key={item} type="button" onClick={() => navigate(item)} aria-current={page === item ? "page" : undefined}>{item}{page === item && <span className="nav-active-dot" />}</button>)}</div>}</div>}
          {visibleNavigation.filter(({ name }) => name !== "Overview").map(({ name, icon: Icon }) => <button key={name} title={sidebarCollapsed ? name : undefined} aria-label={sidebarCollapsed ? name : undefined} type="button" onClick={() => navigate(name)} aria-current={page === name ? "page" : undefined}><Icon size={18} strokeWidth={1.7} /><span>{name}</span>{page === name && <span className="nav-active-dot" />}</button>)}</nav>
        <div className="sidebar-bottom"><button type="button" title={sidebarCollapsed ? "Getting started" : undefined} onClick={() => setHelpOpen((open) => !open)} aria-expanded={helpOpen}><CircleHelp size={17} /><span>Getting started</span></button>{helpOpen && <p>Add your products, then record opening quantities for each warehouse. Your overview will fill in as you work.</p>}</div>
      </aside>
      <div className="dash-workspace-main">
        <header className="dash-topbar">
          <button className="dash-mobile-menu" type="button" aria-label={navOpen ? "Close navigation" : "Open navigation"} aria-controls="workspace-navigation" aria-expanded={navOpen} onClick={() => setNavOpen(!navOpen)}>{navOpen ? <X size={20} /> : <Menu size={20} />}</button>
          <span className="dash-breadcrumb">{workspace.businessName} <span>/</span> <strong>{page}</strong></span>
          <div className="dash-top-actions"><details className="location-picker"><summary aria-label={`Current stock location: ${currentBranch.name}, ${currentWarehouse.name}`}><Building2 size={15} /><span><strong>{currentBranch.name}</strong><small>{currentWarehouse.name}</small></span><ChevronDown size={13} /></summary><div className="location-picker-menu">{branches.filter((branch) => branch.active && branch.warehouses.some((warehouse) => warehouse.active)).map((branch) => <section key={branch.id}><h3>{branch.name}</h3>{branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => <button key={warehouse.id} type="button" aria-pressed={warehouse.id === currentWarehouse.id} onClick={(event) => { selectLocation(branch.id, warehouse.id); event.currentTarget.closest("details")?.removeAttribute("open"); }}><Warehouse size={14} />{warehouse.name}{warehouse.id === currentWarehouse.id && <span>Current</span>}</button>)}</section>)}</div></details><span className="top-divider" /><details className="profile-menu"><summary aria-label="Account menu"><span className="profile-avatar">{workspace.businessName.charAt(0).toUpperCase()}</span><ChevronDown size={13} /></summary><div><strong>{workspace.businessName}</strong><button type="button" onClick={() => navigate("Settings")}>Workspace settings</button><button type="button" onClick={onSignOut}>Back to sign in</button></div></details></div>
        </header>
        <section className="dash-content" id="dashboard-content" tabIndex={-1}>
          {permissionsError && <p className="team-feedback is-error" role="alert">Workspace access could not be loaded. Only account settings are available until you refresh.</p>}
          {page === "Transfers" ? <Transfers tenantId={workspace.tenantId} warehouses={branches.flatMap((branch) => branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name, branchName: branch.name })) : [])} /> : page === "Overview" ? <>
            <div className="dash-page-heading"><div><p className="dash-eyebrow">BUSINESS PULSE</p><h1>Your business, at a glance.</h1><p>Sales, stock, and orders that need attention.</p></div>{permissionKeys?.includes("catalog.read") && <Button onClick={() => navigate("Products")}><Package size={15} />View products</Button>}</div>
            <div className="dash-scope"><Warehouse size={14} /><span>{currentBranch.name}{" \u00B7 "}{currentWarehouse.name}</span><span className="scope-separator">{"\u00B7"}</span><span>Selected warehouse</span></div>
            {overviewMetricsError && <div className="overview-metrics-error" role="alert"><span>{overviewMetricsError}</span><Button variant="ghost" onClick={() => setOverviewMetricsReload((version) => version + 1)}>Try again</Button></div>}
            <div className="dash-metrics">
              {overviewCards.map(({ title, detail, icon: Icon, destination, value }) => <button type="button" key={title} onClick={() => navigate(destination)} className="metric" aria-busy={overviewMetricsLoading}><span className="metric-label">{title}<Icon size={17} /></span><strong>{overviewMetricsLoading ? "—" : value}</strong><span className="metric-description">{detail}<ArrowRight size={13} /></span></button>)}
            </div>
            <div className="dash-panels">
              <section className="dash-card getting-started"><div className="card-heading"><h2>Make it your workspace</h2><span>1 of 3 complete</span></div><p className="card-description">A few essentials to get your team moving.</p><div className="setup-task completed"><span className="task-marker"><Check size={15} /></span><div><h3>Set up your locations</h3><p>{currentBranch.name}{" \u00B7 "}{currentWarehouse.name}</p></div><span className="done-label">Done</span></div>{permissionKeys?.includes("catalog.read") && <button className="setup-task" onClick={() => navigate("Products")}><span className="task-marker">2</span><div><h3>Add your products</h3><p>Build your catalog, one product or a file at a time.</p></div><ArrowRight size={17} /></button>}{permissionKeys?.includes("stock.read") && <button className="setup-task" onClick={() => navigate("Opening stock")}><span className="task-marker">3</span><div><h3>Enter opening stock</h3><p>Start with what is already on your shelves.</p></div><ArrowRight size={17} /></button>}</section>
              <section className="dash-card activity-card"><div className="card-heading"><h2>Recent activity</h2><span className="quiet-pill">This workspace</span></div><div className="activity-empty"><span className="empty-illustration"><Package size={27} strokeWidth={1.2} /></span><h3>A fresh start.</h3><p>Receipts, dispatches, and stock changes will appear here as your team works.</p></div></section>
            </div>
            <div className="dash-location-note"><span className="location-note-icon"><Building2 size={19} /></span><div><strong>Room to grow</strong><p>Add branches and warehouses whenever your business needs them.</p></div><button onClick={() => navigate("Locations")}>Manage locations<ArrowRight size={14} /></button></div>
          </> : page === "Products" ? <ProductCatalog products={products} categories={productCategories} categoriesLoading={categoriesLoading} categoriesLoadError={categoriesLoadError} onReloadCategories={() => setCategoriesReload((version) => version + 1)} onAdd={createProduct} onImport={importProducts} onUpdate={updateProduct} onDelete={deleteProduct} loading={productsLoading} loadError={productsLoadError} onReload={() => setProductsReload((version) => version + 1)} warehouseId={currentWarehouse.id} branchName={currentBranch.name} warehouseName={currentWarehouse.name} locationLabels={locationLabels} /> : page === "Categories" ? <Categories categories={productCategories} canManage={categoriesCanManage} loading={categoriesLoading} loadError={categoriesLoadError} onReload={() => setCategoriesReload((version) => version + 1)} onCreate={createProductCategory} onUpdate={updateProductCategory} /> : page === "Opening stock" ? openingStockPage : page === "Stock on hand" ? stockLoading || stockLoadedWarehouse !== currentWarehouse.id ? <StockOnHandLoading warehouseName={currentWarehouse.name} /> : stockError ? <section className="dash-card product-no-results" role="alert"><h2>Could not load stock</h2><p>{stockError}</p><Button variant="ghost" onClick={() => setStockReload((version) => version + 1)}>Try again</Button></section> : stockSnapshot ? <StockOnHand key={currentWarehouse.id} snapshot={stockSnapshot} movements={stockMovements} movementLoading={stockMovementLoading} movementError={stockMovementError} branchName={currentBranch.name} warehouseName={currentWarehouse.name} onReload={() => setStockReload((version) => version + 1)} onLoadMovements={loadStockMovements} onAdjust={saveStockAdjustment} /> : null : page === "Locations" ? <Locations branches={branches} products={products} currentWarehouseId={currentWarehouse.id} canManage={permissionKeys?.includes("locations.manage") ?? false} onAddBranch={createBranch} onAddWarehouse={createWarehouse} onSetBranchActive={setBranchActive} onSetWarehouseActive={setWarehouseActive} onSelectLocation={selectLocation} onBack={() => navigate("Settings")} /> : page === "Purchases" ? <Purchases orders={purchaseOrders} total={purchaseTotal} filters={purchaseFilters} loading={purchaseLoading} loadError={purchaseError} products={products} warehouses={branches.flatMap((branch) => branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name, branchName: branch.name })) : [])} canManageCosts={purchaseCanManageCosts} onFilter={setPurchaseFilters} onReload={() => setPurchaseReload((version) => version + 1)} onLoadOrder={loadPurchaseOrder} onSearchSuppliers={searchPurchaseSuppliers} onSaveOrder={savePurchaseOrder} onSetStatus={setPurchaseStatus} onReceive={receivePurchase} /> : page === "Sales" ? <Sales orders={salesOrders} total={salesTotal} filters={salesFilters} loading={salesLoading} loadError={salesError} products={products} warehouses={branches.flatMap((branch) => branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name, branchName: branch.name })) : [])} defaultDiscountPercent={salesDefaultDiscountPercent} invoiceProfile={salesInvoiceProfile} onLoadStock={loadSalesStock} {...salesPermissions} onFilter={setSalesFilters} onReload={() => setSalesReload((version) => version + 1)} onLoadOrder={loadSalesOrder} onLoadInvoices={loadSalesInvoices} onSetLinePrices={setSalesLinePrices} onIssueInvoice={issueSalesInvoice} onLoadInvoice={loadSalesInvoice} onRecordPayment={recordSalesInvoicePayment} onReversePayment={reverseSalesInvoicePayment} onSearchCustomers={searchSalesCustomers} onSaveOrder={saveSalesOrder} onSetStatus={setSalesStatus} onDispatch={postSalesDispatch} /> : page === "Category reports" ? <Reports tenantId={workspace.tenantId} warehouses={branches.flatMap((branch) => branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name, branchName: branch.name })) : [])} currentWarehouseId={currentWarehouse.id} /> : page === "Stock statement" ? <StockStatementReport tenantId={workspace.tenantId} warehouses={branches.flatMap((branch) => branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name, branchName: branch.name })) : [])} currentWarehouseId={currentWarehouse.id} /> : page === "Contacts" ? <Contacts contacts={contacts} total={contactsTotal} filters={contactFilters} loading={contactsLoading} loadError={contactsError} onSearch={setContactFilters} onReload={() => setContactsReload((version) => version + 1)} onSave={saveContact} onSetActive={setContactActive} /> : page === "Team" ? <TeamManagement tenantId={workspace.tenantId} locations={branches.filter((branch) => branch.active).map((branch) => ({ id: branch.id, name: branch.name, warehouses: branch.warehouses.filter((warehouse) => warehouse.active).map((warehouse) => ({ id: warehouse.id, name: warehouse.name })) }))} /> : page === "Settings" ? <SettingsPage tenantId={workspace.tenantId} businessName={workspace.businessName} permissions={permissionKeys} locationProps={{ branches, products, currentWarehouseId: currentWarehouse.id, canManage: permissionKeys?.includes("locations.manage") ?? false, onAddBranch: createBranch, onAddWarehouse: createWarehouse, onSetBranchActive: setBranchActive, onSetWarehouseActive: setWarehouseActive, onSelectLocation: selectLocation }} /> : <><div className="dash-page-heading"><div><p className="dash-eyebrow">YOUR WORKSPACE</p><h1>{page}</h1><p>{workspace.businessName} Â· {currentBranch.name}</p></div></div><section className="dash-card section-preview"><Package size={32} strokeWidth={1.3} /><h2>{page} is coming next</h2><p>This section is part of the planned workspace. Its tools are not connected yet.</p><Button variant="ghost" onClick={() => navigate("Overview")}>Back to overview<ArrowRight size={15} /></Button></section></>}
          <footer className="dash-footer">Stockroom<span>Keep every location in view.</span></footer>
        </section>
      </div>
    </div>
  </main>;
}
