import { existsSync } from "node:fs";
import { join } from "node:path";
import { digest, ensure, uid, type Store } from "../storage/index.ts";
import {
  bindingKey,
  discardSession,
  hasActiveConversationSession,
  recordFolder,
  removeSessionDirectory,
  sessionRoot,
} from "../storage/sessions.ts";
import type { Item, Message } from "../contracts/index.ts";
import { isReadOnly } from "../contracts/permissions.ts";
import { forkRevision } from "../context/fork.ts";
import { actionsFor } from "../context/actions.ts";
import type { context as assemble, TurnContext } from "../context/assembly.ts";
import {
  planSessionContext,
  readDeliveredContext,
  type DeliveredContext,
} from "../context/sessionDelta.ts";
import { buildHandoff } from "../context/handoff.ts";
import { timelineVersion } from "../context/timeline.ts";
import type { Tools } from "../contracts/tools.ts";
import type { SessionBinding } from "./session.ts";

export { bindingKey };

export function currentSession(store: Store, id: string) {
  return hasActiveConversationSession(store, id, timelineVersion(store, id));
}

export function recoverDelivery(store: Store, run: Item) {
  const state = store.get(bindingKey(run.conversationId));
  if (
    run.delivery === "accepted" &&
    state?.handoff &&
    state.owner === run.id &&
    state.fence === run.fence &&
    state.boundary === run.boundary
  )
    store.patch(state.id, { handoff: null });
  if (run.delivery === "preparing") store.patch(run.id, { delivery: "unsent" });
  if (run.delivery === "dispatching") {
    store.patch(run.id, { delivery: "unknown" });
    if (state?.owner === run.id) store.patch(state.id, { uncertain: true });
  }
}

