import type { HTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/utils";

const alertStyles = cva("ui-alert", {
  variants: {
    variant: {
      default: "ui-alert-default",
      warning: "ui-alert-warning",
    },
  },
  defaultVariants: { variant: "default" },
});

type AlertProps = HTMLAttributes<HTMLDivElement> & VariantProps<typeof alertStyles>;

export function Alert({ className, variant, ...props }: AlertProps) {
  return <div data-slot="alert" role="alert" className={cn(alertStyles({ variant }), className)} {...props} />;
}

export function AlertTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return <h3 data-slot="alert-title" className={cn("ui-alert-title", className)} {...props} />;
}

export function AlertDescription({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div data-slot="alert-description" className={cn("ui-alert-description", className)} {...props} />;
}
