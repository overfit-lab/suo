import { Checkbox as Control, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Check } from "lucide-react";
import type { ComponentProps } from "react";

export function Checkbox(props: ComponentProps<typeof Control>) {
  return (
    <Control data-suo-slot="checkbox" {...props}>
      <CheckboxIndicator>
        <Check aria-hidden="true" />
      </CheckboxIndicator>
    </Control>
  );
}
