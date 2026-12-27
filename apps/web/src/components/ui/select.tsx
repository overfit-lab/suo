import * as React from "react";
import {
  Select as SdkSelect,
  SelectContent as SdkSelectContent,
  SelectGroup as SdkSelectGroup,
  SelectGroupLabel,
  SelectItem as SdkSelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectSeparator as SdkSelectSeparator,
  SelectTrigger as SdkSelectTrigger,
  SelectValue as SdkSelectValue,
} from "@ui-sdk/react/select";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { cn } from "@/lib/utils";

function Select({
  value,
  onValueChange,
  disabled,
  placeholder,
  children,
}: {
  value?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  children?: React.ReactNode;
}) {
  return (
    <SdkSelect
      value={value ?? null}
      disabled={disabled}
      placeholder={placeholder}
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange?.(next);
      }}
    >
      {children}
    </SdkSelect>
  );
}

function SelectGroup({
  ...props
}: React.ComponentProps<typeof SdkSelectGroup>) {
  return <SdkSelectGroup data-suo-slot="select-group" {...props} />;
}

function SelectValue({
  className,
  ...props
}: Omit<React.ComponentProps<typeof SdkSelectValue>, "className"> & {
  className?: string;
}) {
  return (
    <SdkSelectValue
      data-suo-slot="select-value"
      className={cn(className)}
      {...props}
    />
  );
}

function SelectTrigger({
  className,
  size = "default",
  children,
  ...props
}: Omit<
  React.ComponentProps<typeof SdkSelectTrigger>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  size?: "sm" | "default";
}) {
  return (
    <SdkSelectTrigger
      data-suo-slot="select-trigger"
      data-size={size}
      className={cn(
        "flex w-fit items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 data-[placeholder]:text-muted-foreground data-[size=default]:h-9 data-[size=sm]:h-8 *:data-[suo-slot=select-value]:line-clamp-1 *:data-[suo-slot=select-value]:flex *:data-[suo-slot=select-value]:items-center *:data-[suo-slot=select-value]:gap-2 dark:bg-input/30 dark:hover:bg-input/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronDownIcon className="size-4 opacity-50" aria-hidden="true" />
    </SdkSelectTrigger>
  );
}

function SelectContent({
  className,
  children,
  align = "center",
  sideOffset = 4,
  ...props
}: Omit<React.ComponentProps<typeof SdkSelectContent>, "className"> & {
  className?: string;
  position?: "popper" | "item-aligned";
}) {
  return (
    <SdkSelectContent
      data-suo-slot="select-content"
      align={align}
      sideOffset={sideOffset}
      className={cn(
        "z-50 max-h-(--available-height) min-w-[max(8rem,var(--anchor-width))] origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md transition-[opacity,transform] duration-150 data-starting-style:scale-96 data-starting-style:opacity-0 data-ending-style:scale-96 data-ending-style:opacity-0 motion-reduce:transition-none",
        className,
      )}
      {...props}
    >
      {children}
    </SdkSelectContent>
  );
}

function SelectLabel({
  className,
  ...props
}: Omit<React.ComponentProps<typeof SelectGroupLabel>, "className"> & {
  className?: string;
}) {
  return (
    <SelectGroupLabel
      data-suo-slot="select-label"
      className={cn("px-2 py-1.5 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

function SelectItem({
  className,
  children,
  ...props
}: Omit<
  React.ComponentProps<typeof SdkSelectItem>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <SdkSelectItem
      data-suo-slot="select-item"
      className={cn(
        "relative flex w-full cursor-default items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm outline-hidden select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
        className,
      )}
      {...props}
    >
      <span
        data-suo-slot="select-item-indicator"
        className="absolute right-2 flex size-3.5 items-center justify-center"
      >
        <SelectItemIndicator>
          <CheckIcon className="size-4" />
        </SelectItemIndicator>
      </span>
      <SelectItemText>{children}</SelectItemText>
    </SdkSelectItem>
  );
}

function SelectSeparator({
  className,
  ...props
}: Omit<React.ComponentProps<typeof SdkSelectSeparator>, "className"> & {
  className?: string;
}) {
  return (
    <SdkSelectSeparator
      data-suo-slot="select-separator"
      className={cn("pointer-events-none -mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
};
