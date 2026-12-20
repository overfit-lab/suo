import { defaultProject } from "../permissions/defaultProject.ts";
import {
  permissions,
  permissionValues,
  defaultPermission,
  permissionNotice,
} from "../contracts/permissions.ts";
import { directorySummary } from "../contracts/workspace.ts";
import { action, backend } from "./commands.ts";
import { registry } from "../tools/index.ts";
import {
  commands,
  slashHelp,
  stateLabels,
  type Item,
} from "../contracts/index.ts";
import { ensure, Problem } from "../storage/index.ts";
import type { Suo } from "./index.ts";
export async function slash(
  core: Suo,
  chat: string,
  raw: string,
  confirmed = false,
  confirmation?: { hash: string; revision: number },
) {
  const s = core.s;
  const c = s.need(chat, "chat");
  const [name, verb = "", first = "", ...rest] = (
    raw.trim().match(/"[^"]*"|'[^']*'|\S+/g) || []
  ).map((v) => v.replace(/^["']|["']$/g, ""));
  const cmd = `${name} ${verb}`;
  const value = [first, ...rest].filter(Boolean).join(" ");
  const words = [verb, value].filter(Boolean).join(" ");
  const result = (data: any, open?: string) => ({
    text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
    open,
  });
  const list = (rows: Item[]) =>
    result(
      rows
        .map(
          (row) => `${row.id}  ${row.title}  ${stateLabels[row.status] || ""}`,
        )
        .join("\n") || "暂无记录",
    );
  if (name === "/help") return result(slashHelp("web"));
  const assistant = c.backend || s.prefs()["agent.default"];
  if (name === "/permissions" && verb) {
    const selected = permissions.find(
      (mode) => mode.value === words.toLowerCase(),
    );
    ensure(selected, `请选择权限模式 ${permissionValues.join(" / ")}`);
    const text = permissionNotice(selected.value);
    if (text && !confirmed) return { confirm: true, text };
    core.chats.change(chat, { backend: assistant, permission: selected.value });
    return result(`下一轮将使用${selected.name}。`);
  }
  if (["/status", "/doctor", "/permissions"].includes(name))
    return result({
      backend: assistant,
      permission: c.permission || defaultPermission,
      tools: Object.keys(
        registry(core, chat, "preview", new AbortController().signal, {
          backend: assistant,
        }),
      ),
      queue: s.queue().length,
      timezone: s.prefs().timezone,
    });
  if (name === "/search")
    return result(
      s
        .search(words, chat)
        .map((r) => `${r.id}  ${r.text.slice(0, 120)}`)
        .join("\n") || "没有匹配的记录",
    );
  if (name === "/stop") return result(await action(core, chat, "stop", {}));
  if (name === "/remind") return result(core.schedule(chat, value, verb));
  if (name === "/context")
    return result(s.currentRuns(1, chat)[0]?.context || "暂无上下文");
  if (name === "/compact") {
    const history = s.messages(chat, Number.MAX_SAFE_INTEGER, 200);
    const snapshot = history
      .filter((m) => !m.meta.suppressed && m.status === "done")
      .slice(-20)
      .map((m) => ({
        ...m,
        text: m.text.slice(0, 280),
        meta: { topic: m.meta.topic },
      }));
    s.patch(chat, { compact: snapshot, compactThrough: c.lastSeq || 0 });
    return result(`已保留 ${snapshot.length} 条近期记录摘要。原文仍可搜索。`);
  }
  if (name === "/approvals")
    return list(s.all("approval").filter((a) => a.status === "pending"));
  if (["/approve", "/deny"].includes(name)) {
    const a = s.need(verb, "approval");
    if (a.details.workspace && !a.details.directory && name === "/approve")
      return result("请在聊天或收件箱中填写项目目录并批准申请。");
    if (!confirmed)
      return {
        confirm: true,
        text: a.details.workspace
          ? directorySummary(a.details)
          : JSON.stringify(a.details, null, 2),
        hash: a.hash,
        revision: a.revision,
      };
    ensure(
      confirmation &&
        confirmation.hash === a.hash &&
        confirmation.revision === a.revision,
      "审批内容已更改，请重新确认",
      409,
    );
    return result(
      await core.decide(verb, name === "/approve", a.hash, a.revision),
    );
  }
  if (cmd === "/agent list")
    return result(
      [
        ...core.runtime.installed(true),
        ...core.runtime
          .availableModels()
          .filter((model) => core.runtime.key(model.split("/")[1])),
      ].join(" · ") || "请先在设置中连接模型服务",
    );
  if (cmd === "/agent use" || cmd === "/model set") {
    const b = cmd === "/model set" ? "pi/" + rest[0] : first;
    backend(core, b);
    if (!confirmed)
      return {
        confirm: true,
        text:
          "将把本聊天的上下文交给 " + b + "。外部 Agent 可能拥有本机工具权限。",
      };
    core.chats.change(chat, { backend: b });
    return result("已切换到 " + b);
  }
  if (cmd === "/config get")
    return result(first ? s.prefs()[first] || "未设置" : s.prefs());
  if (cmd === "/config set")
    return result(
      (
        await action(core, chat, "config", {
          values: { [first]: rest.join(" ") },
        })
      ).values,
    );
  if (verb === "list") {
    const kind = name.slice(1) === "mcp" ? "connector" : name.slice(1);
    ensure(commands.includes(cmd), "没有这个列表");
    return list(
      kind === "memory"
        ? core.memory.owner(chat)
        : s.all(kind, kind === "topic" ? chat : undefined),
    );
  }
  const resolveId = (type: string, key: string) => {
    const found = (
      type === "memory"
        ? core.memory.owner(chat)
        : s.all(type, type === "task" ? chat : undefined)
    ).filter((r) => r.id === key || r.id.startsWith(key) || r.title === key);
    ensure(key && found.length === 1, "找不到目标或名称重复");
    return found[0];
  };
  if (name === "/chat") {
    if (["sub", "new", "fork"].includes(verb)) {
      const msg = verb === "fork" ? s.msg(first) : null;
      const row = core.chats.new(
        msg
          ? {
              relation: "new",
              mode: "fork",
              sourceConversationId: msg.chat,
              throughSeq: msg.seq,
              title: rest.join(" "),
            }
          : {
              title: value,
              relation: verb,
              parentId: verb === "sub" ? chat : undefined,
            },
      );
      return result("已创建聊天", row.id);
    }
    const row = resolveId("chat", first);
    if (verb === "open") return result("切换聊天", row.id);
    if (verb === "delete") {
      if (!confirmed)
        return { confirm: true, text: `删除「${row.title}」及聊天记录？` };
      core.chats.remove(row.id);
      return result("已删除", "main");
    }
    const changes: Record<string, any> = {
      rename: { title: rest.join(" ") },
      pin: { pinned: !row.pinned },
      archive: { archived: true },
      restore: { archived: false },
    };
    ensure(Object.hasOwn(changes, verb), "未知聊天命令");
    core.chats.change(row.id, changes[verb]);
    return result(
      "已更新",
      verb === "archive" && chat === row.id ? "main" : undefined,
    );
  }
  if (cmd === "/topic use" || cmd === "/topic auto") {
    core.chats.change(chat, {
      focus: verb === "use" ? resolveId("topic", first).id : null,
      fixed: verb === "use",
    });
    return result("当前话题已更新");
  }
  if (cmd === "/topic move") {
    core.chats.link(chat, first, resolveId("topic", rest[0]).id);
    return result("已更正归属");
  }
  if (cmd === "/topic merge")
    return result(
      await action(core, chat, "topic.merge", {
        id: resolveId("topic", first).id,
        into: resolveId("topic", rest[0]).id,
      }),
    );
  if (cmd === "/project default") {
    let project = defaultProject(s);
    if (first) {
      ensure(
        (first === "directory" && rest.length > 0) ||
          (first === "quota" && rest.length === 1),
        "请使用 directory 指定目录，或使用 quota 指定空间配额（MB）",
      );
      const directory = rest.join(" ");
      if (first === "directory" && !confirmed)
        return {
          confirm: true,
          text: `将默认项目目录更改为${directory || "默认位置"}？原文件保留在原处，原目录的授权、程序权限和检查命令将被清除。`,
        };
      project = await action(core, chat, "project.configure", {
        id: project.id,
        ...(first === "directory"
          ? { directory }
          : { quotaMB: Number(rest[0]) }),
      });
    }
    return result(
      `${project.title} · ${project.directory} · ${project.quotaMB} MB`,
    );
  }
  if (cmd === "/project open") {
    const project = resolveId("project", first);
    const row = core.chats.new({
      work_in: project.id,
      title: rest.join(" ") || project.title.slice(0, 120),
    });
    return result("已创建聊天", row.id);
  }
  if (cmd === "/project add")
    return result(await action(core, chat, "project.add", { title: value }));
  if (cmd === "/mcp add")
    return {
      text: "请在 Web 设置中添加并确认要启动的服务。",
      panel: "connectors",
    };
  if (!commands.includes(cmd)) throw new Problem("未知命令，请使用 /help 查看");
  const kind = name.slice(1);
  const target = resolveId(kind === "mcp" ? "connector" : kind, first);
  if (verb === "show") return result(target);
  if (
    ["bind", "forget", "test", "enable", "rollback"].includes(verb) &&
    !confirmed
  )
    return {
      confirm: true,
      text: `${cmd} · ${target.title} ${rest.join(" ")}`,
    };
  const operation = kind === "task" ? "task.control" : `${kind}.${verb}`;
  return result(
    await action(core, chat, operation, {
      id: target.id,
      operation: verb,
      note: rest.join(" "),
      directory: rest.join(" "),
      confirmed,
      version: Number(rest[0]),
      into: rest[0],
    }),
  );
}
