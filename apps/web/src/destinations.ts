import {
  Search,
  CircleCheckBig,
  CalendarDays,
  NotebookPen,
  Workflow,
  Sparkles,
  FileStack,
  Archive,
  Inbox,
  Settings2,
  SlidersHorizontal,
} from "lucide-react";

export const destinations = [
  { title: "搜索", id: "search", icon: Search, group: "main" },
  { title: "任务", id: "tasks", icon: CircleCheckBig, group: "work" },
  { title: "日程", id: "calendar", icon: CalendarDays, group: "work" },
  { title: "记忆", id: "memory", icon: NotebookPen, group: "assistant" },
  { title: "行为树", id: "tree", icon: Workflow, group: "assistant" },
  { title: "技能", id: "skills", icon: Sparkles, group: "assistant" },
  { title: "文件", id: "files", icon: FileStack, group: "chat" },
  { title: "已归档", id: "archive", icon: Archive, group: "chat" },
  { title: "设置", id: "settings", icon: Settings2, group: "settings" },
  {
    title: "收件箱",
    id: "inbox",
    icon: Inbox,
    group: "internal",
  },
  {
    title: "高级配置",
    id: "advanced",
    icon: SlidersHorizontal,
    group: "internal",
  },
] as const;

export type ViewId = (typeof destinations)[number]["id"];

const byId = new Map<string, (typeof destinations)[number]>(
  destinations.map((item) => [item.id, item]),
);

export function isViewId(value: string): value is ViewId {
  return byId.has(value);
}

export function destinationFor(id: string) {
  return byId.get(id);
}

export function viewTitle(id: string) {
  return byId.get(id)?.title ?? "";
}
