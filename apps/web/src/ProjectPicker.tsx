import { Fragment } from "react";
import {
  FolderOpen,
  Server,
  Globe,
  Monitor,
  Boxes,
  ChevronDown,
  Check,
  Settings2,
  Plus,
  GitBranch,
  Folder,
} from "lucide-react";
import {
  defaultProjectId,
  projectKinds,
  projectLabels,
  type ProjectKind,
} from "../../../packages/contracts/project";
import { sshLabel } from "../../../packages/contracts/workspace";
import type { Workspace } from "./main";
import { api, refresh, type Item, type Snapshot } from "./api";
import { Button } from "./components/ui/button";
import { RadioMenu } from "./components/Actions";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "./components/ui/dropdown-menu";
import "./projects.css";

const icons = {
  folder: FolderOpen,
  ssh: Server,
  browser: Globe,
  desktop: Monitor,
  space: Boxes,
};
export function ProjectIcon({ project }: { project: Item }) {
  const Icon = icons[project.projectKind as ProjectKind];
  return <Icon aria-hidden />;
}
export function projectDetail(data: Snapshot, row: Item) {
  if (row.projectKind === "ssh")
    return sshLabel({
      target: row.target,
      port: row.port,
      user: row.user,
      folder: row.folder,
    });
  return (
    row.directory ||
    data.connectors.find((c) => c.id === row.connector)?.title ||
    projectLabels[row.projectKind as ProjectKind]
  );
}
function groups(data: Snapshot) {
  const available = new Map(
    data.projects.filter((p) => p.binding).map((p) => [p.id, p]),
  );
  function take(id: string) {
    const p = available.get(id);
    available.delete(id);
    return p ? [p] : [];
  }
  const first = take(defaultProjectId);
  const recent: Item[] = [];
  for (const chat of [...data.chats].sort(
    (a, b) => (b.activity ?? b.updated) - (a.activity ?? a.updated),
  )) {
    if (!chat.archived) recent.push(...take(chat.projectId));
    if (recent.length === 3) break;
  }
  return [
    ["", first],
    ["最近使用", recent],
    ...projectKinds.map((kind) => [
      projectLabels[kind],
      [...available.values()].filter((p) => p.projectKind === kind),
    ]),
  ] as [string, Item[]][];
}
const modes = [
  { value: "share", label: "共享目录", description: "直接在项目目录中工作" },
  {
    value: "new",
    label: "隔离副本",
    description: "在独立副本中工作，保留原目录",
  },
] as const;
export function ProjectPicker({
  work,
  position,
}: {
  work: Workspace;
  position: "composer" | "draft" | "header";
}) {
  const { chat, data, draft } = work;
  const main = position === "composer",
    fixed = position === "header";
  const id = main ? draft.mainProject : chat.projectId;
  const project = data.projects.find((p) => p.id === id);
  const mode = chat.copy || chat.workspace === "new" ? modes[1] : modes[0];
  const label = fixed ? "聊天项目" : main ? "本次消息的项目" : "选择项目";
  async function choose(projectId: string, workspace: "new" | "share") {
    if (fixed) return work.create({ work_in: projectId });
    if (main) return draft.selectMain(projectId);
    if (chat.id === "new") return draft.edit({ projectId, workspace });
    await api(`conversations/${chat.id}/project`, {
      projectId,
      workspace,
      expectedRevision: chat.revision,
    });
    await refresh();
  }
  return (
    <div
      className={`project-picker project-${position}`}
      data-suo-slot="project-picker"
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`${label} · ${project?.title ?? "选择项目"}`}
            title={project && projectDetail(data, project)}
          >
            {project ? <ProjectIcon project={project} /> : <Folder />}
            <span className="truncate">{project?.title ?? "选择项目"}</span>
            {fixed && chat.copy && (
              <>
                <GitBranch aria-label="隔离副本" />
                <span className="copy-label">隔离副本</span>
              </>
            )}
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className="menu project-menu"
          align="start"
          collisionPadding={10}
          sideOffset={6}
        >
          <DropdownMenuLabel className="menu-heading">
            {fixed
              ? "选择项目，新建聊天"
              : main
                ? "本次消息使用"
                : "新聊天使用"}
          </DropdownMenuLabel>
          {groups(data).map(
            ([title, rows]) =>
              rows.length > 0 && (
                <Fragment key={title}>
                  {title && (
                    <DropdownMenuLabel className="menu-heading">
                      {title}
                    </DropdownMenuLabel>
                  )}
                  {rows.map((p) => (
                    <DropdownMenuItem
                      key={p.id}
                      onSelect={() => {
                        if (fixed || id !== p.id) void choose(p.id, "share");
                      }}
                    >
                      <ProjectIcon project={p} />
                      <span className="project-name">
                        {p.title}
                        <small>{projectDetail(data, p)}</small>
                      </span>
                      {!fixed && id === p.id && <Check aria-label="已选择" />}
                    </DropdownMenuItem>
                  ))}
                </Fragment>
              ),
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void work.openProjects("add")}>
            <Plus />
            添加项目
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => void work.openProjects(fixed ? id : undefined)}
          >
            <Settings2 />
            管理项目
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {position === "draft" && project?.projectKind === "folder" && (
        <RadioMenu
          label="工作方式"
          value={mode.value}
          change={(v) => void choose(id, v === "new" ? "new" : "share")}
          options={[...modes]}
        >
          <Button
            variant="ghost"
            size="sm"
            aria-label={`工作方式 · ${mode.label}`}
          >
            {mode.value === "new" ? <GitBranch /> : <Folder />}
            {mode.label}
            <ChevronDown />
          </Button>
        </RadioMenu>
      )}
    </div>
  );
}
