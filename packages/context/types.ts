import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import type { Workspaces } from "../workspaces/index.ts";

export interface ContextTreePort {
  decide(
    phase: string,
    on: string,
    conversationId: string,
    facts: Record<string, unknown>,
  ): {
    fields: string[];
    actions: Array<{ type: string; memory?: string[]; text?: string }>;
    selected: Array<{
      rule: Item;
      result: { touched: Record<string, number> };
    }>;
  };
}

export interface ContextHost {
  s: Store;
  tree: ContextTreePort;
  workspaces: Workspaces;
}
