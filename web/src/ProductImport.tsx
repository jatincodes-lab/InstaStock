import { useEffect, useMemo, useRef, useState } from "react";
import { Download, FileSpreadsheet, Upload, X } from "lucide-react";
import { Button } from "./components/ui/button";
import type { ProductCategory } from "./Categories";
import type { Product } from "./ProductCatalog";
import { AuthError } from "./lib/auth.mjs";
import "./product-import.css";

const MAX_FILE_BYTES = 128 * 1024;
const MAX_ROWS = 250;
const headers = ["SKU", "Name", "Unit", "Track batches", "Category", "Subcategory", "Tax treatment", "HSN code", "GST rate", "Cess"];
const units = new Map([["piece", "Piece"], ["box", "Box"], ["kg", "Kg"], ["gram", "Gram"], ["litre", "Litre"], ["meter", "Meter"]]);
const treatments = new Map([["taxable", "taxable"], ["exempt", "exempt"], ["nil-rated", "nil-rated"], ["non-gst", "non-gst"]]);

type ImportRow = { sku: string; name: string; unit: string; trackBatches: boolean; categoryName: string; subcategoryName: string; taxTreatment: string | null; hsnCode: string | null; gstRate: number | null; cess: number | null };
type PreviewRow = { rowNumber: number; value: ImportRow; errors: string[] };
export type ProductImportPayloadRow = ImportRow;
type ApiRow = ProductImportPayloadRow;

function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = []; let field = ""; let quoted = false; let afterQuote = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (char === '"') { quoted = false; afterQuote = true; }
      else field += char;
    } else if (char === '"') {
      if (field.length || afterQuote) throw new Error("A quote appears in an invalid place in the CSV.");
      quoted = true;
    } else if (char === ",") {
      row.push(field); field = ""; afterQuote = false;
    } else if (char === "\n" || char === "\r") {
      row.push(field); field = ""; afterQuote = false;
      if (row.some((cell) => cell.trim())) rows.push(row);
      row = [];
      if (char === "\r" && text[i + 1] === "\n") i += 1;
    } else if (afterQuote) {
      if (!/\s/.test(char)) throw new Error("Only a comma or line break may follow a closing quote.");
    } else field += char;
    if (rows.length > MAX_ROWS + 1) throw new Error(`The file can contain at most ${MAX_ROWS} product rows.`);
  }
  if (quoted) throw new Error("A quoted value is not closed.");
  row.push(field);
  if (row.some((cell) => cell.trim())) rows.push(row);
  return rows;
}

function normalize(value: string) { return value.trim().toLocaleLowerCase("en-US"); }

function parseDecimal(value: string) {
  const text = value.trim();
  if (!text) return { value: null, error: "" };
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return { value: null, error: "Use a number with up to 2 decimal places." };
  const number = Number(text);
  return number <= 100 ? { value: number, error: "" } : { value: null, error: "Enter a value between 0 and 100." };
}

function csvCell(value: string) { return `"${value.replaceAll('"', '""')}"`; }

