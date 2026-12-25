import { useState } from "react";
import { Trash2 } from "lucide-react";
import {
  action,
  flash,
  refresh,
  type Item,
  type ShellSnapshot,
} from "../api/api";
import { keysForDomains } from "../api/queryKeys";
import { IconButton } from "../components/Actions";
import { confirmChoice } from "../components/Decision";
import { Button } from "../components/ui/button";

export function DeleteRule({
  chat,
  data,
  rule,
  compact = false,
  disabled = false,
  dirty = false,
  deleted,
}: {
  chat: Item;
  data: ShellSnapshot;
  rule: Item;
  compact?: boolean;
  disabled?: boolean;
  dirty?: boolean;
  deleted?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const kind = rule.spec.parent === "root" ? "分支" : "规则";
  const label = `删除${kind}「${rule.title}」`;
  async function remove() {
    if (busy) return;
    setBusy(true);
    try {
      const confirmed = await confirmChoice(
        `删除后，这条${kind}及其全部子节点会一起移除，保留以往的执行记录。` +
          (rule.spec.phase === "before_action"
            ? "该权限检查将停止生效。"
            : "") +
          (dirty ? "本次编辑的草稿也会移除。" : ""),
        { title: `${label}？`, accept: "确认删除", destructive: true },
      );
      if (!confirmed) return;
      await action(chat.id, "rule.delete", {
        id: rule.id,
        expectedRevision: rule.revision,
      });
      deleted?.();
      flash(`已删除「${rule.title}」`);
    } catch {
      // The API shows the reason, e.g. a change while confirmation was open.
      void refresh(
        keysForDomains("automation", "botTree", "treeHistory", "treeCommits", "treeDiff"),
      );
    } finally {
      setBusy(false);
    }
  }
  const props = {
    disabled: busy || disabled,
    onClick: remove,
    className: compact ? "text-muted-foreground hover:text-destructive" : "red",
  };
  return compact ? (
    <IconButton {...props} label={label}>
      <Trash2 />
    </IconButton>
  ) : (
    <Button {...props} variant="ghost" size="sm">
      <Trash2 />
      删除{kind}
    </Button>
  );
}
