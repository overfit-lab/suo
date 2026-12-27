import * as React from "react";
import {
  Popover as SdkPopover,
  PopoverContent as SdkPopoverContent,
  PopoverDescription as SdkPopoverDescription,
  PopoverTitle as SdkPopoverTitle,
  PopoverTrigger as SdkPopoverTrigger,
} from "@ui-sdk/react/popover";
import { cn } from "@/lib/utils";

function Popover({ ...props }: React.ComponentProps<typeof SdkPopover>) {
  return <SdkPopover {...props} />;
}

function PopoverTrigger({
  asChild = false,
  children,
  ...props
}: Omit<React.ComponentProps<typeof SdkPopoverTrigger>, "render"> & {
  asChild?: boolean;
}) {
  if (asChild && React.isValidElement(children)) {
    return (
      <SdkPopoverTrigger
        data-suo-slot="popover-trigger"
        render={children}
        {...props}
      />
    );
  }
  return (
    <SdkPopoverTrigger data-suo-slot="popover-trigger" {...props}>
      {children}
    </SdkPopoverTrigger>
  );
}

function PopoverContent({
  className,
  align = "center",
  sideOffset = 4,
  ...props
}: Omit<React.ComponentProps<typeof SdkPopoverContent>, "className"> & {
  className?: string;
}) {
  return (
    <SdkPopoverContent
      data-suo-slot="popover-content"
      align={align}
      sideOffset={sideOffset}
      className={cn(
        "z-50 w-72 origin-(--transform-origin) rounded-md border bg-popover p-4 text-popover-foreground shadow-md outline-hidden transition-[opacity,transform] duration-150 data-starting-style:scale-96 data-starting-style:opacity-0 data-ending-style:scale-96 data-ending-style:opacity-0 motion-reduce:transition-none",
        className,
      )}
      {...props}
    />
  );
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-suo-slot="popover-header"
      className={cn("flex flex-col gap-1 text-sm", className)}
      {...props}
    />
  );
}

function PopoverTitle({
  className,
  ...props
}: Omit<React.ComponentProps<typeof SdkPopoverTitle>, "className"> & {
  className?: string;
}) {
  return (
    <SdkPopoverTitle
      data-suo-slot="popover-title"
      className={cn("font-medium", className)}
      {...props}
    />
  );
}

function PopoverDescription({
  className,
  ...props
}: Omit<React.ComponentProps<typeof SdkPopoverDescription>, "className"> & {
  className?: string;
}) {
  return (
    <SdkPopoverDescription
      data-suo-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverDescription,
};
