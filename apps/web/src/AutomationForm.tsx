import { meetingRule } from "../../../packages/contracts/examples";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { Label } from "./components/ui/label";
import { Textarea } from "./components/ui/textarea";
import { Input } from "./components/ui/input";
import { Button } from "./components/ui/button";
import { action, flash } from "./api";
import { type AutomationState, eventNames, json } from "./useAutomation";
export function AutomationForm({
  data,
  chat,
  show,
  fixedTab,
  advanced,
  trigger,
  setTrigger,
  tab,
  draft,
  edit,
  open,
}: AutomationState) {
  return (
    <>
      {" "}
      {!advanced && draft ? (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const title = String(form.get("title")).trim();
            if (!title) return flash("请填写名称");
            if (tab === 2) {
              await action(chat.id, "mcp.add", {
                title,
                config: {
                  transport: "streamable-http",
                  url: String(form.get("url")).trim(),
                },
              });
            } else {
              const template = String(form.get("template")).trim();
              if (!template || template.includes("{{"))
                return flash("请填写普通提醒文字");
              const keyword = String(form.get("keyword") || "").trim();
              if (trigger === "message.received" && !keyword)
                return flash("请填写触发消息");
              const reminder = {
                type: "remind",
                template:
                  trigger === "calendar.meeting_soon"
                    ? "{{event.title}} · " + template
                    : template,
              };
              const root =
                trigger === "message.received"
                  ? {
                      type: "sequence",
                      children: [
                        {
                          type: "condition",
                          path: "event.text",
                          op: "eq",
                          value: keyword,
                        },
                        reminder,
                      ],
                    }
                  : reminder;
              await action(chat.id, "rule.save", {
                title,
                spec: {
                  ...draft.spec,
                  on: trigger,
                  dedupeBy:
                    draft.spec?.on === trigger
                      ? draft.spec.dedupeBy
                      : undefined,
                  root,
                  scope: {
                    ...draft.spec?.scope,
                    conversationId: form.get("scope") || undefined,
                  },
                },
                id: draft.id,
                expectedRevision: draft.revision,
              });
            }
            edit(null);
            flash("已保存");
          }}
        >
          <Label>
            名称
            <Input
              required
              name="title"
              placeholder="名称"
              defaultValue={draft.title}
              maxLength={tab === 2 ? 25 : 100}
            />
          </Label>
          {tab === 2 ? (
            <Label>
              应用连接地址
              <Input required type="url" name="url" placeholder="https://" />
            </Label>
          ) : (
            <>
              <Label>
                适用范围
                <NativeSelect
                  name="scope"
                  defaultValue={draft.spec?.scope?.conversationId || ""}
                >
                  <NativeSelectOption value="">所有聊天</NativeSelectOption>
                  {data.chats.map((row) => (
                    <NativeSelectOption key={row.id} value={row.id}>
                      仅 {row.title}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Label>
              <Label>
                触发时机
                <NativeSelect
                  value={trigger}
                  onChange={(event) => setTrigger(event.target.value)}
                >
                  {Object.entries(eventNames)
                    .slice(0, 2)
                    .map(([key, label]) => (
                      <NativeSelectOption key={key} value={key}>
                        {label}
                      </NativeSelectOption>
                    ))}
                </NativeSelect>
              </Label>
              {trigger === "message.received" && (
                <Label>
                  当我发送这句话时
                  <Input
                    required
                    name="keyword"
                    placeholder="例如，出差清单"
                    defaultValue={draft.keyword}
                  />
                </Label>
              )}
              <Label>
                提醒内容
                <Textarea
                  key={trigger}
                  name="template"
                  required
                  rows={3}
                  defaultValue={
                    draft.template ||
                    (trigger === "calendar.meeting_soon"
                      ? "会议即将开始，请准备参会。"
                      : "")
                  }
                  placeholder="例如，带上证件、电脑和充电器"
                />
              </Label>
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => edit(null)}>
              取消
            </Button>
            <Button type="submit">
              {tab === 2 ? "添加应用" : draft.id ? "保存修改" : "保存并启用"}
            </Button>
          </div>
        </form>
      ) : !advanced ? (
        <>
          {tab === 0 && (
            <Button
              onClick={() => {
                setTrigger("message.received");
                edit({});
              }}
            >
              新建规则
            </Button>
          )}
          {tab === 0 && (
            <Button variant="ghost" onClick={() => show("行为树")}>
              查看流程图
            </Button>
          )}
          {!fixedTab && tab === 1 && (
            <Button variant="outline" onClick={() => show("")}>
              回聊天教梭新技能
            </Button>
          )}
          {!fixedTab && tab === 2 && (
            <Button onClick={() => edit({})}>添加应用</Button>
          )}
        </>
      ) : draft ? (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const title = String(form.get("title"));
            let source;
            try {
              source = JSON.parse(String(form.get("source")));
            } catch {
              return flash("请检查 JSON 格式");
            }
            await action(chat.id, ["rule.save", "skill.add", "mcp.add"][tab], {
              id: draft.id,
              expectedRevision: draft.revision,
              title,
              ...[
                { spec: source },
                { skill: { ...source, title } },
                { config: source },
              ][tab],
            });
            edit(null);
            flash("已保存");
          }}
        >
          <Input
            name="title"
            placeholder="名称"
            required
            defaultValue={draft.title}
          />
          {tab === 0 && !draft.id && (
            <Button
              variant="outline"
              onClick={() => edit({ ...draft, source: json(meetingRule) })}
            >
              载入会前提醒示例
            </Button>
          )}
          <Textarea
            className="code"
            name="source"
            spellCheck={false}
            rows={13}
            value={draft.source}
            onChange={(e) => edit({ ...draft, source: e.target.value })}
          />
          <div className="row">
            <Button type="submit">
              {tab === 0 && !draft.id ? "保存并启用" : "保存"}
            </Button>
            <Button variant="outline" onClick={() => edit(null)}>
              取消
            </Button>
          </div>
        </form>
      ) : (
        tab < 3 && (
          <Button onClick={() => open()}>
            {["新建规则", "新建技能", "添加连接"][tab]}
          </Button>
        )
      )}
    </>
  );
}
