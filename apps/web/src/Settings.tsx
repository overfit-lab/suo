import { MemoryCount } from "./MemoryList";
import { ScrollArea } from "./components/ui/scroll-area";
import { useLayoutEffect, useRef, useState } from "react";
import {
  Bot,
  Globe,
  Boxes,
  Brain,
  Cable,
  Layers,
  RefreshCw,
  Settings2,
  Sparkles,
  Workflow,
} from "lucide-react";
import { labelOf } from "../../../packages/contracts/labels.ts";
import { action, api, flash, query, refresh } from "./api";
import type { Workspace } from "./main";
import { Automation } from "./Automation";
import { ProviderSettings, useProviders } from "./ProviderSettings";
import {
  Choice,
  SettingsGroup,
  SettingRow,
  SettingLink,
} from "./SettingsParts";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { Separator } from "./components/ui/separator";
import { RadioGroup, RadioGroupItem } from "./components/ui/radio-group";
import { confirmChoice } from "./components/Decision";
import { WebSettings } from "./WebSettings";
import "./settings.css";

const sections = [
  { value: "general", label: "通用", icon: Settings2 },
  { value: "assistants", label: "助手", icon: Bot },
  { value: "models", label: "模型服务", icon: Boxes },
  { value: "web", label: "联网", icon: Globe },
  { value: "learning", label: "记忆与学习", icon: Brain },
  { value: "skills", label: "技能", icon: Sparkles },
  { value: "connections", label: "应用连接", icon: Cable },
];
const themes = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "跟随系统" },
];
const learning = [
  { value: "on", label: "允许学习" },
  { value: "review_first", label: "先审核" },
  { value: "frozen", label: "只使用已学会的做法" },
  { value: "off", label: "关闭" },
];
const zones = Intl.supportedValuesOf("timeZone");
function General({
  work,
  save,
}: {
  work: Workspace;
  save: (key: string, value: string) => Promise<void>;
}) {
  const prefs = work.data.preferences;
  const timezone = prefs.timezone;
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <>
      <div className="settings-group">
        <h3 id="appearance">外观</h3>
        <RadioGroup
          className="themes"
          aria-labelledby="appearance"
          value={prefs.theme}
          onValueChange={(value) => save("theme", value)}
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
                <RadioGroupItem value={theme.value} />
                {theme.label}
              </span>
            </Label>
          ))}
        </RadioGroup>
      </div>
      <SettingsGroup title="个人偏好">
        <SettingRow title="你的称呼" note="梭在聊天中如何称呼你">
          <Input
            key={prefs.name}
            aria-label="你的称呼"
            maxLength={159}
            autoComplete="off"
            defaultValue={prefs.name || ""}
            placeholder="我"
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") {
                event.stopPropagation();
                event.currentTarget.value = prefs.name || "";
                event.currentTarget.blur();
              }
            }}
            onBlur={async (event) => {
              const field = event.currentTarget;
              field.value = field.value.trim();
              if (field.value !== (prefs.name || "")) {
                try {
                  await save("name", field.value);
                } catch {
                  field.value = prefs.name || "";
                }
              }
            }}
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
function Assistants({
  work,
  save,
}: {
  work: Workspace;
  save: (key: string, value: string) => Promise<void>;
}) {
  const { data, chat, edit, show } = work;
  const { data: providers = [] } = useProviders();
  const names = new Map(
    providers.map((provider) => [provider.id, provider.name]),
  );
  const [searching, setSearching] = useState(false);
  const defaultAgent = data.preferences["agent.default"];
  const active = chat.backend || defaultAgent;
  const available = [
    ...new Set([
      ...data.backends,
      ...providers
        .filter((provider) => provider.connected)
        .flatMap((provider) =>
          provider.models.map((model) => `pi/${provider.id}/${model}`),
        ),
    ]),
  ];
  const options = [
    ...new Set([...available, active, defaultAgent].filter(Boolean)),
  ].map((value) => ({
    value,
    label:
      (value.startsWith("pi/")
        ? (names.get(value.split("/")[1]) || "内置助手") + " · "
        : "") +
      labelOf(value) +
      (available.includes(value) ? "" : "（不可用）"),
    disabled: !available.includes(value),
  }));
  const choose = async (id: string, isDefault: boolean) => {
    const scope = isDefault ? "使用默认助手的聊天" : `「${chat.title}」`;
    if (
      await confirmChoice(
        `允许将${scope}的相关内容交给 ${labelOf(id)}？本机助手可能有权访问文件。`,
        { title: isDefault ? "更改默认助手" : "切换助手", accept: "确认切换" },
      )
    ) {
      if (isDefault) await save("agent.default", id);
      else await edit({ backend: id });
    }
  };
  const lookup = async () => {
    setSearching(true);
    try {
      const found = await api<string[]>("assistants/refresh", {});
      refresh();
      void query.invalidateQueries({ queryKey: ["options"] });
      flash(found.length ? `找到 ${found.length} 个助手` : "未找到本机助手");
    } finally {
      setSearching(false);
    }
  };
  return (
    <>
      <SettingsGroup title="使用偏好">
        <SettingRow title="当前聊天" note={chat.title}>
          <Choice
            label="当前聊天"
            value={active}
            options={options}
            placeholder="选择助手"
            searchable
            change={(id) => choose(id, false)}
          />
        </SettingRow>
        {(chat.model || chat.effort || chat.permission) && (
          <SettingRow
            title="当前聊天的偏好"
            note="恢复助手默认的模型、推理强度和权限模式"
          >
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                if (
                  await confirmChoice(
                    "将重置此聊天的模型、推理强度和权限模式，包括已选择的只读限制。",
                    { title: "恢复助手默认设置？", accept: "恢复默认" },
                  )
                )
                  await edit({
                    backend: active,
                    model: null,
                    effort: null,
                    permission: null,
                  });
              }}
            >
              恢复默认
            </Button>
          </SettingRow>
        )}
        <SettingRow title="默认助手" note="用于新聊天和未单独指定助手的聊天">
          <Choice
            label="默认助手"
            value={defaultAgent}
            options={options}
            placeholder="选择助手"
            searchable
            change={(id) => choose(id, true)}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="内置助手">
        <SettingLink
          title="模型服务"
          icon={<Layers />}
          status={
            data.keys.length ? `已配置 ${data.keys.length} 个` : "添加服务"
          }
          onClick={() => show("设置", "models")}
        />
      </SettingsGroup>
      <SettingsGroup title="本机助手">
        <SettingRow
          title="自动发现"
          note={
            data.backends
              .filter((id) => !id.startsWith("pi/"))
              .map(labelOf)
              .join("、") || "暂未发现已安装的助手"
          }
        >
          <Button
            variant="outline"
            size="sm"
            disabled={searching}
            onClick={lookup}
          >
            <RefreshCw className={searching ? "animate-spin" : ""} />
            重新查找
          </Button>
        </SettingRow>
      </SettingsGroup>
    </>
  );
}
import { RunSettings } from "./RunSettings";
export function Settings(work: Workspace) {
  const { section, provider, show, chat, data } = work;
  const current =
    sections.find((item) => item.value === section) || sections[0];
  const viewport = useRef<HTMLDivElement>(null);
  const listPosition = useRef(0);
  const onServiceList = current.value === "models" && !provider;
  useLayoutEffect(() => {
    viewport.current!.scrollTop = onServiceList ? listPosition.current : 0;
  }, [current.value, provider, onServiceList]);
  const open = (id: string) => show("设置", id);
  const save = async (key: string, value: string) => {
    await action(chat.id, "config", { values: { [key]: value } });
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
      <div className="page-content settings-layout" data-page="设置">
        <aside className="settings-side">
          <h1>设置</h1>
          <nav aria-label="设置分类">
            {sections.map(({ value, label, icon: Icon }) => (
              <div key={value}>
                {value === "learning" && <Separator className="my-3" />}
                <Button
                  variant="ghost"
                  onClick={() => open(value)}
                  aria-current={current.value === value ? "page" : undefined}
                >
                  <Icon />
                  {label}
                </Button>
              </div>
            ))}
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
          {!["models", "skills", "connections"].includes(current.value) && (
            <h2>{current.label}</h2>
          )}
          {current.value === "general" && <General work={work} save={save} />}
          {current.value === "assistants" && (
            <Assistants work={work} save={save} />
          )}
          {current.value === "models" && <ProviderSettings {...work} />}
          {current.value === "web" && <WebSettings data={data} save={save} />}
          {current.value === "learning" && (
            <>
              <SettingsGroup title="学习偏好">
                <SettingRow title="学习新做法" note="控制梭何时学习和复用技能">
                  <Choice
                    label="学习新做法"
                    value={data.preferences["learning.mode"]}
                    options={learning}
                    change={(value) => save("learning.mode", value)}
                  />
                </SettingRow>
              </SettingsGroup>
              <RunSettings data={data} save={save} />
              <SettingsGroup title="当前聊天">
                <SettingLink
                  title="管理记忆"
                  icon={<Brain />}
                  status={<MemoryCount chat={chat.id} cursor={data.cursor} />}
                  onClick={() => show("记忆")}
                />
                <SettingLink
                  title="查看技能"
                  icon={<Sparkles />}
                  onClick={() => open("skills")}
                />
              </SettingsGroup>
              <SettingsGroup title="所有聊天">
                <SettingLink
                  title="自动化规则"
                  icon={<Workflow />}
                  onClick={() => show("自动化")}
                />
              </SettingsGroup>
            </>
          )}
          {(current.value === "skills" || current.value === "connections") && (
            <Automation
              {...work}
              fixedTab={current.value === "skills" ? 1 : 2}
            />
          )}
        </div>
      </div>
    </ScrollArea>
  );
}
