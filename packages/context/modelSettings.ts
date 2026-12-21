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

/**
 * Canonical 2-tier SSOT for a chat's effective (backend, model, effort):
 * Chat override -> Global default (agent.default / agent.model / agent.effort).
 *
 * Switching to a different backend or model drops inherited downstream settings
 * unless explicitly set, preventing incompatible model/effort combinations.
 */
export function resolveChatModel(
  prefs: Record<string, string>,
  chat: ModelCarrier,
  overrideBackend?: string,
): EffectiveModelSettings {
  const defaultBackend = prefs["agent.default"] || "";
  const defaultModel = prefs["agent.model"] || null;
  const defaultEffort = prefs["agent.effort"] || null;
  const chatBackend = chat.backend || defaultBackend;
  const effectiveBackend = overrideBackend || chatBackend;

  if (overrideBackend && overrideBackend !== chatBackend) {
    return {
      backend: overrideBackend,
      model: null,
      effort: null,
    };
  }

  const switchedBackend =
    !!chat.backend && !!defaultBackend && chat.backend !== defaultBackend;
  const effectiveModel = switchedBackend
    ? chat.model || null
    : chat.model || defaultModel;
  const switchedModel =
    !switchedBackend &&
    !!chat.model &&
    !!defaultModel &&
    chat.model !== defaultModel;
  const effectiveEffort =
    chat.effort || (switchedBackend || switchedModel ? null : defaultEffort);

  return {
    backend: effectiveBackend,
    model: effectiveModel,
    effort: effectiveEffort,
  };
}

export function resolveTaskModel(
  prefs: Record<string, string>,
  chat: ModelCarrier,
  opts: { backend?: string; model?: string; effort?: string },
  parent?: ModelCarrier,
): EffectiveModelSettings {
  const workerBackend = prefs["agent.worker"] || "";
  const workerModel = prefs["agent.workerModel"] || null;
  const workerEffort = prefs["agent.workerEffort"] || null;
  const chatDefault = resolveChatModel(prefs, chat);
  const base = workerBackend
    ? { backend: workerBackend, model: workerModel, effort: workerEffort }
    : chatDefault;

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
