import { useRef, useState } from "react";
import { defaultProjectId } from "../../../../packages/contracts/project";
import type {
  CreateConversationInput,
  WorkspaceMode,
} from "../../../../packages/contracts/conversation";
import type {
  StartConversationBody,
  StartConversationResult,
} from "../../../../packages/contracts/http.ts";
import { api, query, type Item, type ShellSnapshot } from "../api/api";
import { queryKeys } from "../api/queryKeys";
import { isDraftLocation } from "../api/routes";
import {
  getDraft,
  getNewConversationOptions,
  removeDraft,
  removeNewConversationOptions,
  setNewConversationOptions,
} from "../api/storage";
export type DraftOptions = {
  projectId: string;
  workspaceMode: WorkspaceMode;
  forkFrom?: CreateConversationInput["forkFrom"];
  backend?: string | null;
  permission?: string | null;
  effort?: string | null;
  model?: string | null;
};
function initial(): DraftOptions {
  const saved = getNewConversationOptions();
  if (!saved) return { projectId: defaultProjectId, workspaceMode: "shared" };
  try {
    const parsed = JSON.parse(saved) as Partial<DraftOptions>;
    return {
      ...parsed,
      projectId: parsed.projectId || defaultProjectId,
      workspaceMode:
        parsed.workspaceMode === "isolated" ? "isolated" : "shared",
    };
  } catch {
    return { projectId: defaultProjectId, workspaceMode: "shared" };
  }
}

export function useChatDraft(
  data: ShellSnapshot | undefined,
  go: (id: string) => void,
  finish: (id: string) => void,
) {
  const [options, setOptions] = useState<DraftOptions>(initial);
  const [uploads, attach] = useState<Item[]>([]);
  function save(value: DraftOptions) {
    setNewConversationOptions(JSON.stringify(value));
    setOptions(value);
  }
  function open(opts: Record<string, any>) {
    if (
      !opts.projectId &&
      !opts.sourceConversationId &&
      (getDraft("new") || uploads.length)
    )
      return go("new");
    const source = opts.sourceConversationId
      ? data?.conversations.find((row) => row.id === opts.sourceConversationId)
      : undefined;
    save({
      ...options,
      projectId: opts.projectId ?? source?.projectId ?? defaultProjectId,
      workspaceMode:
        opts.workspaceMode === "isolated"
          ? "isolated"
          : opts.workspaceMode === "shared"
            ? "shared"
            : (source?.workspaceMode ?? "shared"),
      forkFrom: opts.sourceConversationId
        ? {
            conversationId: opts.sourceConversationId,
            throughSeq: opts.throughSeq,
            messageIds: opts.messageIds,
          }
        : undefined,
    });
    go("new");
  }
  function edit(changes: Partial<DraftOptions>) {
    const next = { ...options, ...changes };
    if (
      "backend" in changes &&
      changes.backend !==
        (options.backend ?? data?.preferences["agent.default"])
    ) {
      if (!("model" in changes)) delete next.model;
      if (!("effort" in changes)) delete next.effort;
    }
    if ("model" in changes && options.model !== changes.model)
      delete next.effort;
    save(next);
  }
  const chat = {
    ...options,
    id: "new",
    title: options.forkFrom ? "新建分叉" : "新对话",
    kind: "conversation",
    conversationId: "",
    created: 0,
    updated: 0,
    revision: 0,
    lastSeq: 0,
    read: 0,
    archived: false,
    backend: options.backend ?? data?.preferences["agent.default"],
  } as Item;
  const previous = useRef<{ key: string; id: string } | null>(null);
  async function start(text: string) {
    const key = JSON.stringify([text, options, uploads.map((file) => file.id)]);
    if (previous.current?.key !== key)
      previous.current = { key, id: crypto.randomUUID() };
    const clientMessageId = previous.current.id;
    const savedOptions = getNewConversationOptions();
    const { projectId, workspaceMode, forkFrom, backend } = options;
    const conversation: CreateConversationInput = {
      projectId,
      workspaceMode,
      ...(forkFrom ? { forkFrom } : {}),
      ...(backend ? { backend } : {}),
    };
    const agent = {
      ...(options.model ? { model: options.model } : {}),
      ...(options.effort ? { effort: options.effort } : {}),
      ...(options.permission ? { permission: options.permission } : {}),
    };
    const request: StartConversationBody = {
      conversation,
      ...(Object.keys(agent).length ? { agent } : {}),
      clientMessageId,
      text,
    };
    const form = new FormData();
    form.append("request", JSON.stringify(request));
    for (const row of uploads) form.append("file", row.file, row.title);
    const receipt = await api<StartConversationResult>(
      "conversations/start",
      uploads.length ? form : request,
    );
    await query.refetchQueries({ queryKey: queryKeys.shell() });
    previous.current = null;
    if (
      getNewConversationOptions() !== savedOptions ||
      getDraft("new").trim() !== text
    )
      return;
    attach([]);
    removeNewConversationOptions();
    setOptions(initial());
    removeDraft("new");
    if (isDraftLocation()) finish(receipt.conversationId);
  }
  return { chat, options, edit, open, start, uploads, attach };
}
