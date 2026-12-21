import {
  permissionControl,
  permissionNotice,
} from "../../../packages/contracts/permissions.ts";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Box,
  Brain,
  ChevronDown,
  Layers,
  Settings2,
  ShieldCheck,
} from "lucide-react";
import { RadioMenu } from "./components/Actions";
import { Button } from "./components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./components/ui/dropdown-menu";
import { Input } from "./components/ui/input";
import { confirmChoice } from "./components/Decision";
import { api, assistantSetup } from "./api";
import { effortLabels, labelOf } from "../../../packages/contracts/labels.ts";
import type { Controls } from "../../../packages/runtimes/options.ts";
import type { Workspace } from "./main";

export function ComposerOptions({
  chat,
  data,
  edit,
  show,
  panel,
}: Pick<Workspace, "chat" | "data" | "edit" | "show" | "panel">) {
  const [modelFilter, setModelFilter] = useState("");
  const backend = chat.backend || data.preferences["agent.default"] || "";
  const builtin = backend.startsWith("pi/");
  const activeProviderId = builtin ? backend.split("/")[1] : backend;
  const defaultBackend = data.preferences["agent.default"] || "";
  const switchedFromDefault =
    !!chat.backend && !!defaultBackend && chat.backend !== defaultBackend;
  const inheritedModel = switchedFromDefault
    ? ""
    : data.preferences["agent.model"] || "";
  const queryModel = chat.model || inheritedModel;

  const options = useQuery({
    queryKey: ["options", chat.id, backend, queryModel],
    queryFn: () =>
      api<Controls>(
        `conversations/${chat.id}/options` +
          (chat.id === "new"
            ? "?" + new URLSearchParams({ backend, model: queryModel })
            : ""),
      ),
    enabled: !!backend && !panel,
    staleTime: 300000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const allModels = useQuery({
    queryKey: ["models"],
    queryFn: () => api<string[]>("models"),
    enabled: !!data.keys.length && !panel,
    staleTime: 300000,
  });

  const controls: Controls = options.data ?? { permission: permissionControl };
  const providerName = (id: string) =>
    data.providerNames?.[id] || labelOf(id) || id;

  const apiProviders = useMemo(() => {
    const modelsByProvider = new Map<string, string[]>();
    for (const fullId of allModels.data || []) {
      const pid = fullId.split("/")[1];
      if (!pid || !data.keys.includes(pid)) continue;
      const list = modelsByProvider.get(pid) ?? [];
      list.push(fullId);
      modelsByProvider.set(pid, list);
    }
    return data.keys
      .map((id) => ({
        id,
        label: providerName(id),
        models: modelsByProvider.get(id) ?? [],
      }))
      .filter((entry) => entry.models.length > 0 || idMatches(entry.id, activeProviderId));
  }, [allModels.data, data.keys, data.providerNames, activeProviderId]);

  const externalAssistants = useMemo(
    () =>
      data.backends.map((id) => ({
        id,
        label: labelOf(id),
      })),
    [data.backends],
  );

  const hasAnyProvider =
    apiProviders.length > 0 || externalAssistants.length > 0;

  const modelList = useMemo(() => {
    if (builtin) {
      return (allModels.data || [])
        .filter((id) => id.split("/")[1] === activeProviderId)
        .map((value) => ({ value, label: labelOf(value) }));
    }
    return (controls.model?.options || []).map(({ value, name }) => ({
      value,
      label: name || value,
    }));
  }, [builtin, allModels.data, activeProviderId, controls.model]);

  const filteredModels = useMemo(() => {
    const term = modelFilter.trim().toLowerCase();
    if (!term) return modelList;
    return modelList.filter(
      (item) =>
        item.label.toLowerCase().includes(term) ||
        item.value.toLowerCase().includes(term),
    );
  }, [modelList, modelFilter]);

  const activeModel = builtin
    ? backend
    : chat.model || inheritedModel || controls.model?.currentValue || "";
  const activeModelLabel =
    modelList.find((entry) => entry.value === activeModel)?.label ||
    (builtin ? labelOf(backend) : activeModel || labelOf(backend));
  const activeProviderLabel = backend ? providerName(activeProviderId) : "";

  const effortGroup = controls.effort;
  const effortItems = useMemo(() => {
    if (!effortGroup) return [];
    const items = (effortGroup.options || []).map(({ value, name }) => ({
      value,
      label: effortLabels[value] || name || value,
    }));
    if (!effortGroup.currentValue && !items.some((item) => !item.value)) {
      items.unshift({ value: "", label: "默认" });
    }
    return items;
  }, [effortGroup]);

  const switchedModel =
    !switchedFromDefault &&
    !!chat.model &&
    !!inheritedModel &&
    chat.model !== inheritedModel;
  const globalEffort =
    switchedFromDefault || switchedModel
      ? ""
      : data.preferences["agent.effort"] || "";
  const inheritedEffort = effortItems.some(
    (item) => item.value === globalEffort,
  )
    ? globalEffort
    : "";
  const activeEffort = effortGroup
    ? chat.effort || inheritedEffort || effortGroup.currentValue || ""
    : "";
  const activeEffortLabel = effortGroup
    ? effortItems.find((item) => item.value === activeEffort)?.label || "默认"
    : "";

  async function switchProvider(targetId: string, isExternal: boolean) {
    if (targetId === activeProviderId) return;
    const targetName = isExternal ? labelOf(targetId) : providerName(targetId);
    if (
      backend &&
      !(await confirmChoice(
        `允许将这段聊天的相关内容发送到 ${targetName}？`,
        { title: "更换服务商", accept: "确认切换" },
      ))
    ) {
      return;
    }
    if (isExternal) {
      await edit({ backend: targetId, model: null, effort: null });
      return;
    }
    const providerEntry = apiProviders.find((entry) => entry.id === targetId);
    const nextBackend = providerEntry?.models[0];
    if (!nextBackend) {
      show("设置", "models", targetId);
      return;
    }
    await edit({ backend: nextBackend, model: null, effort: null });
  }

  async function switchModel(value: string) {
    if (!value || value === activeModel) return;
    if (builtin) {
      await edit({ backend: value });
    } else {
      await edit({ backend, model: value });
    }
  }

  async function switchEffort(value: string) {
    if (!effortGroup) return;
    await edit({ backend, effort: value || null });
  }

  function renderPermission() {
    const group = controls.permission;
    if (!group) return null;
    const current = chat.permission || group.currentValue;
    const items = (group.options || []).map(({ value, name, description }) => ({
      value,
      description,
      label: name || value,
    }));
    const display =
      items.find((item) => item.value === current)?.label || "默认";
    return (
      <RadioMenu
        align="end"
        label="权限模式"
        value={current}
        options={items}
        change={async (value) => {
          const notice = permissionNotice(value);
          if (
            notice &&
            !(await confirmChoice(notice, {
              title: "更改权限",
              accept: "确认切换",
            }))
          )
            return;
          await edit({ backend, permission: value || null });
        }}
      >
        <Button
          variant="ghost"
          size="sm"
          className="permission-picker"
          aria-label="权限模式"
          title={`权限模式 · ${display}`}
        >
          <ShieldCheck />
          <span className="truncate">{display}</span>
          <ChevronDown />
        </Button>
      </RadioMenu>
    );
  }

  const triggerTitle = backend
    ? [
        activeProviderLabel,
        activeModelLabel,
        effortGroup ? `思考强度: ${activeEffortLabel}` : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : assistantSetup(data).title;

  const trigger = (
    <Button
      variant="ghost"
      size="sm"
      className="assistant-picker"
      aria-label="切换模型"
      title={triggerTitle}
      onClick={
        !backend && !hasAnyProvider
          ? () => show("设置", assistantSetup(data).section)
          : undefined
      }
    >
      <Box className="model-symbol" />
      <span className="truncate">{backend ? activeModelLabel : assistantSetup(data).title}</span>
      {effortGroup && activeEffort && (
        <span className="model-effort" aria-label={`思考强度 ${activeEffortLabel}`}>
          {activeEffortLabel}
        </span>
      )}
      {(!!backend || hasAnyProvider) && <ChevronDown />}
    </Button>
  );

  return (
    <>
      {backend || hasAnyProvider ? (
        <DropdownMenu
          onOpenChange={(open) => {
            if (!open) setModelFilter("");
          }}
        >
          <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            side="top"
            sideOffset={6}
            collisionPadding={10}
            className="menu composer-model-menu"
            data-suo-slot="composer-model-menu"
          >
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className="composer-submenu-trigger">
                <Layers />
                <span>服务商</span>
                <span className="composer-submenu-value">
                  {activeProviderLabel || "未选择"}
                </span>
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent
                  className="menu composer-submenu-content"
                  collisionPadding={10}
                >
                  {apiProviders.length > 0 && (
                    <>
                      <DropdownMenuLabel className="menu-heading">
                        模型服务
                      </DropdownMenuLabel>
                      <DropdownMenuRadioGroup
                        value={builtin ? activeProviderId : ""}
                        onValueChange={(value) =>
                          void switchProvider(value, false)
                        }
                      >
                        {apiProviders.map((entry) => (
                          <DropdownMenuRadioItem
                            key={entry.id}
                            value={entry.id}
                          >
                            <span className="truncate">{entry.label}</span>
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </>
                  )}
                  {apiProviders.length > 0 && externalAssistants.length > 0 && (
                    <DropdownMenuSeparator />
                  )}
                  {externalAssistants.length > 0 && (
                    <>
                      <DropdownMenuLabel className="menu-heading">
                        外部助手
                      </DropdownMenuLabel>
                      <DropdownMenuRadioGroup
                        value={!builtin ? activeProviderId : ""}
                        onValueChange={(value) =>
                          void switchProvider(value, true)
                        }
                      >
                        {externalAssistants.map((entry) => (
                          <DropdownMenuRadioItem
                            key={entry.id}
                            value={entry.id}
                          >
                            <span className="truncate">{entry.label}</span>
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => show("设置", "models")}>
                    <Settings2 />
                    <span>管理模型服务</span>
                  </DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>

            <DropdownMenuSub>
              <DropdownMenuSubTrigger
                className="composer-submenu-trigger"
                disabled={!modelList.length}
              >
                <Box />
                <span>模型</span>
                <span className="composer-submenu-value">
                  {modelList.length ? activeModelLabel : "由助手决定"}
                </span>
              </DropdownMenuSubTrigger>
              {modelList.length > 0 && (
                <DropdownMenuPortal>
                  <DropdownMenuSubContent
                    className="menu composer-submenu-content composer-models-sub"
                    collisionPadding={10}
                  >
                    {modelList.length > 10 && (
                      <div
                        className="composer-submenu-search"
                        onKeyDown={(event) => event.stopPropagation()}
                      >
                        <Input
                          aria-label="筛选模型"
                          placeholder="筛选模型…"
                          value={modelFilter}
                          onValueChange={setModelFilter}
                        />
                      </div>
                    )}
                    <div className="composer-submenu-list">
                      {filteredModels.length ? (
                        <DropdownMenuRadioGroup
                          value={activeModel}
                          onValueChange={(value) => void switchModel(value)}
                        >
                          {filteredModels.map((entry) => (
                            <DropdownMenuRadioItem
                              key={entry.value}
                              value={entry.value}
                            >
                              <span className="truncate">{entry.label}</span>
                            </DropdownMenuRadioItem>
                          ))}
                        </DropdownMenuRadioGroup>
                      ) : (
                        <p className="composer-submenu-empty">没有匹配的模型</p>
                      )}
                    </div>
                  </DropdownMenuSubContent>
                </DropdownMenuPortal>
              )}
            </DropdownMenuSub>

            <DropdownMenuSub>
              <DropdownMenuSubTrigger
                className="composer-submenu-trigger"
                disabled={!effortGroup}
              >
                <Brain />
                <span>思考强度</span>
                <span className="composer-submenu-value">
                  {effortGroup ? activeEffortLabel : "不支持"}
                </span>
              </DropdownMenuSubTrigger>
              {effortGroup && (
                <DropdownMenuPortal>
                  <DropdownMenuSubContent
                    className="menu composer-submenu-content"
                    collisionPadding={10}
                  >
                    <DropdownMenuRadioGroup
                      value={activeEffort}
                      onValueChange={(value) => void switchEffort(value)}
                    >
                      {effortItems.map((entry) => (
                        <DropdownMenuRadioItem
                          key={entry.value || "default"}
                          value={entry.value}
                        >
                          <span>{entry.label}</span>
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuPortal>
              )}
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        trigger
      )}
      <div className="permission-slot">{renderPermission()}</div>
    </>
  );
}

function idMatches(a: string, b: string) {
  return !!a && a === b;
}
