import type { ComponentPropsWithoutRef } from "react";
import { cn } from "../../lib/utils";

type SidebarProps = ComponentPropsWithoutRef<"aside"> & {
  collapsed?: boolean;
  mobileOpen?: boolean;
};

export function Sidebar({ className, collapsed = false, mobileOpen = false, ...props }: SidebarProps) {
  return <aside
    data-slot="sidebar"
    data-state={collapsed ? "collapsed" : "expanded"}
    data-collapsible={collapsed ? "icon" : "none"}
    className={cn("sidebar", className)}
    {...props}
    data-mobile-open={mobileOpen ? "true" : "false"}
  />;
}

export function SidebarHeader(props: ComponentPropsWithoutRef<"div">) {
  return <div data-slot="sidebar-header" {...props} />;
}

export function SidebarContent(props: ComponentPropsWithoutRef<"div">) {
  return <div data-slot="sidebar-content" {...props} />;
}

export function SidebarFooter(props: ComponentPropsWithoutRef<"div">) {
  return <div data-slot="sidebar-footer" {...props} />;
}