export function conversationSession(
  store: Store,
  message: Message,
  conversation: Item,
  backend: string,
  context: TurnContext,
  tools: Tools,
  fields: string[],
  adapter: unknown,
  timeline: ReturnType<typeof assemble>["timeline"],
  runId: string,
) {
  const conversationId = conversation.id;
  const key = bindingKey(conversationId);
  const workspace =
    conversation.workspaceId && store.get(conversation.workspaceId);
  const run = store.need(runId, "run");
  const policy = digest([
    backend,
    adapter,
    conversation.historyRevision,
    conversation.projectId,
    conversation.workspaceId,
    workspace?.binding,
    workspace?.root,
    workspace?.identity,
    conversation.visibility,
    run.authority,
    fields,
    context.seed,
    Object.keys(tools),
  ]);
  const prior = store.get(key);
  const switched = !!prior && prior.backend !== backend;
  const source = prior?.nativeId ?? prior?.handoff?.sourceId;
  const candidate = source ? store.get(source) : undefined;
  const folder = recordFolder(candidate);
  const canResume =
    !prior?.uncertain &&
    candidate &&
    folder &&
    candidate.policy === policy &&
    candidate.revisionAtOpen === timeline.revision &&
    existsSync(join(sessionRoot(store), folder)) &&
    (candidate.boundary === prior?.boundary ||
      (!prior?.nativeId &&
        prior?.handoff?.sourceBoundary === candidate.boundary));
  const saved = canResume ? candidate : undefined;
  const boundary = saved?.boundary ?? uid("boundary");
  const fence = switched || !saved ? runId : prior!.fence;
  const handoff =
    saved && !switched
      ? prior?.handoff
      : !saved && context.history?.length && (switched || prior?.handoff)
        ? {
            from: prior?.handoff?.from ?? prior?.backend,
            sourceId: candidate?.id,
            sourceBoundary: candidate?.boundary,
          }
        : null;
  const state = store.tx(() => {
    const current = store.msg(message.id);
    ensure(
      current.status === "running" &&
        !current.meta.suppressed &&
        run.status === "running" &&
        !store.need(conversationId).archived &&
        timelineVersion(store, conversationId) === timeline.revision,
      "Conversation changed; review the request",
      409,
    );
    const state = store.put(
      "conversationBinding",
      {
        conversationId,
        backend,
        model: run.model,
        effort: run.effort,
        fence,
        boundary,
        owner: runId,
        uncertain: false,
        nativeId: saved?.id ?? null,
        handoff,
      },
      key,
    );
    if (!saved) store.patch(conversationId, { contextUsage: null });
    store.patch(runId, { fence, boundary, delivery: "preparing" });
    if (switched && context.history?.length)
      store.updateMessage(message.id, current.status, {
        switchedFrom: prior.backend,
      });
    return state;
  });
  if (candidate && !saved && !handoff?.sourceId)
    discardSession(store, candidate);
  const activeFolder = saved ? folder! : uid("session");
  const directory = join(sessionRoot(store), activeFolder);
  const nativeId = saved?.id ?? uid("runtime");
  const initial = handoff
    ? {
        ...context,
        history: undefined,
        tasks: undefined,
        actions: undefined,
        omitted: false,
        handoff: buildHandoff(store, context, !!context.omitted),
      }
    : context;
  const history = context.history?.filter((row) => {
    const entry = timeline.positions.get(row.id);
    return (
      entry &&
      entry.position > (saved?.through ?? 0) &&
      entry.boundary !== boundary
    );
  });
  const initialForkRevision = conversation.forkPoint
    ? forkRevision(store, conversation)
    : "";
  const owns = () => {
    const current = store.get(conversationId);
    if (
      !current ||
      current.archived ||
      isReadOnly(current.permission) !== isReadOnly(conversation.permission) ||
      current.workspaceId !== conversation.workspaceId ||
      current.visibility !== conversation.visibility ||
      current.parentId !== conversation.parentId ||
      (conversation.forkPoint &&
        forkRevision(store, current) !== initialForkRevision) ||
      current.historyRevision !== conversation.historyRevision
    )
      return false;
    const live = store.get(key);
    return (
      live?.owner === runId &&
      live.fence === fence &&
      live.boundary === boundary &&
      timelineVersion(store, conversationId) === timeline.revision
    );
  };
  let accepted = false;
  const savedDelivered =
    saved && !handoff ? readDeliveredContext(saved.delivered) : undefined;
  const resumedContext =
    saved && !handoff
      ? {
          ...context,
          history,
          actions: actionsFor(store, conversationId, history ?? []),
          omitted: false,
          seed: undefined,
        }
      : initial;
  const planned = planSessionContext(resumedContext, savedDelivered);
  let nextDelivered: DeliveredContext | undefined = planned.nextDelivered;
  const binding: SessionBinding = {
    directory,
    previous: saved?.sessionId,
    previousFingerprint: saved?.fingerprint,
    delta: planned.delta,
    opened(sessionId, fingerprint) {
      ensure(owns(), "Conversation changed; review the request", 409);
      const reusedSameSession = !!saved && saved.sessionId === sessionId;
      store.tx(() => {
        store.put(
          "runtimeSession",
          {
            scopeType: "conversation",
            scopeId: conversationId,
            conversationId,
            backend,
            policy,
            folder: activeFolder,
            sessionId,
            fingerprint,
            boundary,
            revisionAtOpen: timeline.revision,
            account: digest(adapter),
            ...(reusedSameSession && savedDelivered
              ? { delivered: savedDelivered }
              : {}),
          },
          nativeId,
        );
        store.patch(key, {
          nativeId,
          handoff: accepted || !handoff ? null : { from: handoff.from },
        });
      });
      if (!saved && candidate && store.get(candidate.id))
        discardSession(store, candidate);
      binding.previous = sessionId;
      binding.previousFingerprint = fingerprint;
    },
    dispatching() {
      ensure(owns(), "Conversation changed; review the request", 409);
      if (!accepted) store.patch(runId, { delivery: "dispatching" });
    },
    accepted() {
      if (accepted || !store.get(runId)) return;
      store.tx(() => {
        store.patch(runId, { delivery: "accepted", acceptedAt: Date.now() });
        if (!owns()) return;
        if (state.handoff) store.patch(key, { handoff: null });
        if (store.get(nativeId))
          store.patch(nativeId, {
            through: timeline.through,
            delivered: nextDelivered ?? null,
          });
      });
      accepted = true;
      binding.delta = planSessionContext(
        {
          ...context,
          history: undefined,
          seed: undefined,
          actions: undefined,
          omitted: false,
        },
        nextDelivered,
      ).delta;
    },
    compacted() {
      nextDelivered = undefined;
      if (store.get(nativeId)) store.patch(nativeId, { delivered: null });
      binding.delta = {
        ...context,
        history: undefined,
        seed: undefined,
        actions: undefined,
        omitted: false,
      };
    },
  };
  return {
    binding,
    context: initial,
    commit(responseId: string) {
      ensure(owns(), "Conversation changed; review the request", 409);
      const current = store.need(conversationId);
      if (
        current.contextUsage &&
        store.usage.get(runId)?.contextTokens != null
      )
        store.patch(conversationId, {
          contextUsage: { ...current.contextUsage, lastSeq: current.lastSeq },
        });
      store.db
        .prepare(
          `UPDATE timeline SET boundary=? WHERE conversation=? AND (message IN (?,?) OR message IN
        (SELECT id FROM messages WHERE conversation=? AND json_extract(meta,'$.steerRun')=?))`,
        )
        .run(
          boundary,
          conversationId,
          message.id,
          responseId,
          conversationId,
          runId,
        );
    },
    dispose() {
      const attempt = store.get(runId);
      if (attempt) recoverDelivery(store, attempt);
      if (!store.get(nativeId)) removeSessionDirectory(store, activeFolder);
      if (store.get(key)?.owner === runId) store.patch(key, { owner: null });
    },
  };
}
