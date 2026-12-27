import { ProjectSettings } from "./ProjectSettings";
import { ProfileSettings } from "./ProfileSettings";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { Item } from "../../../../packages/contracts/index";
import { MemoryCount } from "../library/MemoryList";
import { ScrollArea } from "../components/ui/scroll-area";
import { useLayoutEffect, useRef, useState } from "react";
import {
  FolderOpen,
  Bot,
  Globe,
  Boxes,
  Brain,
  Cable,
  Fingerprint,
  Settings2,
  Timer,
  MessageCircle,
  Mail,
  Rss,
} from "lucide-react";
import { action, api } from "../api/api";
import { useAutomation } from "../api/queries";
import { queryKeys } from "../api/queryKeys";
import type { Workspace } from "../main";
import {
  skillTimeoutDefaults,
  skillTimeoutPreferenceKeys,
  type SkillTimeoutEntry,
} from "../../../../packages/contracts/skills";
import {
  learningModeIds,
  learningModeLabels,
  prefValue,
  themeIds,
  themeLabels,
} from "../../../../packages/contracts/settings";
import { AssistantSettings } from "./AssistantSettings";
import { ProviderSettings } from "./ProviderSettings";
import {
  Choice,
  SettingsGroup,
  SettingRow,
  SettingLink,
  PreferenceInput,
} from "./SettingsParts";
import { Button } from "../components/ui/button";
import { Label } from "../components/ui/label";
import { Input } from "../components/ui/input";
import { Radio, RadioIndicator, RadioGroup } from "@ui-sdk/react/radio";
import { RunSettings } from "./RunSettings";
import { WebSettings } from "./WebSettings";
import { QqSettings } from "./QqSettings";
import { WeixinSettings } from "./WeixinSettings";
import { FeedSettings } from "./FeedSettings";
import { EmailSettings } from "./EmailSettings";
import { McpSettings } from "./McpSettings";
import "./settings.css";

