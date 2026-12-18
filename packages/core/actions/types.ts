import type { Item } from "../../contracts/index.ts";
import type { Suo } from "../index.ts";

/** 每个动作拿到的上下文：当前聊天、请求参数，以及带版本校验的记录读取。 */
export interface ActionContext {
  core: Suo;
  chat: string;
  conversation: Item;
  args: any;
  id: string;
  expectedRevision: number;
  need(kind: string): Item;
}

export type ActionHandler = (context: ActionContext) => unknown;
