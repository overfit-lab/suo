import { Switch as Control, SwitchThumb } from "@ui-sdk/react/switch";
import type { ComponentProps } from "react";

export function Switch(props: ComponentProps<typeof Control>) {
  return (
    <Control data-suo-slot="switch" {...props}>
      <SwitchThumb />
    </Control>
  );
}
