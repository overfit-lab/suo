import { Tabs, TabsList, TabsTab, TabsPanel } from "@ui-sdk/react/tabs";
import type { ReactNode } from "react";

export function ViewTabs<T extends string>({
  label,
  value,
  options,
  change,
  children,
}: {
  label: string;
  value: T;
  options: Record<T, string>;
  change: (key: T) => void;
  children: ReactNode;
}) {
  const keys = Object.keys(options) as T[];
  return (
    <Tabs
      className="view-tabs"
      value={value}
      onValueChange={(next) => change(next as T)}
    >
      <TabsList className="tabs" aria-label={label}>
        {keys.map((key) => (
          <TabsTab key={key} value={key}>
            {options[key]}
          </TabsTab>
        ))}
      </TabsList>
      {keys.map((key) => (
        <TabsPanel key={key} value={key}>
          {value === key && children}
        </TabsPanel>
      ))}
    </Tabs>
  );
}
