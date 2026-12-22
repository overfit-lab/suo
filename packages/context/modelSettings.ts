export const effortValues = [
  "",
  "off",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "auto",
] as const;

export type EffortLevel = (typeof effortValues)[number];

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

export function resolveTaskModel(
  prefs: Record<string, string>,
  conversation: ModelCarrier,
  opts: { backend?: string; model?: string; effort?: string },
  parent?: ModelCarrier,
): EffectiveModelSettings {
  const workerBackend = prefs["agent.worker"] || "";
  const workerModel = prefs["agent.workerModel"] || null;
  const workerEffort = prefs["agent.workerEffort"] || null;
  const conversationDefault = resolveConversationModel(prefs, conversation);
  const base = workerBackend
    ? { backend: workerBackend, model: workerModel, effort: workerEffort }
    : conversationDefault;
  const inherited = parent
    ? {
        backend: parent.backend || base.backend,
        model: parent.model || null,
        effort: parent.effort ?? base.effort,
      }
    : base;
  const switchedBackend = !!opts.backend && opts.backend !== inherited.backend;
  const switchedModel = !!opts.model && opts.model !== inherited.model;
  const backend = opts.backend || inherited.backend;
  const model = switchedBackend
    ? opts.model || null
    : opts.model || inherited.model;
  const effort =
    opts.effort !== undefined
      ? opts.effort || null
      : switchedBackend || switchedModel
        ? null
        : inherited.effort;
  return { backend, model, effort };
}
