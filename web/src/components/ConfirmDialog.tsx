import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

type ConfirmOptions = { title: string; message: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean };
type PromptOptions = ConfirmOptions & { inputLabel: string; placeholder?: string };
type Request = { kind: "confirm"; options: ConfirmOptions } | { kind: "prompt"; options: PromptOptions };
type DialogContextValue = { confirm: (options: ConfirmOptions) => Promise<boolean>; prompt: (options: PromptOptions) => Promise<string | null> };
const DialogContext = createContext<DialogContextValue | null>(null);

export function ConfirmDialogProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<Request | null>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const resolveRef = useRef<((value: boolean | string | null) => void) | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (request && dialog && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLElement>("[data-dialog-focus]")?.focus({ preventScroll: true });
    } else if (!request && dialog?.open) dialog.close();
  }, [request]);

  const finish = useCallback((result: boolean | string | null) => {
    resolveRef.current?.(result);
    resolveRef.current = null;
    setRequest(null);
    setValue("");
    setError("");
  }, []);
  const confirm = useCallback((options: ConfirmOptions) => new Promise<boolean>((resolve) => {
    resolveRef.current = (result) => resolve(result === true);
    setRequest({ kind: "confirm", options });
  }), []);
  const prompt = useCallback((options: PromptOptions) => new Promise<string | null>((resolve) => {
    resolveRef.current = (result) => resolve(typeof result === "string" ? result : null);
    setValue("");
    setError("");
    setRequest({ kind: "prompt", options });
  }), []);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request?.kind === "prompt" && !value.trim()) { setError("Enter a reason to continue."); return; }
    finish(request?.kind === "prompt" ? value.trim() : true);
  }

  return <DialogContext.Provider value={{ confirm, prompt }}>
    {children}
    <dialog ref={dialogRef} className="product-dialog app-prompt-dialog" aria-labelledby="app-prompt-title" aria-describedby="app-prompt-message" onCancel={(event) => { event.preventDefault(); finish(request?.kind === "prompt" ? null : false); }}>
      {request && <form className="product-dialog-form app-prompt-form" onSubmit={submit}>
        <header className="product-dialog-header"><div><p className="dash-eyebrow">CONFIRMATION</p><h2 id="app-prompt-title" tabIndex={-1} data-dialog-focus>{request.options.title}</h2></div></header>
        <div className="product-dialog-body"><p id="app-prompt-message" className="app-prompt-message">{request.options.message}</p>{request.kind === "prompt" && <div className="product-field"><Label htmlFor="app-prompt-input">{request.options.inputLabel}</Label><Input id="app-prompt-input" autoComplete="off" placeholder={request.options.placeholder} value={value} onChange={(event) => { setValue(event.target.value); setError(""); }} aria-invalid={Boolean(error)} aria-describedby={error ? "app-prompt-error" : undefined} />{error && <small id="app-prompt-error" className="product-error" role="alert">{error}</small>}</div>}</div>
        <footer className="product-dialog-actions"><Button type="button" variant="ghost" onClick={() => finish(request.kind === "prompt" ? null : false)}>{request.options.cancelLabel || "Cancel"}</Button><Button type="submit" className={request.options.danger ? "app-prompt-danger" : undefined}>{request.options.confirmLabel || (request.kind === "prompt" ? "Continue" : "Confirm")}</Button></footer>
      </form>}
    </dialog>
  </DialogContext.Provider>;
}

export function useConfirmDialog() {
  const value = useContext(DialogContext);
  if (!value) throw new Error("useConfirmDialog must be used inside ConfirmDialogProvider.");
  return value;
}
