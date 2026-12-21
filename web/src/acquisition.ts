import { track } from "@vercel/analytics";

const sources = ["chatgpt.com", "perplexity.ai", "gemini.google.com", "copilot.microsoft.com", "claude.ai", "google.com", "google.co.in", "bing.com"];

export function recordAcquisition() {
  const url = new URL(location.href);
  const referrer = document.referrer ? new URL(document.referrer).hostname : "";
  const campaign = url.searchParams.get("utm_source")?.toLowerCase();
  const source = sources.find(host => campaign === host || referrer === host || referrer.endsWith("." + host));
  if (url.hostname === "app.stockspace.in") {
    if (url.pathname === "/signup") {
      try { sessionStorage.setItem("signupSource", source ?? "other"); } catch { /* Storage may be disabled. */ }
    }
    return;
  }
  if (url.hostname !== "www.stockspace.in") return;
  if (source) track("Search referral", { source });
  const controller = new AbortController();
  document.querySelectorAll<HTMLAnchorElement>('a[href^="https://app.stockspace.in/signup"]').forEach(link => {
    if (source) {
      const destination = new URL(link.href);
      destination.searchParams.set("utm_source", source);
      link.href = destination.href;
    }
    link.addEventListener("click", () => track("Signup click", { source: source ?? "other" }), { signal: controller.signal });
  });
  return () => controller.abort();
}

export function recordSignup() {
  try {
    const source = sessionStorage.getItem("signupSource");
    sessionStorage.removeItem("signupSource");
    track("Signup completed", { source: source && sources.includes(source) ? source : "other" });
  } catch { /* Analytics must never interrupt account creation. */ }
}
