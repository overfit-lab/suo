import { Trash2 } from "lucide-react";
import { refresh, type Item } from "./api";
import type { ConfigurationState } from "./useConfiguration";
import { Button } from "./components/ui/button";
import { confirmChoice } from "./components/Decision";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./components/ui/select";

export function SkillToolbar({
  state,
  versions,
  selected,
  choose,
}: {
  state: ConfigurationState;
  versions: Item[];
  selected: Item;
  choose: (id?: string) => void;
}) {
  const latest = versions[0];
  async function remove() {
    const confirmed = await confirmChoice(
      `将从所有聊天中删除该技能的全部 ${versions.length} 个版本，保留历史执行记录。删除后无法恢复。`,
      {
        title: `删除技能「${latest.title}」？`,
        accept: "确认删除",
        destructive: true,
      },
    );
    if (!confirmed) return;
    try {
      await state.run("delete", latest);
    } catch {
      refresh();
      return;
    }
    if (versions.some((row) => row.id === state.draft?.id))
      state.edit(undefined);
    choose();
  }
  return (
    <div className="skill-toolbar">
      <Select value={selected.id} disabled={state.busy} onValueChange={choose}>
        <SelectTrigger aria-label="技能版本">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {versions.map((skill) => (
            <SelectItem key={skill.id} value={skill.id}>
              版本 {skill.version} · {skill.enabled ? "已启用" : "未启用"}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        className="red"
        variant="ghost"
        size="sm"
        disabled={state.busy}
        onClick={remove}
      >
        <Trash2 />
        删除技能
      </Button>
    </div>
  );
}
