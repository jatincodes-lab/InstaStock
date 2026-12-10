import { WorkspaceSkeleton } from "./components/ui/skeleton";
import { lazy, StrictMode, Suspense } from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/plus-jakarta-sans";
import App, { AppErrorBoundary } from "./App";
import PlatformAdmin from "./PlatformAdmin";
import "./styles.css";
import "./session-loader.css";

const InventoryTour = lazy(() => import("./InventoryTour"));
const inventoryTour = window.location.pathname.replace(/\/+$/, "") === "/inventory-tour";
const platformAdmin = window.location.pathname.replace(/\/+$/, "") === "/super-admin";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppErrorBoundary>{inventoryTour ? <Suspense fallback={<WorkspaceSkeleton label="Loading inventory tour" />}><InventoryTour /></Suspense> : platformAdmin ? <PlatformAdmin /> : <App />}</AppErrorBoundary>
  </StrictMode>,
);
