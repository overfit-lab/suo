import { Label } from "./components/ui/label";
import { Textarea } from "./components/ui/textarea";
import { Input } from "./components/ui/input";
import { Button } from "./components/ui/button";
import { action, ApiError, flash } from "./api";
import type { ConfigurationState } from "./useConfiguration";

export function ConfigurationForm({
  chat,
  advanced,
  kind,
  draft,
  edit,
  open,
}: ConfigurationState) {
  if (kind === "history") return null;
  if (!draft)
    return advanced ? (
      <Button onClick={() => open()}>
        {{ rule: "新建规则", skill: "新建技能", mcp: "添加连接" }[kind]}
      </Button>
    ) : null;
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const title = String(form.get("title")).trim();
        if (!title) return flash("请填写名称");
        let source;
        if (advanced) {
          try {
            source = JSON.parse(String(form.get("source")));
          } catch {
            return flash("请检查 JSON 格式");
          }
        } else {
          source = {
            transport: "streamable-http",
            url: String(form.get("url")).trim(),
          };
        }
        if (kind === "rule") {
          await action(chat.id, "rule.save", {
            id: draft.id,
            expectedRevision: draft.revision,
            title,
            spec: source,
          });
        } else if (kind === "skill") {
          try {
            await action(chat.id, "skill.add", {
              id: draft.id,
              expectedRevision: draft.revision,
              title,
              skill: { ...source, title },
            });
          } catch (error) {
            if (error instanceof ApiError) return;
            throw error;
          }
        } else {
          await action(chat.id, "mcp.add", { title, config: source });
        }
        edit(null);
        flash("已保存");
      }}
    >
      <Label>
        名称
        <Input
          name="title"
          placeholder="名称"
          required
          defaultValue={draft.title}
          maxLength={advanced ? undefined : 25}
        />
      </Label>
      {advanced ? (
        <Textarea
          className="code"
          name="source"
          spellCheck={false}
          rows={13}
          value={draft.source}
          onValueChange={(nextValue) => edit({ ...draft, source: nextValue })}
        />
      ) : (
        <Label>
          应用连接地址
          <Input required type="url" name="url" placeholder="https://" />
        </Label>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={() => edit(null)}>
          取消
        </Button>
        <Button type="submit">
          {!advanced
            ? "添加应用"
            : kind === "rule" && !draft.id
              ? "保存并启用"
              : "保存"}
        </Button>
      </div>
    </form>
  );
}
