import { Input as Control } from "@ui-sdk/react/input";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Input({ className, ...props }: ComponentProps<typeof Control>) {
  return (
    <Control
      data-suo-slot="input"
      className={cn("field h-10", className)}
      {...props}
    />
  );
}
