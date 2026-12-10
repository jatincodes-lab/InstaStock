import { usePlanLimits } from "./PlanLimits";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Building2, MapPin, Plus, Warehouse as WarehouseIcon } from "lucide-react";
import { Button } from "./components/ui/button";
import { useConfirmDialog } from "./components/ConfirmDialog";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import type { BranchLocation, WarehouseLocation } from "./Workspace";
import type { Product } from "./ProductCatalog";
import { AuthError } from "./lib/auth.mjs";

type LocationInput = { name: string; code?: string; address?: string };

function locationError(error: unknown) {
  const code = error instanceof AuthError ? error.code : "";
  if (code === "unauthenticated") return "Your session expired. Sign in again to manage locations.";
  if (code === "csrf_rejected") return "Refresh the page and try that location change again.";
  if (code === "forbidden" || code === "not_found") return "You do not have permission to manage this location.";
  if (code === "conflict") return "An active location already uses this name or code.";
  if (code === "branch_has_active_warehouses") return "Archive this branch’s active warehouses first.";
  if (code === "location_has_stock") return "Move or reconcile the remaining stock before archiving this warehouse.";
  if (code === "last_active_warehouse") return "Keep at least one active warehouse in this workspace.";
  if (code === "branch_inactive") return "Reactivate the branch before changing its warehouses.";
  if (code === "validation_failed") return "Check the location details and try again.";
  return "The location could not be saved. Check your connection and try again.";
}

