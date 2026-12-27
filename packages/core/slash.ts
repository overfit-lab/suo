import { mainConversationId } from "../contracts/conversation.ts";
import { defaultProject } from "../projects/index.ts";
import {
  permissions,
  permissionValues,
  defaultPermission,
  permissionNotice,
} from "../contracts/permissions.ts";
import { compactConversation } from "./compaction.ts";
import { clearContext } from "../conversations/history.ts";
import { triggerReflection } from "../learning/index.ts";
import type { Stage } from "../contracts/learning.ts";
import { action, backend } from "./commands.ts";
import { registry } from "../tools/index.ts";
import { primaryRunContext } from "../tasks/context.ts";
import {
  commands,
  slashHelp,
  stateLabels,
  type Item,
  type Message,
} from "../contracts/index.ts";
import { digest, ensure, Problem, uid } from "../storage/index.ts";
import { approvalScopes } from "../contracts/approvals.ts";
import type { Suo } from "./index.ts";

export async function slash(
  core: Suo,
  conversationId: string,
  raw: string,
  confirmed = false,
  confirmation?: { hash: string; revision: number },
  audience: "cli" | "web" = "web",
) {
  const s = core.s;
  const conversation = s.need(conversationId, "conversation");
  const [name, verb = "", first = "", ...rest] = (
    raw.trim().match(/"[^"]*"|'[^']*'|\S+/g) || []
  ).map((value) => value.replace(/^["']|["']$/g, ""));
  const cmd = `${name} ${verb}`;
  const value = [first, ...rest].filter(Boolean).join(" ");
  const words = [verb, value].filter(Boolean).join(" ");
  const result = (data: unknown, open?: string) => ({
    text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
    open,
  });
  const list = (
    rows: Array<{ id: string; status?: string; title?: string; content?: string }>,
  ) =>
    result(
      rows
        .map(
          (row) =>
            `${row.id}  ${row.title ?? row.content ?? ""}  ${stateLabels[row.status ?? ""] || ""}`,
        )
        .join("\n") || "暂无记录",
    );
  if (name === "/help") return result(slashHelp(audience));
  if (name === "/evolve") {
    const map: Record<string, Stage> = {
      "": "memory_consolidation",
      memory: "memory_consolidation",
      skill: "skill_extraction",
      tree: "tree_evolution",
    };
    const stage = map[verb.toLowerCase()];
    ensure(stage, "用法：/evolve [memory|skill|tree]");
    return result(await triggerReflection(core, conversationId, stage));
  }
  const assistant = conversation.backend || s.prefs()["agent.default"];
  if (name === "/permissions" && verb) {
    const selected = permissions.find(
      (mode) => mode.value === words.toLowerCase(),
    );
    ensure(selected, `请选择权限模式 ${permissionValues.join(" / ")}`);
    const text = permissionNotice(selected.value);
    if (text && !confirmed) return { confirm: true, text };
    core.conversations.change(conversationId, {
      permission: selected.value,
    });
    return result(`下一轮将使用${selected.name}。`);
  }
  if (name === "/doctor") {
    const quick = s.db.prepare("PRAGMA quick_check").get() as
      | { quick_check?: string }
      | undefined;
    const connectors = s.all("connector").map((row) => ({
      id: row.id,
      title: row.title,
      enabled: !!row.enabled,
      transport: core.mcp.summary(row).transport,
      connected: core.mcp.pool.has(row.id),
    }));
    return result({
      database: quick?.quick_check === "ok" ? "ok" : String(quick?.quick_check ?? "error"),
      backend: assistant || null,
      installedAdapters: core.runtime.installed(true),
      configuredProviders: core.runtime.configured(),
      memoryEntries: core.memory.files.entries.size,
      memoryErrors: core.memory.files.errors.length,
      connectors,
      activeRuns: core.active.size,
      queuedMessages: s.queue().length,
      pendingApprovals: s.byStatus("approval", "pending").length,
    });
  }
  if (["/status", "/permissions"].includes(name)) {
    const runContext = primaryRunContext(core, conversationId, {
      runId: "preview",
      source: "web",
    });
    return result({
      backend: assistant,
      permission: conversation.permission || defaultPermission,
      tools: Object.keys(
        registry(core, runContext, new AbortController().signal, {
          backend: assistant,
        }),
      ),
      queue: s.queue().length,
      timezone: s.prefs().timezone,
    });
  }
  if (name === "/search")
    return result(
      s
        .search(words, conversationId)
        .map((row) => `${row.id}  ${row.text.slice(0, 120)}`)
        .join("\n") || "没有匹配的记录",
    );
  if (name === "/stop")
    return result(await action(core, conversationId, "stop", {}));
  if (name === "/remind")
    return result(core.schedule(conversationId, value, verb));
  if (name === "/context")
    return result(s.currentRuns(1, conversationId)[0]?.context || "暂无上下文");
  if (name === "/compact")
    return result((await compactConversation(core, conversationId)).message);
  if (name === "/clear") return result(clearContext(s, conversationId).message);
  if (name === "/approvals")
    return list(s.all("approval").filter((row) => row.status === "pending"));
  if (["/approve", "/deny"].includes(name)) {
    const approval = s.need(verb, "approval");
    const scope = approvalScopes.find((item) => item === (value || "once"));
    ensure(
      scope &&
        (scope === "once" ||
          (name === "/approve" && approval.details.persistent)),
      "请选择可用的审批范围",
    );
    const hash = digest([approval.id, approval.hash, name, scope]);
    if (!confirmed)
      return {
        confirm: true,
        text: `${name === "/deny" ? "拒绝" : { once: "批准一次", session: "此聊天持续允许", project: "此项目持续允许" }[scope]} · ${approval.title}\n${JSON.stringify(approval.details, null, 2)}`,
        hash,
        revision: approval.revision,
      };
    ensure(
      confirmation &&
        confirmation.hash === hash &&
        confirmation.revision === approval.revision,
      "审批内容已更改，请重新确认",
      409,
    );
    return result(
      await core.decide(
        verb,
        name === "/approve",
        approval.hash,
        approval.revision,
        { scope },
      ),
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
    const selected = cmd === "/model set" ? "pi/" + rest[0] : first;
    backend(core, selected);
    if (!confirmed)
      return {
        confirm: true,
        text:
          "将把本对话的上下文交给 " +
          selected +
          "。外部 Agent 可能拥有本机工具权限。",
      };
    core.conversations.change(conversationId, { backend: selected });
    return result("已切换到 " + selected);
  }
  if (cmd === "/config get")
    return result(first ? s.prefs()[first] || "未设置" : s.prefs());
  if (cmd === "/config set")
    return result(
      (
        (await action(core, conversationId, "config", {
          values: { [first]: rest.join(" ") },
        })) as { values: Record<string, string> }
      ).values,
    );
  if (verb === "list") {
    const kind =
      name.slice(1) === "mcp"
        ? "connector"
        : name.slice(1) === "chat"
          ? "conversation"
          : name.slice(1);
    ensure(commands.includes(cmd), "没有这个列表");
    return list(
      kind === "memory"
        ? core.memory.owner(conversationId)
        : kind === "conversation"
          ? s.all("conversation")
          : kind === "task"
            ? s.all("task", conversationId)
            : s.all(kind),
    );
  }
  const resolveMemory = (key: string) => {
    const found = core.memory
      .owner(conversationId)
      .filter(
        (row) =>
          row.id === key ||
          row.id.startsWith(key) ||
          row.key === key ||
          row.address === key ||
          row.content === key,
      );
    ensure(key && found.length === 1, "找不到目标或名称重复");
    return found[0];
  };
  const resolveId = (type: string, key: string): Item => {
    const rows: Item[] =
      type === "chat"
        ? s.all("conversation")
        : type === "task"
          ? s.all("task", conversationId)
          : s.all(type);
    const found = rows.filter(
      (row) => row.id === key || row.id.startsWith(key) || row.title === key,
    );
    ensure(key && found.length === 1, "找不到目标或名称重复");
    return found[0];
  };
  if (name === "/chat") {
    if (verb === "new" || verb === "fork") {
      const message =
        verb === "fork" && first && first !== "blank"
          ? s.msg(first)
          : undefined;
      const row = core.conversations.new({
        title: (verb === "fork" ? rest.join(" ") : value) || undefined,
        forkFrom:
          verb === "fork"
            ? {
                conversationId: message?.conversationId ?? conversationId,
                throughSeq: message?.seq,
              }
            : undefined,
      });
      return result("已创建对话", row.id);
    }
    const row = resolveId("chat", first);
    if (verb === "open") return result("切换对话", row.id);
    if (verb === "delete") {
      if (!confirmed)
        return { confirm: true, text: `删除「${row.title}」及对话记录？` };
      core.conversations.remove(row.id);
      return result("已删除", mainConversationId);
    }
    const changes: Record<string, unknown> = {
      rename: { title: rest.join(" ") },
      pin: { pinned: !row.pinned },
      archive: { archived: true },
      restore: { archived: false },
    };
    ensure(Object.hasOwn(changes, verb), "未知对话命令");
    core.conversations.change(row.id, changes[verb] as Record<string, unknown>);
    return result(
      "已更新",
      verb === "archive" && conversationId === row.id ? mainConversationId : undefined,
    );
  }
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
      project = (await action(core, conversationId, "project.configure", {
        id: project.id,
        ...(first === "directory"
          ? { directory }
          : { quotaMB: Number(rest[0]) }),
      })) as Item;
    }
    return result(
      `${project.title} · ${project.directory} · ${project.quotaMB} MB`,
    );
  }
  if (cmd === "/project open") {
    const project = resolveId("project", first);
    const row = core.conversations.new(
      {
        projectId: project.id,
        workspaceMode: "shared",
        title: rest.join(" ") || String(project.title).slice(0, 120),
      },
      "owner",
    );
    return result("已创建对话", row.id);
  }
  if (cmd === "/project add")
    return result(
      await action(core, conversationId, "project.add", { title: value }),
    );
  if (cmd === "/mcp add")
    return {
      text: "请在 Web 设置中添加并确认要启动的服务。",
      page: "settings",
      section: "connections",
    };
  if (!commands.includes(cmd)) throw new Problem("未知命令，请使用 /help 查看");
  const kind = name.slice(1);
  const target =
    kind === "memory"
      ? resolveMemory(first)
      : resolveId(kind === "mcp" ? "connector" : kind, first);
  if (verb === "show") return result(target);
  const targetLabel =
    "title" in target ? target.title : target.name || target.content;
  if (
    ["bind", "forget", "test", "enable", "approve", "rollback"].includes(
      verb,
    ) &&
    !confirmed
  )
    return {
      confirm: true,
      text: `${cmd} · ${targetLabel} ${rest.join(" ")}`,
    };
  const operation = kind === "task" ? "task.control" : `${kind}.${verb}`;
  return result(
    await action(core, conversationId, operation, {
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
