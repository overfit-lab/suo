import type { webPolicy } from "../tools/web.ts";
import type { Tools } from "../tools/index.ts";
import {
  buildPrompt,
  type AssistantContext,
  type BuiltPrompt,
  type PromptRuntime,
} from "./builder.ts";
import { promptSections } from "./sections.ts";

export type {
  AssistantContext,
  BuiltPrompt,
  PromptFacts,
  PromptRequirement,
  PromptSection,
  PromptSectionResult,
  RuntimeCapabilities,
} from "./builder.ts";

export function buildSystemPrompt(
  context: AssistantContext,
  tools: Tools,
  backend: string,
  web?: ReturnType<typeof webPolicy>,
  runtime?: PromptRuntime,
): BuiltPrompt {
  return buildPrompt(context, tools, backend, web, runtime, promptSections);
}

export function systemPrompt(
  context: AssistantContext,
  tools: Tools,
  backend: string,
  web?: ReturnType<typeof webPolicy>,
  runtime?: PromptRuntime,
) {
  return buildSystemPrompt(context, tools, backend, web, runtime).text;
}
