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
import { Button } from "@/components/ui/button";

function Dialog({ ...props }: React.ComponentProps<typeof SdkDialog>) {
  return <SdkDialog {...props} />;
}

function DialogTrigger({
  asChild = false,
  children,
  ...props
}: Omit<React.ComponentProps<typeof SdkDialogTrigger>, "render"> & {
  asChild?: boolean;
}) {
  if (asChild && React.isValidElement(children)) {
    return (
      <SdkDialogTrigger
        data-suo-slot="dialog-trigger"
        render={children}
        {...props}
      />
    );
  }
  return (
    <SdkDialogTrigger data-suo-slot="dialog-trigger" {...props}>
      {children}
    </SdkDialogTrigger>
  );
}

function DialogClose({
  asChild = false,
  children,
  ...props
}: Omit<React.ComponentProps<typeof SdkDialogClose>, "render"> & {
  asChild?: boolean;
}) {
  if (asChild && React.isValidElement(children)) {
    return (
      <SdkDialogClose
        data-suo-slot="dialog-close"
        render={children}
        {...props}
      />
    );
  }
  return (
    <SdkDialogClose data-suo-slot="dialog-close" {...props}>
      {children}
    </SdkDialogClose>
  );
}

function DialogOverlay({
  className,
  ...props
}: Omit<React.ComponentProps<typeof DialogBackdrop>, "className"> & {
  className?: string;
}) {
  return (
    <DialogBackdrop
      data-suo-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/50 transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: Omit<
  React.ComponentProps<typeof SdkDialogContent>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  showCloseButton?: boolean;
}) {
  return (
    <>
      <DialogOverlay />
      <SdkDialogContent
        data-suo-slot="dialog-content"
        className={cn(
          "fixed inset-0 z-50 m-auto grid h-fit w-full max-w-[calc(100%-2rem)] gap-4 rounded-lg border bg-background p-6 shadow-lg outline-none transition-[opacity,transform] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 sm:max-w-lg",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SdkDialogClose
            data-suo-slot="dialog-close"
            className="absolute top-4 right-4 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            <XIcon />
            <span className="sr-only">关闭</span>
          </SdkDialogClose>
        )}
      </SdkDialogContent>
    </>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-suo-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-center sm:text-left", className)}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
}) {
  return (
    <div
      data-suo-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogClose asChild>
          <Button variant="outline">关闭</Button>
        </DialogClose>
      )}
    </div>
  );
}

function DialogTitle({
  className,
  ...props
}: Omit<React.ComponentProps<typeof SdkDialogTitle>, "className"> & {
  className?: string;
}) {
  return (
    <SdkDialogTitle
      data-suo-slot="dialog-title"
      className={cn("text-lg leading-none font-semibold", className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: Omit<React.ComponentProps<typeof SdkDialogDescription>, "className"> & {
  className?: string;
}) {
  return (
    <SdkDialogDescription
      data-suo-slot="dialog-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogTitle,
  DialogTrigger,
};
