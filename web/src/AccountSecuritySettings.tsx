import { ContentSkeleton } from "./components/ui/skeleton";
import { useCallback, useEffect, useState } from "react";
import { AtSign, Check, KeyRound, Link2, Mail, ShieldCheck, Unlink } from "lucide-react";
import { Button } from "./components/ui/button";
import { useConfirmDialog } from "./components/ConfirmDialog";
import { AuthError, createAuthClient, type AccountSecurity } from "./lib/auth.mjs";
import "./account-security.css";

const auth = createAuthClient();

function googleErrorMessage(code: string | null) {
  if (code === "google_identity_conflict") return "That Google account is already linked to another StockSpace account.";
  if (code === "google_link_session_expired") return "Your sign-in session expired before Google could be connected. Sign in and try again.";
  if (code === "google_cancelled") return "Google connection was cancelled.";
  return "Google could not be connected. Please try again.";
}

function actionErrorMessage(error: unknown) {
  if (error instanceof AuthError) {
    if (error.code === "email_delivery_unavailable") return "Password email is temporarily unavailable. Try again later.";
    if (error.code === "password_required_before_unlink") return "Set up password sign-in before disconnecting Google.";
    if (error.code === "google_unavailable") return "Google sign-in is not configured right now.";
    if (error.code === "rate_limited") return "Too many attempts. Wait a little and try again.";
    if (error.code === "unauthenticated") return "Your session expired. Sign in again to manage account security.";
  }
  return "Something went wrong. Please try again.";
}

export default function AccountSecuritySettings() {
  const { confirm } = useConfirmDialog();
  const [account, setAccount] = useState<AccountSecurity | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");

  const reload = useCallback(async () => {
    setLoading(true);
    try { setAccount(await auth.accountSecurity()); }
    catch { setMessage("Account security details could not be loaded."); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    const url = new URL(window.location.href);
    const linked = url.searchParams.get("google_linked");
    const linkError = url.searchParams.get("google_link_error");
    if (linked || linkError) {
      setMessage(linked ? "Google is connected to your account." : googleErrorMessage(linkError));
      url.searchParams.delete("google_linked");
      url.searchParams.delete("google_link_error");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }
    void reload();
  }, [reload]);

  async function sendPasswordEmail() {
    if (!account) return;
    setBusy("password"); setMessage("");
    try {
      await auth.requestPasswordReset(account.email);
      setMessage("If this account can receive password instructions, an email is on its way.");
    } catch (error) { setMessage(actionErrorMessage(error)); }
    finally { setBusy(""); }
  }

  async function connectGoogle() {
    setBusy("google"); setMessage("");
    try { window.location.assign(await auth.startGoogleLink()); }
    catch (error) { setMessage(actionErrorMessage(error)); setBusy(""); }
  }

  async function disconnectGoogle() {
    if (!await confirm({ title: "Disconnect Google?", message: "You will need your email and password to sign in. Your StockSpace data will not be changed.", confirmLabel: "Disconnect Google", danger: true })) return;
    setBusy("google"); setMessage("");
    try {
      await auth.unlinkGoogle();
      setAccount((current) => current ? { ...current, googleConnected: false, googleEmail: null } : current);
      setMessage("Google has been disconnected.");
    } catch (error) { setMessage(actionErrorMessage(error)); }
    finally { setBusy(""); }
  }

  return <section className="dash-card account-security-card" aria-labelledby="account-security-title">
    <header className="account-security-heading">
      <span className="account-security-mark"><ShieldCheck size={18} /></span>
      <div><h2 id="account-security-title">Account security</h2><p>Manage how you sign in to StockSpace.</p></div>
    </header>
    {loading ? <ContentSkeleton label="Loading account details" layout="form" rows={3} /> : account ? <div className="account-security-methods">
      <div className="account-security-method">
        <span className="account-security-icon"><AtSign size={17} /></span>
        <div className="account-security-copy"><span>Email address</span><strong>{account.email}</strong><small>Your StockSpace account email.</small></div>
        <span className="account-security-status"><Check size={13} /> Account</span>
      </div>
      <div className="account-security-method">
        <span className="account-security-icon"><KeyRound size={17} /></span>
        <div className="account-security-copy"><span>Password</span><strong>{account.passwordEnabled ? "Password sign-in is enabled" : "Password sign-in is not set up"}</strong><small>{account.passwordEnabled ? "Update it using a secure link sent to your email." : "Set a password so you can sign in without Google."}</small></div>
        <Button variant="ghost" disabled={Boolean(busy)} onClick={sendPasswordEmail}>{busy === "password" ? "Sending…" : account.passwordEnabled ? "Change password" : "Set password"}</Button>
      </div>
      <div className="account-security-method">
        <span className="account-security-icon"><Link2 size={17} /></span>
        <div className="account-security-copy"><span>Google</span><strong>{account.googleConnected ? account.googleEmail : "Not connected"}</strong><small>{account.googleConnected ? "Use this Google account to sign in." : "Connect Google as another way to sign in."}</small></div>
        {account.googleConnected
          ? <Button variant="ghost" disabled={Boolean(busy) || !account.passwordEnabled} onClick={disconnectGoogle}><Unlink size={14} />Disconnect</Button>
          : <Button variant="ghost" disabled={Boolean(busy)} onClick={connectGoogle}>{busy === "google" ? "Opening Google…" : "Connect Google"}</Button>}
      </div>
      {account.googleConnected && !account.passwordEnabled && <p className="account-security-note"><Mail size={14} /> Set a password before disconnecting Google to prevent losing access.</p>}
    </div> : <Button variant="ghost" onClick={() => void reload()}>Try again</Button>}
    {message && <p className="account-security-message" role="status">{message}</p>}
  </section>;
}
