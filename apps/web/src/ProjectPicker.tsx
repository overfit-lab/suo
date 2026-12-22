import { Fragment } from "react";
import {
  FolderOpen,
  Server,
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
import type { Item, ShellSnapshot } from "./api";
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
};
export function ProjectIcon({ project }: { project: Item }) {
  const Icon = icons[project.projectKind as ProjectKind];
  return <Icon aria-hidden />;
}
export function projectDetail(row: Item) {
  if (row.projectKind === "ssh")
    return sshLabel({
      target: row.target,
      port: row.port,
      user: row.user,
      folder: row.folder,
    });
  return row.directory || projectLabels[row.projectKind as ProjectKind];
}
function groups(data: ShellSnapshot) {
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
  for (const conversation of [...data.conversations].sort(
    (a, b) => (b.activity ?? b.updated) - (a.activity ?? a.updated),
  )) {
    if (!conversation.archived) recent.push(...take(conversation.projectId));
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
  { value: "shared", label: "共享工作区", description: "直接在项目工作区中工作" },
  {
    value: "isolated",
    label: "隔离副本",
    description: "在独立副本中工作，保留项目工作区",
  },
] as const;
export function ProjectPicker({
  work,
  position,
}: {
  work: Workspace;
  position: "draft" | "header";
}) {
  const { chat, data, draft } = work;
  const fixed = position === "header";
  const active = fixed ? chat : draft.chat;
  const project = data.projects.find((p) => p.id === active.projectId);
  const mode = modes.find((item) => item.value === active.workspaceMode) ?? modes[0];
  const label = fixed ? "对话项目" : "新对话使用";
  async function choose(projectId: string, workspaceMode: "shared" | "isolated") {
    if (fixed) return work.create({ projectId });
    return draft.edit({ projectId, workspaceMode });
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
            title={project && projectDetail(project)}
          >
            {project ? <ProjectIcon project={project} /> : <Folder />}
            <span className="truncate">{project?.title ?? "选择项目"}</span>
            {fixed && active.workspaceMode === "isolated" && (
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
            {fixed ? "为新对话选择项目" : "新对话使用"}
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
                  {rows.map((item) => (
                    <DropdownMenuItem
                      key={item.id}
                      onSelect={() => {
                        void choose(item.id, fixed ? "shared" : mode.value);
                      }}
                    >
                      <ProjectIcon project={item} />
                      <span className="project-name">
                        {item.title}
                        <small>{projectDetail(item)}</small>
                      </span>
                      {!fixed && active.projectId === item.id && (
                        <Check aria-label="已选择" />
                      )}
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
            onSelect={() =>
              void work.openProjects(fixed ? active.projectId : undefined)
            }
          >
            <Settings2 />
            管理项目
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {!fixed && project?.projectKind !== "ssh" && (
        <RadioMenu
          label="工作方式"
          value={mode.value}
          change={(value) => void choose(project?.id ?? active.projectId, value === "isolated" ? "isolated" : "shared")}
          options={[...modes]}
        >
          <Button
            variant="ghost"
            size="sm"
            aria-label={`工作方式 · ${mode.label}`}
          >
            {mode.value === "isolated" ? <GitBranch /> : <Folder />}
            {mode.label}
            <ChevronDown />
          </Button>
        </RadioMenu>
      )}
    </div>
  );
}
