import { Textarea as Control } from "@ui-sdk/react/textarea";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Textarea({
  className,
  ...props
}: ComponentProps<typeof Control>) {
  return (
    <Control
      data-suo-slot="textarea"
      className={cn("field min-h-20 py-2.5", className)}
      {...props}
    />
  );
}
