import type { Item } from "../../../../packages/contracts/index.ts";

type SkillRef = { skillId?: string; [key: string]: any };

export type SkillGroup = {
  skillId: string;
  title: string;
  active?: Item;
};

function skillGroups(skills: Item[]): SkillGroup[] {
  return skills
    .filter((row) => row.kindName === "program")
    .map((row) => ({
      skillId: row.id,
      title: row.title,
      active:
        row.enabled &&
        !row.archived &&
        (row.status === "provisional" || row.status === "effective") &&
        !!row.tested?.ok
          ? row
          : undefined,
    }));
}

export function selectableSkills(skills: Item[]): SkillGroup[] {
  return skillGroups(skills).filter((group) => Boolean(group.active));
}

export function describeSkillBinding(node: SkillRef, skills: Item[]) {
  const groups = skillGroups(skills);
  const selectable = groups.filter((group) => Boolean(group.active));
  const value = node.skillId ?? "";
  const bound = value
    ? groups.find((group) => group.skillId === value)
    : undefined;
  const unavailable =
    Boolean(value) && !selectable.some((group) => group.skillId === value);
  return { value, selectable, bound, unavailable };
}

export function formatSkillSummary(node: SkillRef, skills: Item[]) {
  if (!node.skillId) return "选择技能";
  const { bound } = describeSkillBinding(node, skills);
  if (!bound) return "技能已移除";
  return bound.active ? bound.title : `${bound.title}（未启用）`;
}
