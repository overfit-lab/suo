import type { Suo } from "../packages/core/index.ts";
export const testModel = "pi/openai/gpt-4.1";
export function installAssistant(core: Suo) {
  core.runtime.setKey("openai", "fixture");
  core.s.patch("preferences", {
    values: { ...core.s.prefs(), "agent.default": testModel },
  });
  const original = core.runtime.run.bind(core.runtime);
  const reflect = core.runtime.reflect.bind(core.runtime);
  core.runtime.reflect = async (request) =>
    request.backend === testModel ? "{}" : reflect(request);
  core.runtime.run = async (request) => {
    if (request.backend !== testModel) return original(request);
    const { tools, input } = request;
    const { files = [] } = request.context;
    if (tools.result_submit) {
      const contents = [];
      for (const { id } of files)
        contents.push((await tools.artifact_get.call({ id })).content);
      const file = await tools.artifact_create.call({
        title: "汇总.csv",
        content: contents.join("\n"),
      });
      await tools.result_submit.call({ summary: "已汇总", files: [file.id] });
      return "已汇总";
    }
    if (!tools.memory_propose) return "只读";
    if (input.startsWith("记住 ")) {
      const content = input.slice(3);
      await tools.memory_propose.call({ content });
      return `记下了，${content}`;
    }
    if (files.length || input.startsWith("待办 ")) {
      const title = input.slice(3);
      await core.tasks.create(
        request.context.conversationId ?? "main",
        {
          title,
          goal: input,
          files: files.map((file: { id: string }) => file.id),
          auto: !!files.length,
        },
        {},
      );
      core.scheduleDrain();
      return `已添加待办「${title}」。`;
    }
    return input;
  };
}
