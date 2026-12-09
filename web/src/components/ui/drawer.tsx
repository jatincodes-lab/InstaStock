import type { ComponentPropsWithoutRef, HTMLAttributes } from "react";
import { Drawer as DrawerPrimitive } from "vaul";
import { cn } from "../../lib/utils";
import "./drawer.css";

export const Drawer = DrawerPrimitive.Root;
export const DrawerTrigger = DrawerPrimitive.Trigger;
export const DrawerClose = DrawerPrimitive.Close;
export const DrawerPortal = DrawerPrimitive.Portal;

export function DrawerOverlay({ className, ...props }: ComponentPropsWithoutRef<typeof DrawerPrimitive.Overlay>) {
  return <DrawerPrimitive.Overlay data-slot="drawer-overlay" className={cn("ui-drawer-overlay", className)} {...props} />;
}

export function DrawerContent({ className, children, ...props }: ComponentPropsWithoutRef<typeof DrawerPrimitive.Content>) {
  return <DrawerPortal>
    <DrawerOverlay />
    <DrawerPrimitive.Content data-slot="drawer-content" className={cn("ui-drawer-content", className)} {...props}>{children}</DrawerPrimitive.Content>
  </DrawerPortal>;
}

export function DrawerHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div data-slot="drawer-header" className={cn("ui-drawer-header", className)} {...props} />;
}

export function DrawerFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div data-slot="drawer-footer" className={cn("ui-drawer-footer", className)} {...props} />;
}

export function DrawerTitle({ className, ...props }: ComponentPropsWithoutRef<typeof DrawerPrimitive.Title>) {
  return <DrawerPrimitive.Title data-slot="drawer-title" className={cn("ui-drawer-title", className)} {...props} />;
}

export function DrawerDescription({ className, ...props }: ComponentPropsWithoutRef<typeof DrawerPrimitive.Description>) {
  return <DrawerPrimitive.Description data-slot="drawer-description" className={cn("ui-drawer-description", className)} {...props} />;
}
