import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/utils";

// Premium-feel base: coordinated transitions on transform + colors +
// shadow, sharp ease-out for tap feel, gentle press scale, brighter
// focus ring. Disabled override prevents the press scale on a disabled
// click (looks broken otherwise). See ui/lib/interaction.ts +
// ui/index.css `--ease-snap` / `--dur-fast` for the tokens.
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium " +
  "cursor-pointer select-none " +
  "transition-[transform,background-color,box-shadow,opacity] duration-150 ease-out " +
  "active:scale-[0.96] " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-status-purple/40 focus-visible:ring-offset-2 focus-visible:ring-offset-background " +
  "disabled:pointer-events-none disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100",
  {
    variants: {
      variant: {
        primary: "bg-primary text-primary-foreground shadow-sm hover:opacity-90 hover:shadow-md",
        // Brand gradient — violet → fuchsia. Use this for the
        // marquee primary action on each module (Deploy, Approve,
        // Generate, etc.). Carries its own gradient + drop shadow
        // so it stands out from the neutral primary even on dark
        // backgrounds.
        brand:
          "text-white hover:brightness-110 active:brightness-95 " +
          "[background:linear-gradient(135deg,var(--brand-violet)_0%,var(--brand-fuchsia)_100%)] " +
          "[box-shadow:0_6px_18px_-6px_color-mix(in_oklab,var(--brand-violet)_55%,transparent)] " +
          "hover:[box-shadow:0_8px_22px_-6px_color-mix(in_oklab,var(--brand-violet)_70%,transparent)]",
        secondary: "bg-secondary text-secondary-foreground hover:bg-accent",
        outline: "border border-border bg-background hover:bg-accent hover:border-status-purple/40",
        ghost: "hover:bg-accent",
        destructive: "bg-destructive text-destructive-foreground shadow-sm hover:opacity-90 hover:shadow-md",
      },
      size: {
        sm: "h-8 px-3 text-xs",
        md: "h-9 px-4",
        lg: "h-11 px-6 text-base",
        icon: "h-9 w-9",
      },
    },
    defaultVariants: { variant: "primary", size: "md" },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => (
    <button ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  )
);
Button.displayName = "Button";
