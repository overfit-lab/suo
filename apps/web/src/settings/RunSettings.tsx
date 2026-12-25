import {
  delegationSettings,
  prefValue,
  proactiveIds,
  proactiveLabels,
  quotaFields,
  tellBudgetIds,
  tellBudgetLabels,
  workspaceLimits,
} from "../../../../packages/contracts/settings";
import { eventNames } from "../tree/treeNames";
import { approvalTtlMs } from "../../../../packages/contracts/approvals";
import { action, type ShellSnapshot, type Item, timestamp } from "../api/api";
import { useWork } from "../api/queries";
import {
  PreferenceInput,
  Choice,
  SettingsGroup,
  SettingRow,
} from "./SettingsParts";
import { Button } from "../components/ui/button";

export function RunSettings({
  data,
  save,
}: {
  data: ShellSnapshot;
  save: (key: string, value: string) => Promise<void>;
}) {
  const workQuery = useWork();
  const prefs = data.preferences;
  function field(
    key: string,
    title: string,
    placeholder: string,
    note?: string,
  ) {
    const initial = prefValue(prefs, key);
    return (
      <SettingRow key={key} title={title} note={note}>
        <PreferenceInput
          label={title}
          value={initial}
          hint={placeholder}
          save={(value) => save(key, value)}
        />
      </SettingRow>
    );
  }
  return (
    <>
      <SettingsGroup title="审批">
        {field(
          "approvalTimeoutMinutes",
          "审批等待时间（分钟）",
          "默认",
          `填 0 持续等待。留空时，普通操作等待 ${approvalTtlMs.native / 60_000} 分钟，应用调用和 SSH 主机确认等待 ${approvalTtlMs.extended / 3_600_000} 小时。`,
        )}
      </SettingsGroup>
      <SettingsGroup title="主动跟进">
        <SettingRow
          title="按约定跟进"
          note="暂停期间保留待跟进事项，已设置的提醒照常送达。"
        >
          <Choice
            label="按约定跟进"
            value={prefValue(prefs, "proactive")}
            options={proactiveIds.map((value) => ({
              value,
              label: proactiveLabels[value],
            }))}
            change={(value) => save("proactive", value)}
          />
        </SettingRow>
        {field(
          "quiet",
          "免打扰时段",
          "留空可随时跟进",
          "例如 22:00-08:00，按当前时区延后主动跟进。",
        )}
        {((workQuery.data?.intentions ?? []) as Item[])
          .filter((row) => ["active", "due"].includes(row.status))
          .map((row) => (
            <SettingRow
              key={row.id}
              title={row.title}
              note={
                row.at
                  ? timestamp(row.at, prefs.timezone)
                  : (eventNames as Record<string, string>)[row.on] || row.on
              }
            >
              <Button
                variant="outline"
                onClick={() =>
                  action(row.chat, "intention.cancel", {
                    id: row.id,
                    expectedRevision: row.revision,
                  })
                }
              >
                停止跟进
              </Button>
            </SettingRow>
          ))}
      </SettingsGroup>
      <SettingsGroup title="运行额度">
        {Object.entries(workspaceLimits).map(([key, { title, note }]) =>
          field(key, title, "0", note),
        )}
        {field(
          "delegationDepth",
          "最多委派层数",
          delegationSettings.depth,
          "填 0 暂停委派，填 1 允许助手直接分配子任务。",
        )}
        <SettingRow title="提醒助手剩余调用次数">
          <Choice
            label="提醒助手剩余调用次数"
            value={prefValue(prefs, "tellBudget")}
            options={tellBudgetIds.map((value) => ({
              value,
              label: tellBudgetLabels[value],
            }))}
            change={(value) => save("tellBudget", value)}
          />
        </SettingRow>
        {Object.entries(quotaFields).map(([key, { title, note, period }]) =>
          field(
            key,
            title,
            "不限",
            note +
              (period === "turn" ? "留空或填 0 取消上限。" : "留空取消上限。"),
          ),
        )}
      </SettingsGroup>
    </>
  );
}