const sectionGroups = [
  {
    title: "基础",
    items: [
      { value: "general", label: "通用", icon: Settings2 },
      { value: "profile", label: "个性设定", icon: Fingerprint },
    ],
  },
  {
    title: "助手与能力",
    items: [
      { value: "assistants", label: "助手", icon: Bot },
      { value: "models", label: "模型服务", icon: Boxes },
      { value: "web", label: "联网", icon: Globe },
      { value: "learning", label: "记忆与学习", icon: Brain },
    ],
  },
  {
    title: "通道与连接",
    items: [
      { value: "weixin", label: "微信", icon: MessageCircle },
      { value: "qq", label: "QQ 机器人", icon: MessageCircle },
      { value: "email", label: "电子邮件", icon: Mail },
      { value: "feeds", label: "订阅源", icon: Rss },
      { value: "connections", label: "应用连接", icon: Cable },
    ],
  },
  {
    title: "工作区与运行",
    items: [
      { value: "projects", label: "项目", icon: FolderOpen },
      { value: "runs", label: "跟进与额度", icon: Timer },
    ],
  },
] as const;
const sections = sectionGroups.flatMap((group) => [...group.items]);
const themes = themeIds.map((value) => ({
  value,
  label: themeLabels[value],
}));
const learning = learningModeIds.map((value) => ({
  value,
  label: learningModeLabels[value],
}));
const skillTimeoutFields: {
  entry: SkillTimeoutEntry;
  title: string;
  note: string;
}[] = [
  {
    entry: "test",
    title: "自测超时（秒）",
    note: "提交程序技能时运行测试和示例回放的时限。留空使用默认值。",
  },
  {
    entry: "check",
    title: "检查器超时（秒）",
    note: "每次程序执行后运行检查器的时限。留空使用默认值。",
  },
  {
    entry: "program",
    title: "运行超时（秒）",
    note: "每次执行程序技能的时限。留空使用默认值。",
  },
];
const zones = Intl.supportedValuesOf("timeZone");
function LearningHistory({ chat }: { chat: string }) {
  const automation = useAutomation();
  const { data: rows, isError, refetch } = useQuery({
    queryKey: queryKeys.learning(chat),
    queryFn: () => api<Item[]>(`learning/${chat}`),
  });
  const stop = useMutation({
    mutationFn: (id: string) => api("maintenance/stop", { id }),
    onSuccess: () => refetch(),
  });
  if (isError) return <p role="alert">学习记录加载失败，请刷新后重试。</p>;
  if (!rows?.length) return null;
  const names = new Map(
    [...(automation.data?.skills ?? []), ...(automation.data?.rules ?? [])].map(
      (item) => [item.id, item.title],
    ),
  );
  function note(row: Item) {
    if (row.status === "queued") return "排队中";
    if (!row.summary) return "进行中";
    const titles = [...(row.result?.skills ?? []), ...(row.result?.rules ?? [])]
      .map((id) => names.get(id))
      .filter(Boolean);
    return [row.summary, ...titles.map((title) => `「${title}」`)].join(" · ");
  }
  return (
    <SettingsGroup title="当前聊天的学习记录">
      {rows.map((row) => (
        <SettingRow key={row.id} title={row.title} note={note(row)}>
          {(row.status === "queued" || row.status === "running") && (
            <Button
              variant="outline"
              size="sm"
              aria-label={`停止${row.title}`}
              disabled={stop.isPending}
              onClick={() => stop.mutate(row.id)}
            >
              停止
            </Button>
          )}
          <time
            data-suo-slot="learning-date"
            dateTime={new Date(row.created).toISOString()}
          >
            {new Date(row.created).toLocaleString("zh-CN", {
              dateStyle: "short",
              timeStyle: "short",
            })}
          </time>
        </SettingRow>
      ))}
    </SettingsGroup>
  );
}
function General({
  work,
  save,
}: {
  work: Workspace;
  save: (key: string, value: string) => Promise<void>;
}) {
  const prefs = work.data.preferences;
  const timezone = prefValue(prefs, "timezone");
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <>
      <div className="settings-group">
        <h3 id="appearance">外观</h3>
        <RadioGroup
          className="themes"
          aria-labelledby="appearance"
          value={prefValue(prefs, "theme")}
          onValueChange={(value) => {
            if (value) return save("theme", value);
          }}
        >
          {themes.map((theme) => (
            <Label key={theme.value} className="theme-choice">
              <span className={"theme-preview " + theme.value} aria-hidden>
                {[0, 1].map((half) => (
                  <span key={half} className="theme-half">
                    <span className="theme-window">
                      <span className="theme-nav" />
                      <span className="theme-chat">
                        <span />
                        <span />
                        <span />
                      </span>
                    </span>
                  </span>
                ))}
              </span>
              <span className="theme-caption">
                <Radio value={theme.value} aria-label={theme.label}>
                  <RadioIndicator />
                </Radio>
                {theme.label}
              </span>
            </Label>
          ))}
        </RadioGroup>
      </div>
      <SettingsGroup title="个人偏好">
        <SettingRow title="你的称呼" note="助手在聊天中如何称呼你">
          <PreferenceInput
            label="你的称呼"
            value={prefValue(prefs, "name")}
            hint="我"
            save={(value) => save("name", value)}
          />
        </SettingRow>
        <SettingRow title="时区" note="用于日程、提醒和消息时间">
          <Choice
            label="时区"
            value={timezone}
            change={(value) => save("timezone", value)}
            searchable
            options={[...new Set([local, "UTC", timezone, ...zones])].map(
              (value) => ({ value, label: value }),
            )}
          />
        </SettingRow>
      </SettingsGroup>
    </>
  );
}
export function Settings(work: Workspace) {
  const { section, provider, show, chat, data } = work;
  const current =
    sections.find((item) => item.value === section) || sections[0];
  const [keyword, search] = useState("");
  const matches = sections.filter((item) =>
    item.label.toLowerCase().includes(keyword.trim().toLowerCase()),
  );
  const viewport = useRef<HTMLDivElement>(null);
  const listPosition = useRef(0);
  const onServiceList = current.value === "models" && !provider;
  useLayoutEffect(() => {
    viewport.current!.scrollTop = onServiceList ? listPosition.current : 0;
  }, [current.value, provider, onServiceList]);
  const open = (id: string) => {
    search("");
    return show("settings", id);
  };
  const saveMany = async (values: Record<string, string>) => {
    await action(chat.id, "config", { values });
  };
  const save = async (key: string, value: string) => {
    await saveMany({ [key]: value });
  };
  return (
    <ScrollArea
      className="page-frame"
      viewportProps={{
        className: "page-scroll",
        role: "region",
        tabIndex: 0,
        "aria-label": "设置",
        ref: viewport,
        onScroll: (event) => {
          if (onServiceList)
            listPosition.current = event.currentTarget.scrollTop;
        },
      }}
    >
      <div className="page-content settings-layout" data-page="settings">
        <aside className="settings-side">
          <h1>设置</h1>
          <nav aria-label="设置分类">
            <Input
              type="search"
              aria-label="查找设置分类"
              placeholder="查找设置分类"
              value={keyword}
              onValueChange={search}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Escape" && keyword) {
                  event.stopPropagation();
                  event.preventDefault();
                  search("");
                }
                if (event.key === "Enter" && matches.length)
                  open(matches[0].value);
              }}
            />
            {!matches.length && <p role="status">试试其他分类名称</p>}
            {sectionGroups.map((group) => {
              const items = group.items.filter((item) =>
                item.label
                  .toLowerCase()
                  .includes(keyword.trim().toLowerCase()),
              );
              if (!items.length) return null;
              return (
                <div key={group.title} className="settings-nav-group">
                  <span className="settings-nav-heading">{group.title}</span>
                  {items.map(({ value, label, icon: Icon }) => (
                    <Button
                      key={value}
                      variant="ghost"
                      onClick={() => open(value)}
                      aria-current={
                        current.value === value ? "page" : undefined
                      }
                    >
                      <Icon />
                      {label}
                    </Button>
                  ))}
                </div>
              );
            })}
          </nav>
          <div className="settings-mobile">
            <Choice
              label="设置分类"
              value={current.value}
              change={open}
              options={sections}
            />
          </div>
        </aside>
        <div className="settings-pane" key={current.value}>
          {!["models", "weixin", "qq", "email", "feeds", "connections"].includes(
            current.value,
          ) && <h2>{current.label}</h2>}
          {current.value === "general" && <General work={work} save={save} />}
          {current.value === "profile" && (
            <ProfileSettings
              unsaved={work.unsaved}
              prefs={data.preferences}
              save={save}
            />
          )}
          {current.value === "assistants" && (
            <AssistantSettings work={work} save={save} saveMany={saveMany} />
          )}
          {current.value === "models" && <ProviderSettings {...work} />}
          {current.value === "web" && <WebSettings data={data} save={save} />}
          {current.value === "weixin" && (
            <WeixinSettings title={current.label} />
          )}
          {current.value === "qq" && (
            <QqSettings data={data} title={current.label} />
          )}
          {current.value === "email" && (
            <EmailSettings data={data} title={current.label} />
          )}
          {current.value === "feeds" && (
            <FeedSettings data={data} title={current.label} />
          )}
          {current.value === "projects" && <ProjectSettings work={work} />}
          {current.value === "runs" && <RunSettings data={data} save={save} />}
          {current.value === "learning" && (
            <>
              <SettingsGroup title="学习偏好">
                <SettingRow
                  title="学习新做法"
                  note="对话静默后整合记忆，空闲时提炼技能与规则；程序技能提交时自动自测。允许学习时新版本立即生效，可回滚；先审核时等待批准。调用助手计入自动唤醒额度。"
                >
                  <Choice
                    label="学习新做法"
                    value={prefValue(data.preferences, "learning.mode")}
                    options={learning}
                    change={(value) => save("learning.mode", value)}
                  />
                </SettingRow>
              </SettingsGroup>
              <SettingsGroup title="技能执行">
                {skillTimeoutFields.map(({ entry, title, note }) => (
                  <SettingRow key={entry} title={title} note={note}>
                    <PreferenceInput
                      label={title}
                      value={prefValue(
                        data.preferences,
                        skillTimeoutPreferenceKeys[entry],
                      )}
                      hint={String(skillTimeoutDefaults[entry])}
                      save={(value) =>
                        save(skillTimeoutPreferenceKeys[entry], value)
                      }
                    />
                  </SettingRow>
                ))}
              </SettingsGroup>
              <SettingsGroup title="当前聊天">
                <SettingLink
                  title="管理记忆"
                  icon={<Brain />}
                  status={<MemoryCount chat={chat.id} />}
                  onClick={() => work.openChild("memory")}
                />
              </SettingsGroup>
              <LearningHistory chat={chat.id} />
            </>
          )}
          {current.value === "connections" && <McpSettings chat={chat} />}
        </div>
      </div>
    </ScrollArea>
  );
}
