import { ContentSkeleton } from "./components/ui/skeleton";
import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Archive, ChevronDown, ChevronRight, Ellipsis, Filter, Folder, FolderTree, Pencil, Plus, RotateCcw, Search, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { useConfirmDialog } from "./components/ConfirmDialog";
import { AuthError } from "./lib/auth.mjs";
import "./categories.css";

export type ProductCategory = {
  id: string; name: string; parentId: string | null; status: "active" | "archived";
  productCount: number; subcategoryCount: number; activeSubcategoryCount: number;
};
type CategoryInput = { name: string; parentId: string | null; status: ProductCategory["status"] };
const PAGE_SIZE = 10;

function errorText(error: unknown) {
  if (!(error instanceof AuthError)) return "Could not save this category. Check your connection and try again.";
  if (error.code === "unauthenticated") return "Your session expired. Sign in again before changing categories.";
  if (error.code === "forbidden" || error.code === "not_found") return "You do not have permission to manage this category, or it no longer exists.";
  if (error.code === "category_conflict") return "A category with this name already exists at this level.";
  if (error.code === "category_in_use") return "Move the active products to another category before archiving this one.";
  if (error.code === "category_has_subcategories") return "Move or archive the active subcategories before archiving or moving this category.";
  if (error.code === "validation_failed") return Object.values(error.fields).join(" ") || "Check the category details and try again.";
  return "Could not save this category. Check your connection and try again.";
}

