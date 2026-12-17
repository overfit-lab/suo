import type { Suo } from "../packages/core/index.ts";
export const testModel = "pi/openai/gpt-4.1";
export function installAssistant(core: Suo) {
  core.runtime.setKey("openai", "fixture");
  core.s.patch("preferences", {
    values: { ...core.s.prefs(), "agent.default": testModel },
  });
  const original = core.runtime.run.bind(core.runtime);
  core.runtime.run = async (request) => {
    if (request.backend !== testModel) return original(request);
    const { tools, input } = request;
    const { topic, files } = JSON.parse(request.context);
    if (tools.result_submit) {
      const contents = [];
      for (const id of files)
        contents.push((await tools.artifact_get.call({ id })).content);
      const file = await tools.artifact_create.call({
        title: "汇总.csv",
        content: contents.join("\n"),
      });
      await tools.result_submit.call({ summary: "已汇总", files: [file.id] });
      return "已汇总";
    }
    if (!tools.task_create) return "只读";
    if (input.startsWith("记住 ")) {
      const title = input.slice(3);
      await tools.memory_propose.call({ title });
      return `记下了，${title}`;
    }
    if (files.length || input.startsWith("待办 ")) {
      const title = input.slice(3);
      await tools.task_create.call({
        title,
        goal: input,
        files: files.map((file: { id: string }) => file.id),
        auto: !!files.length,
      });
      return `已添加待办「${title}」。`;
    }
    if (topic) {
      const checkpoint = [topic.checkpoint, input].filter(Boolean).join(" ");
      await tools.topic_update.call({
        id: topic.id,
        checkpoint,
        decision: input,
        expectedRevision: topic.revision,
      });
      return checkpoint + " 还没有相关任务";
    }
    return input;
  };
}
