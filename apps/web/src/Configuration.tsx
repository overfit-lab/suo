import { SkillLibrary } from "./SkillLibrary";
import { McpSettings } from "./McpSettings";
import { useState } from "react";
import { ViewTabs } from "./components/ui/tabs";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyMedia,
  EmptyDescription,
} from "./components/ui/empty";
import { Sparkles } from "lucide-react";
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
    <ViewTabs label={work.panel} value={kind} options={tabs} change={select}>
      <Configuration {...work} key={kind} kind={kind} />
    </ViewTabs>
  );
}

export function Configuration(work: Workspace & { kind: ConfigurationKind }) {
  if (work.kind === "mcp") {
    return <McpSettings data={work.data} chat={work.chat} />;
  }
  const state = useConfiguration(work);
  const { chat, advanced, kind, draft, result, rows } = state;
  return (
    <>
      {kind !== "skill" && (advanced || rows.length > 0 || draft) && (
        <p>{chat.title}</p>
      )}
      <ConfigurationForm {...state} />
      {advanced && result && (
        <section>
          <strong>运行结果</strong>
          <pre>{json(result)}</pre>
        </section>
      )}
      {!rows.length &&
        !draft &&
        (!advanced ? (
          <Empty className="mt-7 border border-solid">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Sparkles />
              </EmptyMedia>
              <EmptyTitle>还没有技能</EmptyTitle>
              <EmptyDescription>
                在聊天里告诉梭你希望它记住的做法。学会后，你可以在这里启用、试用或停用技能。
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
        <SkillLibrary {...state} />
      ) : (
        <ConfigurationList {...state} />
      )}
    </>
  );
}
