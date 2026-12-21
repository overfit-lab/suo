import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Plus, SquarePen, X } from "lucide-react";
import {
  defaultProjectId,
  defaultProjectSettings,
  projectKinds,
  projectLabels,
} from "../../../packages/contracts/project";
import type { Workspace } from "./main";
import { action, api, timestamp, type Snapshot } from "./api";
import { PreferenceInput, SettingsGroup, SettingRow } from "./SettingsParts";
import { askValue } from "./components/Decision";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { ProjectControls } from "./ProjectControls";
import { ProjectIcon, projectDetail } from "./ProjectPicker";
function DefaultProjectSettings({ data }: { data: Snapshot }) {
  const project = data.projects.find((p) => p.id === defaultProjectId)!;
  const directory = project.directory;
  const configure = (changes: Record<string, unknown>) =>
    action("main", "project.configure", {
      id: project.id,
      expectedRevision: project.revision,
      ...changes,
    });
  const usage = useQuery({
    queryKey: ["project-usage", project.binding],
    queryFn: () => api<{ bytes: number }>("projects/default/usage"),
    staleTime: 0,
  });
  const used =
    usage.data && usage.data.bytes / defaultProjectSettings.bytesPerMB;
  const space =
    used === undefined
      ? usage.error
        ? "请检查默认项目目录和读取权限。"
        : "正在计算已用空间…"
      : `已用 ${used > 0 && used < 0.01 ? "< 0.01" : Number(used.toFixed(2))} MB。`;
  return (
    <SettingsGroup title={project.title}>
      <SettingRow
        title="默认项目目录"
        note={<span className="[overflow-wrap:anywhere]">{directory}</span>}
      >
        <Button
          variant="outline"
          onClick={async () => {
            const path = await askValue("更改默认项目目录", directory, {
              message:
                "各聊天可按权限读写此目录。请输入绝对路径或以 ~/ 开头的路径，留空恢复默认位置。新目录会自动创建，原文件保留在原处。更换目录会撤销该项目的持续授权、程序权限和检查命令。",
              accept: "保存位置",
            });
            if (path !== null) await configure({ directory: path.trim() });
          }}
        >
          更改位置
        </Button>
      </SettingRow>
      <SettingRow
        title="空间配额（MB）"
        note={`${space}填写正整数。达到配额时保留已有文件，暂停增加占用空间的写入。`}
      >
        <PreferenceInput
          label="空间配额（MB）"
          value={String(project.quotaMB)}
          hint={String(defaultProjectSettings.quotaMB)}
          save={async (value) => {
            await configure({ quotaMB: Number(value) });
          }}
        />
      </SettingRow>
    </SettingsGroup>
  );
}
function AddProject({
  work,
  added,
}: {
  work: Workspace;
  added: (id: string) => void;
}) {
  const { data, chat } = work;
  const [projectKind, setProjectKind] = useState("folder");
  const [directory, setDirectory] = useState("");
  const [busy, setBusy] = useState(false);
  const connect = projectKind === "folder" && !!directory.trim();
  return (
    <form
      data-suo-slot="add-project"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        const fields = Object.fromEntries(new FormData(event.currentTarget));
        setBusy(true);
        try {
          const row = await action(chat.id, "project.add", {
            ...fields,
            ...(connect
              ? { directory: directory.trim(), confirmed: true }
              : {}),
          });
          added(row.id);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Input
        name="title"
        aria-label="项目名称"
        placeholder="项目名称"
        required
        maxLength={120}
        autoFocus
      />
      <NativeSelect
        aria-label="项目类型"
        name="kind"
        value={projectKind}
        onChange={(event) => setProjectKind(event.target.value)}
      >
        {projectKinds.map((kind) => (
          <NativeSelectOption key={kind} value={kind}>
            {projectLabels[kind]}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {["desktop", "space"].includes(projectKind) && (
        <Label>
          连接器
          <NativeSelect name="connector" required aria-label="项目连接器">
            <NativeSelectOption value="">选择已启用的连接器</NativeSelectOption>
            {data.connectors
              .filter((c) => c.enabled)
              .map((c) => (
                <NativeSelectOption value={c.id} key={c.id}>
                  {c.title}
                </NativeSelectOption>
              ))}
          </NativeSelect>
        </Label>
      )}
      {projectKind === "ssh" && (
        <>
          <div className="row">
            <Input
              required
              name="target"
              aria-label="主机地址"
              placeholder="主机地址"
              autoComplete="off"
            />
            <Input
              name="port"
              type="number"
              min={1}
              max={65535}
              defaultValue="22"
              aria-label="SSH 端口"
            />
          </div>
          <div className="row">
            <Input
              name="user"
              aria-label="用户名"
              placeholder="用户名（可选）"
              autoComplete="off"
            />
            <Input
              required
              name="folder"
              aria-label="远端目录绝对路径"
              placeholder="远端目录绝对路径"
              autoComplete="off"
            />
          </div>
        </>
      )}
      {projectKind === "folder" && (
        <Label>
          本机目录
          <Input
            aria-label="本机目录"
            placeholder="输入绝对路径，留空可稍后关联"
            value={directory}
            onValueChange={setDirectory}
          />
        </Label>
      )}
      <Button
        disabled={busy}
        type="submit"
        data-agent-confirm={connect ? "关联项目目录" : undefined}
      >
        创建项目
      </Button>
    </form>
  );
}
export function ProjectSettings({ work }: { work: Workspace }) {
  const { item, data } = work;
  const [open, expand] = useState(item);
  const [term, search] = useState("");
  const rows = data.projects
    .filter((p) =>
      [p.title, projectDetail(data, p)].some((v) =>
        v.toLowerCase().includes(term.trim().toLowerCase()),
      ),
    )
    .sort(
      (a, b) =>
        Number(b.id === defaultProjectId) - Number(a.id === defaultProjectId),
    );
  return (
    <>
      <div className="project-search">
        <Input
          type="search"
          aria-label="查找项目"
          placeholder="查找项目、主机或目录"
          value={term}
          onValueChange={search}
        />
        <Button onClick={() => expand(open === "add" ? null : "add")}>
          {open === "add" ? (
            <>
              <X />
              取消
            </>
          ) : (
            <>
              <Plus />
              添加项目
            </>
          )}
        </Button>
      </div>
      {open === "add" && (
        <AddProject
          work={work}
          added={(id) => {
            search("");
            expand(id);
          }}
        />
      )}
      <div data-suo-slot="project-list">
        {rows.map((row) => (
          <section key={row.id} aria-label={row.title}>
            <div className="project-summary">
              <button
                type="button"
                className="project-toggle"
                aria-expanded={open === row.id}
                onClick={() => expand(open === row.id ? null : row.id)}
              >
                <ProjectIcon project={row} />
                <span className="project-name">
                  {row.title}
                  <small dir="auto">{projectDetail(data, row)}</small>
                </span>
                {!row.binding && (
                  <span className="project-status" data-ready="false">
                    {row.projectKind === "folder" && !row.directory
                      ? "未关联目录"
                      : "未连接"}
                  </span>
                )}
                <ChevronDown />
              </button>
              {row.binding && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label="在此新建聊天"
                  onClick={() => work.create({ work_in: row.id })}
                >
                  <SquarePen />
                  <span>新建聊天</span>
                </Button>
              )}
            </div>
            {open === row.id && (
              <ProjectControls
                row={row}
                work={work}
                time={(n) => timestamp(n, data.preferences.timezone)}
              />
            )}
          </section>
        ))}
        {!rows.length && <p role="status">试试其他名称或目录</p>}
      </div>
      <DefaultProjectSettings data={data} />
    </>
  );
}
