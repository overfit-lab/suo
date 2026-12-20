import {
  Collapsible as Root,
  CollapsibleTrigger as Trigger,
  CollapsiblePanel,
} from "@ui-sdk/react/collapsible";
import type { ComponentProps } from "react";

export function Collapsible(props: ComponentProps<typeof Root>) {
  return <Root data-suo-slot="collapsible" {...props} />;
}
export function CollapsibleTrigger(props: ComponentProps<typeof Trigger>) {
  return <Trigger data-suo-slot="collapsible-trigger" {...props} />;
}
export function CollapsibleContent(
  props: ComponentProps<typeof CollapsiblePanel>,
) {
  return <CollapsiblePanel data-suo-slot="collapsible-content" {...props} />;
}
