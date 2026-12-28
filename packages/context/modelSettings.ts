import { transportOf } from "../contracts/models.ts";
import { findAgentPreset, parseAgentPresets } from "../contracts/presets.ts";
import {
  effortValues,
  type EffortLevel,
} from "../contracts/settings.ts";

export { effortValues };
export type { EffortLevel };

export interface ModelCarrier {
  backend?: string | null;
  model?: string | null;
  effort?: string | null;
  [key: string]: unknown;
}

export interface EffectiveModelSettings {
  backend: string;
  model: string | null;
  effort: string | null;
}

export function resolveConversationModel(
  prefs: Record<string, string>,
  conversation: ModelCarrier,
  overrideBackend?: string,
): EffectiveModelSettings {
  const defaultBackend = prefs["agent.default"] || "";
  const defaultModel = prefs["agent.model"] || null;
  const defaultEffort = prefs["agent.effort"] || null;
  const selectedBackend = conversation.backend || defaultBackend;
  const effectiveBackend = overrideBackend || selectedBackend;
  if (overrideBackend && overrideBackend !== selectedBackend)
    return { backend: overrideBackend, model: null, effort: null };
  const switchedBackend =
    !!conversation.backend &&
    !!defaultBackend &&
    conversation.backend !== defaultBackend;
  const effectiveModel = switchedBackend
    ? conversation.model || null
    : conversation.model || defaultModel;
  const switchedModel =
    !switchedBackend &&
    !!conversation.model &&
    !!defaultModel &&
    conversation.model !== defaultModel;
  const effectiveEffort =
    conversation.effort ||
    (switchedBackend || switchedModel ? null : defaultEffort);
  return {
    backend: effectiveBackend,
    model: effectiveModel,
    effort: effectiveEffort,
  };
}

export function resolveSessionModel(
  prefs: Record<string, string>,
  conversation: ModelCarrier,
  opts: {
    preset?: string;
    backend?: string;
    model?: string;
    effort?: string;
  } = {},
  parent?: ModelCarrier,
): EffectiveModelSettings & { permission?: string; presetId?: string } {
  const conversationDefault = resolveConversationModel(prefs, conversation);
  const inherited = parent
    ? {
        backend: parent.backend || conversationDefault.backend,
        model: parent.model || null,
        effort: parent.effort ?? conversationDefault.effort,
      }
    : conversationDefault;
  const preset = opts.preset
    ? findAgentPreset(parseAgentPresets(prefs["agent.presets"]), opts.preset)
    : undefined;
  const presetBackend = preset?.backend || "";
  const presetSwitchedBackend =
    !!presetBackend && presetBackend !== inherited.backend;
  const baseBackend = presetBackend || inherited.backend;
  const baseModel = preset?.model
    ? preset.model
    : presetSwitchedBackend
      ? null
      : inherited.model;
  const baseEffort =
    preset?.effort !== undefined && preset.effort !== ""
      ? preset.effort
      : presetSwitchedBackend || (!!preset?.model && preset.model !== inherited.model)
        ? null
        : inherited.effort;

  const switchedBackend = !!opts.backend && opts.backend !== baseBackend;
  const switchedModel = !!opts.model && opts.model !== baseModel;
  const backend = opts.backend || baseBackend;
  const model = switchedBackend
    ? opts.model || null
    : opts.model || baseModel;
  const effort =
    opts.effort !== undefined
      ? opts.effort || null
      : switchedBackend || switchedModel
        ? null
        : baseEffort;
  return {
    backend,
    model,
    effort,
    ...(preset?.permission ? { permission: preset.permission } : {}),
    ...(preset ? { presetId: preset.id } : {}),
  };
}

export function resolveTaskModel(
  prefs: Record<string, string>,
  conversation: ModelCarrier,
  opts: { preset?: string; backend?: string; model?: string; effort?: string },
  parent?: ModelCarrier,
): EffectiveModelSettings {
  const { backend, model, effort } = resolveSessionModel(
    prefs,
    conversation,
    opts,
    parent,
  );
  return { backend, model, effort };
}

export function resolveUtilityModel(
  prefs: Record<string, string>,
  fallbackBackend?: string,
): string | null {
  const configured = prefs["agent.utility"]?.trim() ?? "";
  if (configured && transportOf(configured) === "pi") return configured;
  const fallback = fallbackBackend?.trim() ?? "";
  if (fallback && transportOf(fallback) === "pi") return fallback;
  return null;
}
