import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "./components/ui/button";
import { AuthError, createAuthClient, type ContactImportResult } from "./lib/auth.mjs";
import { downloadCsv } from "./CsvExportButton";

const auth = createAuthClient();
const headers = "name*,role*,email,mobile,gstin,address,city,state,postal_code,state_code,country_code";
const maxFileBytes = 128 * 1024;

export default function ContactImport({ tenantId, onImported }: { tenantId: string; onImported: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [file, setFile] = useState<{ csv: string; key: string } | null>(null);
  const [result, setResult] = useState<ContactImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function perform(work: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try { await work(); }
    catch (problem) {
      if (problem instanceof AuthError) {
        setError(problem.fields.csv || (problem.status === 401 ? "Sign in again to import contacts." :
          problem.status === 403 || problem.status === 404 ? "You don’t have permission to import contacts." :
          problem.code === "idempotency_conflict" ? "This import key is already in use. Choose the file again." :
          "Could not complete the import. Try again."));
      } else setError("Could not read the CSV. Save it as UTF-8 CSV and try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function pick(selected: File) {
    void perform(async () => {
      setFile(null);
      setResult(null);
      if (!selected.name.toLowerCase().endsWith(".csv") || !selected.size || selected.size > maxFileBytes) {
        setError("Choose a non-empty CSV file up to 128 KB.");
        return;
      }
      const csv = new TextDecoder("utf-8", { fatal: true }).decode(await selected.arrayBuffer());
      const preview = await auth.importContacts(tenantId, csv);
      setFile({ csv, key: crypto.randomUUID() });
      setResult(preview);
    });
  }

  function save() {
    if (!file || !result || result.errors.length) return;
    void perform(async () => {
      const confirmed = await auth.importContacts(tenantId, file.csv, file.key);
      setResult(confirmed);
      if (confirmed.errors.length) return;
      setNotice(confirmed.importedCount + " contact" + (confirmed.importedCount === 1 ? "" : "s") + " imported.");
      dialog.current?.close();
      onImported();
    });
  }

  return <>
    <Button type="button" variant="ghost" className="product-mobile-action product-import-action" aria-label="Import contacts from CSV" title="Import CSV" onClick={() => {
      setFile(null); setResult(null); setError(""); setNotice("");
      dialog.current?.showModal();
    }}><Upload size={15} aria-hidden="true" /><span className="product-action-label">Import CSV</span></Button>
    {notice && <p role="status">{notice}</p>}
    <dialog ref={dialog} className="product-dialog" aria-labelledby="contact-import-title"
      onCancel={(event) => { if (pending.current) event.preventDefault(); }}>
      <div className="product-dialog-form">
        <header className="product-dialog-header"><div>
          <h2 id="contact-import-title">Import contacts</h2>
          <p>Only <strong>name*</strong> and <strong>role*</strong> are required. Use customer, supplier, or both for role.</p>
        </div></header>
        <div className="product-dialog-body">
          <Button type="button" variant="ghost" onClick={() => downloadCsv(
            new Blob(["\uFEFF" + headers + "\r\n"], { type: "text/csv;charset=utf-8" }), "contacts-template.csv"
          )}>Download template</Button>
          <label className="product-import-drop">
            <span>Choose a UTF-8 CSV file · 128 KB and 250 contacts maximum</span>
            <input type="file" accept=".csv,text/csv" disabled={busy} onChange={(event) => {
              const chosen = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (chosen) pick(chosen);
            }} />
          </label>
          <p>In Excel, import identifier columns such as mobile and postal code as Text to keep leading zeros.</p>
          {error && <p role="alert">{error}</p>}
          {result && <div aria-live="polite">
            <p>{result.rowCount} contact rows · {result.errors.length} with issues</p>
            {!!result.errors.length && <ul>
              {result.errors.map(({ line, message }) => <li key={line}>Line {line} · {message}</li>)}
            </ul>}
          </div>}
        </div>
        <footer className="product-dialog-actions">
          <Button type="button" variant="ghost" onClick={() => dialog.current?.close()} disabled={busy}>Close</Button>
          <Button type="button" onClick={save} disabled={busy || !file || !result || !!result.errors.length}>
            {busy ? "Working…" : "Confirm import"}
          </Button>
        </footer>
      </div>
    </dialog>
  </>;
}
