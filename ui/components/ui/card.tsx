import * as React from "react";
import { cn } from "../../lib/utils";

// Premium card surface — subtle gradient + layered shadow + soft
// 1px-highlight border. Defined globally via the .card-premium
// utility in index.css so every <Card> in the tree gets the lift
// without touching call-sites.
//
// The `tone` prop tints the border + background with a status color
// so accent-callout cards (StrictModeBanner, SmartAssistant, staged-
// bundle banner, etc.) no longer need bespoke inline `style` blocks
// with color-mix() indirection. Tones:
//   purple   — brand accent (AI suggestion, "matrix says")
//   pass     — success / all-clear
//   warning  — attention / partial (yellow)
//   fail     — error / block  (red)
//   info     — informational blue
//   brand    — hero-gradient (opinionated marketing accent)
export type CardTone = "purple" | "pass" | "warning" | "fail" | "info" | "brand";

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Adds a subtle hover lift + border-tint transition. */
  interactive?: boolean;
  /** Accent tint for callout-style cards. See CardTone above. */
  tone?: CardTone;
}

const TONE_CLASSES: Record<CardTone, string> = {
  purple:  "border-status-purple/30 bg-status-purple/5",
  pass:    "border-status-pass/30 bg-status-pass/5",
  warning: "border-status-warning/30 bg-status-warning/5",
  fail:    "border-status-fail/30 bg-status-fail/5",
  info:    "border-status-info/30 bg-status-info/5",
  brand:   "border-status-purple/25 bg-hero-gradient",
};

export const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, interactive, tone, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        "rounded-lg card-premium text-card-foreground",
        interactive && "card-premium-hoverable cursor-pointer",
        tone && TONE_CLASSES[tone],
        className
      )}
      {...props}
    />
  )
);
Card.displayName = "Card";

export const CardHeader = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("flex flex-col gap-1 p-5", className)} {...props} />
  )
);
CardHeader.displayName = "CardHeader";

export const CardTitle = React.forwardRef<
  HTMLHeadingElement,
  React.HTMLAttributes<HTMLHeadingElement>
>(({ className, ...props }, ref) => (
  <h3 ref={ref} className={cn("text-base font-semibold leading-none tracking-tight", className)} {...props} />
));
CardTitle.displayName = "CardTitle";

export const CardDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(({ className, ...props }, ref) => (
  <p ref={ref} className={cn("text-sm text-muted-foreground", className)} {...props} />
));
CardDescription.displayName = "CardDescription";

export const CardContent = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("px-5 pb-5", className)} {...props} />
  )
);
CardContent.displayName = "CardContent";

export const CardFooter = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("flex items-center px-5 pb-5", className)} {...props} />
  )
);
CardFooter.displayName = "CardFooter";