async function fileIdempotencyKey(bytes: ArrayBuffer) {
  let digest: Uint8Array;
  try { digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)); }
  catch { return crypto.randomUUID(); }
  const uuidBytes = digest.slice(0, 16);
  uuidBytes[6] = (uuidBytes[6] & 0x0f) | 0x50;
  uuidBytes[8] = (uuidBytes[8] & 0x3f) | 0x80;
  const hex = [...uuidBytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function downloadTemplate() {
  const content = `\uFEFF${headers.map(csvCell).join(",")}\r\n`;
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a"); link.href = url; link.download = "instastock-products-template.csv"; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function messageFor(error: unknown) {
  if (error instanceof AuthError) {
    if (error.code === "idempotency_conflict") return "This import key was reused with different file contents. Select the file again to start a fresh import.";
    if (error.code === "import_sku_conflict" || error.code === "sku_conflict") return "A SKU was added elsewhere after preview. No products were imported; review the row errors and retry.";
    if (error.code === "unauthenticated") return "Your session expired. Sign in again to import products.";
    if (error.code === "forbidden" || error.code === "not_found") return "You do not have permission to import products.";
    if (error.code === "request_too_large") return "This file is too large. Use a CSV under 128 KB and no more than 250 product rows.";
  }
  return "The import could not be completed. No products were imported; check the connection and retry.";
}

export default function ProductImport({ open, categories, products, onImport, onClose }: {
  open: boolean; categories: ProductCategory[]; products: Product[];
  onImport: (input: { idempotencyKey: string; rows: ApiRow[] }) => Promise<{ importedCount: number; replayed: boolean }>;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<PreviewRow[]>([]);
  const [fileName, setFileName] = useState("");
  const [fileError, setFileError] = useState("");
  const [importError, setImportError] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [importedCount, setImportedCount] = useState<number | null>(null);
  const [replayed, setReplayed] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) dialog.showModal();
    if (!open && dialog?.open) dialog.close();
  }, [open]);

  const errorCount = useMemo(() => preview.reduce((sum, row) => sum + row.errors.length, 0), [preview]);
  const validCount = preview.length - new Set(preview.filter((row) => row.errors.length).map((row) => row.rowNumber)).size;

  function reset() {
    setPreview([]); setFileName(""); setFileError(""); setImportError(""); setIdempotencyKey(""); setImportedCount(null); setReplayed(false);
    if (inputRef.current) inputRef.current.value = "";
  }

  async function chooseFile(file?: File) {
    reset();
    if (!file) return;
    setFileName(file.name);
    if (!file.name.toLowerCase().endsWith(".csv")) { setFileError("Choose a CSV file."); return; }
    if (file.size > MAX_FILE_BYTES) { setFileError("The file must be 128 KB or smaller."); return; }
    try {
      const bytes = await file.arrayBuffer();
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
      const parsed = parseCsv(text);
      if (parsed.length < 2) throw new Error("Add a header row and at least one product row.");
      const headerKeys = parsed[0].map((header) => normalize(header).replace(/\s+/g, " "));
      const columns = new Map<string, number>();
      const aliases = new Map([["sku", "sku"], ["name", "name"], ["unit", "unit"], ["track batches", "trackBatches"], ["category", "categoryName"], ["subcategory", "subcategoryName"], ["tax treatment", "taxTreatment"], ["hsn code", "hsnCode"], ["gst rate", "gstRate"], ["cess", "cess"]]);
      for (let index = 0; index < headerKeys.length; index += 1) {
        if (!aliases.has(headerKeys[index])) throw new Error(`Unknown column “${parsed[0][index]}”. Download the template to see supported columns.`);
        if (columns.has(headerKeys[index])) throw new Error(`The column “${parsed[0][index]}” appears more than once.`);
        columns.set(headerKeys[index], index);
      }
      for (const required of ["name", "unit", "track batches"]) if (!columns.has(required)) throw new Error(`Required column missing: ${required}.`);
      const records = parsed.slice(1);
      if (records.length > MAX_ROWS) throw new Error(`The file can contain at most ${MAX_ROWS} product rows.`);
      const existingSkus = new Set(products.map((product) => normalize(product.sku)));
      const seenSkus = new Set<string>();
      const seenGeneratedRows = new Set<string>();
      const roots = categories.filter((category) => !category.parentId && category.status === "active");
      const next = records.map((cells, recordIndex) => {
        const rowNumber = recordIndex + 2; const errors: string[] = [];
        const cell = (key: string) => columns.has(key) ? (cells[columns.get(key)!] ?? "").trim() : "";
        if (cells.length !== headerKeys.length) errors.push("This row has a different number of values than the header.");
        const name = cell("name");
        const unitRaw = cell("unit"); const unit = units.get(normalize(unitRaw)) ?? "";
        const trackRaw = normalize(cell("track batches"));
        const trackBatches = ["true", "yes", "1"].includes(trackRaw) ? true : ["false", "no", "0"].includes(trackRaw) ? false : null;
        const sku = cell("sku").toUpperCase();
        const categoryName = cell("category"); const subcategoryName = cell("subcategory");
        const treatmentRaw = normalize(cell("tax treatment")); const taxTreatment = treatmentRaw ? treatments.get(treatmentRaw) ?? "invalid" : null;
        const hsnCode = cell("hsn code") || null;
        const gst = parseDecimal(cell("gst rate")); const cessParsed = parseDecimal(cell("cess"));
        if (!name || [...name].length > 150 || /[\u0000-\u001f\u007f]/u.test(name)) errors.push("Enter a product name up to 150 characters.");
        if (!unit) errors.push("Choose Piece, Box, Kg, Gram, Litre, or Meter as the base unit.");
        if (trackBatches === null) errors.push("Track batches must be Yes or No.");
        if (sku && !/^[A-Z0-9][A-Z0-9._/-]{0,79}$/.test(sku)) errors.push("Use 1 to 80 letters, numbers, dots, dashes, underscores, or slashes for a SKU, or leave it blank to generate one.");
        if (sku && existingSkus.has(normalize(sku))) errors.push("This SKU already exists in the catalog.");
        if (sku && seenSkus.has(normalize(sku))) errors.push("This SKU appears more than once in the file.");
        if (sku) seenSkus.add(normalize(sku));
        const generatedSignature = JSON.stringify({ name, unit, trackBatches, categoryName, subcategoryName, taxTreatment, hsnCode, gstRate: gst.value, cess: cessParsed.value });
        if (!sku && seenGeneratedRows.has(generatedSignature)) errors.push("This product row duplicates another row with no SKU. Provide a distinct SKU or remove the duplicate.");
        if (!sku) seenGeneratedRows.add(generatedSignature);
        if (categoryName) {
          const root = roots.find((category) => normalize(category.name) === normalize(categoryName));
          if (!root) errors.push("Category not found or inactive.");
          else if (subcategoryName && !categories.some((category) => category.parentId === root.id && category.status === "active" && normalize(category.name) === normalize(subcategoryName))) errors.push("Subcategory not found under this category or inactive.");
        } else if (subcategoryName) errors.push("Choose a top-level category before choosing a subcategory.");
        if (taxTreatment === "invalid") errors.push("Choose taxable, exempt, nil-rated, or non-GST.");
        if (treatmentRaw === "taxable" && gst.value === null) errors.push(`GST rate: ${gst.error || "required for taxable products."}`);
        else if (cell("gst rate") && treatmentRaw !== "taxable") errors.push("GST rate is only valid for taxable products.");
        if (cessParsed.error) errors.push(`Cess: ${cessParsed.error}`);
        else if (cell("cess") && treatmentRaw !== "taxable") errors.push("Cess is only valid for taxable products.");
        if (hsnCode && !/^\d{2,8}$/.test(hsnCode)) errors.push("HSN must contain 2 to 8 digits.");
        const value: ImportRow = { sku, name, unit, trackBatches: trackBatches ?? false, categoryName, subcategoryName, taxTreatment: taxTreatment === "invalid" ? null : taxTreatment, hsnCode, gstRate: gst.value, cess: cessParsed.value };
        return { rowNumber, value, errors };
      });
      setPreview(next); setIdempotencyKey(await fileIdempotencyKey(bytes));
    } catch (error) { setFileError(error instanceof Error ? error.message : "Could not read this CSV file."); }
  }

  async function submit() {
    if (busy || !idempotencyKey || errorCount || !preview.length) return;
    setBusy(true); setImportError("");
    try {
      const result = await onImport({ idempotencyKey, rows: preview.map((row) => row.value) });
      setImportedCount(result.importedCount); setReplayed(result.replayed);
    } catch (error) {
      if (error instanceof AuthError && Object.keys(error.fields).length) {
        setPreview((current) => current.map((row, index) => {
          const rowErrors = Object.entries(error.fields).filter(([key]) => key.startsWith(`rows.${index}.`)).map(([, message]) => message);
          return rowErrors.length ? { ...row, errors: [...row.errors, ...rowErrors] } : row;
        }));
      }
      setImportError(messageFor(error));
    } finally { setBusy(false); }
  }

  return <dialog ref={dialogRef} className="product-dialog product-import-dialog" aria-labelledby="product-import-title" onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }} onClose={() => { if (!busy) onClose(); }}>
    <section className="product-dialog-form"><header className="product-dialog-header"><div><p className="dash-eyebrow">PRODUCT CATALOG</p><h2 id="product-import-title">Import products</h2><p>Preview and validate every row before adding products.</p></div><button className="product-dialog-close" type="button" aria-label="Close import dialog" disabled={busy} onClick={onClose}><X size={18} /></button></header>
      <div className="product-dialog-body product-import-body">
        {importedCount !== null ? <div className="product-import-success" role="status"><FileSpreadsheet size={24} /><h3>{replayed ? "Import already completed" : `${importedCount} ${importedCount === 1 ? "product" : "products"} imported`}</h3><p>{replayed ? "This file matches a completed import. No duplicate products were created." : "No stock quantities were changed. Use Opening stock to enter existing inventory."}</p><Button onClick={onClose}>Done</Button></div> : <>
          <div className="product-import-guidance"><p><strong>Import creates new products only.</strong> Existing or duplicate SKUs stop the whole file. Blank SKUs are generated. Stock quantities are not imported.</p><Button type="button" variant="ghost" onClick={downloadTemplate}><Download size={14} />Download CSV template</Button></div>
          <label className="product-import-drop"><Upload size={20} /><strong>{fileName || "Choose a CSV file"}</strong><span>CSV up to 128 KB · maximum 250 products</span><input ref={inputRef} type="file" accept=".csv,text/csv" disabled={busy} onChange={(event) => void chooseFile(event.target.files?.[0])} /></label>
          {fileError && <p className="product-error" role="alert">{fileError}</p>}
          {preview.length > 0 && <div className="product-import-summary" role="status"><strong>{validCount} ready</strong><span>{errorCount} {errorCount === 1 ? "issue" : "issues"}</span><span>{preview.length} rows</span></div>}
          {importError && <p className="product-error" role="alert">{importError}</p>}
          {preview.length > 0 && <div className="product-import-preview"><table><thead><tr><th>Row</th><th>Product</th><th>Category</th><th>Unit</th><th>Validation</th></tr></thead><tbody>{preview.map((row) => <tr key={row.rowNumber} className={row.errors.length ? "has-errors" : ""}><td>{row.rowNumber}</td><td><strong>{row.value.name || "Unnamed product"}</strong><small>{row.value.sku || "SKU generated on import"}</small></td><td>{row.value.categoryName ? `${row.value.categoryName}${row.value.subcategoryName ? ` › ${row.value.subcategoryName}` : ""}` : "Uncategorized"}</td><td>{row.value.unit || "—"}</td><td>{row.errors.length ? row.errors.map((error) => <small key={error}>{error}</small>) : <span className="product-import-valid">Ready</span>}</td></tr>)}</tbody></table></div>}
        </>}
      </div>
      {importedCount === null && <footer className="product-dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button type="button" disabled={busy || !preview.length || Boolean(errorCount)} onClick={() => void submit()}>{busy ? "Importing…" : `Import ${validCount} products`}</Button></footer>}
    </section>
  </dialog>;
}
