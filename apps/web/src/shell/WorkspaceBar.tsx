import { Fragment } from "react";
import {
  Check,
  ChevronDown,
  Folder,
  GitBranch,
  Plus,
  Settings2,
} from "lucide-react";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import type { Workspace } from "../main";
import { Button } from "../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { ProjectIcon, groups, projectDetail } from "../shared/projectParts";
import "./workspaceBar.css";

const modes = [
  {
    value: "shared",
    label: "共享工作区",
    description: "直接在项目工作区中工作",
    Icon: Folder,
  },
  {
    value: "isolated",
    label: "隔离副本",
    description: "在独立副本中工作，保留项目工作区",
    Icon: GitBranch,
  },
] as const;
type Mode = (typeof modes)[number]["value"];

export function WorkspaceBar({ work }: { work: Workspace }) {
  const { chat, data, draft } = work;
  const isNew = chat.id === "new";
  const active = isNew ? draft.chat : chat;
  const project = data.projects.find((p) => p.id === active.projectId);
  const mode: Mode =
    active.workspaceMode === "isolated" ? "isolated" : "shared";
  const currentMode = modes.find((item) => item.value === mode) ?? modes[0];
  const showMode = project?.projectKind !== "ssh";

  function choose(changes: { projectId?: string; workspaceMode?: Mode }) {
    void draft.edit({
      projectId: active.projectId,
      workspaceMode: mode,
      ...changes,
    });
  }

  return (
    <div
      className="workspace-bar"
      data-suo-slot="workspace-bar"
      role="group"
      aria-label="工作区"
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="plain"
            size="plain"
            className="workspace-project"
            title={project && projectDetail(project)}
          >
            {project ? <ProjectIcon project={project} /> : <Folder />}
            <span className="truncate">{project?.title ?? "选择项目"}</span>
            {!isNew && showMode && (
              <span className="workspace-mode-summary">
                · {currentMode.label}
              </span>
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
          {isNew ? (
            groups(data).map(
              ([title, rows]) =>
                rows.length > 0 && (
                  <Fragment key={title}>
                    <DropdownMenuLabel className="menu-heading">
                      {title || "新对话使用"}
                    </DropdownMenuLabel>
                    {rows.map((item) => (
                      <DropdownMenuItem
                        key={item.id}
                        onSelect={() => choose({ projectId: item.id })}
                      >
                        <ProjectIcon project={item} />
                        <span className="project-name">
                          {item.title}
                          <small>{projectDetail(item)}</small>
                        </span>
                        {active.projectId === item.id && (
                          <Check aria-label="已选择" />
                        )}
                      </DropdownMenuItem>
                    ))}
                  </Fragment>
                ),
            )
          ) : (
            <>
              {showMode && (
                <DropdownMenuLabel className="menu-heading">
                  当前为{currentMode.label}，切换方式请新建对话
                </DropdownMenuLabel>
              )}
              <DropdownMenuItem
                onSelect={() =>
                  void work.create({ projectId: active.projectId })
                }
              >
                <Plus />
                在此项目新建对话
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuSeparator />
          {isNew && (
            <DropdownMenuItem onSelect={() => void work.openProjects("add")}>
              <Plus />
              添加项目
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onSelect={() =>
              void work.openProjects(isNew ? undefined : active.projectId)
            }
          >
            <Settings2 />
            管理项目
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {isNew && showMode && (
        <SegmentedControl
          className="workspace-mode-switch"
          aria-label="工作方式"
          value={mode}
          onValueChange={(next) => {
            if (next === "shared" || next === "isolated")
              choose({ workspaceMode: next });
          }}
        >
          <SegmentedControlIndicator />
          {modes.map(({ value, label, description, Icon }) => (
            <SegmentedControlItem key={value} value={value} title={description}>
              <Icon aria-hidden="true" />
              <span>{label}</span>
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      )}
    </div>
  );
}
