import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

// Phase 9 (Direction B) : pilules, ombre « marche », zone tactile ≥ 44 px. Logique inchangée.
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full text-sm font-semibold cursor-pointer transition-[transform,box-shadow,background-color] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ds-violet disabled:pointer-events-none disabled:opacity-50 disabled:cursor-not-allowed [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-[0_6px_0_var(--ds-violet-dark)] hover:bg-[var(--ds-violet-light)] active:translate-y-[3px] active:shadow-[0_3px_0_var(--ds-violet-dark)] mb-[6px]",
        destructive:
          "bg-destructive text-destructive-foreground shadow-[0_5px_0_#8f1a2e] active:translate-y-[3px] active:shadow-[0_2px_0_#8f1a2e] mb-[5px]",
        outline:
          "border-2 border-primary bg-card text-primary hover:bg-accent active:translate-y-[2px]",
        secondary:
          "bg-ds-yellow text-ds-ink shadow-[0_5px_0_var(--ds-yellow-dark)] hover:brightness-105 active:translate-y-[3px] active:shadow-[0_2px_0_var(--ds-yellow-dark)] mb-[5px]",
        ghost: "hover:bg-accent hover:text-accent-foreground",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-12 px-5",
        sm: "h-11 px-4 text-sm",
        lg: "h-[58px] px-8 text-base",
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
