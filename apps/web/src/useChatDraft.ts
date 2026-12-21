import { useRef, useState } from "react";
import { defaultProjectId } from "../../../packages/contracts/project";
import { api, query, type Item, type ShellSnapshot } from "./api";
import { isDraftLocation } from "./routes";

const draftKey = "new-chat-options";
const mainKey = "main-project";
type Options = {
  projectId: string;
  workspace: "share" | "new";
  parentId?: string;
  backend?: string;
  permission?: string;
  effort?: string;
  model?: string;
};
function initial(): Options {
  const saved = sessionStorage.getItem(draftKey);
  return saved
    ? JSON.parse(saved)
    : { projectId: defaultProjectId, workspace: "share" };
}

export function useChatDraft(
  data: ShellSnapshot | undefined,
  go: (id: string) => void,
  finish: (id: string) => void,
) {
  const [options, setOptions] = useState<Options>(initial);
  const [mainProject, setMain] = useState(
    () => sessionStorage.getItem(mainKey) || defaultProjectId,
  );
  const [uploads, attach] = useState<Item[]>([]);
  function selectMain(id: string) {
    sessionStorage.setItem(mainKey, id);
    setMain(id);
  }
  function save(value: Options) {
    sessionStorage.setItem(draftKey, JSON.stringify(value));
    setOptions(value);
  }
  function open(opts: Record<string, any>) {
    if (
      !opts.work_in &&
      !opts.parentId &&
      !options.parentId &&
      (localStorage.getItem("draft:new") || uploads.length)
    )
      return go("new");
    const parent = data?.chats.find((c) => c.id === opts.parentId);
    save({
      ...options,
      projectId: opts.work_in ?? parent?.projectId ?? defaultProjectId,
      workspace: opts.workspace ?? "share",
      parentId: opts.parentId,
    });
    go("new");
  }
  function edit(changes: Partial<Options>) {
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
    title: options.parentId ? "新建子聊天" : "新聊天",
    kind: "chat",
    chat: "",
    created: 0,
    updated: 0,
    revision: 0,
    backend: options.backend ?? data?.preferences["agent.default"],
  } as Item;
  const previous = useRef<{ key: string; id: string } | null>(null);
  async function start(text: string) {
    const key = JSON.stringify([text, options, uploads.map((file) => file.id)]);
    if (previous.current?.key !== key)
      previous.current = { key, id: crypto.randomUUID() };
    const clientMessageId = previous.current.id;
    const savedOptions = sessionStorage.getItem(draftKey);
    const { projectId, workspace, parentId, backend, ...agent } = options;
    const request = {
      chat: {
        work_in: projectId,
        workspace,
        parentId,
        relation: parentId ? "sub" : "new",
        backend,
      },
      agent,
      clientMessageId,
      text,
    };
    const form = new FormData();
    form.append("request", JSON.stringify(request));
    for (const row of uploads) form.append("file", row.file, row.title);
    const receipt = await api<{ chat: string }>(
      "conversations/start",
      uploads.length ? form : request,
    );
    await query.refetchQueries({ queryKey: ["snapshot"] });
    previous.current = null;
    if (
      sessionStorage.getItem(draftKey) !== savedOptions ||
      (localStorage.getItem("draft:new") ?? "").trim() !== text
    )
      return;
    attach([]);
    sessionStorage.removeItem(draftKey);
    setOptions(initial());
    localStorage.removeItem("draft:new");
    if (isDraftLocation()) finish(receipt.chat);
  }
  return { chat, edit, open, start, mainProject, selectMain, uploads, attach };
}
