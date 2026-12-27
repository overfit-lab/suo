import * as React from "react";
import {
  ScrollArea as SdkScrollArea,
  ScrollAreaContent,
  ScrollAreaScrollbar,
  ScrollAreaThumb,
  ScrollAreaViewport,
} from "@ui-sdk/react/scroll-area";
import { cn } from "@/lib/utils";

function ScrollArea({
  className,
  children,
  viewportProps,
  horizontal = false,
  ...props
}: Omit<React.ComponentProps<typeof SdkScrollArea>, "className"> & {
  className?: string;
  viewportProps?: Omit<
    React.ComponentProps<typeof ScrollAreaViewport>,
    "className"
  > & { className?: string };
  horizontal?: boolean;
}) {
  const { className: viewportClassName, ...restViewport } = viewportProps ?? {};
  return (
    <SdkScrollArea
      type="auto"
      data-suo-slot="scroll-area"
      className={cn("relative border-0 rounded-none", className)}
      {...props}
    >
      <ScrollAreaViewport
        {...restViewport}
        data-suo-slot="scroll-area-viewport"
        className={cn(
          "size-full rounded-[inherit] outline-none",
          viewportClassName,
        )}
      >
        <ScrollAreaContent className="p-0">{children}</ScrollAreaContent>
      </ScrollAreaViewport>
      <ScrollBar />
      {horizontal && <ScrollBar orientation="horizontal" />}
    </SdkScrollArea>
  );
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: Omit<React.ComponentProps<typeof ScrollAreaScrollbar>, "className"> & {
  className?: string;
}) {
  return (
    <ScrollAreaScrollbar
      data-suo-slot="scroll-area-scrollbar"
      orientation={orientation}
      className={cn("select-none", className)}
      {...props}
    >
      <ScrollAreaThumb
        data-suo-slot="scroll-area-thumb"
        className="rounded-full"
      />
    </ScrollAreaScrollbar>
  );
}

export { ScrollArea, ScrollBar };
