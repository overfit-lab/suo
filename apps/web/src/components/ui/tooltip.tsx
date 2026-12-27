import * as React from "react";
import {
  Tooltip as SdkTooltip,
  TooltipArrow,
  TooltipContent as SdkTooltipContent,
  TooltipTrigger as SdkTooltipTrigger,
} from "@ui-sdk/react/tooltip";
import { cn } from "@/lib/utils";

function Tooltip({ ...props }: React.ComponentProps<typeof SdkTooltip>) {
  return <SdkTooltip {...props} />;
}

function TooltipTrigger({
  asChild = false,
  children,
  ...props
}: Omit<React.ComponentProps<typeof SdkTooltipTrigger>, "render" | "children"> & {
  asChild?: boolean;
  children?: React.ReactNode;
}) {
  if (asChild && React.isValidElement(children)) {
    return (
      <SdkTooltipTrigger
        data-suo-slot="tooltip-trigger"
        render={children}
        {...props}
      />
    );
  }
  return (
    <SdkTooltipTrigger data-suo-slot="tooltip-trigger" {...props}>
      {children}
    </SdkTooltipTrigger>
  );
}

function TooltipContent({
  className,
  sideOffset = 6,
  children,
  ...props
}: Omit<
  React.ComponentProps<typeof SdkTooltipContent>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <SdkTooltipContent
      data-suo-slot="tooltip-content"
      sideOffset={sideOffset}
      className={cn(
        "z-50 w-fit rounded-md bg-foreground px-2.5 py-1.5 text-xs text-balance text-background shadow-sm transition-[opacity,transform] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none",
        className,
      )}
      {...props}
    >
      {children}
      <TooltipArrow className="fill-foreground" />
    </SdkTooltipContent>
  );
}

export { Tooltip, TooltipTrigger, TooltipContent };
