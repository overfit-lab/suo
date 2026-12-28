import { useState } from "react";
import { Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import {
  defaultAgentPresets,
  parseAgentPresets,
  serializeAgentPresets,
  type AgentPreset,
} from "../../../../packages/contracts/presets.ts";
import {
  permissions,
  type PermissionMode,
} from "../../../../packages/contracts/permissions.ts";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { useBackendControls } from "../shared/useBackendControls";
import { Choice, SettingRow, SettingsGroup } from "./SettingsParts";

type Option = { value: string; label: string; disabled?: boolean };

function slugifyId(name: string, existing: Set<string>): string {
  const base =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "preset";
  if (!existing.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${base}-${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

function PresetEditor({
  initial,
  isNew,
  existingIds,
  backendOptions,
  onSave,
  onCancel,
}: {
  initial: AgentPreset;
  isNew: boolean;
  existingIds: Set<string>;
  backendOptions: Option[];
  onSave: (preset: AgentPreset) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [id, setId] = useState(initial.id);
  const [summary, setSummary] = useState(initial.summary);
  const [backend, setBackend] = useState(initial.backend);
  const [model, setModel] = useState(initial.model ?? "");
  const [effort, setEffort] = useState<AgentPreset["effort"]>(
    initial.effort ?? "",
  );
  const [permission, setPermission] = useState(initial.permission ?? "");
  const [busy, setBusy] = useState(false);

  const controls = useBackendControls(backend, model, effort ?? "");
  const permissionOptions: Option[] = [
    { value: "", label: "跟随当前对话" },
    ...permissions.map((item) => ({
      value: item.value,
      label: item.name,
    })),
  ];
  const effortOptions: Option[] = backend
    ? controls.effortItems
    : [
        { value: "", label: "跟随默认" },
        { value: "low", label: "低" },
        { value: "medium", label: "中" },
        { value: "high", label: "高" },
      ];

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const cleanName = name.trim();
    const cleanSummary = summary.trim();
    if (!cleanName || !cleanSummary) return;
    const cleanId =
      (id.trim() || slugifyId(cleanName, existingIds)).replace(
        /[^a-zA-Z0-9_-]/g,
        "-",
      );
    setBusy(true);
    try {
      await onSave({
        id: cleanId,
        name: cleanName,
        summary: cleanSummary,
        backend,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(permission
          ? { permission: permission as AgentPreset["permission"] }
          : {}),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="preset-editor" onSubmit={handleSubmit}>
      <div className="preset-editor-grid">
        <label className="preset-field">
          <span>预设名称</span>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：主力编码"
            required
          />
        </label>
        <label className="preset-field">
          <span>调用标识</span>
          <Input
            value={id}
            onChange={(e) => setId(e.target.value)}
            placeholder={isNew ? "留空自动生成" : initial.id}
          />
        </label>
      </div>
      <label className="preset-field">
        <span>适用场景</span>
        <Input
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          placeholder="一句话说明什么任务优先选用这档预设"
          required
        />
      </label>
      <div className="preset-editor-grid">
        <div className="preset-field">
          <span>助手</span>
          <Choice
            label="预设助手"
            value={backend}
            options={backendOptions}
            placeholder="跟随当前对话"
            searchable
            change={(value) => {
              setBackend(value);
              setModel("");
              setEffort("");
            }}
          />
        </div>
        {controls.isExternal && (
          <div className="preset-field">
            <span>模型</span>
            <Choice
              label="预设模型"
              value={controls.modelValue}
              options={controls.modelItems}
              searchable={controls.modelItems.length > 10}
              disabled={controls.loading || !controls.modelSupported}
              placeholder={
                controls.loading ? "正在获取模型列表…" : "由助手自行决定"
              }
              change={(value) => {
                setModel(value);
                setEffort("");
              }}
            />
          </div>
        )}
        <div className="preset-field">
          <span>思考强度</span>
          <Choice
            label="预设思考强度"
            value={backend ? controls.effortValue : (effort ?? "")}
            options={effortOptions}
            disabled={
              !!backend && (controls.loading || !controls.effortSupported)
            }
            placeholder="跟随默认"
            change={(value) => setEffort(value as AgentPreset["effort"])}
          />
        </div>
        <div className="preset-field">
          <span>默认权限</span>
          <Choice
            label="默认权限"
            value={permission}
            options={permissionOptions}
            placeholder="跟随当前对话"
            change={setPermission}
          />
        </div>
      </div>
      <div className="preset-editor-actions">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" size="sm" disabled={busy}>
          保存预设
        </Button>
      </div>
    </form>
  );
}

export function PresetSettings({
  rawPresets,
  backendOptions,
  formatBackendLabel,
  onSave,
}: {
  rawPresets: string;
  backendOptions: Option[];
  formatBackendLabel: (backend: string) => string;
  onSave: (serialized: string) => Promise<void>;
}) {
  const presets = parseAgentPresets(rawPresets);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const persist = async (next: AgentPreset[]) => {
    await onSave(serializeAgentPresets(next));
  };

  const handleSavePreset = async (
    updated: AgentPreset,
    previousId?: string,
  ) => {
    const next = previousId
      ? presets.map((item) => (item.id === previousId ? updated : item))
      : [...presets, updated];
    await persist(next);
    setEditingId(null);
    setAdding(false);
  };

  const handleDelete = async (targetId: string) => {
    await persist(presets.filter((item) => item.id !== targetId));
    if (editingId === targetId) setEditingId(null);
  };

  const handleRestoreDefaults = async () => {
    await persist(defaultAgentPresets());
    setEditingId(null);
    setAdding(false);
  };

  const existingIds = new Set(
    presets
      .filter((item) => item.id !== editingId)
      .map((item) => item.id.toLowerCase()),
  );

  return (
    <SettingsGroup title="执行预设">
      <SettingRow
        title="派活档位列表"
        note="派发子会话时按任务复杂度自动匹配对应助手、模型与思考强度，可自由增删改"
      >
        <div className="preset-toolbar">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleRestoreDefaults}
          >
            <RotateCcw />
            恢复默认
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setEditingId(null);
              setAdding(true);
            }}
          >
            <Plus />
            新增预设
          </Button>
        </div>
      </SettingRow>
      {presets.map((preset) =>
        editingId === preset.id ? (
          <PresetEditor
            key={preset.id}
            initial={preset}
            isNew={false}
            existingIds={existingIds}
            backendOptions={backendOptions}
            onSave={(next) => handleSavePreset(next, preset.id)}
            onCancel={() => setEditingId(null)}
          />
        ) : (
          <SettingRow
            key={preset.id}
            title={`${preset.name}（${preset.id}）`}
            note={
              <>
                <div>{preset.summary}</div>
                <div>
                  {[
                    preset.backend
                      ? formatBackendLabel(preset.backend)
                      : "跟随当前对话",
                    preset.model,
                    preset.effort ? `思考：${preset.effort}` : "",
                    preset.permission
                      ? `权限：${permissions.find((p) => p.value === preset.permission)?.name ?? preset.permission}`
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              </>
            }
          >
            <div className="preset-row-actions">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`编辑预设 ${preset.name}`}
                onClick={() => {
                  setAdding(false);
                  setEditingId(preset.id);
                }}
              >
                <Pencil />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`删除预设 ${preset.name}`}
                onClick={() => void handleDelete(preset.id)}
              >
                <Trash2 />
              </Button>
            </div>
          </SettingRow>
        ),
      )}
      {adding && (
        <PresetEditor
          initial={{
            id: "",
            name: "",
            summary: "",
            backend: "",
            effort: "medium",
          }}
          isNew
          existingIds={existingIds}
          backendOptions={backendOptions}
          onSave={(next) => handleSavePreset(next)}
          onCancel={() => setAdding(false)}
        />
      )}
    </SettingsGroup>
  );
}
