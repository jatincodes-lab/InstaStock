import { Component, lazy, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, CircleAlert, Home, KeyRound, LogOut, Package, ShieldAlert } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { ConfirmDialogProvider } from "./components/ConfirmDialog";
import { AuthError, createAuthClient, type Session } from "./lib/auth.mjs";
import Dashboard from "./Dashboard";
import type { Workspace } from "./Workspace";
import StockDesk from "./StockDesk";

type Screen = "landing" | "signin" | "signup" | "forgot" | "reset" | "signedin" | "notfound" | "restricted";
type SignupValues = { companyName: string; branchName: string; warehouseName: string };
const auth = createAuthClient();
const LandingPage = lazy(() => import("./LandingPage"));

function routeScreen(): Screen {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  if (path === "/") {
    const query = new URLSearchParams(window.location.search);
    const requestedScreen = query.get("screen");
    if (["signup", "forgot", "reset"].includes(requestedScreen || "")) return requestedScreen as Screen;
    if (query.get("google_signup") === "1") return "signup";
    if (query.has("google_error") || query.has("google_link_error") || query.has("google_linked")) return "signin";
    return "landing";
  }
  if (path === "/login") return "signin";
  if (path === "/reset-password") return "reset";
  if (path === "/forgot-password") return "forgot";
  if (path === "/signup") return "signup";
  if (path === "/access-denied") return "restricted";
  return "notfound";
}

type RecoveryKind = "notfound" | "restricted" | "unexpected";

function RecoveryScreen({ kind, onHome }: { kind: RecoveryKind; onHome: () => void }) {
  const copy = {
    notfound: { code: "404 · PAGE NOT FOUND", title: "We couldn’t find that page.", text: "The address may be outdated or entered incorrectly.", action: "Go to Stockroom" },
    restricted: { code: "ACCESS RESTRICTED", title: "You don’t have access to this page.", text: "Ask your workspace administrator for access, or return to your workspace.", action: "Return to workspace" },
    unexpected: { code: "UNEXPECTED ERROR", title: "Something went wrong.", text: "The page hit a problem. Reload Stockroom to try again.", action: "Reload Stockroom" },
  }[kind];
  return <main className="recovery-page" aria-labelledby="recovery-title">
    <div className="recovery-brand"><span><Package size={19} /></span>stockroom<span className="recovery-brand-dot">.</span></div>
    <section className="recovery-card">
      <div className={`recovery-symbol recovery-symbol-${kind}`} aria-hidden="true">{kind === "restricted" ? <ShieldAlert size={25} /> : <CircleAlert size={25} />}</div>
      <p className="recovery-code">{copy.code}</p>
      <h1 id="recovery-title">{copy.title}</h1>
      <p className="recovery-message">{copy.text}</p>
      <div className="recovery-actions">
        <Button onClick={onHome}><Home size={16} />{copy.action}</Button>
        {kind === "notfound" && <Button variant="ghost" onClick={() => window.history.back()}><ArrowLeft size={15} />Go back</Button>}
        {kind === "unexpected" && <Button variant="ghost" onClick={() => window.location.reload()}>Reload page</Button>}
      </div>
    </section>
    <p className="recovery-footer">Stockroom <span>·</span> Keep every location in view.</p>
  </main>;
}

type ErrorBoundaryState = { failed: boolean };
export class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { failed: false };
  static getDerivedStateFromError(): ErrorBoundaryState { return { failed: true }; }
  componentDidCatch(error: Error) { console.error("Unhandled Stockroom UI error", error); }
  render() {
    return this.state.failed
      ? <RecoveryScreen kind="unexpected" onHome={() => window.location.assign("/")} />
      : this.props.children;
  }
}