export default function Locations({ branches, products, currentWarehouseId, canManage, onAddBranch, onAddWarehouse, onSetBranchActive, onSetWarehouseActive, onSelectLocation, onBack, showBackButton = true }: { branches: BranchLocation[]; products: Product[]; currentWarehouseId: string; canManage: boolean; onAddBranch: (input: LocationInput) => Promise<void>; onAddWarehouse: (branchId: string, input: LocationInput) => Promise<void>; onSetBranchActive: (branchId: string, active: boolean) => Promise<void>; onSetWarehouseActive: (branchId: string, warehouseId: string, active: boolean) => Promise<void>; onSelectLocation: (branchId: string, warehouseId: string) => void; onBack?: () => void; showBackButton?: boolean }) {
  const { confirm } = useConfirmDialog();
  const [branchDialogOpen, setBranchDialogOpen] = useState(false);
  const [warehouseBranchId, setWarehouseBranchId] = useState<string | null>(null);
  const [branchName, setBranchName] = useState("");
  const [branchCode, setBranchCode] = useState("");
  const [branchAddress, setBranchAddress] = useState("");
  const [warehouseName, setWarehouseName] = useState("");
  const [warehouseCode, setWarehouseCode] = useState("");
  const [warehouseAddress, setWarehouseAddress] = useState("");
  const [error, setError] = useState("");
  const [pageError, setPageError] = useState("");
  const [saving, setSaving] = useState(false);
  const branchDialogRef = useRef<HTMLDialogElement>(null);
  const warehouseDialogRef = useRef<HTMLDialogElement>(null);
  const activeWarehouseCount = branches.reduce((count, branch) => count + (branch.active ? branch.warehouses.filter((warehouse) => warehouse.active).length : 0), 0);

  useEffect(() => {
    const dialog = branchDialogRef.current;
    if (branchDialogOpen && dialog && !dialog.open) dialog.showModal();
    if (!branchDialogOpen && dialog?.open) dialog.close();
  }, [branchDialogOpen]);

  useEffect(() => {
    const dialog = warehouseDialogRef.current;
    if (warehouseBranchId && dialog && !dialog.open) dialog.showModal();
    if (!warehouseBranchId && dialog?.open) dialog.close();
  }, [warehouseBranchId]);

  async function saveBranch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const name = branchName.trim();
    const code = branchCode.trim().toUpperCase();
    if (!name) return setError("Enter a branch name.");
    if (branches.some((branch) => branch.active && branch.name.toLowerCase() === name.toLowerCase())) return setError("An active branch with this name already exists.");
    if (code && branches.some((branch) => branch.code?.toLowerCase() === code.toLowerCase())) return setError("This branch code is already in use.");
    setSaving(true);
    try {
      await onAddBranch({ name, ...(code ? { code } : {}), ...(branchAddress.trim() ? { address: branchAddress.trim() } : {}) });
      setBranchName(""); setBranchCode(""); setBranchAddress(""); setError(""); setBranchDialogOpen(false);
    } catch (saveError) { setError(locationError(saveError)); }
    finally { setSaving(false); }
  }

  async function saveWarehouse(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!warehouseBranchId || saving) return;
    const name = warehouseName.trim();
    const code = warehouseCode.trim().toUpperCase();
    const parent = branches.find((branch) => branch.id === warehouseBranchId);
    if (!parent?.active) return setError("Reactivate this branch before adding a warehouse.");
    if (!name) return setError("Enter a warehouse name.");
    if (parent.warehouses.some((warehouse) => warehouse.active && warehouse.name.toLowerCase() === name.toLowerCase())) return setError("An active warehouse with this name already exists in this branch.");
    if (code && parent.warehouses.some((warehouse) => warehouse.code?.toLowerCase() === code.toLowerCase())) return setError("This warehouse code is already in use in this branch.");
    setSaving(true);
    try {
      await onAddWarehouse(parent.id, { name, ...(code ? { code } : {}), ...(warehouseAddress.trim() ? { address: warehouseAddress.trim() } : {}) });
      setWarehouseName(""); setWarehouseCode(""); setWarehouseAddress(""); setError(""); setWarehouseBranchId(null);
    } catch (saveError) { setError(locationError(saveError)); }
    finally { setSaving(false); }
  }

  async function archiveWarehouse(branchId: string, warehouse: WarehouseLocation) {
    if (saving) return;
    if (!await confirm({ title: `Archive ${warehouse.name}?`, message: "It will no longer appear as a stock location.", confirmLabel: "Archive warehouse", danger: true })) return;
    setSaving(true); setPageError("");
    try { await onSetWarehouseActive(branchId, warehouse.id, false); }
    catch (saveError) { setPageError(locationError(saveError)); }
    finally { setSaving(false); }
  }

  async function archiveBranch(branch: BranchLocation) {
    if (saving) return;
    if (!await confirm({ title: `Archive ${branch.name}?`, message: "Its historical records will remain available.", confirmLabel: "Archive branch", danger: true })) return;
    setSaving(true); setPageError("");
    try { await onSetBranchActive(branch.id, false); }
    catch (saveError) { setPageError(locationError(saveError)); }
    finally { setSaving(false); }
  }

  const { blocked } = usePlanLimits();
  async function toggleBranch(branch: BranchLocation) {
    if (!branch.active && blocked("branches")) return;
    if (saving) return;
    setSaving(true); setPageError("");
    try { await onSetBranchActive(branch.id, !branch.active); }
    catch (saveError) { setPageError(locationError(saveError)); }
    finally { setSaving(false); }
  }

  async function toggleWarehouse(branchId: string, warehouse: WarehouseLocation) {
    if (!warehouse.active && blocked("warehouses")) return;
    if (saving) return;
    setSaving(true); setPageError("");
    try { await onSetWarehouseActive(branchId, warehouse.id, !warehouse.active); }
    catch (saveError) { setPageError(locationError(saveError)); }
    finally { setSaving(false); }
  }

  return <>
    <div className="dash-page-heading locations-heading"><div><p className="dash-eyebrow">WORKSPACE SETTINGS</p><h1>Branches &amp; warehouses</h1><p>Organize stock by the places your team works.</p></div>{canManage && <Button disabled={saving} onClick={() => { setError(""); (!blocked("branches") && setBranchDialogOpen(true)); }}><Plus size={15} />Add branch</Button>}</div>
    <div className="locations-summary"><span><Building2 size={15} />{branches.filter((branch) => branch.active).length} active {branches.filter((branch) => branch.active).length === 1 ? "branch" : "branches"}</span><span><WarehouseIcon size={15} />{activeWarehouseCount} active {activeWarehouseCount === 1 ? "warehouse" : "warehouses"}</span></div>
    {pageError && <p className="product-error" role="alert">{pageError}</p>}
    {branches.length === 0 ? <section className="dash-card locations-empty"><MapPin size={28} /><h2>Add your first branch</h2><p>Then create one or more warehouses inside it.</p><Button onClick={() => (!blocked("branches") && setBranchDialogOpen(true))}><Plus size={15} />Add branch</Button></section> : <div className="location-branch-list">{branches.map((branch) => {
      const activeBranches = branches.filter((item) => item.active).length;
      const canArchiveBranch = branch.active && !branch.warehouses.some((warehouse) => warehouse.active) && activeBranches > 1;
      return <section className={`location-branch ${branch.active ? "" : "is-archived"}`} key={branch.id}>
        <header className="location-branch-header"><span className="location-icon"><Building2 size={17} /></span><div className="location-title"><h2>{branch.name}</h2><span>{branch.code || "No code"}{branch.address && ` · ${branch.address}`}</span></div><span className={`location-status ${branch.active ? "is-active" : ""}`}>{branch.active ? "Active" : "Archived"}</span>{canManage && <Button type="button" variant="ghost" disabled={saving || !branch.active} onClick={() => { setError(""); if (!blocked("warehouses")) setWarehouseBranchId(branch.id); }}> <Plus size={14} />Add warehouse</Button>}{canManage && (branch.active ? <Button variant="unstyled" className="location-text-action" type="button" disabled={saving || !canArchiveBranch} title={canArchiveBranch ? "Archive branch" : "Archive its warehouses first; keep one active branch."} onClick={() => archiveBranch(branch)}>Archive</Button> : <Button variant="unstyled" className="location-text-action" type="button" disabled={saving} onClick={() => toggleBranch(branch)}>Reactivate</Button>)}</header>
        {branch.warehouses.length ? <div className="location-warehouse-list">{branch.warehouses.map((warehouse) => {
          const hasStock = products.some((product) => product.stockByLocation.some((stock) => stock.warehouseId === warehouse.id));
          const canArchive = warehouse.active && branch.active && activeWarehouseCount > 1 && !hasStock && warehouse.id !== currentWarehouseId;
          return <div className="location-warehouse-row" key={warehouse.id}><span className="location-warehouse-icon"><WarehouseIcon size={16} /></span><div className="location-title"><strong>{warehouse.name}</strong><span>{warehouse.code || "No code"}{warehouse.address && ` · ${warehouse.address}`}</span></div><span className={`location-status ${warehouse.active ? "is-active" : ""}`}>{warehouse.active ? "Active" : "Archived"}</span>{warehouse.active ? <>{canManage && <Button variant="unstyled" type="button" className="location-text-action" disabled={saving || !canArchive} title={!branch.active ? "Reactivate the branch first." : warehouse.id === currentWarehouseId ? "Switch to another warehouse before archiving this one." : hasStock ? "Move or reconcile stock before archiving." : activeWarehouseCount <= 1 ? "Keep at least one active warehouse." : "Archive warehouse"} onClick={() => archiveWarehouse(branch.id, warehouse)}>Archive</Button>}{warehouse.id !== currentWarehouseId && <Button variant="unstyled" type="button" className="location-use-action" disabled={saving || !branch.active} onClick={() => onSelectLocation(branch.id, warehouse.id)}>Use location</Button>}</> : canManage && <Button variant="unstyled" type="button" className="location-text-action" disabled={saving || !branch.active} onClick={() => toggleWarehouse(branch.id, warehouse)}>Reactivate</Button>}</div>;
        })}</div> : <p className="location-no-warehouses">No warehouses yet. Add one to make this branch available for stock.</p>}
      </section>;
    })}</div>}
    {showBackButton && onBack && <div className="locations-footer"><Button variant="ghost" onClick={onBack}><ArrowLeft size={15} />Back to settings</Button></div>}

    <dialog ref={branchDialogRef} className="product-dialog" aria-labelledby="add-branch-title" onCancel={(event) => { event.preventDefault(); setBranchDialogOpen(false); }} onClose={() => setBranchDialogOpen(false)}>
      <form className="product-dialog-form" onSubmit={saveBranch}><header className="product-dialog-header"><div><p className="dash-eyebrow">WORKSPACE LOCATIONS</p><h2 id="add-branch-title">Add branch</h2><p>Create a branch, then add its warehouses.</p></div></header><div className="product-dialog-body"><div className="product-field"><Label htmlFor="new-branch-name">Branch name <span aria-hidden="true">*</span></Label><Input id="new-branch-name" autoFocus maxLength={150} placeholder="e.g. North branch" value={branchName} onChange={(event) => { setBranchName(event.target.value); setError(""); }} required /></div><div className="product-field"><Label htmlFor="new-branch-code">Branch code <span className="field-optional">Optional</span></Label><Input id="new-branch-code" maxLength={50} placeholder="e.g. NORTH-01" value={branchCode} onChange={(event) => { setBranchCode(event.target.value); setError(""); }} /></div><div className="product-field"><Label htmlFor="new-branch-address">Address <span className="field-optional">Optional</span></Label><Input id="new-branch-address" maxLength={500} placeholder="Street, city" value={branchAddress} onChange={(event) => setBranchAddress(event.target.value)} /></div>{error && <p className="product-error" role="alert">{error}</p>}</div><footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={saving} onClick={() => setBranchDialogOpen(false)}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? "Saving…" : "Add branch"}<Plus size={15} /></Button></footer></form>
    </dialog>

    <dialog ref={warehouseDialogRef} className="product-dialog" aria-labelledby="add-warehouse-title" onCancel={(event) => { event.preventDefault(); setWarehouseBranchId(null); }} onClose={() => setWarehouseBranchId(null)}>
      <form className="product-dialog-form" onSubmit={saveWarehouse}><header className="product-dialog-header"><div><p className="dash-eyebrow">{branches.find((branch) => branch.id === warehouseBranchId)?.name}</p><h2 id="add-warehouse-title">Add warehouse</h2><p>Stock in this warehouse is tracked separately.</p></div></header><div className="product-dialog-body"><div className="product-field"><Label htmlFor="new-warehouse-name">Warehouse name <span aria-hidden="true">*</span></Label><Input id="new-warehouse-name" autoFocus maxLength={150} placeholder="e.g. Main warehouse" value={warehouseName} onChange={(event) => { setWarehouseName(event.target.value); setError(""); }} required /></div><div className="product-field"><Label htmlFor="new-warehouse-code">Warehouse code <span className="field-optional">Optional</span></Label><Input id="new-warehouse-code" maxLength={50} placeholder="e.g. WH-01" value={warehouseCode} onChange={(event) => { setWarehouseCode(event.target.value); setError(""); }} /></div><div className="product-field"><Label htmlFor="new-warehouse-address">Address <span className="field-optional">Optional</span></Label><Input id="new-warehouse-address" maxLength={500} placeholder="Street, city" value={warehouseAddress} onChange={(event) => setWarehouseAddress(event.target.value)} /></div>{error && <p className="product-error" role="alert">{error}</p>}</div><footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={saving} onClick={() => setWarehouseBranchId(null)}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? "Saving…" : "Add warehouse"}<Plus size={15} /></Button></footer></form>
    </dialog>
  </>;
}
