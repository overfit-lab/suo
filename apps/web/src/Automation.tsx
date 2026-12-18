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
    run,
  } = state;
  const tabs = advanced
    ? { 0: "行为树", 1: "技能", 2: "MCP", 3: "执行记录" }
    : { 0: "我的规则", 3: "最近活动" };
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
            {Object.entries(tabs).map(([key, label]) => (
              <TabsTrigger key={key} value={key}>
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
                "选择助手可使用的应用功能。需要确认时，可在聊天或收件箱中审批。",
                "查看「" + chat.title + "」里自动处理过的事项。",
              ][tab]
            : tab === 2
              ? "全局连接 · 仅测试可信的本机命令或 HTTPS 服务"
              : chat.title + " · 沙盒 " + data.sandbox}
        </p>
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
            <EmptyDescription>
              {tab === 3
                ? "这个聊天的自动化活动会显示在这里"
                : tab === 0
                  ? "创建规则，让助手在指定时间或收到特定消息时执行操作。"
                  : "暂无记录"}
            </EmptyDescription>
          </Empty>
        ))}
      <AutomationList {...state} />
    </>
  );
}
