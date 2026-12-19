import { Library } from "./Library";
import { ScrollArea } from "./components/ui/scroll-area";
import { Tabs, TabsList, TabsTrigger } from "./components/ui/tabs";
import { Input } from "./components/ui/input";
import { lazy, Suspense } from "react";
import { Skeleton } from "./components/ui/skeleton";
import { Empty, EmptyDescription } from "./components/ui/empty";
import { Calendar } from "./Calendar";
import { ArrowUpRight } from "lucide-react";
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
    go,
    panel,
    edit,
    value,
    set,
    search,
    done,
    archive,
    date,
    selectDate,
    allDays,
    setAllDays,
    calendar,
    matchingChats,
    hits,
    isFetching,
    isError,
    group,
    split,
    rows,
    title,
    time,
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
        {panel === "记忆" || panel === "项目" ? (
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
                  schedules={group.日程}
                  select={(day) => {
                    selectDate(day);
                    setAllDays(false);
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
              {panel === "搜索" && (
                <>
                  <Input
                    placeholder="搜索聊天和历史消息"
                    autoFocus
                    value={value}
                    onChange={(event) => set(event.target.value)}
                  />
                  {search &&
                    (isFetching ||
                      isError ||
                      (!matchingChats.length && !hits?.length)) && (
                      <p role="status">
                        {isFetching
                          ? "正在搜索…"
                          : isError
                            ? "搜索失败，请重试。"
                            : "没有找到匹配的聊天或消息。"}
                      </p>
                    )}
                  {matchingChats.map((row) => (
                    <Button
                      variant="plain"
                      size="plain"
                      className="line"
                      key={row.id}
                      onClick={() => go(row.id)}
                    >
                      {row.title}
                      {row.archived ? " · 已归档" : ""}
                      <ArrowUpRight />
                    </Button>
                  ))}
                  {hits?.map((msg) => (
                    <Button
                      variant="plain"
                      size="plain"
                      className="record"
                      key={msg.id}
                      onClick={() => go(msg.chat, msg.id)}
                    >
                      <small>
                        {title(msg.chat)} · {time(msg.created)}
                      </small>
                      <p>{msg.text.slice(0, 220)}</p>
                    </Button>
                  ))}
                </>
              )}
              {panel === "收件箱" && <Inbox {...work} />}
              {panel === "技能" && <Configuration {...work} kind="skill" />}
              <PanelForm {...state} />

              {group[panel] && (
                <div className="page-list">
                  {["任务", "日程"].includes(panel) && (
                    <Tabs
                      value={done ? "past" : "active"}
                      onValueChange={(v) => archive(v === "past")}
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
                      </TabsList>
                    </Tabs>
                  )}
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
                      <EmptyDescription>
                        {calendar
                          ? done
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
