import { Library } from "./Library";
import { ScrollArea } from "./components/ui/scroll-area";
import { Tabs, TabsList, TabsTrigger } from "./components/ui/tabs";
import { SearchPage } from "./SearchPage";
import { lazy, Suspense } from "react";
import { Skeleton } from "./components/ui/skeleton";
import { Empty, EmptyDescription } from "./components/ui/empty";
import { Calendar } from "./Calendar";
import { destinations } from "./destinations";
import { Button } from "./components/ui/button";

import type { Workspace } from "./main";
import { AdvancedConfiguration, Configuration } from "./Configuration";
import { Inbox } from "./Inbox";
import { usePanel } from "./usePanel";
const Settings = lazy(async () => ({
  default: (await import("./Settings")).Settings,
}));
const BehaviorTree = lazy(async () => ({
  default: (await import("./BehaviorTree")).BehaviorTree,
}));

import { PanelForm } from "./PanelForm";
import { PanelRows } from "./PanelRows";
export function Panel(work: Workspace) {
  if (work.panel !== "行为树" && work.panel !== "设置")
    return <Page {...work} />;
  return (
    <Suspense
      fallback={
        <div className="page-content" aria-busy="true">
          <Skeleton className="h-48" />
        </div>
      }
    >
      {work.panel === "行为树" ? (
        <BehaviorTree {...work} />
      ) : (
        <Settings {...work} />
      )}
    </Suspense>
  );
}

function Page(work: Workspace) {
  const state = usePanel(work);
  const {
    chat,
    panel,
    done,
    archive,
    date,
    selectDate,
    allDays,
    setAllDays,
    calendar,
    group,
    split,
  } = state;
  return (
    <ScrollArea
      className="page-frame"
      viewportProps={{
        className: "page-scroll",
        role: "region",
        tabIndex: 0,
        "aria-label": panel,
      }}
    >
      <div className="page-content" data-page={panel}>
        {panel === "记忆" ? (
          <Library key={panel + chat.id} {...state} />
        ) : (
          <>
            <h1>{panel}</h1>
            <div
              className={
                calendar
                  ? "calendar-layout"
                  : split
                    ? "page-split"
                    : "page-single"
              }
            >
              {calendar && (
                <Calendar
                  selected={date}
                  data={work.data}
                  select={(day) => {
                    selectDate(day);
                    setAllDays(false);
                    state.setDeleted(false);
                    archive(false);
                  }}
                />
              )}
              {calendar && (
                <div className="agenda-title">
                  <h2>{allDays ? "全部日程" : date.toFormat("M 月 d 日")}</h2>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setAllDays(!allDays)}
                  >
                    {allDays ? "查看当天" : "查看全部"}
                  </Button>
                </div>
              )}
              {panel === "搜索" && <SearchPage {...work} />}
              {panel === "收件箱" && <Inbox {...work} />}
              {panel === "技能" && <Configuration {...work} kind="skill" />}
              {state.submit[panel] && <PanelForm {...state} />}

              {group[panel] && (
                <div className="page-list">
                  {(panel === "任务" || calendar) && (
                    <Tabs
                      value={
                        calendar && state.deleted
                          ? "deleted"
                          : done
                            ? "past"
                            : "active"
                      }
                      onValueChange={(next) => {
                        state.setDeleted(next === "deleted");
                        archive(next === "past");
                      }}
                    >
                      <TabsList
                        className="tabs"
                        variant="line"
                        aria-label={calendar ? "日程状态" : "任务状态"}
                      >
                        <TabsTrigger value="active">
                          {calendar ? "待提醒" : "待处理"}
                        </TabsTrigger>
                        <TabsTrigger value="past">已结束</TabsTrigger>
                        {calendar && (
                          <TabsTrigger value="deleted">最近删除</TabsTrigger>
                        )}
                      </TabsList>
                    </Tabs>
                  )}
                  <PageRows state={state} />
                </div>
              )}
              {panel === "高级配置" && <AdvancedConfiguration {...work} />}
            </div>
          </>
        )}
      </div>
    </ScrollArea>
  );
}

function PageRows({ state }: { state: ReturnType<typeof usePanel> }) {
  const { panel, edit, chat, rows, calendar, done } = state;
  const Icon = destinations.find((item) => item.title === panel)?.icon;
  return (
    <>
      {panel === "话题" && (
        <Button
          variant="outline"
          onClick={() => edit({ fixed: false, focus: null })}
        >
          自动识别话题{!chat.fixed ? " ✓" : ""}
        </Button>
      )}
      {!rows.length && (
        <Empty className="empty">
          {Icon && <Icon aria-hidden="true" />}
          <EmptyDescription>
            {calendar
              ? state.deleted
                ? "最近删除的日程会保留 50 条"
                : done
                  ? "这里还没有已结束的日程"
                  : "这段时间没有待提醒的日程"
              : panel === "已归档"
                ? "归档的聊天会放在这里"
                : panel === "文件"
                  ? "在聊天中上传或生成的文件会放在这里"
                  : `暂无${done ? "已结束的" : ""}${panel}`}
          </EmptyDescription>
        </Empty>
      )}
      <PanelRows {...state} />
    </>
  );
}
