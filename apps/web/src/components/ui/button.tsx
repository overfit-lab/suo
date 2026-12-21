import { Button as Action } from "@ui-sdk/react/button";
import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const styles = cva(
  "action-button inline-flex shrink-0 items-center justify-center gap-2 rounded-lg text-sm font-medium whitespace-nowrap disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        plain:
          "block shrink font-normal whitespace-normal text-left rounded-none",
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        destructive:
          "bg-(--danger-fill) text-white hover:bg-(--danger-fill)/90",
        outline: "border border-input bg-background hover:bg-accent",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/70",
        ghost: "hover:bg-accent",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        plain: "",
        default: "h-10 px-4 has-[>svg]:px-3.5",
        xs: "h-7 gap-1 rounded-md px-2 text-xs [&_svg]:size-3",
        sm: "h-8 gap-1.5 px-3 text-[13px] has-[>svg]:px-2.5",
        lg: "h-11 px-6",
        icon: "size-9",
        "icon-xs": "size-6 rounded-md [&_svg]:size-3",
        "icon-sm": "size-8",
        "icon-lg": "size-10",
      },
    },
  },
);

export function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: Omit<ComponentProps<typeof Action>, "className"> & {
  className?: string;
} & VariantProps<typeof styles>) {
  return (
    <Action
      pendingAnnouncement="处理中"
      data-suo-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(styles({ variant, size, className }))}
      {...props}
    />
  );
}
