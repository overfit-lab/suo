import { ChevronUp } from "lucide-react";
import { Button } from "../components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover";
import { nodeCategories, nodeKinds, type NodeCategory } from "./treeKinds";

export function TreeNodeIcon({
  type,
  size,
  centered = false,
}: {
  type: string;
  size: number;
  centered?: boolean;
}) {
  const Icon = nodeKinds[type].icon;
  const offset = centered ? -size / 2 : undefined;
  const icon = (
    <Icon
      data-suo-slot="tree-node-icon"
      aria-hidden="true"
      x={offset}
      y={offset}
      size={size}
    />
  );
  return centered ? icon : <span data-suo-slot="tree-symbol">{icon}</span>;
}

export function TreeNodeShape({
  category,
  radius = 21,
}: {
  category: NodeCategory;
  radius?: number;
}) {
  switch (category) {
    case "branch":
      return <circle className="bt-core" r={radius} />;
    case "condition":
      return (
        <rect
          className="bt-core"
          x="-16"
          y="-16"
          width="32"
          height="32"
          rx="4"
          transform="rotate(45)"
        />
      );
    case "modifier":
      return <path className="bt-core" d="M-12 -19H12L23 0L12 19H-12L-23 0Z" />;
    case "action":
      return (
        <rect
          className="bt-core"
          x="-20"
          y="-20"
          width="40"
          height="40"
          rx="12"
        />
      );
  }
}

const actions = Object.entries(nodeKinds).filter(
  ([, kind]) => kind.category === "action",
);

function LegendShape({
  category,
  tone,
}: {
  category: NodeCategory;
  tone: string;
}) {
  return (
    <svg
      data-suo-slot="tree-legend-symbol"
      data-suo-tree-tone={tone}
      width="13"
      height="13"
      viewBox="-27 -27 54 54"
      aria-hidden="true"
    >
      <TreeNodeShape category={category} />
    </svg>
  );
}

export function TreeLegend() {
  return (
    <div className="bt-legend" role="group" aria-label="节点类别">
      {nodeCategories.map(({ id, name }) =>
        id === "action" ? (
          <Popover key={id}>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="xs" aria-label="动作图例">
                <LegendShape category={id} tone="agent" />
                {name}
                <ChevronUp />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              aria-label="动作图例"
              side="top"
              align="start"
              sideOffset={8}
            >
              <ul data-suo-slot="tree-action-legend">
                {actions.map(([type, kind]) => (
                  <li key={type} data-suo-tree-tone={kind.tone}>
                    <TreeNodeIcon type={type} size={16} />
                    {kind.name}
                  </li>
                ))}
              </ul>
            </PopoverContent>
          </Popover>
        ) : (
          <span key={id}>
            <LegendShape category={id} tone={id} />
            {name}
          </span>
        ),
      )}
    </div>
  );
}
