import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "./components/ui/collapsible";
import { Tabs, TabsList, TabsTrigger } from "./components/ui/tabs";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { Label } from "./components/ui/label";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyMedia,
  EmptyDescription,
} from "./components/ui/empty";
import { Cable, Sparkles, Plus } from "lucide-react";
import { Button } from "./components/ui/button";
import { action, flash } from "./api";
import type { Workspace } from "./main";
import { useAutomation, json } from "./useAutomation";
import { AutomationForm } from "./AutomationForm";
import { AutomationList } from "./AutomationList";
export function Automation(work: Workspace & { fixedTab?: 1 | 2 }) {
  const state = useAutomation(work);
  const {
    data,
    chat,
    panel,
    show,
    fixedTab,
    advanced,
    setTrial,
    tab,
    switchTo,
    draft,
    edit,
    result,
    set,
    proof,
    verify,
    busy,
    rows,
    sources,
    programs,
    run,
  } = state;
  return (
    <>
      {fixedTab === undefined && (
        <Tabs
          value={String(tab)}
          onValueChange={(value) => {
            switchTo(Number(value));
            setTrial(undefined);
            edit(null);
            set(null);
            verify(null);
          }}
        >
          <TabsList className="tabs" variant="line" aria-label={panel}>
            {(advanced
              ? ["行为树", "技能", "MCP", "执行记录"]
              : ["我的规则", "技能", "应用", "最近活动"]
            ).map((label, index) => (
              <TabsTrigger key={label} value={String(index)}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}
      {fixedTab && (
        <div className="settings-heading">
          <h2>{tab === 1 ? "技能" : "应用连接"}</h2>
          {!draft &&
            (tab === 2 ? (
              <Button size="sm" variant="outline" onClick={() => edit({})}>
                <Plus />
                添加应用
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={() => show("")}>
                回聊天教梭新技能
              </Button>
            ))}
        </div>
      )}
      {(fixedTab === undefined || rows.length > 0 || draft) && (
        <p>
          {!advanced
            ? [
                "规则可以应用到所有聊天，也可以只在指定聊天中运行。",
                "梭学会的做法可以重复使用。你可以在聊天里告诉梭想让它学什么。",
                "管理梭可以使用的应用。每次操作前，梭都会请你确认。",
                "查看「" + chat.title + "」里自动处理过的事项。",
              ][tab]
            : tab === 2
              ? "全局连接 · 仅测试可信的本机命令或 HTTPS 服务"
              : chat.title + " · 沙盒 " + data.sandbox}
        </p>
      )}
      {tab === 0 && !draft && (
        <Collapsible className="mb-4">
          <CollapsibleTrigger>从目录自动处理 CSV</CollapsibleTrigger>
          <CollapsibleContent>
            {!sources.length || !programs.length ? (
              <p>先在「项目」中监听 CSV 目录，然后选择已验证的表格处理技能。</p>
            ) : (
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  const form = new FormData(event.currentTarget);
                  const program = programs.find(
                    (row) => row.id === form.get("program"),
                  )!;
                  const project = sources.find(
                    (row) => row.id === form.get("project"),
                  )!;
                  await action(chat.id, "rule.save", {
                    title: program.title + " · " + project.title,
                    spec: {
                      on: "workspace.csv_imported",
                      scope: { workspaceId: project.id },
                      root: {
                        type: "skill",
                        skillId: program.id,
                        version: program.version,
                        each: "event.rows",
                      },
                    },
                  });
                  flash("规则已启用");
                }}
              >
                <Label>
                  监听目录
                  <NativeSelect name="project">
                    {sources.map((row) => (
                      <NativeSelectOption key={row.id} value={row.id}>
                        {row.title} · {row.directory}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Label>
                <Label>
                  处理方式
                  <NativeSelect name="program">
                    {programs.map((row) => (
                      <NativeSelectOption key={row.id} value={row.id}>
                        {row.title}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Label>
                <p>
                  启用后会处理目录中尚未导入的
                  CSV，包括已有文件。结果保存为新的附件。
                </p>
                <Button type="submit">启用自动处理</Button>
              </form>
            )}
          </CollapsibleContent>
        </Collapsible>
      )}
      <AutomationForm {...state} />
      {advanced && result && (
        <section>
          <strong>运行结果</strong>
          <pre>{json(result)}</pre>
          {proof && (
            <div className="row">
              {[true, false].map((passed) => (
                <Button
                  key={String(passed)}
                  disabled={busy}
                  variant={passed ? "default" : "outline"}
                  onClick={() =>
                    run(
                      "confirm",
                      rows.find((row) => row.id === proof.id)!,
                      { run: proof.run, passed },
                    )
                  }
                >
                  {passed ? "核验正确" : "结果有误"}
                </Button>
              ))}
            </div>
          )}
        </section>
      )}
      {!rows.length &&
        !draft &&
        (fixedTab ? (
          <Empty className="mt-7 border border-solid">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                {tab === 1 ? <Sparkles /> : <Cable />}
              </EmptyMedia>
              <EmptyTitle>
                {tab === 1 ? "这个聊天还没有技能" : "还没有连接应用"}
              </EmptyTitle>
              <EmptyDescription>
                {tab === 1
                  ? "在聊天里告诉梭你希望它记住的做法。学会后，你可以在这里试用、核验或停用技能。"
                  : "添加应用后，可以在这里查看它提供的工具，选择允许梭使用的功能。"}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Empty className="empty">
            <EmptyDescription>暂无记录</EmptyDescription>
          </Empty>
        ))}
      <AutomationList {...state} />
    </>
  );
}
