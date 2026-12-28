import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { labelOf } from "../../../../packages/contracts/labels.ts";
import {
  formatPiBackend,
  parseBackend,
} from "../../../../packages/contracts/models.ts";
import { prefValue } from "../../../../packages/contracts/settings.ts";
import { api, flash, refresh } from "../api/api";
import { keysForDomains } from "../api/queryKeys";
import { Button } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { useProviders } from "./ProviderSettings";
import { useBackendControls } from "../shared/useBackendControls";
import { PresetSettings } from "./PresetSettings";
import { Choice, SettingRow, SettingsGroup } from "./SettingsParts";
import type { Workspace } from "../main";

export function AssistantSettings({
  work,
  save,
  saveMany,
}: {
  work: Workspace;
  save: (key: string, value: string) => Promise<void>;
  saveMany: (values: Record<string, string>) => Promise<void>;
}) {
  const { data } = work;
  const { data: providers = [] } = useProviders();
  const names = new Map(
    providers.map((provider) => [provider.id, provider.name]),
  );
  const [searching, setSearching] = useState(false);

  const defaultAgent = prefValue(data.preferences, "agent.default");
  const defaultModel = prefValue(data.preferences, "agent.model");
  const defaultEffort = prefValue(data.preferences, "agent.effort");

  const rawPresets = prefValue(data.preferences, "agent.presets");
  const utilityModel = prefValue(data.preferences, "agent.utility");
  const utilityReview =
    prefValue(data.preferences, "agent.utilityReview") === "on";

  const defaultControls = useBackendControls(
    defaultAgent,
    defaultModel,
    defaultEffort,
  );

  const connectedModels = providers
    .filter((provider) => provider.connected)
    .flatMap((provider) =>
      provider.models.map((model) => formatPiBackend(provider.id, model)),
    );

  const available = [...new Set([...data.backends, ...connectedModels])];
  const formatOption = (value: string) => {
    const parsed = parseBackend(value);
    return {
      value,
      label:
        (parsed.transport === "pi"
          ? (names.get(parsed.provider ?? "") || "内置助手") + " · "
          : "") +
        labelOf(value) +
        (available.includes(value) ? "" : "（不可用）"),
      disabled: !available.includes(value),
    };
  };

  const options = [...new Set([...available, defaultAgent].filter(Boolean))].map(
    formatOption,
  );
  const presetBackendOptions = [
    { value: "", label: "跟随当前对话", disabled: false },
    ...available.map(formatOption),
  ];
  const utilityOptions = [
    { value: "", label: "自动（随当前模型服务）", disabled: false },
    ...[...new Set([...connectedModels, utilityModel].filter(Boolean))].map(
      formatOption,
    ),
  ];

  const chooseDefault = async (id: string) => {
    const values: Record<string, string> = { "agent.default": id };
    if (defaultModel) values["agent.model"] = "";
    if (defaultEffort) values["agent.effort"] = "";
    await saveMany(values);
  };

  const chooseDefaultModel = async (value: string) => {
    const values: Record<string, string> = { "agent.model": value };
    if (defaultEffort) values["agent.effort"] = "";
    await saveMany(values);
  };

  const lookup = async () => {
    setSearching(true);
    try {
      const found = await api<string[]>("assistants/refresh", {});
      await refresh(keysForDomains("shell", "options", "agents", "models"));
      flash(found.length ? `找到 ${found.length} 个助手` : "未找到本机助手");
    } finally {
      setSearching(false);
    }
  };

  return (
    <>
      {!available.length && (
        <p role="status">
          在「模型服务」中配置模型，或安装本机助手后点「重新查找」。
        </p>
      )}
      <SettingsGroup title="默认对话助手">
        <SettingRow
          title="默认助手"
          note="用于新聊天和未单独指定助手的聊天；单个聊天可在底部输入框随时切换"
        >
          <Choice
            label="默认助手"
            value={defaultAgent}
            options={options}
            placeholder="选择助手"
            searchable
            change={chooseDefault}
          />
        </SettingRow>
        {defaultControls.isExternal && (
          <SettingRow
            title="默认模型"
            note="选择该外部助手默认使用的模型，并据此加载可用思考强度"
          >
            <Choice
              label="默认模型"
              value={defaultControls.modelValue}
              options={defaultControls.modelItems}
              searchable={defaultControls.modelItems.length > 10}
              disabled={
                defaultControls.loading || !defaultControls.modelSupported
              }
              placeholder={
                defaultControls.loading
                  ? "正在获取模型列表…"
                  : "由助手自行决定"
              }
              change={chooseDefaultModel}
            />
          </SettingRow>
        )}
        <SettingRow
          title="默认思考强度"
          note="仅展示当前默认助手及模型支持的思考强度档位"
        >
          <Choice
            label="默认思考强度"
            value={defaultControls.effortValue}
            options={defaultControls.effortItems}
            disabled={
              !defaultAgent ||
              defaultControls.loading ||
              !defaultControls.effortSupported
            }
            placeholder={
              !defaultAgent
                ? "请先选择默认助手"
                : defaultControls.loading
                  ? "正在获取支持档位…"
                  : "当前模型不支持"
            }
            change={(value) => save("agent.effort", value)}
          />
        </SettingRow>
      </SettingsGroup>
      <PresetSettings
        rawPresets={rawPresets}
        backendOptions={presetBackendOptions}
        formatBackendLabel={(value) => formatOption(value).label}
        onSave={(serialized) => save("agent.presets", serialized)}
      />
      <SettingsGroup title="工具模型">
        <SettingRow
          title="轻量工具模型"
          note={
            connectedModels.length
              ? "用于对话标题生成等轻量后台任务，建议选择响应快、成本低的模型服务"
              : "用于对话标题生成等轻量后台任务，请先在「模型服务」中配置至少一个模型服务"
          }
        >
          <Choice
            label="轻量工具模型"
            value={utilityModel}
            options={utilityOptions}
            placeholder="自动（随当前模型服务）"
            searchable={utilityOptions.length > 8}
            disabled={!connectedModels.length && !utilityModel}
            change={(id) => save("agent.utility", id)}
          />
        </SettingRow>
        <SettingRow
          title="命令风险预审"
          note="规则要求审批的命令先由工具模型预审：判定安全时自动通过，存在风险时再交由你审批"
        >
          <Switch
            aria-label="命令风险预审"
            checked={utilityReview}
            disabled={!connectedModels.length && !utilityModel}
            onCheckedChange={(checked) =>
              save("agent.utilityReview", checked ? "on" : "off")
            }
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="本机助手">
        <SettingRow
          title="自动发现"
          note={
            data.backends
              .filter((id) => parseBackend(id).transport !== "pi")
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
