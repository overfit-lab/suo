import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { labelOf } from "../../../packages/contracts/labels.ts";
import {
  formatPiBackend,
  parseBackend,
} from "../../../packages/contracts/models.ts";
import { prefValue } from "../../../packages/contracts/settings.ts";
import { api, flash, query, refresh } from "./api";
import { Button } from "./components/ui/button";
import { useProviders } from "./ProviderSettings";
import { useBackendControls } from "./useBackendControls";
import { Choice, SettingRow, SettingsGroup } from "./SettingsParts";
import type { Workspace } from "./main";

export function AssistantSettings({
  work,
  save,
}: {
  work: Workspace;
  save: (key: string, value: string) => Promise<void>;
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

  const workerAgent = prefValue(data.preferences, "agent.worker");
  const workerModel = prefValue(data.preferences, "agent.workerModel");
  const workerEffort = prefValue(data.preferences, "agent.workerEffort");

  const defaultControls = useBackendControls(
    defaultAgent,
    defaultModel,
    defaultEffort,
  );
  const workerControls = useBackendControls(
    workerAgent,
    workerModel,
    workerEffort,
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
  const workerOptions = [
    { value: "", label: "跟随当前对话", disabled: false },
    ...[...new Set([...available, workerAgent].filter(Boolean))].map(
      formatOption,
    ),
  ];

  const choose = async (id: string, target: "default" | "worker") => {
    if (target === "worker" && !id) {
      await save("agent.worker", "");
      if (workerModel) await save("agent.workerModel", "");
      if (workerEffort) await save("agent.workerEffort", "");
      return;
    }
    if (target === "default") {
      await save("agent.default", id);
      if (defaultModel) await save("agent.model", "");
      if (defaultEffort) await save("agent.effort", "");
    } else {
      await save("agent.worker", id);
      if (workerModel) await save("agent.workerModel", "");
      if (workerEffort) await save("agent.workerEffort", "");
    }
  };

  const chooseModel = async (value: string, target: "default" | "worker") => {
    if (target === "default") {
      await save("agent.model", value);
      if (defaultEffort) await save("agent.effort", "");
    } else {
      await save("agent.workerModel", value);
      if (workerEffort) await save("agent.workerEffort", "");
    }
  };

  const lookup = async () => {
    setSearching(true);
    try {
      const found = await api<string[]>("assistants/refresh", {});
      refresh();
      for (const key of ["options", "agents", "models"])
        void query.invalidateQueries({ queryKey: [key] });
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
            change={(id) => choose(id, "default")}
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
              change={(value) => chooseModel(value, "default")}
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
      <SettingsGroup title="后台任务与委派">
        <SettingRow
          title="默认任务助手"
          note="配置后，前台对话可使用轻量模型，后台任务与委派子代理自动使用此高质量助手"
        >
          <Choice
            label="默认任务助手"
            value={workerAgent}
            options={workerOptions}
            placeholder="跟随当前对话"
            searchable
            change={(id) => choose(id, "worker")}
          />
        </SettingRow>
        {workerControls.isExternal && (
          <SettingRow
            title="默认任务模型"
            note="选择该后台任务助手默认使用的模型，并据此加载可用思考强度"
          >
            <Choice
              label="默认任务模型"
              value={workerControls.modelValue}
              options={workerControls.modelItems}
              searchable={workerControls.modelItems.length > 10}
              disabled={
                workerControls.loading || !workerControls.modelSupported
              }
              placeholder={
                workerControls.loading
                  ? "正在获取模型列表…"
                  : "由助手自行决定"
              }
              change={(value) => chooseModel(value, "worker")}
            />
          </SettingRow>
        )}
        <SettingRow
          title="默认任务思考强度"
          note="仅展示当前默认任务助手及模型支持的思考强度档位"
        >
          <Choice
            label="默认任务思考强度"
            value={workerControls.effortValue}
            options={workerControls.effortItems}
            disabled={
              !workerAgent ||
              workerControls.loading ||
              !workerControls.effortSupported
            }
            placeholder={
              !workerAgent
                ? "跟随当前对话"
                : workerControls.loading
                  ? "正在获取支持档位…"
                  : "当前模型不支持"
            }
            change={(value) => save("agent.workerEffort", value)}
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
