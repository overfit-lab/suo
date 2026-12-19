import { useQuery } from "@tanstack/react-query";
import { quotaFields, eventNames } from "../../../packages/contracts/policies";
import { workspaceSettings } from "../../../packages/contracts/workspace";
import { action, api, type Snapshot, type Item, timestamp } from "./api";
import { askValue } from "./components/Decision";
import {
  PreferenceInput,
  Choice,
  SettingsGroup,
  SettingRow,
} from "./SettingsParts";
import { Button } from "./components/ui/button";

export function RunSettings({
  data,
  save,
}: {
  data: Snapshot;
  save: (key: string, value: string) => Promise<void>;
}) {
  const prefs = data.preferences;
  const directory = prefs[workspaceSettings.directory];
  const usage = useQuery({
    queryKey: ["workspace-usage", data.workspaceBinding],
    queryFn: () => api<{ bytes: number }>("workspace/usage"),
    staleTime: 0,
  });
  const used = usage.data && usage.data.bytes / workspaceSettings.bytesPerMB;
  const space =
    used === undefined
      ? usage.error
        ? "请检查工作区位置和读取权限。"
        : "正在计算已用空间…"
      : `已用 ${used > 0 && used < 0.01 ? "< 0.01" : Number(used.toFixed(2))} MB。`;
  function field(
    key: string,
    title: string,
    placeholder: string,
    note?: string,
  ) {
    const initial = prefs[key] ?? "";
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
      <SettingsGroup title="主动跟进">
        <SettingRow
          title="按约定跟进"
          note="暂停期间保留待跟进事项，已设置的提醒照常送达。"
        >
          <Choice
            label="按约定跟进"
            value={prefs.proactive || "on"}
            options={[
              { value: "on", label: "开启" },
              { value: "off", label: "暂停" },
            ]}
            change={(value) => save("proactive", value)}
          />
        </SettingRow>
        {field(
          "quiet",
          "免打扰时段",
          "留空可随时跟进",
          "例如 22:00-08:00，按当前时区延后主动跟进。",
        )}
        {(data.intentions as Item[])
          .filter((row) => ["active", "due"].includes(row.status))
          .map((row) => (
            <SettingRow
              key={row.id}
              title={row.title}
              note={
                row.at
                  ? timestamp(row.at, prefs.timezone)
                  : eventNames[row.on] || row.on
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
      <SettingsGroup title="默认工作区">
        <SettingRow
          title="工作区位置"
          note={<span className="[overflow-wrap:anywhere]">{directory}</span>}
        >
          <Button
            variant="outline"
            onClick={async () => {
              const path = await askValue("更改工作区位置", directory, {
                message:
                  "各聊天可按权限读写此目录。请输入绝对路径或以 ~/ 开头的路径，留空恢复默认位置。新目录会自动创建，原文件保留在原处。",
                accept: "保存位置",
              });
              if (path !== null)
                await save(workspaceSettings.directory, path.trim());
            }}
          >
            更改位置
          </Button>
        </SettingRow>
        {field(
          workspaceSettings.quota,
          "空间配额（MB）",
          String(workspaceSettings.defaultQuotaMB),
          `${space}填写正整数。达到配额时保留已有文件，暂停增加占用空间的写入。`,
        )}
      </SettingsGroup>
      <SettingsGroup title="运行额度">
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
