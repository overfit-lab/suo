import { Textarea } from "../components/ui/textarea";
import { useState } from "react";
import { SampleFields } from "../tree/SampleFields";
import { Button } from "../components/ui/button";
import type { Item } from "../api/api";
import { json, type ConfigurationState } from "../settings/useConfiguration";

export function SkillTrial({
  state,
  skill,
  examples,
}: {
  state: ConfigurationState;
  skill: Item;
  examples: Item[];
}) {
  const structured =
    examples[0]?.input !== undefined &&
    Object.keys(examples[0].input ?? {}).length > 0;
  const [input, edit] = useState(
    structured ? examples[0].input : json(examples[0]?.input ?? {}),
  );
  const [result, setResult] = useState<Item>();
  const [issue, setIssue] = useState("");
  function change(next: unknown) {
    edit(next);
    setResult(undefined);
    setIssue("");
  }
  async function run() {
    let value = input;
    if (!structured)
      try {
        value = JSON.parse(input);
      } catch {
        setIssue("请输入有效的 JSON。");
        return;
      }
    setIssue("");
    setResult(undefined);
    setResult(await state.run("trial", skill, { input: value }));
  }
  return (
    <details className="skill-fold">
      <summary>试运行（可选）</summary>
      {structured ? (
        <SampleFields value={input} edit={state.busy ? undefined : change} />
      ) : (
        <Textarea
          aria-label="试运行输入 JSON"
          rows={4}
          value={input}
          onValueChange={change}
          disabled={state.busy}
        />
      )}
      {issue && <p role="alert">{issue}</p>}
      <Button disabled={state.busy} variant="outline" onClick={run}>
        试运行
      </Button>
      {result && (
        <SampleFields
          label="处理结果"
          value={result.data ?? result.reason ?? result}
        />
      )}
    </details>
  );
}
