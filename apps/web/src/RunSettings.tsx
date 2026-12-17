import { quotaFields, eventNames } from "../../../packages/contracts/policies";
import { action, type Snapshot, type Item, timestamp } from "./api";
import { Choice, SettingsGroup, SettingRow } from "./SettingsParts";
import { Input } from "./components/ui/input";
import { Button } from "./components/ui/button";

export function RunSettings({
  data,
  save,
}: {
  data: Snapshot;
  save: (key: string, value: string) => Promise<void>;
}) {
  const prefs = data.preferences;
  function field(
    key: string,
    title: string,
    placeholder: string,
    note?: string,
  ) {
    const initial = prefs[key] ?? "";
    return (
      <SettingRow key={key} title={title} note={note}>
        <Input
          aria-label={title}
          key={initial}
          defaultValue={initial}
          placeholder={placeholder}
          maxLength={159}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing)
              event.currentTarget.blur();
          }}
          onBlur={async (e) => {
            const target = e.currentTarget;
            const value = target.value.trim();
            if (value !== initial)
              try {
                await save(key, value);
              } catch {
                target.value = initial;
              }
          }}
        />
      </SettingRow>
    );
  }
  return (
    <>
      <SettingsGroup title="交流偏好">
        {field("persona", "助手名称", "梭")}
        {field("style", "表达风格", "例如，先说结论，保持简洁")}
        {field("language", "回复语言", "跟随对话")}
      </SettingsGroup>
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