function errorMessage(error: unknown, action: "signin" | "signup" | "session" | "logout" | "reset" | "confirm") {
  if (!(error instanceof AuthError)) return "Something went wrong. Please try again.";
  if (error.code === "network_error") return "We couldn’t reach Stockroom. Check your connection and try again.";
  if (error.code === "invalid_credentials") return action === "signin" ? "Email or password is incorrect." : "Your session has ended. Please sign in again.";
  if (error.code === "account_exists") return "An account already uses this email. Sign in or reset its password.";
  if (error.code === "account_inactive" || error.code === "google_account_inactive") return "This account is not active. Contact your workspace administrator.";
  if (error.code === "google_link_required") return "This Google email matches an existing Stockroom account, but its ownership cannot be verified automatically. Sign in with that account's email and password.";
  if (error.code === "google_identity_conflict") return "This Google account is already linked to another Stockroom account.";
  if (error.code === "workspace_incomplete") return "This workspace has no active branch and warehouse. Ask an administrator to restore a location.";
  if (error.code === "rate_limited") {
    const seconds = Number(error.retryAfter);
    return Number.isFinite(seconds) && seconds > 0 ? `Too many attempts. Try again in ${seconds} seconds.` : "Too many attempts. Please wait and try again.";
  }
  if (error.code === "csrf_rejected" || error.code === "csrf_unavailable") return "This request expired. Refresh the page and try again.";
  if (error.code === "invalid_or_expired_token") return "This reset link is invalid or has expired. Request a new one.";
  if (error.code === "validation_failed") return action === "confirm" ? "Choose a password that meets the password requirements." : "Check the information and try again.";
  if (error.code === "authentication_busy") return "Sign-in is temporarily busy. Please try again shortly.";
  return "Stockroom is temporarily unavailable. Please try again shortly.";
}

function WelcomePanel() {
  return <section className="welcome-panel" aria-labelledby="welcome-title" aria-label="Stockroom live inventory preview">
    <a className="brand" href="/" aria-label="Stockroom home">
      <span className="brand-mark"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" /><path d="m4.3 7.7 7.7 4.4 7.7-4.4M12 12v9M8 5.3l8 4.5v4.4" /></svg></span>
      <span>stockroom<span className="brand-period">.</span></span>
    </a>
    <StockDesk />
    <div className="welcome-copy">
      <h1 id="welcome-title">Your stock,<br />in view.</h1>
      <p>Keep products, branches, and warehouses moving together.</p>
    </div>
  </section>;
}

function SessionCheckingScreen({ step }: { step: "session" | "workspace" }) {
  const loadingWorkspace = step === "workspace";
  return <main className="session-loader-page" aria-label="Stockroom session status">
    <section className="session-loader-card" aria-busy="true">
      <div className="session-loader-brand"><span className="session-loader-mark"><Package size={19} strokeWidth={1.8} /></span><span>stockroom<span>.</span></span></div>
      <div className="session-animation" aria-hidden="true">
        <div className="session-animation-glow" />
        <div className="session-sync-orbit session-sync-orbit-one" />
        <div className="session-sync-orbit session-sync-orbit-two" />
        <div className="session-shelf">
          <div className="session-shelf-row">
            <span className="session-box session-box-one"><Package size={24} strokeWidth={1.6} /></span>
            <span className="session-box session-box-two"><Package size={24} strokeWidth={1.6} /></span>
            <span className="session-box session-box-three"><Package size={24} strokeWidth={1.6} /></span>
          </div>
          <div className="session-shelf-beam" />
          <div className="session-shelf-row session-shelf-row-lower"><span /><span /><span /></div>
          <div className="session-shelf-beam session-shelf-beam-lower" />
        </div>
        <div className="session-conveyor"><span /><span /><span /><span /><span /><span /><span /><span /><span /><span /></div>
        <span className="session-conveyor-package"><Package size={19} strokeWidth={1.8} /></span>
        <div className="session-data-chip session-data-chip-one"><span>SKU-4821</span><strong>+24</strong></div>
        <div className="session-data-chip session-data-chip-two"><span>STOCK UPDATED</span><i /></div>
        <div className="session-scan-line" />
        <div className="session-scan-flash" />
        <span className="session-scan-label">STOCKROOM · LIVE INVENTORY</span>
      </div>
      <div className="session-loader-copy" role="status" aria-live="polite">
        <span className="session-loader-indicator" aria-hidden="true" />
        <h1>{loadingWorkspace ? "Preparing your workspace" : "Checking your session"}</h1>
        <p>{loadingWorkspace ? "Loading your branches, warehouses, and stock." : "Making sure everything is ready for you."}</p>
      </div>
      <div className="session-loader-progress" aria-hidden="true"><span /></div>
    </section>
  </main>;
}

