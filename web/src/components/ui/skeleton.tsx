import type { ComponentPropsWithoutRef } from "react";
import { cn } from "../../lib/utils";
import "./skeleton.css";

export function Skeleton({ className, ...props }: ComponentPropsWithoutRef<"span">) {
  return <span {...props} data-slot="skeleton" aria-hidden="true" className={cn("ui-skeleton", className)} />;
}

type Layout = "table" | "list" | "form" | "plan" | "chart";

type ContentSkeletonProps = {
  label: string;
  layout?: Layout;
  rows?: number;
};

export function ContentSkeleton({ label, layout = "table", rows = 4 }: ContentSkeletonProps) {
  return <div className={`ui-loading ui-loading--${layout}`} role="status">
    <span className="sr-only">{label}</span>
    {layout === "plan" && <Skeleton className="ui-loading-plan-summary" />}
    <div className="ui-loading-rows" aria-hidden="true">
      {Array.from({ length: layout === "chart" ? 8 : rows }, (_, index) =>
        layout === "chart"
          ? <Skeleton key={index} style={{ height: `${30 + (index * 23) % 60}%` }} />
          : <div className="ui-loading-row" key={index}>
            <Skeleton className="ui-loading-lead" />
            <Skeleton className="ui-loading-middle" />
            <Skeleton className="ui-loading-end" />
          </div>,
      )}
    </div>
  </div>;
}

export function WorkspaceSkeleton({ label = "Loading workspace" }: { label?: string }) {
  return <main className="ui-workspace-loading" role="status">
    <span className="sr-only">{label}</span>
    <div className="ui-workspace-loading-sidebar" aria-hidden="true">
      <Skeleton className="ui-workspace-loading-brand" />
      {Array.from({ length: 7 }, (_, index) => <Skeleton key={index} />)}
    </div>
    <div className="ui-workspace-loading-main" aria-hidden="true">
      <div className="ui-workspace-loading-bar"><Skeleton /><Skeleton /></div>
      <div className="ui-workspace-loading-content">
        <Skeleton className="ui-workspace-loading-title" />
        <Skeleton className="ui-workspace-loading-subtitle" />
        <div className="ui-workspace-loading-cards"><Skeleton /><Skeleton /><Skeleton /></div>
        <Skeleton className="ui-workspace-loading-panel" />
      </div>
    </div>
  </main>;
}
