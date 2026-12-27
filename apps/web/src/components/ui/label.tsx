import type { ComponentProps } from "react";
import { Label as SdkLabel } from "@ui-sdk/react/label";
import { cn } from "@/lib/utils";

function Label({
  className,
  ...props
}: Omit<ComponentProps<typeof SdkLabel>, "className"> & {
  className?: string;
}) {
  return (
    <SdkLabel
      data-suo-slot="label"
      className={cn(
        "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { Label };
