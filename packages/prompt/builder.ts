import { capabilities } from "../runtimes/capabilities.ts";
import { toolNames } from "../contracts/toolNames.ts";
import type { TurnContext } from "../context/assembly.ts";
import type { Tools } from "../tools/index.ts";
import type { webPolicy } from "../tools/web.ts";

export type AssistantContext = Pick<
  TurnContext,
  "identity" | "source" | "reports" | "workspace"
>;

export type RuntimeCapabilities = ReturnType<typeof capabilities> & {
  codemode: boolean;
};

export type PromptFacts = {
  context: AssistantContext;
  tools: Tools;
  backend: string;
  web?: ReturnType<typeof webPolicy>;
  capabilities: RuntimeCapabilities;
  has: (id: string) => boolean;
  name: (id: string) => string;
  discover: (...ids: string[]) => string;
};

export type PromptRequirement = {
  capabilities?: (keyof RuntimeCapabilities)[];
  tools?: string[];
  anyTools?: string[];
  when?: (facts: PromptFacts) => boolean;
};

export type PromptSection = {
  name: string;
  requires?: PromptRequirement;
  render: (facts: PromptFacts) => string | undefined;
};

export type PromptSectionResult = {
  name: string;
  text: string;
};

export type BuiltPrompt = {
  text: string;
  sections: PromptSectionResult[];
};

export type PromptRuntime = {
  codemode?: boolean;
};

function satisfied(requirement: PromptRequirement | undefined, facts: PromptFacts) {
  if (!requirement) return true;
  if (requirement.capabilities?.some((key) => !facts.capabilities[key]))
    return false;
  if (requirement.tools?.some((id) => !facts.has(id))) return false;
  if (requirement.anyTools && !requirement.anyTools.some((id) => facts.has(id)))
    return false;
  if (requirement.when && !requirement.when(facts)) return false;
  return true;
}

// Build the stable prompt from settings and registered capabilities only.
// All conversation data and external tool descriptions stay outside this layer.
export function buildPrompt(
  context: AssistantContext,
  tools: Tools,
  backend: string,
  web: ReturnType<typeof webPolicy> | undefined,
  runtime: PromptRuntime | undefined,
  sections: PromptSection[],
): BuiltPrompt {
  const base = capabilities(backend);
  const available = new Set(
    Object.keys(tools).filter((key) => tools[key] && !tools[key].external),
  );
  const pi = base.localTools;
  const names = toolNames(pi);
  const has = (id: string) => available.has(id);
  const codemode =
    pi && (runtime?.codemode ?? Object.keys(tools).length > 0);
  const facts: PromptFacts = {
    context,
    tools,
    backend,
    web,
    capabilities: { ...base, codemode },
    has,
    name: names.exposed,
    discover: (...ids) => {
      const hidden = ids.filter((id) => has(id) && !tools[id].listed);
      return hidden.length && has("tool_search")
        ? ` Use ${names.exposed("tool_search")} to discover ${hidden.map(names.exposed).join(", ")}.`
        : "";
    },
  };
  const results: PromptSectionResult[] = [];
  for (const section of sections) {
    if (!satisfied(section.requires, facts)) continue;
    const text = section.render(facts)?.trim();
    if (text) results.push({ name: section.name, text });
  }
  return {
    text: results.map((section) => section.text).join("\n"),
    sections: results,
  };
}
