/// <reference types="vite/client" />
import { WorkspaceSkeleton } from "./components/ui/skeleton";
import { lazy, StrictMode, Suspense } from "react";
import ReactDOM from "react-dom/client";
import { Analytics } from "@vercel/analytics/react";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/plus-jakarta-sans";
import App, { AppErrorBoundary } from "./App";
import PlatformAdmin from "./PlatformAdmin";
import "./styles.css";
import "./session-loader.css";
import { recordAcquisition } from "./acquisition";
import { guides } from "./search-pages";
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch((error) => console.warn("StockSpace offline setup failed", error));
  });
}
const GuidePage = lazy(() => import("./GuidePage"));

const InventoryTour = lazy(() => import("./InventoryTour"));
const WorkspaceDemo = lazy(() => import("./WorkspaceDemo"));
if (location.hostname === "app.stockspace.in") recordAcquisition();
const path = window.location.pathname.replace(/\/+$/, "");
const guide = guides.find(page => "/" + page.slug === path);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppErrorBoundary>
      <Analytics />
      {guide ? <Suspense fallback={null}><link rel="stylesheet" href="/guide.css"/><GuidePage guide={guide}/></Suspense>
        : path === "/demo" ? <Suspense fallback={<WorkspaceSkeleton label="Loading demo workspace" />}><WorkspaceDemo /></Suspense>
        : path === "/inventory-tour" ? <Suspense fallback={<WorkspaceSkeleton label="Loading inventory tour" />}><InventoryTour /></Suspense>
        : path === "/super-admin" ? <PlatformAdmin /> : <App />}
    </AppErrorBoundary>
  </StrictMode>,
);