function GoogleButton({ label }: { label: string }) {
  return <button type="button" className="google-button" onClick={() => window.location.assign("/api/v1/auth/google/start")}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M21.35 12.2c0-.7-.06-1.37-.18-2.02H12v3.82h5.24a4.48 4.48 0 0 1-1.95 2.94v2.4h3.16c1.85-1.7 2.9-4.2 2.9-7.14Z"/><path fill="#34A853" d="M12 21.75c2.64 0 4.86-.88 6.48-2.4l-3.16-2.41c-.88.59-2 .94-3.32.94-2.55 0-4.71-1.72-5.48-4.04H3.25v2.48A9.78 9.78 0 0 0 12 21.75Z"/><path fill="#FBBC05" d="M6.52 13.84a5.88 5.88 0 0 1 0-3.68V7.68H3.25a9.8 9.8 0 0 0 0 8.64l3.27-2.48Z"/><path fill="#EA4335" d="M12 6.12c1.44 0 2.73.5 3.75 1.5l2.82-2.83C16.85 3.2 14.64 2.25 12 2.25a9.78 9.78 0 0 0-8.75 5.43l3.27 2.48C7.29 7.84 9.45 6.12 12 6.12Z"/></svg>{label}
  </button>;
}

function FirstLoginPasswordScreen({ email }: { email: string }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (newPassword !== confirmPassword) { setMessage("The new passwords do not match."); return; }
    setPending(true); setMessage("");
    try {
      await auth.changePassword(currentPassword, newPassword);
      window.location.assign("/");
    } catch (error) {
      const code = error instanceof AuthError ? error.code : "";
      setMessage(code === "invalid_credentials" ? "The initial password is incorrect." : code === "password_unchanged" ? "Choose a password different from the initial password." : code === "validation_failed" ? "Choose a password with at least 15 characters." : code === "rate_limited" ? "Too many attempts. Wait and try again." : "Password update failed. Please try again.");
      setPending(false);
    }
  }

  async function signOut() {
    try { await auth.logout(); } finally { window.location.assign("/"); }
  }

  return <main className="page-frame"><section className="app-shell"><div className="login-layout"><WelcomePanel /><section className="form-panel"><div className="form-content">
    <div className="form-intro"><div className="form-icon"><KeyRound size={20} /></div><p className="form-kicker">FIRST SIGN-IN</p><h2>Set your personal password</h2><p className="form-subtitle">Your administrator created a one-time password for {email}. Choose a private password before continuing.</p></div>
    <form className="signin-form" onSubmit={submit}>
      <div className="field-group"><Label htmlFor="initial-password">Initial password</Label><Input id="initial-password" type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required /></div>
      <div className="field-group"><Label htmlFor="personal-password">New password</Label><Input id="personal-password" type="password" autoComplete="new-password" minLength={15} maxLength={128} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required /><span className="field-hint">Use at least 15 characters.</span></div>
      <div className="field-group"><Label htmlFor="confirm-personal-password">Confirm new password</Label><Input id="confirm-personal-password" type="password" autoComplete="new-password" minLength={15} maxLength={128} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required /></div>
      {message && <p className="form-message" role="alert">{message}</p>}
      <Button type="submit" className="submit-button" disabled={pending}>{pending ? "Updating…" : "Save password"}<ArrowRight size={17} /></Button>
      <button type="button" className="back-link" onClick={signOut}>Sign out</button>
    </form>
  </div><div className="form-footnote"><span>SECURE WORKSPACE</span><span>© 2026 Stockroom</span></div></section></div></section></main>;
}

