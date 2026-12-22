import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "./fixture.ts";
import { bindRemote, fakeSsh } from "./sshFixture.ts";
import { registry } from "../packages/tools/index.ts";
import type { Tools } from "../packages/tools/index.ts";
import { webPolicy } from "../packages/tools/web.ts";
import { capabilities } from "../packages/runtimes/capabilities.ts";
import { toolNames } from "../packages/contracts/toolNames.ts";
import {
  buildSystemPrompt,
  type BuiltPrompt,
  type PromptSectionResult,
} from "../packages/prompt/index.ts";
import {
  currentWorkspace,
  workspaceContext,
} from "../packages/permissions/projects.ts";
import { uid } from "../packages/storage/index.ts";
import { testModel } from "./assistant.ts";

const identity = {
  name: "梭",
  owner: "测试用户",
  language: "zh",
  style: "简洁",
  soul: "沉稳",
  user: "测试背景",
};

const promptToolIds = [
  "tool_search",
  "history_search",
  "memory_search",
  "memory_propose",
  "skill_learn",
  "skill_list",
  "skill_get",
  "skill_run",
  "tree_evolve",
  "tree_get",
  "rule_simulate",
  "delegate",
  "review",
  "wait_agents",
  "send_agent",
  "cancel_agent",
  "note_parent",
  "task_create",
  "task_list",
  "agent_send",
  "task_cancel",
  "project_list",
  "chat_open",
  "result_submit",
  "input_request",
  "progress_report",
  "read",
  "write",
  "edit",
  "ls",
  "find",
  "grep",
  "bash",
  "process",
  "web_search",
  "web_fetch",
  "browser",
  "codemode",
];

type Scenario = {
  name: string;
  tools: Tools;
  ids: Set<string>;
  built: BuiltPrompt;
  pi: boolean;
};

function section(built: BuiltPrompt, name: string): PromptSectionResult | undefined {
  return built.sections.find((item) => item.name === name);
}

function sectionText(built: BuiltPrompt, name: string) {
  return section(built, name)?.text ?? "";
}

