import type { Item } from "../../contracts/index.ts";
import type { Suo } from "../index.ts";

export interface ActionContext {
  core: Suo;
  conversationId: string;
  conversation: Item;
  args: Record<string, unknown>;
  id: string;
  expectedRevision: number;
  need(kind: string): Item;
}

export type ActionHandler = (context: ActionContext) => unknown;