export default function App() {
  const [screen, setScreen] = useState<Screen>(routeScreen);
  const [session, setSession] = useState<Session | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [selectedTenant, setSelectedTenant] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [signupValues, setSignupValues] = useState<SignupValues>({ companyName: "", branchName: "", warehouseName: "" });
  const [signupErrors, setSignupErrors] = useState<Record<string, string>>({});
  const [googleSignupEmail, setGoogleSignupEmail] = useState<string | null>(null);
  const [checkingGoogleSignup, setCheckingGoogleSignup] = useState(() => routeScreen() === "signup");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [message, setMessage] = useState("");
  const [loginErrors, setLoginErrors] = useState<{ email?: string; password?: string }>({});
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [pending, setPending] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [checkingStep, setCheckingStep] = useState<"session" | "workspace">("session");
  const [resetToken, setResetToken] = useState(() => window.location.hash.slice(1));
  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    const googleError = new URLSearchParams(window.location.search).get("google_error");
    if (googleError) {
      const messages: Record<string, string> = {
        google_cancelled: "Google sign-in was cancelled.",
        google_link_required: "This Google email matches an existing Stockroom account, but its ownership cannot be verified automatically. Sign in with that account's email and password.",
        google_identity_conflict: "This Google account is linked to a different Stockroom account. Sign in with the linked account.",
        google_account_inactive: "This Stockroom account is not active. Contact your administrator.",
        google_unavailable: "Google sign-in is not configured yet. Use your email and password.",
      };
      setMessage(messages[googleError] || "Google sign-in could not be completed. Please try again.");
      window.history.replaceState(null, "", window.location.pathname);
    }
    if (routeScreen() === "signup") {
      auth.googleSignupPending().then((pendingSignup) => {
        if (!active) return;
        if (pendingSignup.pending && pendingSignup.email) {
          setGoogleSignupEmail(pendingSignup.email);
          setEmail(pendingSignup.email);
        } else if (new URLSearchParams(window.location.search).has("google_signup")) {
          setMessage("Google signup expired. Please choose Sign up with Google again.");
          window.history.replaceState(null, "", "/?screen=signup");
        }
      }).catch((error: unknown) => {
        if (active) setMessage(errorMessage(error, "signup"));
      }).finally(() => { if (active) setCheckingGoogleSignup(false); });
    }
    const startedAt = performance.now();
    auth.session().then(async (current) => {
      if (active && current) {
        setSession(current);
        setSelectedTenant(current.memberships[0]?.tenantId || "");
        if (!current.user.mustChangePassword && current.memberships.length === 1) {
          setCheckingStep("workspace");
          try {
            const savedWorkspace = await auth.workspace(current.memberships[0].tenantId);
            if (active) setWorkspace(savedWorkspace);
          } catch (error) {
            if (active) handleWorkspaceError(error);
          }
        } else if (!current.user.mustChangePassword) setScreen("signedin");
      }
    }).catch((error: unknown) => {
      if (active) setMessage(errorMessage(error, "session"));
    }).finally(() => {
      const delay = Math.max(0, 1100 - (performance.now() - startedAt));
      window.setTimeout(() => { if (active) setCheckingSession(false); }, delay);
    });
    const onPopState = () => {
      setScreen(routeScreen());
      setResetToken(window.location.hash.slice(1));
      setMessage("");
    };
    window.addEventListener("popstate", onPopState);
    return () => { active = false; window.removeEventListener("popstate", onPopState); };
  }, []);

  if (screen === "landing" && !session && !checkingGoogleSignup) return <Suspense fallback={null}><LandingPage /></Suspense>;

  function navigate(next: "signin" | "signup" | "forgot" | "reset") {
    const path = next === "signin" ? "/login" : `/?screen=${next}`;
    window.history.pushState(null, "", path);
    setScreen(next);
    setPassword("");
    setConfirmPassword("");
    setMessage("");
    setLoginErrors({});
  }

  function returnHome() {
    window.history.replaceState(null, "", "/login");
    setScreen(session ? "signedin" : "signin");
    setMessage("");
  }

  function handleWorkspaceError(error: unknown) {
    if (error instanceof AuthError && error.code === "forbidden") {
      setScreen("restricted");
      setMessage("");
      return;
    }
    setScreen("signedin");
    setMessage(errorMessage(error, "session"));
  }

  function updateSignup<K extends keyof SignupValues>(key: K, value: SignupValues[K]) {
    setSignupValues((current) => ({ ...current, [key]: value }));
    setSignupErrors((current) => ({ ...current, [key]: "" }));
  }

  async function submitLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors: { email?: string; password?: string } = {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errors.email = "Enter a valid work email, like you@company.com.";
    if (!password) errors.password = "Enter your password.";
    setLoginErrors(errors);
    if (errors.email) { emailInputRef.current?.focus(); return; }
    if (errors.password) { passwordInputRef.current?.focus(); return; }
    setPending(true);
    setMessage("");
    try {
      const current = await auth.login(email.trim(), password, rememberMe);
      setSession(current);
      setSelectedTenant(current.memberships[0]?.tenantId || "");
      setPassword("");
      window.history.replaceState(null, "", "/");
      if (!current.user.mustChangePassword && current.memberships.length === 1) {
        try { setWorkspace(await auth.workspace(current.memberships[0].tenantId)); }
        catch (error) { handleWorkspaceError(error); }
      } else if (!current.user.mustChangePassword) setScreen("signedin");
    } catch (error) {
      setMessage(errorMessage(error, "signin"));
      if (error instanceof AuthError && error.code === "invalid_credentials") setPassword("");
    } finally { setPending(false); }
  }

  async function submitSignup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage("");
    setSignupErrors({});
    try {
      const current = googleSignupEmail
        ? await auth.completeGoogleSignup(signupValues)
        : await auth.signup({ email: email.trim(), password, ...signupValues });
      setSession(current);
      setSelectedTenant(current.memberships[0]?.tenantId || "");
      setPassword("");
      setGoogleSignupEmail(null);
      setSignupValues({ companyName: "", branchName: "", warehouseName: "" });
      window.history.replaceState(null, "", "/");
      if (current.memberships.length === 1) {
        try { setWorkspace(await auth.workspace(current.memberships[0].tenantId)); }
        catch (error) { handleWorkspaceError(error); }
      } else setScreen("signedin");
    } catch (error) {
      if (error instanceof AuthError && error.code === "google_signup_expired") {
        setGoogleSignupEmail(null);
        setMessage("Google signup expired. Please choose Sign up with Google again.");
        window.history.replaceState(null, "", "/?screen=signup");
      } else {
        setMessage(errorMessage(error, "signin"));
        if (error instanceof AuthError) setSignupErrors(error.fields);
      }
    } finally { setPending(false); }
  }

  async function submitResetRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage("");
    try {
      await auth.requestPasswordReset(email.trim());
      setMessage("If the account is eligible, password reset instructions will be sent.");
    } catch (error) { setMessage(errorMessage(error, "reset")); }
    finally { setPending(false); }
  }

  async function submitNewPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password !== confirmPassword) { setMessage("The passwords do not match."); return; }
    setPending(true);
    setMessage("");
    try {
      await auth.confirmPasswordReset(resetToken, password);
      setPassword("");
      setConfirmPassword("");
      setEmail("");
      window.history.replaceState(null, "", "/");
      setScreen("signin");
      setMessage("Password updated. Sign in with your new password.");
    } catch (error) { setMessage(errorMessage(error, "confirm")); }
    finally { setPending(false); }
  }

  async function signOut() {
    setPending(true);
    setMessage("");
    try {
      await auth.logout();
      setSession(null);
      setWorkspace(null);
      setSelectedTenant("");
      setPassword("");
      setScreen("signin");
      window.history.replaceState(null, "", "/");
    } catch (error) { setMessage(errorMessage(error, "logout")); }
    finally { setPending(false); }
  }

  async function openSelectedWorkspace() {
    const membership = session?.memberships.find((item) => item.tenantId === selectedTenant);
    if (!membership) return;
    setPending(true);
    setMessage("");
    try { setWorkspace(await auth.workspace(membership.tenantId)); }
    catch (error) { handleWorkspaceError(error); }
    finally { setPending(false); }
  }

  const activeMembership = session?.memberships.find((membership) => membership.tenantId === selectedTenant);

  if (checkingSession || checkingGoogleSignup) return <SessionCheckingScreen step={checkingStep} />;
  if (session?.user.mustChangePassword) return <FirstLoginPasswordScreen email={session.user.email} />;
  if (screen === "notfound") return <RecoveryScreen kind="notfound" onHome={returnHome} />;
  if (screen === "restricted") return <RecoveryScreen kind="restricted" onHome={returnHome} />;
  if (workspace && session) return <ConfirmDialogProvider><Dashboard workspace={workspace} onSignOut={signOut} /></ConfirmDialogProvider>;

  return <main className="page-frame">
    <section className="app-shell" aria-label="Stockroom account">
      <div className="login-layout">
        <WelcomePanel />
        <section className="form-panel" aria-labelledby="account-title">
          <div className="form-content">
            {screen === "signedin" && session ? <>
              <div className="form-intro">
                <div className="form-icon"><Package size={20} strokeWidth={1.8} /></div>
                <p className="form-kicker">SIGNED IN AS {session.user.email.toUpperCase()}</p>
                <h2 id="account-title">Your workspaces</h2>
                <p className="form-subtitle">Choose a workspace linked to your account.</p>
              </div>
              {session.memberships.length ? <>
                {session.memberships.length > 1 && <div className="membership-list" role="group" aria-label="Workspaces">{session.memberships.map((membership) => <button key={membership.tenantId} type="button" className="membership-option" aria-pressed={membership.tenantId === selectedTenant} onClick={() => setSelectedTenant(membership.tenantId)}><span><strong>{membership.name}</strong><small>{membership.role.replaceAll("_", " ")}</small></span><span className="membership-check" aria-hidden="true">{membership.tenantId === selectedTenant ? "✓" : ""}</span></button>)}</div>}
                {activeMembership && <p className="workspace-notice" role="status"><strong>{activeMembership.name}</strong> is linked to your account.</p>}
                {message && <p className="form-message" role="alert">{message}</p>}
                <Button type="button" className="submit-button" onClick={openSelectedWorkspace} disabled={pending}>{pending ? "Opening workspace…" : "Open workspace"}<ArrowRight size={17} /></Button>
              </> : <p className="workspace-notice" role="status">Your session is active, but no workspace is currently available. Ask your administrator for an invitation.</p>}
              <Button type="button" className="submit-button" onClick={signOut} disabled={pending}><LogOut size={16} />{pending ? "Signing out…" : "Sign out"}</Button>
            </> : screen === "signup" ? <>
              <div className="form-intro">
                <div className="form-icon"><Package size={20} strokeWidth={1.8} /></div>
                <p className="form-kicker">GET STARTED</p>
                <h2 id="account-title">{googleSignupEmail ? "Complete your workspace" : "Create your workspace"}</h2>
                <p className="form-subtitle">{googleSignupEmail ? "Your Google email is verified. Add your workspace details to finish setup. You can use Google to sign in next time." : "Your account and workspace are ready as soon as you sign up. No email verification."}</p>
              </div>
              {!googleSignupEmail && <><GoogleButton label="Sign up with Google" /><div className="login-divider"><span>or use your email</span></div></>}
              <form onSubmit={submitSignup} className="signin-form">
                {googleSignupEmail ? <div className="field-group"><Label htmlFor="google-signup-email">Verified Google email</Label><Input id="google-signup-email" type="email" value={googleSignupEmail} readOnly /></div> : <>
                  <div className="field-group"><Label htmlFor="signup-email">Email address</Label><Input id="signup-email" name="email" type="email" autoComplete="email" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} required autoFocus aria-invalid={Boolean(signupErrors.email)} aria-describedby={signupErrors.email ? "signup-email-error" : undefined} />{signupErrors.email && <span className="field-error" id="signup-email-error">{signupErrors.email}</span>}</div>
                  <div className="field-group"><Label htmlFor="signup-password">Password</Label><Input id="signup-password" name="password" type="password" autoComplete="new-password" minLength={15} maxLength={128} value={password} onChange={(event) => { setPassword(event.target.value); setSignupErrors((current) => ({ ...current, password: "" })); }} required aria-invalid={Boolean(signupErrors.password)} aria-describedby={signupErrors.password ? "signup-password-error" : "signup-password-hint"} /><span className={signupErrors.password ? "field-error" : "field-hint"} id={signupErrors.password ? "signup-password-error" : "signup-password-hint"}>{signupErrors.password || "Use at least 15 characters."}</span></div>
                </>}
                <div className="field-group"><Label htmlFor="company-name">Company name</Label><Input id="company-name" name="companyName" autoComplete="organization" maxLength={150} value={signupValues.companyName} onChange={(event) => updateSignup("companyName", event.target.value)} required aria-invalid={Boolean(signupErrors.companyName)} aria-describedby={signupErrors.companyName ? "company-name-error" : undefined} />{signupErrors.companyName && <span className="field-error" id="company-name-error">{signupErrors.companyName}</span>}</div>
                <div className="field-group"><Label htmlFor="branch-name">First branch name</Label><Input id="branch-name" name="branchName" maxLength={150} value={signupValues.branchName} onChange={(event) => updateSignup("branchName", event.target.value)} required aria-invalid={Boolean(signupErrors.branchName)} aria-describedby={signupErrors.branchName ? "branch-name-error" : undefined} />{signupErrors.branchName && <span className="field-error" id="branch-name-error">{signupErrors.branchName}</span>}</div>
                <div className="field-group"><Label htmlFor="warehouse-name">First warehouse name</Label><Input id="warehouse-name" name="warehouseName" maxLength={150} value={signupValues.warehouseName} onChange={(event) => updateSignup("warehouseName", event.target.value)} required aria-invalid={Boolean(signupErrors.warehouseName)} aria-describedby={signupErrors.warehouseName ? "warehouse-name-error" : undefined} />{signupErrors.warehouseName && <span className="field-error" id="warehouse-name-error">{signupErrors.warehouseName}</span>}</div>
                {message && <p className="form-message" role="alert">{message}</p>}
                <Button type="submit" className="submit-button" disabled={pending}>{pending ? "Creating workspace…" : googleSignupEmail ? "Create workspace" : "Create account"}<ArrowRight size={17} /></Button>
                <button type="button" className="back-link" onClick={() => navigate("signin")}><ArrowLeft size={14} />{googleSignupEmail ? "Cancel and return to sign in" : "Already have an account? Sign in"}</button>
              </form>
            </> : screen === "forgot" ? <>
              <div className="form-intro">
                <div className="form-icon"><KeyRound size={20} strokeWidth={1.8} /></div>
                <p className="form-kicker">ACCOUNT RECOVERY</p>
                <h2 id="account-title">Reset your password</h2>
                <p className="form-subtitle">We’ll send instructions if this email can access a workspace.</p>
              </div>
              <form onSubmit={submitResetRequest} className="signin-form">
                <div className="field-group"><Label htmlFor="reset-email">Email address</Label><Input id="reset-email" name="email" type="email" autoComplete="email" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} required autoFocus /></div>
                {message && <p className={message.startsWith("If the account") ? "workspace-notice" : "form-message"} role="status">{message}</p>}
                <Button type="submit" className="submit-button" disabled={pending}>{pending ? "Sending…" : "Send reset instructions"}<ArrowRight size={17} /></Button>
                <button type="button" className="back-link" onClick={() => navigate("signin")}><ArrowLeft size={14} />Back to sign in</button>
              </form>
            </> : screen === "reset" ? <>
              <div className="form-intro">
                <div className="form-icon"><KeyRound size={20} strokeWidth={1.8} /></div>
                <p className="form-kicker">ACCOUNT RECOVERY</p>
                <h2 id="account-title">Choose a new password</h2>
                <p className="form-subtitle">Use at least 15 characters. Your other sessions will be signed out.</p>
              </div>
              {!/^[A-Za-z0-9_-]{43}$/.test(resetToken) ? <><p className="form-message" role="alert">This reset link is invalid or has expired. Request a new one.</p><button type="button" className="back-link" onClick={() => navigate("forgot")}>Request another link<ArrowRight size={14} /></button></> : <form onSubmit={submitNewPassword} className="signin-form">
                <div className="field-group"><Label htmlFor="new-password">New password</Label><Input id="new-password" name="newPassword" type="password" autoComplete="new-password" minLength={15} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} required autoFocus /></div>
                <div className="field-group"><Label htmlFor="confirm-password">Confirm new password</Label><Input id="confirm-password" name="confirmPassword" type="password" autoComplete="new-password" minLength={15} maxLength={128} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required /></div>
                {message && <p className="form-message" role="alert">{message}</p>}
                <Button type="submit" className="submit-button" disabled={pending}>{pending ? "Updating…" : "Update password"}<ArrowRight size={17} /></Button>
              </form>}
            </> : <>
              <div className="form-intro">
                <h1 id="account-title">Sign in to your workspace</h1>
                <p className="form-subtitle">Use the email and password from your invitation.</p>
              </div>
              <GoogleButton label="Continue with Google" />
              <div className="login-divider"><span>or use your email</span></div>
              <form onSubmit={submitLogin} className="signin-form login-form" noValidate>
                <div className="login-field">
                  <Input ref={emailInputRef} id="email" name="email" type="email" autoComplete="username" maxLength={254} placeholder=" " value={email} onChange={(event) => { setEmail(event.target.value); setLoginErrors((current) => ({ ...current, email: undefined })); }} aria-invalid={Boolean(loginErrors.email)} aria-describedby={loginErrors.email ? "email-error" : undefined} autoFocus />
                  <Label htmlFor="email">Email address</Label>
                  {loginErrors.email && <span className="field-error" id="email-error" role="alert">{loginErrors.email}</span>}
                </div>
                <div className="login-field">
                  <Input ref={passwordInputRef} id="password" name="password" type={showPassword ? "text" : "password"} autoComplete="current-password" maxLength={1024} placeholder=" " value={password} onChange={(event) => { setPassword(event.target.value); setLoginErrors((current) => ({ ...current, password: undefined })); }} aria-invalid={Boolean(loginErrors.password)} aria-describedby={loginErrors.password ? "password-error" : undefined} />
                  <Label htmlFor="password">Password</Label>
                  <button type="button" className="password-visibility" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword}>{showPassword ? "Hide" : "Show"}</button>
                  {loginErrors.password && <span className="field-error" id="password-error" role="alert">{loginErrors.password}</span>}
                </div>
                <div className="login-options"><label><input type="checkbox" checked={rememberMe} onChange={(event) => setRememberMe(event.target.checked)} /><span>Keep me signed in</span></label><button type="button" className="text-link" onClick={() => navigate("forgot")}>Forgot password?</button></div>
                {message && <p className="form-message login-message" role="alert">{message}</p>}
                <Button type="submit" className="submit-button login-submit" disabled={pending}>{pending ? <><span className="login-spinner" aria-hidden="true" />Signing in</> : "Sign in"}</Button>
              </form>
              <p className="invite-note">New to Stockroom? <button type="button" className="text-link" onClick={() => navigate("signup")}>Create an account</button></p>
            </>}
          </div>
          <div className="form-footnote"><span>SECURE WORKSPACE</span><span>© 2026 Stockroom</span></div>
        </section>
      </div>
    </section>
  </main>;
}
