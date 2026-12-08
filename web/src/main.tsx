import { lazy, StrictMode, Suspense } from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/plus-jakarta-sans";
import App, { AppErrorBoundary } from "./App";
import "./styles.css";
import "./session-loader.css";

const InventoryTour = lazy(() => import("./InventoryTour"));
const inventoryTour = window.location.pathname.replace(/\/+$/, "") === "/inventory-tour";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppErrorBoundary>{inventoryTour ? <Suspense fallback={null}><InventoryTour /></Suspense> : <App />}</AppErrorBoundary>
  </StrictMode>,
);