export default function Categories({ categories, canManage, loading, loadError, onReload, onCreate, onUpdate }: {
  categories: ProductCategory[]; canManage: boolean; loading: boolean; loadError: string; onReload: () => void;
  onCreate: (input: { name: string; parentId: string | null }) => Promise<void>;
  onUpdate: (id: string, input: CategoryInput) => Promise<void>;
}) {
  const { confirm } = useConfirmDialog();
  const [query, setQuery] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [typeFilter, setTypeFilter] = useState<"all" | "category" | "subcategory">("all");
  const [statusFilter, setStatusFilter] = useState<"active" | "archived" | "all">("active");
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ProductCategory>();
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState("");
  const [formError, setFormError] = useState("");
  const [pageError, setPageError] = useState("");
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const filterPanelRef = useRef<HTMLDivElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const filterSearchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialogOpen && dialog && !dialog.open) dialog.showModal();
    if (!dialogOpen && dialog?.open) dialog.close();
  }, [dialogOpen]);

  useEffect(() => {
    if (!filtersOpen) return;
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
  }, [filtersOpen]);

  const roots = useMemo(() => categories.filter((category) => category.parentId === null), [categories]);
  const childrenByParent = useMemo(() => {
    const map = new Map<string, ProductCategory[]>();
    for (const category of categories) if (category.parentId) map.set(category.parentId, [...(map.get(category.parentId) ?? []), category]);
    for (const children of map.values()) children.sort((a, b) => a.name.localeCompare(b.name));
    return map;
  }, [categories]);
  const filteredRoots = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return roots.filter((root) => {
      const statusMatch = statusFilter === "all" || root.status === statusFilter;
      const childMatches = (childrenByParent.get(root.id) ?? []).filter((child) => (statusFilter === "all" || child.status === statusFilter) && (!term || child.name.toLocaleLowerCase().includes(term)));
      const rootMatches = !term || root.name.toLocaleLowerCase().includes(term);
      if (!statusMatch || typeFilter === "subcategory" && childMatches.length === 0) return false;
      if (typeFilter === "category") return rootMatches;
      return rootMatches || childMatches.length > 0;
    });
  }, [roots, childrenByParent, query, statusFilter, typeFilter]);
  const activeFilterCount = Number(Boolean(query.trim())) + Number(typeFilter !== "all") + Number(statusFilter !== "active");
  const pageCount = Math.max(1, Math.ceil(filteredRoots.length / PAGE_SIZE));
  const pageRoots = filteredRoots.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  useEffect(() => setPage((current) => Math.min(current, pageCount - 1)), [pageCount]);

  function beginCreate(parent: ProductCategory | null = null) {
    setEditing(undefined); setName(""); setParentId(parent?.id ?? ""); setFormError(""); setPageError(""); setDialogOpen(true);
  }
  function beginEdit(category: ProductCategory) {
    setEditing(category); setName(category.name); setParentId(category.parentId ?? ""); setFormError(""); setPageError(""); setDialogOpen(true);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !canManage) return;
    const cleanName = name.trim();
    if (!cleanName || [...cleanName].length > 200 || /[\u0000-\u001f\u007f]/u.test(cleanName)) { setFormError("Enter a category name between 1 and 200 characters."); return; }
    if (editing && parentId === editing.id) { setFormError("A category cannot be its own parent."); return; }
    const normalizedName = cleanName.toLocaleLowerCase();
    if (categories.some((item) => item.id !== editing?.id && item.parentId === (parentId || null) && item.name.trim().toLocaleLowerCase() === normalizedName)) { setFormError("A category with this name already exists at this level."); return; }
    if (editing && editing.subcategoryCount > 0 && parentId) { setFormError("Move or archive this category’s subcategories before placing it under another category."); return; }
    setSaving(true); setFormError(""); setPageError("");
    try {
      if (editing) await onUpdate(editing.id, { name: cleanName, parentId: parentId || null, status: editing.status });
      else await onCreate({ name: cleanName, parentId: parentId || null });
      setDialogOpen(false);
    } catch (error) { setFormError(errorText(error)); }
    finally { setSaving(false); }
  }

  async function toggleStatus(category: ProductCategory) {
    if (saving || !canManage) return;
    const active = category.status !== "active";
    if (!active && !await confirm({ title: `Archive ${category.name}?`, message: category.productCount ? "Reassign its active products first. This category and its subcategories will stay in historical records." : "It will be hidden from new product assignments. You can reactivate it later.", confirmLabel: "Archive category", danger: true })) return;
    setSaving(true); setPageError("");
    try { await onUpdate(category.id, { name: category.name, parentId: category.parentId, status: active ? "active" : "archived" }); }
    catch (error) { setPageError(errorText(error)); }
    finally { setSaving(false); }
  }

  const statusVisible = (category: ProductCategory) => statusFilter === "all" || category.status === statusFilter;
  const term = query.trim().toLocaleLowerCase();
  const renderChildren = (root: ProductCategory) => {
    if (typeFilter === "category") return [];
    const children = (childrenByParent.get(root.id) ?? []).filter(statusVisible).filter((child) => !term || root.name.toLocaleLowerCase().includes(term) || child.name.toLocaleLowerCase().includes(term));
    const autoExpanded = typeFilter === "subcategory" || Boolean(term && children.some((child) => child.name.toLocaleLowerCase().includes(term)) && !root.name.toLocaleLowerCase().includes(term));
    return expanded.has(root.id) || autoExpanded ? children : [];
  };
  const mobileCategoryMenu = (category: ProductCategory) => canManage && <details className="category-menu"><summary aria-label={`More actions for ${category.name}`}><Ellipsis size={16} /></summary><div><Button variant="unstyled" type="button" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); beginEdit(category); }} disabled={saving}><Pencil size={13} />Edit</Button><Button variant="unstyled" type="button" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); void toggleStatus(category); }} disabled={saving || category.status === "active" && (category.productCount > 0 || category.activeSubcategoryCount > 0)}>{category.status === "active" ? <><Archive size={13} />Archive</> : <><RotateCcw size={13} />Reactivate</>}</Button></div></details>;

  return <>
    <div className="categories-page-toolbar" ref={filterPanelRef}>
      <div className="dash-page-heading categories-heading"><div><p className="dash-eyebrow">INVENTORY</p><h1>Categories</h1><p>Organise products into categories and subcategories so they are easy to find and report on.</p></div><div className="categories-heading-actions"><Button ref={filterButtonRef} type="button" variant="outline" className={`categories-filter-toggle${filtersOpen ? " is-open" : ""}`} aria-label={filtersOpen ? activeFilterCount ? `Close filters, ${activeFilterCount} active` : "Close filters" : activeFilterCount ? `Filters, ${activeFilterCount} active` : "Filters"} aria-expanded={filtersOpen} aria-controls="categories-filter-panel" aria-haspopup="dialog" title={filtersOpen ? "Close filters" : "Filters"} onClick={() => setFiltersOpen((open) => !open)}>{filtersOpen ? <X size={15} /> : <Filter size={15} />}<span className="categories-action-label">Filters</span>{activeFilterCount > 0 && <span className="categories-filter-indicator" aria-hidden="true" />}</Button>{canManage && <Button type="button" className="categories-mobile-action" aria-label="Add category" title="Add category" onClick={() => beginCreate()} disabled={loading}><Plus size={15} /><span className="categories-action-label">Add category</span></Button>}</div></div>
      <div id="categories-filter-panel" className={`categories-toolbar${filtersOpen ? " is-open" : ""}`} role={filtersOpen ? "dialog" : undefined} aria-labelledby="categories-filter-title"><div className="categories-filter-heading"><strong id="categories-filter-title">Filter categories</strong>{activeFilterCount > 0 && <Button type="button" variant="link" onClick={() => { setQuery(""); setTypeFilter("all"); setStatusFilter("active"); setPage(0); }}>Clear</Button>}</div><label className="categories-search"><Search size={15} /><Input ref={filterSearchRef} aria-label="Search categories" placeholder="Search categories" value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} /></label><label className="categories-filter"><span className="sr-only">Category type</span><select aria-label="Category type" value={typeFilter} onChange={(event) => { setTypeFilter(event.target.value as typeof typeFilter); setPage(0); }}><option value="all">All categories</option><option value="category">Categories</option><option value="subcategory">Subcategories</option></select></label><label className="categories-filter"><span className="sr-only">Category status</span><select aria-label="Category status" value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value as typeof statusFilter); setPage(0); }}><option value="active">Active</option><option value="archived">Archived</option><option value="all">All statuses</option></select></label></div>
    </div>
    {pageError && <p className="product-error" role="alert">{pageError}</p>}
    {loadError ? <section className="dash-card categories-state" role="alert"><h2>Could not load categories</h2><p>{loadError}</p><Button variant="ghost" onClick={onReload}>Try again</Button></section> : loading ? <ContentSkeleton label="Loading categories" layout="table" rows={4} /> : filteredRoots.length === 0 ? <section className="dash-card categories-state"><FolderTree size={27} /><h2>{categories.length ? "No matching categories" : "No categories yet"}</h2><p>{categories.length ? "Try changing the search or filters." : "Create categories to make products easier to organise."}</p>{canManage && categories.length === 0 && <Button onClick={() => beginCreate()}><Plus size={15} />Add category</Button>}</section> : <>
      <div className="categories-table-wrap"><table className="categories-table"><thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Products</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead><tbody>{pageRoots.map((root) => {
        const children = renderChildren(root);
        const hasChildren = (childrenByParent.get(root.id) ?? []).some(statusVisible);
        const categoryActions = (category: ProductCategory, isRoot: boolean) => <div className="category-row-actions">{canManage && isRoot && category.status === "active" && <Button variant="unstyled" type="button" className="category-add-child" onClick={() => beginCreate(category)} disabled={saving}><Plus size={12} />Sub</Button>}{canManage && <Button variant="unstyled" type="button" className="category-edit-action" onClick={() => beginEdit(category)} disabled={saving}><Pencil size={13} />Edit</Button>}<details className="category-menu"><summary aria-label={`More actions for ${category.name}`}><Ellipsis size={16} /></summary><div><Button variant="unstyled" type="button" onClick={() => void toggleStatus(category)} disabled={!canManage || saving || category.status === "active" && (category.productCount > 0 || category.activeSubcategoryCount > 0)}>{category.status === "active" ? <><Archive size={13} />Archive</> : <><RotateCcw size={13} />Reactivate</>}</Button></div></details></div>;
        return <Fragment key={root.id}>
          <tr className={`category-row category-parent-row${root.status === "archived" ? " is-archived" : ""}`} key={root.id}>
            <td><div className="category-name-cell"><Button variant="unstyled" type="button" className="category-expand" aria-label={`${expanded.has(root.id) ? "Collapse" : "Expand"} ${root.name}`} aria-expanded={expanded.has(root.id)} disabled={!hasChildren} onClick={() => setExpanded((current) => { const next = new Set(current); next.has(root.id) ? next.delete(root.id) : next.add(root.id); return next; })}>{hasChildren ? expanded.has(root.id) ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : <span />}</Button><span className="category-avatar" aria-hidden="true">{root.name.trim().charAt(0).toUpperCase()}</span><div className="category-name-copy"><strong>{root.name}</strong><small>{root.subcategoryCount ? `${root.subcategoryCount} ${root.subcategoryCount === 1 ? "subcategory" : "subcategories"}` : "No subcategories"}</small></div></div></td>
            <td><span className="category-type-pill">Category</span></td><td>{root.productCount} {root.productCount === 1 ? "product" : "products"}</td><td><span className={`category-status-pill is-${root.status}`}>{root.status === "active" ? "Active" : "Archived"}</span></td><td>{categoryActions(root, true)}</td>
          </tr>
          {children.map((child) => <tr className={`category-row category-child-row${child.status === "archived" ? " is-archived" : ""}`} key={child.id}>
            <td><div className="category-name-cell"><span className="category-tree-branch" aria-hidden="true" /><div className="category-name-copy"><strong>{child.name}</strong><small>{root.name}</small></div></div></td>
            <td><span className="category-type-pill">Subcategory</span></td><td>{child.productCount} {child.productCount === 1 ? "product" : "products"}</td><td><span className={`category-status-pill is-${child.status}`}>{child.status === "active" ? "Active" : "Archived"}</span></td><td>{categoryActions(child, false)}</td>
          </tr>)}
        </Fragment>;
      })}</tbody></table></div>
      <div className="categories-mobile-list">{pageRoots.map((root) => {
        const children = renderChildren(root);
        const hasChildren = (childrenByParent.get(root.id) ?? []).some(statusVisible);
        return <section className={`categories-mobile-card${root.status === "archived" ? " is-archived" : ""}`} key={root.id}>
          <div className="categories-mobile-root"><Button variant="unstyled" type="button" className="category-expand" aria-label={`${expanded.has(root.id) ? "Collapse" : "Expand"} ${root.name}`} aria-expanded={expanded.has(root.id)} disabled={!hasChildren} onClick={() => setExpanded((current) => { const next = new Set(current); next.has(root.id) ? next.delete(root.id) : next.add(root.id); return next; })}>{hasChildren ? expanded.has(root.id) ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : <span />}</Button><span className="category-avatar" aria-hidden="true">{root.name.trim().charAt(0).toUpperCase()}</span><div className="category-name-copy"><strong>{root.name}</strong><small>Category · {root.productCount} {root.productCount === 1 ? "product" : "products"} · {root.subcategoryCount} {root.subcategoryCount === 1 ? "subcategory" : "subcategories"}</small></div><span className={`category-status-pill is-${root.status}`}>{root.status === "active" ? "Active" : "Archived"}</span>{mobileCategoryMenu(root)}</div>
          {children.length > 0 && <div className="categories-mobile-children">{children.map((child) => <div className={`categories-mobile-child${child.status === "archived" ? " is-archived" : ""}`} key={child.id}><span className="categories-mobile-tree-branch" aria-hidden="true"><Folder size={14} /></span><div className="category-name-copy"><strong>{child.name}</strong><small>Subcategory · {child.productCount} {child.productCount === 1 ? "product" : "products"}</small></div><span className={`category-status-pill is-${child.status}`}>{child.status === "active" ? "Active" : "Archived"}</span>{mobileCategoryMenu(child)}</div>)}</div>}
          {canManage && root.status === "active" && <Button variant="unstyled" type="button" className="categories-mobile-add-child" onClick={() => beginCreate(root)} disabled={saving}><Plus size={13} />Add subcategory</Button>}
        </section>;
      })}</div>
      <div className="categories-pagination"><span>Showing {pageRoots.length} {pageRoots.length === 1 ? "category" : "categories"} · {pageRoots.reduce((sum, root) => sum + renderChildren(root).length, 0)} subcategories</span><div><Button type="button" variant="ghost" disabled={page === 0} onClick={() => setPage((current) => current - 1)}>Previous</Button><Button type="button" variant="ghost" disabled={page >= pageCount - 1} onClick={() => setPage((current) => current + 1)}>Next</Button></div></div>
    </>}

    <dialog ref={dialogRef} className="product-dialog category-dialog" aria-labelledby="category-dialog-title" onCancel={(event) => { event.preventDefault(); if (!saving) setDialogOpen(false); }} onClose={() => { if (!saving) setDialogOpen(false); }}>
      <form className="product-dialog-form" onSubmit={save}><header className="product-dialog-header"><div><p className="dash-eyebrow">INVENTORY CATEGORIES</p><h2 id="category-dialog-title">{editing ? "Edit category" : parentId ? "Add subcategory" : "Add category"}</h2><p>{parentId ? `This subcategory will be listed under ${categories.find((item) => item.id === parentId)?.name ?? "the selected category"}.` : "Group similar products so the catalog stays easy to browse."}</p></div><Button variant="unstyled" className="product-dialog-close" type="button" aria-label="Close dialog" disabled={saving} onClick={() => setDialogOpen(false)}><X size={17} /></Button></header>
        <div className="product-dialog-body category-form-body"><div className="product-field"><Label htmlFor="category-name">Name <span aria-hidden="true">*</span></Label><Input id="category-name" autoFocus maxLength={200} value={name} onChange={(event) => { setName(event.target.value); setFormError(""); }} required /></div><div className="product-field"><Label htmlFor="category-parent">Parent category</Label><select id="category-parent" value={parentId} disabled={Boolean(editing && editing.subcategoryCount)} onChange={(event) => { setParentId(event.target.value); setFormError(""); }}><option value="">Top-level category</option>{roots.filter((root) => root.status === "active" && root.id !== editing?.id).map((root) => <option key={root.id} value={root.id}>{root.name}</option>)}</select>{editing?.subcategoryCount ? <span className="field-hint">Move or archive its subcategories before changing its parent.</span> : <span className="field-hint">Leave this empty for a top-level category.</span>}</div>{formError && <p className="product-error" role="alert">{formError}</p>}</div>
        <footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={saving} onClick={() => setDialogOpen(false)}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? "Saving…" : editing ? "Save changes" : parentId ? "Add subcategory" : "Add category"}<Plus size={14} /></Button></footer>
      </form>
    </dialog>
  </>;
}
