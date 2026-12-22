import type { Item } from "../../../packages/contracts/index.ts";

type SkillRef = { skillId?: string; version?: number; [key: string]: any };

export type SkillGroup = {
  skillId: string;
  title: string;
  active?: Item;
};

function groupProgramSkills(skills: Item[]): SkillGroup[] {
  const byFamily = new Map<string, Item[]>();
  for (const row of skills) {
    if (row.kindName !== "program" || row.archived) continue;
    const key = row.skillId;
    if (!key) continue;
    const list = byFamily.get(key) ?? [];
    list.push(row);
    byFamily.set(key, list);
  }
  const groups: SkillGroup[] = [];
  for (const [skillId, rows] of byFamily) {
    const sorted = rows.sort((a, b) => b.version - a.version);
    const active = sorted.find(
      (row) => row.enabled && row.status === "effective",
    );
    groups.push({ skillId, title: sorted[0].title, active });
  }
  return groups;
}

export function selectableSkills(skills: Item[]): SkillGroup[] {
  return groupProgramSkills(skills).filter((group) => Boolean(group.active));
}

function resolveRef(
  rawRef: string | undefined,
  skills: Item[],
  groups: SkillGroup[],
) {
  if (!rawRef) return "";
  if (groups.some((group) => group.skillId === rawRef)) return rawRef;
  const row = skills.find((item) => item.id === rawRef);
  return row?.skillId || rawRef;
}

export function describeSkillBinding(node: SkillRef, skills: Item[]) {
  const groups = groupProgramSkills(skills);
  const selectable = groups.filter((group) => Boolean(group.active));
  const value = resolveRef(node.skillId, skills, groups);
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
