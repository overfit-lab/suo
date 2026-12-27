import * as React from "react";
import {
  Dialog as SdkDialog,
  DialogBackdrop,
  DialogClose as SdkDialogClose,
  DialogContent as SdkDialogContent,
  DialogDescription as SdkDialogDescription,
  DialogTitle as SdkDialogTitle,
  DialogTrigger as SdkDialogTrigger,
} from "@ui-sdk/react/dialog";
import { XIcon } from "lucide-react";
import { cn } from "@/lib/utils";

function Sheet({ ...props }: React.ComponentProps<typeof SdkDialog>) {
  return <SdkDialog {...props} />;
}

function SheetTrigger({
  asChild = false,
  children,
  ...props
}: Omit<React.ComponentProps<typeof SdkDialogTrigger>, "render"> & {
  asChild?: boolean;
}) {
  if (asChild && React.isValidElement(children)) {
    return (
      <SdkDialogTrigger
        data-suo-slot="sheet-trigger"
        render={children}
        {...props}
      />
    );
  }
  return (
    <SdkDialogTrigger data-suo-slot="sheet-trigger" {...props}>
      {children}
    </SdkDialogTrigger>
  );
}

function SheetClose({
  ...props
}: React.ComponentProps<typeof SdkDialogClose>) {
  return <SdkDialogClose data-suo-slot="sheet-close" {...props} />;
}

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  ...props
}: Omit<
  React.ComponentProps<typeof SdkDialogContent>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  showCloseButton?: boolean;
}) {
  return (
    <>
      <DialogBackdrop
        data-suo-slot="sheet-overlay"
        className="fixed inset-0 z-50 bg-black/50 transition-opacity duration-200 data-starting-style:opacity-0 data-ending-style:opacity-0"
      />
      <SdkDialogContent
        data-suo-slot="sheet-content"
        className={cn(
          "fixed z-50 m-0 flex max-h-none flex-col gap-4 rounded-none border-0 bg-background p-0 shadow-lg transition-[transform,opacity] duration-200 ease-out",
          side === "right" &&
            "inset-y-0 right-0 left-auto h-dvh w-3/4 border-l sm:max-w-sm data-starting-style:translate-x-full data-ending-style:translate-x-full",
          side === "left" &&
            "inset-y-0 left-0 right-auto h-dvh w-3/4 border-r sm:max-w-sm data-starting-style:-translate-x-full data-ending-style:-translate-x-full",
          side === "top" &&
            "inset-x-0 top-0 bottom-auto h-auto w-full border-b data-starting-style:-translate-y-full data-ending-style:-translate-y-full",
          side === "bottom" &&
            "inset-x-0 bottom-0 top-auto h-auto w-full border-t data-starting-style:translate-y-full data-ending-style:translate-y-full",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SdkDialogClose className="absolute top-4 right-4 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none">
            <XIcon className="size-4" />
            <span className="sr-only">关闭</span>
          </SdkDialogClose>
        )}
      </SdkDialogContent>
    </>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-suo-slot="sheet-header"
      className={cn("flex flex-col gap-1.5 p-4", className)}
      {...props}
    />
  );
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-suo-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  );
}

function SheetTitle({
  className,
  ...props
}: Omit<React.ComponentProps<typeof SdkDialogTitle>, "className"> & {
  className?: string;
}) {
  return (
    <SdkDialogTitle
      data-suo-slot="sheet-title"
      className={cn("font-semibold text-foreground", className)}
      {...props}
    />
  );
}

function SheetDescription({
  className,
  ...props
}: Omit<React.ComponentProps<typeof SdkDialogDescription>, "className"> & {
  className?: string;
}) {
  return (
    <SdkDialogDescription
      data-suo-slot="sheet-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
