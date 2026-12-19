import { Badge } from "./components/ui/badge";
import { Kbd } from "./components/ui/kbd";
import {
  Archive,
  CalendarDays,
  CircleCheckBig,
  Ellipsis,
  FileStack,
  FolderOpen,
  GitBranch,
  Inbox,
  Layers,
  MessageCircle,
  MessagesSquare,
  Network,
  NotebookPen,
  PanelLeft,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings2,
  Sparkles,
  SquarePen,
  Trash2,
} from "lucide-react";
import { Dropdown, IconButton, type MenuItem } from "./components/Actions";
import { Button } from "./components/ui/button";
import { ended, api, refresh, type Item } from "./api";
import { askValue, confirmChoice } from "./components/Decision";
import type { Workspace } from "./main";
export function navigation(
  work: Workspace,
  toggle: () => void,
  drawer: (show: boolean) => void,
) {
  const { data, chat, show, go, edit, create, panel } = work;
  const unread = data.inbox.unread,
    approvals = data.approvals.length;
  const sections = [
    ["搜索", Search],
    ["收件箱", Inbox],
    ["任务", CircleCheckBig],
    ["日程", CalendarDays],
    ["项目", FolderOpen],
    ["记忆", NotebookPen],
    ["行为树", Network],
    ["技能", Sparkles],
  ] as const;
  const pageMenu = [
    ...sections,
    ["文件", FileStack] as const,
    ["话题", MessagesSquare] as const,
    ["已归档", Archive] as const,
    ["设置", Settings2] as const,
  ].map(([name, Icon]) => ({
    label: name,
    icon: <Icon />,
    onClick: () => show(name),
  }));
  const visible = data.chats.filter((row) => !row.archived);
  const activeTasks = data.tasks.filter((task) => !ended(task));
  const projects = new Set(
    data.projects.filter((p) => p.binding).map((p) => p.projectChat),
  );
  function menu(row: Item) {
    const items: MenuItem[] = [
      {
        label: "重命名",
        icon: <Pencil />,
        onClick: async () => {
          const title = await askValue("聊天名称", row.title, {
            accept: "保存",
          });
          if (title?.trim()) void edit({ title }, row);
        },
      },
    ];
    if (!row.parentId && !row.archived)
      items.push({
        label: "新建子聊天",
        icon: <MessagesSquare />,
        onClick: () => void create({ relation: "sub", parentId: row.id }),
      });
    if (row.lastSeq)
      items.push({
        label: "创建分支",
        icon: <GitBranch />,
        onClick: () =>
          void create({
            mode: "fork",
            sourceConversationId: row.id,
            throughSeq: row.lastSeq,
          }),
      });
    if (row.lastSeq && !row.parentId && !row.archived)
      items.push({
        label: "创建子分支",
        icon: <GitBranch />,
        onClick: () =>
          void create({
            mode: "fork",
            relation: "sub",
            parentId: row.id,
            sourceConversationId: row.id,
            throughSeq: row.lastSeq,
          }),
      });
    if (row.id !== "main")
      items.push({
        label: row.pinned ? "取消置顶" : "置顶",
        icon: <Pin />,
        onClick: () => void edit({ pinned: !row.pinned }, row),
      });
    if (row.id !== "main" && !projects.has(row.id))
      items.push(
        {
          label: row.archived ? "恢复聊天" : "归档",
          icon: <Archive />,
          onClick: () => void edit({ archived: !row.archived }, row),
        },
        {
          label: "删除聊天",
          icon: <Trash2 />,
          danger: true,
          onClick: async () => {
            if (
              !(await confirmChoice(
                `将永久删除「${row.title}」的聊天记录和附件。此操作无法撤销。`,
                { title: "删除聊天", accept: "永久删除", destructive: true },
              ))
            )
              return;
            await api(
              "conversations/" + row.id,
              { confirmed: true, expectedRevision: row.revision },
              "DELETE",
            );
            localStorage.removeItem("draft:" + row.id);
            if (chat?.id === row.id) go("main");
            refresh();
          },
        },
      );
    return items;
  }
  function entry(row: Item, sub = false) {
    return (
      <div key={row.id}>
        <div
          className={`navrow ${row.id === chat?.id ? "current" : ""} ${sub ? "sub" : ""}`}
        >
          <Button variant="plain" size="plain" onClick={() => go(row.id)}>
            {row.pinned ? (
              <Pin />
            ) : projects.has(row.id) ? (
              <FolderOpen />
            ) : row.mode === "fork" ? (
              <GitBranch />
            ) : sub ? (
              <Layers />
            ) : (
              <MessageCircle />
            )}
            <span className="truncate">{row.title}</span>
            {row.lastSeq > (row.read || 0) && <i />}
          </Button>
          <Dropdown items={menu(row)}>
            <Button size="icon" variant="ghost" aria-label={row.title + "菜单"}>
              <Ellipsis />
            </Button>
          </Dropdown>
        </div>
        {!sub &&
          visible
            .filter((child) => child.parentId === row.id)
            .map((child) => entry(child, true))}
      </div>
    );
  }
  const sidebar = (
    <aside className="sidebar">
      <div className="brand">
        <Button variant="plain" size="plain" onClick={() => go("main")}>
          <img width={32} src="/mark.svg" />梭<span>Suo</span>
        </Button>
        <IconButton label="收起侧栏" onClick={toggle}>
          <PanelLeft />
        </IconButton>
      </div>
      <Button
        variant="plain"
        size="plain"
        className="new"
        aria-label="另开聊天"
        onClick={() => create()}
      >
        <SquarePen />
        新建聊天
        <Plus className="ml-auto" />
      </Button>
      <nav>
        {sections.map(([name, Icon]) => (
          <Button
            variant="plain"
            size="plain"
            key={name}
            aria-label={"打开" + name}
            aria-current={panel === name ? "page" : undefined}
            onClick={() => {
              drawer(false);
              show(name);
            }}
          >
            <Icon />
            {name}
            {name === "搜索" && <Kbd>Ctrl K</Kbd>}
            {name === "任务" && activeTasks.length > 0 && (
              <Badge className="ml-auto">{activeTasks.length}</Badge>
            )}
            {name === "收件箱" && unread + approvals > 0 && (
              <Badge className="ml-auto">{unread + approvals}</Badge>
            )}
          </Button>
        ))}
      </nav>
      <div className="caption">
        聊天
        <IconButton label="已归档" onClick={() => show("已归档")}>
          <Archive />
        </IconButton>
      </div>
      <div className="chatlist">
        {visible
          .filter(
            (row) => !visible.some((parent) => parent.id === row.parentId),
          )
          .map((row) => entry(row))}
      </div>
      <Button
        variant="plain"
        size="plain"
        className="account"
        aria-label="打开设置"
        aria-current={panel === "设置" ? "page" : undefined}
        onClick={() => {
          drawer(false);
          show("设置");
        }}
      >
        <span aria-hidden="true">
          {(data.preferences.name || "我").slice(0, 1)}
        </span>
        <span className="truncate">{data.preferences.name || "个人空间"}</span>
        <Settings2 className="ml-auto" /> 设置
      </Button>
    </aside>
  );
  return { sidebar, pageMenu, menu, activeTasks, unread, approvals };
}
