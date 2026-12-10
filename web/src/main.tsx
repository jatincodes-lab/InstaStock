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

const InventoryTour = lazy(() => import("./InventoryTour"));
const WorkspaceDemo = lazy(() => import("./WorkspaceDemo"));
const path = window.location.pathname.replace(/\/+$/, "");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppErrorBoundary>
      {path === "/demo" ? <Suspense fallback={<WorkspaceSkeleton label="Loading demo workspace" />}><WorkspaceDemo /></Suspense>
        : path === "/inventory-tour" ? <Suspense fallback={<WorkspaceSkeleton label="Loading inventory tour" />}><InventoryTour /></Suspense>
        : path === "/super-admin" ? <PlatformAdmin /> : <App />}
      <Analytics />
    </AppErrorBoundary>
  </StrictMode>,
);
