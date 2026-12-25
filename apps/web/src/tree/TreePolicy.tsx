import { useState } from "react";
import { ArrowDown, ArrowUp, FolderInput, Ungroup } from "lucide-react";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import type { TreeEdit } from "../../../../packages/contracts/tree.ts";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { nodeKinds } from "./treeKinds";
import type { TreeItem } from "./treeModel";
import type { TreeEditor } from "./useTreeEditor";
import { nodeLimits } from "./treeNodeModel.ts";

type Wrap = Extract<TreeEdit, { op: "wrap" }>;

const wrapTypes: readonly Wrap["type"][] = [
  "selector",
  "sequence",
  "parallel",
  "cooldown",
];

function isWrapType(value: string): value is Wrap["type"] {
  return wrapTypes.some((type) => type === value);
}

export function TreePolicy({
  editor,
  item,
}: {
  editor: TreeEditor;
  item: TreeItem;
}) {
  const entry = item.entry!;
  const [type, choose] = useState<Wrap["type"]>("selector");
  const [title, name] = useState("");
  const [seconds, time] = useState("60");
  const parent = editor.model.byId.get(item.parent!)!;
  const siblings = parent?.children?.filter((child) => child.entry) ?? [];
  const position = siblings.indexOf(item);
  const targets = siblings.filter(
    (other) =>
      other !== item && other.entry?.wrapper && other.type !== "cooldown",
  );
  const canUp =
    position > 0 &&
    !siblings[position - 1]?.entry?.locked &&
    !siblings[position - 1]?.entry?.lockedPosition;
  const canDown =
    position >= 0 &&
    position < siblings.length - 1 &&
    !siblings[position + 1]?.entry?.locked &&
    !siblings[position + 1]?.entry?.lockedPosition;
  const move = (target: TreeItem, index: number) =>
    editor.policy({ op: "move", parent: target.id, index });
  const cooldownSeconds = Number(seconds);
  const validSeconds =
    type !== "cooldown" ||
    (Number.isInteger(cooldownSeconds) &&
      cooldownSeconds >= nodeLimits.secondsMin &&
      cooldownSeconds <= nodeLimits.secondsMax);

  return (
    <div className="bt-policy-stack" data-suo-slot="tree-policy">
      {(canUp || canDown || targets.length > 0 || entry.wrapper || (parent?.entry?.wrapper && siblings.length > 1)) && (
        <section className="bt-section">
          <h3>位置与分组</h3>
          <div className="bt-action-grid">
            {canUp && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => move(parent, position - 1)}
              >
                <ArrowUp size={13} aria-hidden="true" />
                上移
              </Button>
            )}
            {canDown && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => move(parent, position + 1)}
              >
                <ArrowDown size={13} aria-hidden="true" />
                下移
              </Button>
            )}
            {targets.map((target) => (
              <Button
                key={target.id}
                size="sm"
                variant="outline"
                onClick={() => move(target, target.children?.length ?? 0)}
              >
                <FolderInput size={13} aria-hidden="true" />
                移入「{target.title}」
              </Button>
            ))}
            {parent?.entry?.wrapper && siblings.length > 1 && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  const target = editor.model.byId.get(parent.parent!)!;
                  void move(
                    target,
                    target.children!.filter((n) => n.entry).indexOf(parent) + 1,
                  );
                }}
              >
                移到上一层
              </Button>
            )}
            {entry.wrapper && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => editor.policy({ op: "unwrap" })}
              >
                <Ungroup size={13} aria-hidden="true" />
                解散组合
              </Button>
            )}
          </div>
        </section>
      )}

      <section className="bt-section">
        <h3>包裹为上级组合</h3>
        <SegmentedControl
          className="bt-segmented bt-segmented-compact"
          aria-label="组合类型"
          value={type}
          onValueChange={(next) => {
            if (next && isWrapType(next)) choose(next);
          }}
        >
          <SegmentedControlIndicator className="bt-segmented-indicator" />
          {wrapTypes.map((key) => (
            <SegmentedControlItem
              key={key}
              value={key}
              className="bt-segmented-item"
            >
              {nodeKinds[key].name.replace("执行", "").replace("时间", "")}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <div className="bt-inline-create">
          <Input
            aria-label="组合名称"
            maxLength={80}
            placeholder="输入新组合名称…"
            value={title}
            onValueChange={name}
          />
          <Button
            size="sm"
            disabled={!title.trim() || !validSeconds}
            onClick={() => {
              if (!validSeconds) return;
              void editor.policy({
                op: "wrap",
                type,
                title,
                seconds: type === "cooldown" ? cooldownSeconds : undefined,
              });
            }}
          >
            包裹
          </Button>
        </div>
        {type === "cooldown" && (
          <Label>
            冷却秒数
            <Input
              type="number"
              min={nodeLimits.secondsMin}
              max={nodeLimits.secondsMax}
              value={seconds}
              onValueChange={time}
            />
          </Label>
        )}
      </section>
    </div>
  );
}
