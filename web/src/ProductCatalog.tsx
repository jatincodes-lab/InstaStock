import { ContentSkeleton } from "./components/ui/skeleton";
import { usePlanLimits } from "./PlanLimits";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import CsvExportButton from "./CsvExportButton";
import { Ellipsis, FileSpreadsheet, Filter, Package, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import type { ProductCategory } from "./Categories";
import ProductImport, { type ProductImportPayloadRow, type ProductImportUnitDefinition } from "./ProductImport";
import "./product-categories.css";

type TaxTreatment = "taxable" | "exempt" | "nil-rated" | "non-gst" | "";
export type ProductStock = { id: string; productId: string; warehouseId: string; quantity: number; unitCost?: number; batchNumber?: string; manufacturedAt?: string; expiresAt?: string; mrp?: number };
export type ProductReorderPoint = { warehouseId: string; reorderPoint: number };
export type ProductUnit = { name: string; allowsFraction: boolean };
export type Product = {
  id: string;
  name: string;
  sku: string;
  unit: string;
  categoryId?: string | null;
  categoryName?: string | null;
  parentCategoryName?: string | null;
  taxTreatment?: TaxTreatment;
  hsnCode?: string;
  gstRate?: number;
  cess?: number;
  trackBatches: boolean;
  stockByLocation: ProductStock[];
  reorderPointsByLocation?: ProductReorderPoint[];
};

type ProductUpdateInput = { sku: string; name: string; unit: string; trackBatches: boolean; warehouseId: string; reorderPoint: number | null; categoryId?: string | null; taxTreatment?: Exclude<TaxTreatment, ""> | null; hsnCode?: string; gstRate?: number; cess?: number };

const taxLabels: Record<Exclude<TaxTreatment, "">, string> = {
  taxable: "Taxable",
  exempt: "Exempt",
  "nil-rated": "Nil-rated",
  "non-gst": "Non-GST",
};

export default function ProductCatalog({ readOnly = false, initialAction = null, onInitialActionHandled, csvTenantId, products, units, categories, categoriesLoading, categoriesLoadError, onReloadCategories, onAdd, onImport, onUpdate, onDelete, loading, loadError, onReload, warehouseId, branchName, warehouseName, locationLabels }: { readOnly?: boolean; initialAction?: "add" | "import" | null; onInitialActionHandled?: () => void; csvTenantId?: string; products: Product[]; units: ProductUnit[]; categories: ProductCategory[]; categoriesLoading: boolean; categoriesLoadError: string; onReloadCategories: () => void; onAdd: (input: { sku: string; name: string; unit: string; trackBatches: boolean; categoryId: string | null; taxTreatment?: Exclude<TaxTreatment, "">; hsnCode?: string; gstRate?: number; cess?: number }) => Promise<Product>; onImport: (input: { idempotencyKey: string; rows: ProductImportPayloadRow[]; unitDefinitions: ProductImportUnitDefinition[] }) => Promise<{ importedCount: number; replayed: boolean }>; onUpdate: (productId: string, input: ProductUpdateInput) => Promise<void>; onDelete: (productId: string) => Promise<void>; loading: boolean; loadError: string; onReload: () => void; warehouseId: string; branchName: string; warehouseName: string; locationLabels: Record<string, string> }) {
  const [creating, setCreating] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);
  const [openProductMenu, setOpenProductMenu] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [unit, setUnit] = useState("Piece");
  const [trackBatches, setTrackBatches] = useState(false);
  const [taxTreatment, setTaxTreatment] = useState<TaxTreatment>("");
  const [hsnCode, setHsnCode] = useState("");
  const [gstRate, setGstRate] = useState("");
  const [cess, setCess] = useState("");
  const [error, setError] = useState("");
  const [sku, setSku] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const filterPanelRef = useRef<HTMLDivElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const filterSearchRef = useRef<HTMLInputElement>(null);
  const moreActionsRef = useRef<HTMLDivElement>(null);
  const moreActionsButtonRef = useRef<HTMLButtonElement>(null);
  const productCardMenuRef = useRef<HTMLDivElement>(null);
  const productCardMenuButtonRef = useRef<HTMLButtonElement>(null);
  const launchHandled = useRef(false);
  const [taxEditing, setTaxEditing] = useState<Product>(); const [skuEdit, setSkuEdit] = useState(""); const [nameEdit, setNameEdit] = useState(""); const [unitEdit, setUnitEdit] = useState("Piece"); const [trackBatchesEdit, setTrackBatchesEdit] = useState(false); const [reorderPointEdit, setReorderPointEdit] = useState(""); const [categoryIdEdit, setCategoryIdEdit] = useState(""); const [taxTreatmentEdit, setTaxTreatmentEdit] = useState<TaxTreatment>(""); const [hsnCodeEdit, setHsnCodeEdit] = useState(""); const [gstRateEdit, setGstRateEdit] = useState(""); const [cessEdit, setCessEdit] = useState(""); const [taxError, setTaxError] = useState(""); const [taxSaving, setTaxSaving] = useState(false); const taxDialogRef = useRef<HTMLDialogElement>(null);
  const [deletingProduct, setDeletingProduct] = useState<Product>(); const [deleteError, setDeleteError] = useState(""); const [deleting, setDeleting] = useState(false); const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const unitOptions = units.length ? units : [
    { name: "Piece", allowsFraction: false }, { name: "Box", allowsFraction: false }, { name: "Kg", allowsFraction: true },
    { name: "Gram", allowsFraction: true }, { name: "Litre", allowsFraction: true }, { name: "Meter", allowsFraction: true },
  ];
  const categoryScope = useMemo(() => {
    const selected = categories.find((category) => category.id === categoryFilter);
    return selected ? new Set(categories.filter((category) => category.id === selected.id || (!selected.parentId && category.parentId === selected.id)).map((category) => category.id)) : null;
  }, [categories, categoryFilter]);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return products.filter((product) => (!term || `${product.name} ${product.sku} ${product.parentCategoryName || ""} ${product.categoryName || ""}`.toLowerCase().includes(term)) && (categoryFilter === "all" || (categoryFilter === "uncategorized" ? !product.categoryId : Boolean(product.categoryId && categoryScope?.has(product.categoryId)))));
  }, [products, query, categoryFilter, categoryScope]);
  const categoryOptions = useMemo(() => {
    const roots = categories.filter((category) => category.parentId === null && category.status === "active").sort((a, b) => a.name.localeCompare(b.name));
    return roots.flatMap((root) => [root, ...categories.filter((category) => category.parentId === root.id && category.status === "active").sort((a, b) => a.name.localeCompare(b.name))]);
  }, [categories]);
  const activeFilterCount = Number(Boolean(query.trim())) + Number(categoryFilter !== "all");
  const categoryLabel = (product: Product) => product.categoryName ? product.parentCategoryName ? `${product.parentCategoryName} › ${product.categoryName}` : product.categoryName : "Uncategorized";

  useEffect(() => {
    if (!filtersOpen || !products.length) return;
    filterSearchRef.current?.focus();
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !filterPanelRef.current?.contains(event.target)) setFiltersOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setFiltersOpen(false);
        filterButtonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [filtersOpen, products.length]);
  useEffect(() => {
    if (!moreActionsOpen) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !moreActionsRef.current?.contains(event.target)) setMoreActionsOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMoreActionsOpen(false);
        moreActionsButtonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [moreActionsOpen]);
  useEffect(() => {
    if (!openProductMenu) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !productCardMenuRef.current?.contains(event.target)) setOpenProductMenu(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenProductMenu(null);
        productCardMenuButtonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [openProductMenu]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (creating && dialog && !dialog.open) dialog.showModal();
    if (!creating && dialog?.open) dialog.close();
  }, [creating]);
  useEffect(() => {
    const dialog = taxDialogRef.current;
    if (taxEditing && dialog && !dialog.open) dialog.showModal();
    if (!taxEditing && dialog?.open) dialog.close();
  }, [taxEditing]);
  useEffect(() => {
    const dialog = deleteDialogRef.current;
    if (deletingProduct && dialog && !dialog.open) dialog.showModal();
    if (!deletingProduct && dialog?.open) dialog.close();
  }, [deletingProduct]);

  const { blocked } = usePlanLimits();
  function beginCreate() {
    if (blocked("activeProducts")) return;
    setSku(`SKU-${crypto.randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase()}`);
    setError("");
    setCategoryId("");
    setCreating(true);
  }

  useEffect(() => {
    if (!initialAction) { launchHandled.current = false; return; }
    if (launchHandled.current) return;
    launchHandled.current = true;
    if (initialAction === "add") beginCreate();
    else setImportOpen(true);
    onInitialActionHandled?.();
  }, [initialAction, onInitialActionHandled]);

  function beginTaxEdit(product: Product) {
    setTaxEditing(product); setSkuEdit(product.sku); setNameEdit(product.name); setUnitEdit(product.unit); setTrackBatchesEdit(product.trackBatches); setReorderPointEdit(product.reorderPointsByLocation?.find((setting) => setting.warehouseId === warehouseId)?.reorderPoint.toString() ?? ""); setCategoryIdEdit(product.categoryId || ""); setTaxTreatmentEdit(product.taxTreatment || ""); setHsnCodeEdit(product.hsnCode || ""); setGstRateEdit(product.gstRate === undefined ? "" : String(product.gstRate)); setCessEdit(product.cess === undefined ? "" : String(product.cess)); setTaxError("");
  }

  async function saveTax(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!taxEditing || taxSaving) return;
    const gstRateValue = gstRateEdit === "" ? undefined : Number(gstRateEdit); const cessValue = cessEdit === "" ? undefined : Number(cessEdit);
    const productName = nameEdit.trim();
    const reorderPointValue = reorderPointEdit.trim() === "" ? null : Number(reorderPointEdit);
    if (!productName) return setTaxError("Enter a product name.");
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/.test(skuEdit.trim())) return setTaxError("Use 1 to 80 letters, numbers, dots, dashes, underscores, or slashes for the SKU.");
    if (taxTreatmentEdit === "taxable" && (gstRateValue === undefined || !Number.isFinite(gstRateValue) || gstRateValue < 0 || gstRateValue > 100)) return setTaxError("Enter the GST rate from 0 to 100%.");
    if (cessValue !== undefined && (!Number.isFinite(cessValue) || cessValue < 0 || cessValue > 100)) return setTaxError("Enter the cess rate from 0 to 100%.");
    if (hsnCodeEdit && !/^\d{2,8}$/.test(hsnCodeEdit)) return setTaxError("Enter the product HSN code using 2 to 8 digits.");
    if (reorderPointValue !== null && (!Number.isFinite(reorderPointValue) || reorderPointValue < 0 || reorderPointValue > 999999999999999 || Math.abs(reorderPointValue * 1000 - Math.round(reorderPointValue * 1000)) >= 1e-7)) return setTaxError("Enter a low-stock threshold from 0 to 999999999999999 with up to 3 decimal places.");
    setTaxSaving(true); setTaxError("");
    try { await onUpdate(taxEditing.id, { sku: skuEdit.trim(), name: productName, unit: unitEdit, trackBatches: trackBatchesEdit, warehouseId, reorderPoint: reorderPointValue, categoryId: categoryIdEdit || null, taxTreatment: taxTreatmentEdit || null, hsnCode: hsnCodeEdit || undefined, gstRate: taxTreatmentEdit === "taxable" ? gstRateValue : undefined, cess: taxTreatmentEdit === "taxable" ? cessValue : undefined }); setTaxEditing(undefined); }
    catch (cause) {
      const code = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : ""; const fieldErrors = cause && typeof cause === "object" && "fields" in cause ? cause.fields : null;
      const fields = fieldErrors && typeof fieldErrors === "object" && !Array.isArray(fieldErrors) ? Object.values(fieldErrors as Record<string, string>) : [];
      setTaxError(code === "unauthenticated" ? "Your session expired. Sign in again before saving." : code === "not_found" || code === "forbidden" ? "You do not have permission to edit this product." : code === "product_has_history" ? "Base unit and batch tracking cannot change after stock or transaction history exists." : code === "sku_conflict" ? "That SKU is already used in this workspace." : code === "validation_failed" ? fields.join(" ") || "Check the product details and try again." : "Could not update this product. Try again.");
    } finally { setTaxSaving(false); }
  }

  async function confirmDelete() {
    if (!deletingProduct || deleting) return;
    setDeleting(true); setDeleteError("");
    try { await onDelete(deletingProduct.id); setDeletingProduct(undefined); }
    catch (cause) {
      const code = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "";
      setDeleteError(code === "unauthenticated" ? "Your session expired. Sign in again before deleting." : code === "not_found" || code === "forbidden" ? "You do not have permission to delete this product." : code === "product_has_stock" ? "Move or adjust this product’s stock to zero before deleting it." : code === "product_has_open_orders" ? "This product is on an open order, transfer, or stock count. Complete or cancel it first." : "Could not delete this product. Try again.");
    } finally { setDeleting(false); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const productName = name.trim();
    const parsedRate = gstRate === "" ? undefined : Number(gstRate);
    const parsedCess = cess === "" ? undefined : Number(cess);
    if (!productName) return setError("Enter a product name.");
    if (taxTreatment === "taxable" && (parsedRate === undefined || !Number.isFinite(parsedRate) || parsedRate < 0 || parsedRate > 100)) return setError("Enter a GST rate from 0 to 100%.");
    if (parsedCess !== undefined && (!Number.isFinite(parsedCess) || parsedCess < 0 || parsedCess > 100)) return setError("Enter a cess rate from 0 to 100%.");
    if (hsnCode && !/^\d{2,8}$/.test(hsnCode)) return setError("HSN code must contain 2 to 8 digits.");
    setSaving(true);
    try {
      await onAdd({ sku, name: productName, unit, trackBatches, categoryId: categoryId || null, taxTreatment: taxTreatment || undefined, hsnCode: hsnCode || undefined, gstRate: parsedRate, cess: parsedCess });
      setName(""); setUnit("Piece"); setTrackBatches(false); setCategoryId(""); setTaxTreatment(""); setHsnCode(""); setGstRate(""); setCess(""); setError(""); setCreating(false);
    } catch (cause) {
      const code = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "";
      const fieldErrors = cause && typeof cause === "object" && "fields" in cause ? cause.fields : null;
      const fields = fieldErrors && typeof fieldErrors === "object" && !Array.isArray(fieldErrors) ? Object.values(fieldErrors as Record<string, string>) : [];
      setError(code === "network_error" ? "Connection lost. Retry safely; the same product will not be added twice." : code === "unauthenticated" ? "Your session expired. Sign in again before saving." : code === "not_found" || code === "forbidden" ? "You do not have permission to manage products in this workspace." : code === "validation_failed" ? fields.join(" ") || "Some product details are invalid. Check them and try again." : code === "sku_conflict" ? "This generated product code is already in use. Close the form and try again." : "Could not save the product. Try again.");
    } finally { setSaving(false); }
  }

  function mobileProductCard(product: Product) {
    const currentStock = product.stockByLocation.filter((stock) => stock.warehouseId === warehouseId);
    const total = currentStock.reduce((sum, stock) => sum + stock.quantity, 0);
    const tax = product.taxTreatment === "taxable" ? `${product.gstRate}% GST` : product.taxTreatment ? taxLabels[product.taxTreatment] : "Not set";
    return <article className="product-mobile-card" key={product.id}>
      <div className="product-mobile-card-heading"><h2>{product.name}{product.trackBatches && <small>Batch tracked</small>}</h2>{!readOnly && <div className="product-card-menu" ref={openProductMenu === product.id ? productCardMenuRef : null}><Button ref={openProductMenu === product.id ? productCardMenuButtonRef : null} type="button" variant="unstyled" className="product-card-menu-toggle" aria-label={`Actions for ${product.name}`} aria-expanded={openProductMenu === product.id} onClick={() => setOpenProductMenu((current) => current === product.id ? null : product.id)}><Ellipsis size={16} /></Button>{openProductMenu === product.id && <div className="product-card-menu-panel"><Button type="button" variant="unstyled" onClick={() => { setOpenProductMenu(null); beginTaxEdit(product); }}><Pencil size={14} />Edit</Button><Button type="button" variant="unstyled" className="is-destructive" onClick={() => { setOpenProductMenu(null); setDeleteError(""); setDeletingProduct(product); }}><Trash2 size={14} />Delete</Button></div>}</div>}</div>
      <div className="product-mobile-card-main"><div className="product-mobile-identifiers"><span className="product-mobile-sku">SKU-{product.sku}</span><span className="product-mobile-category">{categoryLabel(product)}</span></div><div className={`product-mobile-stock${total === 0 ? " is-zero" : ""}`}><strong>{total.toLocaleString(undefined, { maximumFractionDigits: 3 })} {product.unit}</strong><small>On hand</small></div></div>
      <div className="product-mobile-card-meta"><span>{tax}</span><span>{product.unit}</span></div>
    </article>;
  }

  return <>
    <div className="product-catalog-toolbar" ref={filterPanelRef}>
      <div className="dash-page-heading product-heading"><div><p className="dash-eyebrow">INVENTORY</p><h1>Products</h1><p>{loading ? "Manage your product catalog and stock details." : `Your product catalog for ${products.length ? `${products.length} ${products.length === 1 ? "item" : "items"}` : "this workspace"}.`}</p></div><div className="product-heading-actions">
        {!readOnly && <div ref={moreActionsRef} className={`product-compact-actions${moreActionsOpen ? " is-open" : ""}`}>
          <Button ref={moreActionsButtonRef} type="button" variant="outline" className="product-more-actions-toggle" aria-label={moreActionsOpen ? "Close product actions" : "More product actions"} title={moreActionsOpen ? "Close product actions" : "More product actions"} aria-expanded={moreActionsOpen} aria-controls="product-more-actions-panel" onClick={() => setMoreActionsOpen((open) => !open)}><Ellipsis size={17} /></Button>
          <div id="product-more-actions-panel" className="product-compact-actions-panel">
            {csvTenantId && <CsvExportButton tenantId={csvTenantId} resource="products" filters={{ q: query, category: categoryFilter }} ariaLabel="Export products as CSV" />}
            <Button type="button" variant="ghost" className="product-mobile-action product-import-action" aria-label="Import products from CSV" title="Import CSV" onClick={() => { setMoreActionsOpen(false); setImportOpen(true); }} disabled={loading || Boolean(loadError)}><FileSpreadsheet size={15} /><span className="product-action-label">Import CSV</span></Button>
          </div>
        </div>}
        {products.length > 0 && !loadError && <Button ref={filterButtonRef} type="button" variant="outline" className={`product-filter-toggle${filtersOpen ? " is-open" : ""}`} aria-label={filtersOpen ? activeFilterCount ? `Close filters, ${activeFilterCount} active` : "Close filters" : activeFilterCount ? `Filters, ${activeFilterCount} active` : "Filters"} aria-expanded={filtersOpen} aria-controls="product-catalog-filters" aria-haspopup="dialog" title={filtersOpen ? "Close filters" : "Filters"} onClick={() => setFiltersOpen((open) => !open)}>{filtersOpen ? <X size={16} /> : <Filter size={16} />}<span className="product-action-label">Filters</span>{activeFilterCount > 0 && <span className="product-filter-indicator" aria-hidden="true" />}</Button>}
        {!readOnly && <Button type="button" className="product-mobile-action product-add-action" aria-label="Add product" title="Add product" onClick={beginCreate} disabled={loading || Boolean(loadError)}><Plus size={16} /><span className="product-action-label">Add product</span></Button>}
      </div></div>
      {products.length > 0 && !loadError && <div id="product-catalog-filters" className={`product-catalog-tools${filtersOpen ? " is-open" : ""}`} role={filtersOpen ? "dialog" : undefined} aria-labelledby="product-catalog-filters-title"><div className="product-filter-panel-heading"><strong id="product-catalog-filters-title">Search and filter</strong>{activeFilterCount > 0 && <Button type="button" variant="link" onClick={() => { setQuery(""); setCategoryFilter("all"); }}>Clear</Button>}</div><label className="product-search"><Search size={16} /><Input ref={filterSearchRef} aria-label="Search products" placeholder="Search products, SKU, or category" value={query} onChange={(event) => setQuery(event.target.value)} /></label><label className="product-category-filter"><span className="sr-only">Filter by category</span><select aria-label="Filter by category" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}><option value="all">All categories</option><option value="uncategorized">Uncategorized</option>{categoryOptions.map((category) => <option key={category.id} value={category.id}>{category.parentId ? `â†³ ${category.name}` : category.name}</option>)}</select></label></div>}
    </div>
    {loadError ? <section className="dash-card product-no-results" role="alert"><h2>Could not load products</h2><p>{loadError}</p><Button variant="ghost" onClick={onReload}>Try again</Button></section> : loading && !products.length ? <ContentSkeleton label="Loading products" layout="table" rows={5} /> : <>
      {products.length === 0 ? <section className="dash-card product-empty"><span className="empty-illustration"><Package size={26} strokeWidth={1.4} /></span><h2>Your catalog starts here</h2><p>Add products one at a time. You can import a file after the basics are in place.</p><Button onClick={beginCreate}><Plus size={15} />Add first product</Button></section> : filtered.length === 0 ? <section className="dash-card product-no-results"><h2>No matching products</h2><p>Try another name, SKU, or category.</p></section> : <div className="dash-card product-table-wrap product-catalog-table-wrap"><table className="product-table"><thead><tr><th scope="col">SKU</th><th scope="col">Product</th><th scope="col">Category</th><th scope="col">Base unit</th><th scope="col">Tax</th><th scope="col">On hand</th>{!readOnly && <th scope="col">Actions</th>}</tr></thead><tbody>{filtered.map((product) => { const currentStock = product.stockByLocation.filter((stock) => stock.warehouseId === warehouseId); const total = currentStock.reduce((sum, stock) => sum + stock.quantity, 0); const hasStock = currentStock.length > 0; return <tr key={product.id}><td><span className="sku">{product.sku}</span></td><td className="product-name-cell">{product.name}{product.trackBatches && <small className="batch-tracked-label">Batch tracked</small>}</td><td className="product-category-cell">{categoryLabel(product)}</td><td>{product.unit}</td><td>{product.taxTreatment === "taxable" ? <>{product.gstRate}% GST{product.hsnCode && <small className="product-hsn">HSN {product.hsnCode}</small>}</> : product.taxTreatment ? taxLabels[product.taxTreatment] : "Not set"}</td><td className="product-stock-cell">{hasStock ? <>{total.toLocaleString(undefined, { maximumFractionDigits: 3 })} {product.unit}<small className="product-stock-location">{locationLabels[warehouseId] ?? warehouseName}</small></> : "—"}</td>{!readOnly && <td className="product-row-actions"><Button type="button" variant="unstyled" className="product-icon-action" aria-label={`Edit ${product.name}`} title="Edit product" onClick={() => beginTaxEdit(product)}><Pencil size={15} /></Button><Button type="button" variant="unstyled" className="product-icon-action is-destructive" aria-label={`Delete ${product.name}`} title="Delete product" onClick={() => { setDeleteError(""); setDeletingProduct(product); }}><Trash2 size={15} /></Button></td>}</tr>; })}</tbody></table><div className="product-mobile-list">{filtered.map(mobileProductCard)}</div><p className="product-note">On-hand quantities are shown for {locationLabels[warehouseId] ?? `${branchName} · ${warehouseName}`}.</p></div>}
    </>}

    <dialog ref={dialogRef} className="product-dialog" aria-labelledby="product-dialog-title" onCancel={(event) => { event.preventDefault(); if (!saving) setCreating(false); }} onClose={() => { if (!saving) setCreating(false); }}>
      <form className="product-dialog-form" onSubmit={save}>
        <header className="product-dialog-header"><div><p className="dash-eyebrow">INVENTORY</p><h2 id="product-dialog-title">Add product</h2><p>Start with the essentials. Add tax details if you have them.</p></div><Button variant="unstyled" className="product-dialog-close" type="button" aria-label="Close dialog" disabled={saving} onClick={() => setCreating(false)}><X size={18} /></Button></header>
        <div className="product-dialog-body">
          <div className="product-field"><Label htmlFor="product-name">Product name <span aria-hidden="true">*</span></Label><Input id="product-name" autoFocus maxLength={150} placeholder="e.g. Packing tape" value={name} onChange={(event) => { setName(event.target.value); setError(""); }} required /></div>
          <div className="product-field"><Label htmlFor="product-unit">Base unit <span aria-hidden="true">*</span></Label><select id="product-unit" value={unit} onChange={(event) => setUnit(event.target.value)} required>{unitOptions.map((item) => <option key={item.name}>{item.name}</option>)}</select></div>
          <div className="product-field"><Label htmlFor="product-category">Category <span className="field-optional">Optional</span></Label><select id="product-category" value={categoryId} disabled={categoriesLoading || Boolean(categoriesLoadError)} onChange={(event) => setCategoryId(event.target.value)}><option value="">Uncategorized</option>{categoryOptions.map((category) => <option key={category.id} value={category.id}>{category.parentId ? `${categories.find((item) => item.id === category.parentId)?.name ?? "Category"} › ${category.name}` : category.name}</option>)}</select>{categoriesLoadError ? <span className="field-hint">Could not load category options. <Button variant="unstyled" type="button" className="product-inline-retry" onClick={onReloadCategories}>Retry</Button></span> : categories.length === 0 && !categoriesLoading ? <span className="field-hint">Create categories from Inventory → Categories when you are ready.</span> : null}</div>
          <label className="product-batch-toggle"><input type="checkbox" checked={trackBatches} onChange={(event) => setTrackBatches(event.target.checked)} /><span><strong>Track batches</strong><small>Store batch quantities, dates, and prices separately.</small></span></label>
          <div className="generated-sku"><span>SKU</span><strong>{sku}</strong></div>
          <details className="product-tax-details"><summary>GST &amp; tax details <span>Optional</span></summary><div className="product-tax-fields">
            <div className="product-field"><Label htmlFor="product-tax-treatment">Tax treatment</Label><select id="product-tax-treatment" value={taxTreatment} onChange={(event) => { const treatment = event.target.value as TaxTreatment; setTaxTreatment(treatment); setError(""); if (treatment !== "taxable") { setGstRate(""); setCess(""); } }}><option value="">Set later</option><option value="taxable">Taxable</option><option value="exempt">Exempt</option><option value="nil-rated">Nil-rated</option><option value="non-gst">Non-GST</option></select></div>
            {taxTreatment && <div className="product-field"><Label htmlFor="product-hsn">HSN code <span className="field-optional">Optional</span></Label><Input id="product-hsn" inputMode="numeric" maxLength={8} placeholder="Digits only" value={hsnCode} onChange={(event) => { setHsnCode(event.target.value.replace(/\D/g, "")); setError(""); }} /></div>}
            {taxTreatment === "taxable" && <><div className="product-field"><Label htmlFor="product-gst-rate">GST rate (%) <span aria-hidden="true">*</span></Label><Input id="product-gst-rate" type="number" inputMode="decimal" min="0" max="100" step="0.01" placeholder="e.g. 18" value={gstRate} onChange={(event) => { setGstRate(event.target.value); setError(""); }} required /></div><div className="product-field"><Label htmlFor="product-cess">Cess (%) <span className="field-optional">Optional</span></Label><Input id="product-cess" type="number" inputMode="decimal" min="0" max="100" step="0.01" placeholder="If applicable" value={cess} onChange={(event) => { setCess(event.target.value); setError(""); }} /></div></>}
          </div><p className="product-tax-hint">Confirm the HSN and applicable rate for your product before invoicing.</p></details>
          {error && <p className="product-error" role="alert">{error}</p>}
        </div>
        <footer className="product-dialog-actions"><Button type="button" variant="ghost" onClick={() => setCreating(false)} disabled={saving}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? "Saving…" : "Add product"}<Plus size={15} /></Button></footer>
      </form>
    </dialog>
    <dialog ref={taxDialogRef} className="product-dialog" aria-labelledby="product-edit-dialog-title" onCancel={(event) => { event.preventDefault(); if (!taxSaving) setTaxEditing(undefined); }} onClose={() => { if (!taxSaving) setTaxEditing(undefined); }}>
      <form className="product-dialog-form" onSubmit={saveTax}><header className="product-dialog-header"><div><p className="dash-eyebrow">INVENTORY</p><h2 id="product-edit-dialog-title">Edit product</h2><p>Update the catalog details for {taxEditing?.name}.</p></div><Button variant="unstyled" className="product-dialog-close" type="button" aria-label="Close dialog" disabled={taxSaving} onClick={() => setTaxEditing(undefined)}><X size={18} /></Button></header>
        <div className="product-dialog-body product-edit-body">
          <div className="product-field"><Label htmlFor="product-sku-edit">SKU <span aria-hidden="true">*</span></Label><Input id="product-sku-edit" maxLength={80} value={skuEdit} onChange={(event) => { setSkuEdit(event.target.value); setTaxError(""); }} required /></div>
          <div className="product-field"><Label htmlFor="product-name-edit">Product name <span aria-hidden="true">*</span></Label><Input id="product-name-edit" autoFocus maxLength={150} value={nameEdit} onChange={(event) => { setNameEdit(event.target.value); setTaxError(""); }} required /></div>
          <div className="product-field"><Label htmlFor="product-category-edit">Category <span className="field-optional">Optional</span></Label><select id="product-category-edit" value={categoryIdEdit} disabled={categoriesLoading || Boolean(categoriesLoadError)} onChange={(event) => setCategoryIdEdit(event.target.value)}><option value="">Uncategorized</option>{taxEditing?.categoryId && !categoryOptions.some((item) => item.id === taxEditing.categoryId) && <option value={taxEditing.categoryId}>{categoryLabel(taxEditing)} (unavailable)</option>}{categoryOptions.map((category) => <option key={category.id} value={category.id}>{category.parentId ? `${categories.find((item) => item.id === category.parentId)?.name ?? "Category"} › ${category.name}` : category.name}</option>)}</select>{categoriesLoadError && <span className="field-hint">Category list could not be refreshed. Existing assignment will be preserved. <Button variant="unstyled" type="button" className="product-inline-retry" onClick={onReloadCategories}>Retry</Button></span>}</div>
          <div className="product-field"><Label htmlFor="product-unit-edit">Base unit <span aria-hidden="true">*</span></Label><select id="product-unit-edit" value={unitEdit} onChange={(event) => { setUnitEdit(event.target.value); setTaxError(""); }} required>{unitOptions.map((item) => <option key={item.name}>{item.name}</option>)}</select></div>
          <label className="product-batch-toggle"><input type="checkbox" checked={trackBatchesEdit} onChange={(event) => { setTrackBatchesEdit(event.target.checked); setTaxError(""); }} /><span><strong>Track batches</strong><small>Store batch quantities, dates, and prices separately.</small></span></label>
          <div className="product-field product-reorder-field"><Label htmlFor="product-reorder-point-edit">Low-stock alert point <span className="field-optional">Optional · {locationLabels[warehouseId] ?? warehouseName}</span></Label><Input id="product-reorder-point-edit" type="number" inputMode="decimal" min="0" max="999999999999999" step="0.001" placeholder="Leave blank to disable" value={reorderPointEdit} onChange={(event) => { setReorderPointEdit(event.target.value); setTaxError(""); }} /><small>Show this product as low stock when on-hand quantity is at or below this level. Leave blank to exclude it.</small></div>
          <details className="product-tax-details" open><summary>GST &amp; tax details <span>Optional</span></summary><div className="product-tax-fields">
            <div className="product-field"><Label htmlFor="product-tax-treatment-edit">Tax treatment</Label><select id="product-tax-treatment-edit" value={taxTreatmentEdit} onChange={(event) => { const treatment = event.target.value as TaxTreatment; setTaxTreatmentEdit(treatment); setTaxError(""); if (treatment !== "taxable") { setGstRateEdit(""); setCessEdit(""); } }}><option value="">Set later</option><option value="taxable">Taxable</option><option value="exempt">Exempt</option><option value="nil-rated">Nil-rated</option><option value="non-gst">Non-GST</option></select></div>
            {taxTreatmentEdit && <div className="product-field"><Label htmlFor="product-hsn-edit">HSN code <span className="field-optional">Optional</span></Label><Input id="product-hsn-edit" inputMode="numeric" maxLength={8} placeholder="2 to 8 digits" value={hsnCodeEdit} onChange={(event) => { setHsnCodeEdit(event.target.value.replace(/\D/g, "")); setTaxError(""); }} /></div>}
            {taxTreatmentEdit === "taxable" && <><div className="product-field"><Label htmlFor="product-gst-rate-edit">GST rate (%) <span aria-hidden="true">*</span></Label><Input id="product-gst-rate-edit" type="number" inputMode="decimal" min="0" max="100" step="0.01" value={gstRateEdit} onChange={(event) => { setGstRateEdit(event.target.value); setTaxError(""); }} required /></div><div className="product-field"><Label htmlFor="product-cess-edit">Cess (%) <span className="field-optional">Optional</span></Label><Input id="product-cess-edit" type="number" inputMode="decimal" min="0" max="100" step="0.01" value={cessEdit} onChange={(event) => { setCessEdit(event.target.value); setTaxError(""); }} /></div></>}
          </div><p className="product-tax-hint">Issued invoices keep their saved product and tax values.</p></details>
          {taxError && <p className="product-error" role="alert">{taxError}</p>}
        </div><footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={taxSaving} onClick={() => setTaxEditing(undefined)}>Cancel</Button><Button type="submit" disabled={taxSaving}>{taxSaving ? "Saving…" : "Save changes"}</Button></footer>
      </form>
    </dialog>
    <dialog ref={deleteDialogRef} className="product-dialog product-delete-dialog" aria-labelledby="product-delete-dialog-title" aria-describedby="product-delete-dialog-description" role="alertdialog" onCancel={(event) => { event.preventDefault(); if (!deleting) setDeletingProduct(undefined); }} onClose={() => { if (!deleting) setDeletingProduct(undefined); }}>
      <div className="product-dialog-form"><header className="product-dialog-header"><div><p className="dash-eyebrow">REMOVE FROM CATALOG</p><h2 id="product-delete-dialog-title">Delete product?</h2><p>{deletingProduct?.name} · {deletingProduct?.sku}</p></div><Button variant="unstyled" className="product-dialog-close" type="button" aria-label="Close dialog" disabled={deleting} onClick={() => setDeletingProduct(undefined)}><X size={18} /></Button></header>
        <div className="product-dialog-body"><p id="product-delete-dialog-description" className="product-delete-description">This removes the product from the active catalog. Existing transaction history is preserved. Products with stock or open orders cannot be deleted.</p>{deleteError && <p className="product-error" role="alert">{deleteError}</p>}</div>
        <footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={deleting} onClick={() => setDeletingProduct(undefined)}>Cancel</Button><Button type="button" variant="destructive" disabled={deleting} onClick={() => void confirmDelete()}>{deleting ? "Deleting…" : "Delete product"}<Trash2 size={15} /></Button></footer>
      </div>
    </dialog>
    <ProductImport open={importOpen} categories={categories} products={products} units={unitOptions} onImport={onImport} onClose={() => setImportOpen(false)} />
  </>;
}