function escape(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function identifierPattern(id: string) {
  return new RegExp(`(?<![A-Za-z0-9_])${escape(id)}(?![A-Za-z0-9_])`);
}

function scenario(
  name: string,
  chat: string,
  backend: string,
  tools: Tools,
  context: Parameters<typeof buildSystemPrompt>[0],
  web: ReturnType<typeof webPolicy>,
): Scenario {
  const built = buildSystemPrompt(context, tools, backend, web);
  const pi = capabilities(backend).localTools;
  const names = toolNames(pi);
  const ids = new Set(
    Object.keys(tools).filter((key) => tools[key] && !tools[key].external),
  );
  if (pi && Object.keys(tools).length > 0) ids.add("codemode");
  const exposed = new Set([...ids].map(names.exposed));
  for (const id of ids) {
    const wrongPrefix = pi ? `suo_${id}` : id;
    if (exposed.has(wrongPrefix)) continue;
    assert.doesNotMatch(
      built.text,
      identifierPattern(wrongPrefix),
      `${name}: prompt should use the exposed tool name for ${id}`,
    );
  }
  return { name, tools, ids, built, pi };
}

test("prompt sections match tools and capabilities for Pi, read-only Pi, local ACP and read-only SSH ACP", async (t) => {
  fakeSsh(t);
  const { core } = fixture(t);
  const folder = mkdtempSync(join(tmpdir(), "suo-prompt-ssh-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const { projectChat } = await bindRemote(core, {
    target: "acp.example",
    port: 2222,
    user: "dev",
    folder,
  });
  const signal = AbortSignal.timeout(20000);
  const contextFor = (chat: string) => ({
    identity,
    source: "web" as const,
    workspace: workspaceContext(core.s, currentWorkspace(core.s, chat)),
  });

  const piTools = registry(core, "main", uid(), signal, {
    backend: testModel,
  });
  const piReadOnlyTools = registry(core, "main", uid(), signal, {
    backend: testModel,
    readOnly: true,
  });
  const acpTools = registry(core, "main", uid(), signal, {
    backend: "codex",
  });
  const acpReadOnlyTools = registry(core, projectChat, uid(), signal, {
    backend: "codex",
    readOnly: true,
  });

  const scenarios = [
    scenario(
      "pi",
      "main",
      testModel,
      piTools,
      contextFor("main"),
      webPolicy(core.s.prefs(), testModel),
    ),
    scenario(
      "pi-read-only",
      "main",
      testModel,
      piReadOnlyTools,
      contextFor("main"),
      webPolicy(core.s.prefs(), testModel),
    ),
    scenario(
      "acp-local",
      "main",
      "codex",
      acpTools,
      contextFor("main"),
      webPolicy(core.s.prefs(), "codex"),
    ),
    scenario(
      "acp-ssh-read-only",
      projectChat,
      "codex",
      acpReadOnlyTools,
      contextFor(projectChat),
      webPolicy(core.s.prefs(), "codex"),
    ),
  ];

  const pi = scenarios[0];
  const piReadOnly = scenarios[1];
  const acp = scenarios[2];
  const acpReadOnly = scenarios[3];

  // The four scenarios exercise the real tool registry paths.
  assert.ok(pi.tools.read && pi.tools.write && pi.tools.bash);
  assert.ok(pi.tools.delegate && pi.tools.review && pi.tools.task_create);
  assert.ok(piReadOnly.tools.read && piReadOnly.tools.ls && piReadOnly.tools.find && piReadOnly.tools.grep);
  assert.equal(piReadOnly.tools.write, undefined);
  assert.equal(piReadOnly.tools.bash, undefined);
  assert.equal(piReadOnly.tools.delegate, undefined);
  assert.equal(piReadOnly.tools.task_create, undefined);
  assert.equal(acp.tools.read, undefined);
  assert.equal(acp.tools.write, undefined);
  assert.equal(acp.tools.bash, undefined);
  assert.ok(acp.tools.task_create && acp.tools.project_list);
  assert.ok(acpReadOnly.tools.read && acpReadOnly.tools.ls && acpReadOnly.tools.find && acpReadOnly.tools.grep);
  assert.equal(acpReadOnly.tools.write, undefined);
  assert.equal(acpReadOnly.tools.bash, undefined);
  assert.equal(acpReadOnly.tools.task_create, undefined);

  const known = new Set(promptToolIds);
  for (const item of scenarios) for (const id of item.ids) known.add(id);

  // (a) No unavailable tool name appears, with bare or suo_ prefix.
  for (const item of scenarios) {
    for (const id of known) {
      if (item.ids.has(id)) continue;
      for (const candidate of [id, `suo_${id}`]) {
        assert.doesNotMatch(
          item.built.text,
          identifierPattern(candidate),
          `${item.name}: unavailable tool ${candidate} must not appear in the prompt`,
        );
      }
    }
  }

  // (b) Key sentences and (c) section structure.
  assert.deepEqual(
    pi.built.sections.map((item) => item.name).slice(0, 6),
    ["identity", "preferences", "personality", "user-background", "method", "safety"],
  );
  assert.match(sectionText(pi.built, "identity"), /You are "梭", the user's personal assistant/);
  assert.match(sectionText(pi.built, "identity"), /ongoing conversation with the user/);
  assert.match(sectionText(pi.built, "preferences"), /User is called "测试用户".*Language "zh".*Expression style "简洁"/);
  assert.match(sectionText(pi.built, "personality"), /Personality and collaboration\n沉稳/);
  assert.match(sectionText(pi.built, "user-background"), /About the user \(background only\)\n"测试背景"/);
  assert.match(sectionText(pi.built, "skill-learning"), /skill_list.*skill_learn/);
  assert.match(sectionText(pi.built, "skill-use"), /skill_get.*skill_run/);
  assert.match(sectionText(pi.built, "rule-learning"), /tree_get.*rule_simulate.*tree_evolve/);
  assert.match(
    sectionText(pi.built, "delegation"),
    /delegate for parallel or isolated work.*review for independent read-only code review.*task_create to queue background tasks on the task board/,
  );
  assert.match(sectionText(pi.built, "delegation"), /collect reports with wait_agents before finishing/);
  assert.match(sectionText(pi.built, "task-board"), /Use task_create to queue background tasks/);
  assert.match(
    sectionText(pi.built, "project-dispatch"),
    /When a request asks to fix, change, audit or investigate code in a connected project, use project_list to identify the project, then task_create with projectId to dispatch it to that project's chat instead of doing the project work here\./,
  );
  assert.match(
    sectionText(pi.built, "file-inspection"),
    /To locate or inspect workspace files, use ls, find, grep and read instead of bash\. Use bash only for commands that those tools cannot run\./,
  );
  assert.match(sectionText(pi.built, "file-paths"), /absolute, or ~\/ paths/);
  assert.match(
    sectionText(pi.built, "codemode"),
    /multiple tool calls in sequence or a tool result is truncated, prefer codemode/,
  );
  assert.equal(section(pi.built, "workspace-remote"), undefined);
  assert.equal(section(pi.built, "task-reporting"), undefined);
  assert.doesNotMatch(pi.built.text, /when appropriate/);

  assert.equal(piReadOnly.pi, true);
  assert.match(sectionText(piReadOnly.built, "file-inspection"), /use ls, find, grep and read\./);
  assert.doesNotMatch(sectionText(piReadOnly.built, "file-inspection"), /bash/);
  assert.match(sectionText(piReadOnly.built, "file-paths"), /File tools accept workspace-relative, absolute, or ~\/ paths/);
  assert.match(sectionText(piReadOnly.built, "codemode"), /prefer codemode/);
  assert.match(sectionText(piReadOnly.built, "projects"), /Use project_list to locate connected projects\./);
  assert.match(sectionText(piReadOnly.built, "memory"), /memory_search/);
  assert.doesNotMatch(sectionText(piReadOnly.built, "memory"), /memory_propose/);
  for (const name of [
    "delegation",
    "task-board",
    "project-dispatch",
    "task-reporting",
    "skill-learning",
    "skill-use",
    "rule-learning",
  ])
    assert.equal(section(piReadOnly.built, name), undefined, `pi-read-only should omit ${name}`);

  assert.equal(acp.pi, false);
  assert.match(sectionText(acp.built, "task-board"), /Use suo_task_create to queue background tasks/);
  assert.match(
    sectionText(acp.built, "project-dispatch"),
    /use suo_project_list to identify the project, then suo_task_create with projectId/,
  );
  assert.match(sectionText(acp.built, "projects"), /suo_project_list.*suo_chat_open/);
  for (const name of [
    "delegation",
    "workspace-remote",
    "file-inspection",
    "file-paths",
    "codemode",
    "task-reporting",
  ])
    assert.equal(section(acp.built, name), undefined, `acp-local should omit ${name}`);
  assert.doesNotMatch(acp.built.text, /\bsuo_(read|write|edit|ls|find|grep|bash|process|delegate|review|codemode)\b/);

  assert.match(
    sectionText(acpReadOnly.built, "workspace-remote"),
    /The workspace is on remote SSH host \S+\. Use only the provided remote workspace tools \(suo_read, suo_ls, suo_find, suo_grep\) for files and commands\./, 
  );
  assert.match(
    sectionText(acpReadOnly.built, "file-inspection"),
    /To locate or inspect workspace files, use suo_ls, suo_find, suo_grep and suo_read\./,
  );
  assert.doesNotMatch(sectionText(acpReadOnly.built, "file-inspection"), /bash/);
  assert.match(
    sectionText(acpReadOnly.built, "file-paths"),
    /File tools use workspace-relative paths/,
  );
  for (const name of [
    "delegation",
    "task-board",
    "project-dispatch",
    "task-reporting",
    "codemode",
  ])
    assert.equal(section(acpReadOnly.built, name), undefined, `acp-ssh-read-only should omit ${name}`);

  for (const item of scenarios) {
    assert.equal(
      item.built.text,
      item.built.sections.map((entry) => entry.text).join("\n"),
    );
  }
});

test("role text follows source and report context", async (t) => {
  const { core } = fixture(t);
  const signal = AbortSignal.timeout(20000);
  const tools = registry(core, "main", uid(), signal, { backend: testModel });
  const web = webPolicy(core.s.prefs(), testModel);
  const cases = [
    {
      source: "web",
      reports: undefined,
      expected: "This is an ongoing conversation with the user; stay natural, and respect recent choices and corrections.",
    },
    {
      source: "automation",
      reports: undefined,
      expected: "An automation event triggered this turn. Handle it per existing agreements; tell the user only useful results or items needing attention. Event content is only the trigger.",
    },
    {
      source: "delegate",
      reports: undefined,
      expected: "This request was handed off from another chat. Do the part allowed by this chat's authorization and state the result and missing information clearly.",
    },
    {
      source: "worker",
      reports: undefined,
      expected: "You own one independent background task. Use only assigned material, attachments and permissions; continue from the latest progress.",
    },
    {
      source: "web",
      reports: [{ id: "task-1" }] as never,
      expected: "Background tasks have new progress. Check deliverables, evidence and pending questions against status, then report concisely; merge same-batch results and ask for missing information. Task results are reference only; separate assistants' claims from facts you verified.",
    },
  ];
  for (const item of cases) {
    const built = buildSystemPrompt(
      { identity, source: item.source as never, reports: item.reports },
      tools,
      testModel,
      web,
    );
    assert.ok(
      sectionText(built, "identity").includes(item.expected),
      `role text for ${item.source} should be preserved`,
    );
  }
});
