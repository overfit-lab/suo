import { SkillLibrary } from "./SkillLibrary";
import { useState } from "react";
import { Tabs, TabsList, TabsTrigger } from "./components/ui/tabs";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyMedia,
  EmptyDescription,
} from "./components/ui/empty";
import { Cable, Sparkles, Plus } from "lucide-react";
import { Button } from "./components/ui/button";
import type { Workspace } from "./main";
import {
  useConfiguration,
  json,
  type ConfigurationKind,
} from "./useConfiguration";
import { ConfigurationForm } from "./ConfigurationForm";
import { ConfigurationList } from "./ConfigurationList";

const tabs: Record<ConfigurationKind, string> = {
  rule: "规则配置",
  skill: "技能",
  mcp: "MCP",
  history: "执行记录",
};

export function AdvancedConfiguration(work: Workspace) {
  const [kind, select] = useState<ConfigurationKind>("rule");
  return (
    <>
      <Tabs
        value={kind}
        onValueChange={(value) => select(value as ConfigurationKind)}
      >
        <TabsList className="tabs" variant="line" aria-label={work.panel}>
          {Object.entries(tabs).map(([value, label]) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Configuration {...work} key={kind} kind={kind} />
    </>
  );
}

export function Configuration(work: Workspace & { kind: ConfigurationKind }) {
  const state = useConfiguration(work);
  const {
    data,
    chat,
    advanced,
    kind,
    draft,
    edit,
    result,
    proof,
    busy,
    rows,
    run,
  } = state;
  return (
    <>
      {!advanced && (
        <div className="settings-heading">
          <h2>{kind === "skill" ? "技能" : "应用连接"}</h2>
          {!draft &&
            (kind === "mcp" ? (
              <Button size="sm" variant="outline" onClick={() => edit({})}>
                <Plus />
                添加应用
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={() => work.show("")}>
                回聊天教梭新技能
              </Button>
            ))}
        </div>
      )}
      {(advanced || rows.length > 0 || draft) && (
        <p>
          {!advanced
            ? kind === "skill"
              ? chat.title
              : "选择助手可使用的应用功能。需要确认时，可在聊天或收件箱中审批。"
            : kind === "mcp"
              ? "全局连接 · 仅测试可信的本机命令或 HTTPS 服务"
              : chat.title}
        </p>
      )}
      <ConfigurationForm {...state} />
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
        (!advanced ? (
          <Empty className="mt-7 border border-solid">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                {kind === "skill" ? <Sparkles /> : <Cable />}
              </EmptyMedia>
              <EmptyTitle>
                {kind === "skill" ? "这个聊天还没有技能" : "还没有连接应用"}
              </EmptyTitle>
              <EmptyDescription>
                {kind === "skill"
                  ? "在聊天里告诉梭你希望它记住的做法。学会后，你可以在这里试用、核验或停用技能。"
                  : "添加应用后，可以在这里查看它提供的工具，选择允许梭使用的功能。"}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Empty className="empty">
            <EmptyDescription>
              {kind === "history"
                ? "这个聊天的执行记录会显示在这里"
                : kind === "rule"
                  ? "可以在行为树中创建规则。"
                  : "暂无记录"}
            </EmptyDescription>
          </Empty>
        ))}
      {kind === "skill" ? (
        <SkillLibrary {...state} key={chat.id} />
      ) : (
        <ConfigurationList {...state} />
      )}
    </>
  );
}
