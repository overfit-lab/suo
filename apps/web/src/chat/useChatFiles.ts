import { api, flash, type Item } from "../api/api";
import type { Dispatch, SetStateAction, RefObject } from "react";
export function useChatFiles({
  starting,
  busy,
  files,
  attach,
  lock,
  setDrag,
  upload,
  chat,
}: {
  starting: boolean;
  busy: boolean;
  files: Item[];
  attach: Dispatch<SetStateAction<Item[]>>;
  lock: (v: boolean) => void;
  setDrag: (v: boolean) => void;
  upload: RefObject<HTMLInputElement | null>;
  chat: Item;
}) {
  async function add(list: FileList | null) {
    setDrag(false);
    if (!list || busy) return;
    if (files.length + list.length > 12) return flash("一次最多添加 12 个附件");
    lock(true);
    try {
      for (const file of Array.from(list)) {
        if (file.size > 20971520) {
          flash("单个文件不能超过 20 MB");
          continue;
        }
        if (starting) {
          attach((current) => [
            ...current,
            {
              id: crypto.randomUUID(),
              title: file.name,
              file,
            } as unknown as Item,
          ]);
          continue;
        }
        const body = new FormData();
        body.append("file", file);
        const row = await api<Item>(
          "artifacts?conversationId=" + chat.id,
          body,
        );
        attach((current) => [...current, row]);
      }
    } catch {
    } finally {
      lock(false);
      if (upload.current) upload.current.value = "";
    }
  }

  return add;
}
