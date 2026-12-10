import type { ComponentPropsWithRef } from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/utils";
import "./button.css";

const buttonVariants = cva("", {
  variants: {
    variant: {
      default: "button button-primary",
      primary: "button button-primary",
      secondary: "button button-secondary",
      outline: "button button-outline",
      ghost: "button button-ghost",
      destructive: "button button-destructive",
      link: "button button-link",
      unstyled: "",
    },
    size: {
      default: "",
      sm: "button-sm",
      lg: "button-lg",
      icon: "button-icon",
    },
  },
  defaultVariants: { variant: "default", size: "default" },
});

type ButtonProps = VariantProps<typeof buttonVariants> & (
  | (ComponentPropsWithRef<"button"> & { asChild?: false })
  | (Omit<ComponentPropsWithRef<typeof Slot>, "children"> & {
      asChild: true;
      children: React.ReactElement;
    })
);

export function Button(props: ButtonProps) {
  if (props.asChild) {
    const { asChild, className, variant, size, ...slotProps } = props;
    return <Slot data-slot="button" className={cn(buttonVariants({ variant, size }), className)} {...slotProps} />;
  }

  const { asChild, className, variant, size, ...buttonProps } = props;
  return <button data-slot="button" className={cn(buttonVariants({ variant, size }), className) || undefined} {...buttonProps} />;
}
