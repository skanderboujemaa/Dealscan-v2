import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

// Phase 10 (maquettes) : coins arrondis modérés, violet en dégradé, ombre légère, zone tactile ≥ 44 px.
// Logique inchangée.
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[14px] text-sm font-semibold cursor-pointer transition-[transform,box-shadow,background-color,filter] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ds-violet disabled:pointer-events-none disabled:opacity-50 disabled:cursor-not-allowed [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-primary bg-ds-button text-primary-foreground shadow-[0_6px_16px_rgba(106,10,216,0.28)] hover:brightness-110 active:translate-y-[1px]",
        destructive:
          "bg-destructive text-destructive-foreground shadow-[0_4px_12px_rgba(200,36,63,0.22)] active:translate-y-[1px]",
        outline:
          "border border-border bg-card text-primary shadow-[var(--ds-shadow-step)] hover:bg-accent active:translate-y-[1px]",
        secondary:
          "border border-border bg-card text-foreground shadow-[var(--ds-shadow-step)] hover:bg-accent active:translate-y-[1px]",
        ghost: "hover:bg-accent hover:text-accent-foreground",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-12 px-5",
        sm: "h-11 px-4 text-sm",
        lg: "h-14 px-6 text-base",
        icon: "h-11 w-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
