import { Library } from "../library/Library";
import { ScrollArea } from "../components/ui/scroll-area";
import { ViewTabs } from "../components/ui/tabs";
import { SearchPage } from "../search/SearchPage";
import { lazy, Suspense } from "react";
import { Skeleton } from "../components/ui/skeleton";
import { Empty, EmptyDescription } from "../components/ui/empty";
import { Calendar } from "../calendar/Calendar";
import { destinationFor } from "../api/destinations";
import { Button } from "../components/ui/button";

import type { Workspace } from "../main";
import { AdvancedConfiguration, Configuration } from "../settings/Configuration";
import { usePanel } from "./usePanel";
const Settings = lazy(async () => ({
  default: (await import("../settings/Settings")).Settings,
}));
const BehaviorTree = lazy(async () => ({
  default: (await import("../tree/BehaviorTree")).BehaviorTree,
}));

import { PanelForm } from "./PanelForm";
import { PanelRows } from "./PanelRows";
import { InboxDetail } from "../inbox/InboxDetail";
export function Panel(work: Workspace) {
  if (work.panel !== "tree" && work.panel !== "settings")
    return (
      <Page
        key={work.chat.id + ":" + work.panel + ":" + (work.item || "")}
        {...work}
      />
    );
  return (
    <Suspense
      fallback={
        <div className="page-content" aria-busy="true">
          <Skeleton className="h-48" />
        </div>
      }
    >
      {work.panel === "tree" ? (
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
    title,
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
        "aria-label": title,
      }}
    >
      <div className="page-content" data-page={panel}>
        {panel === "memory" ? (
          <Library key={panel + chat.id} {...state} />
        ) : panel === "inbox" ? (
          <InboxDetail {...work} />
        ) : (
          <>
            <h1>{title}</h1>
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
              {panel === "search" && <SearchPage {...work} />}
              {panel === "skills" && <Configuration {...work} kind="skill" />}
              {state.submit[panel] && <PanelForm {...state} />}

              {group[panel] && (
                <div className="page-list">
                  {panel === "tasks" || calendar ? (
                    <ViewTabs<string>
                      label={calendar ? "日程状态" : "任务状态"}
                      value={
                        calendar && state.deleted
                          ? "deleted"
                          : done
                            ? "past"
                            : "active"
                      }
                      options={{
                        active: calendar ? "待提醒" : "待处理",
                        past: "已结束",
                        ...(calendar ? { deleted: "最近删除" } : {}),
                      }}
                      change={(next) => {
                        state.setDeleted(next === "deleted");
                        archive(next === "past");
                      }}
                    >
                      <PageRows state={state} />
                    </ViewTabs>
                  ) : (
                    <PageRows state={state} />
                  )}
                </div>
              )}
              {panel === "advanced" && <AdvancedConfiguration {...work} />}
            </div>
          </>
        )}
      </div>
    </ScrollArea>
  );
}

function PageRows({ state }: { state: ReturnType<typeof usePanel> }) {
  const { panel, rows, calendar, done, title } = state;
  const Icon = destinationFor(panel)?.icon;
  return (
    <>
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
              : panel === "archive"
                ? "归档的聊天会放在这里"
                : panel === "files"
                  ? "在聊天中上传或生成的文件会放在这里"
                  : `暂无${done ? "已结束的" : ""}${title}`}
          </EmptyDescription>
        </Empty>
      )}
      <PanelRows {...state} />
    </>
  );
}
