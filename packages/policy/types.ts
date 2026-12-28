import type { Item } from "../contracts/index.ts";
import type { RunContext } from "../contracts/run.ts";
import type { EventInput } from "../events/index.ts";
import type { Connectors } from "../mcp/index.ts";
import type { Runtimes } from "../runtimes/index.ts";
import type { Store } from "../storage/index.ts";
import type { Workspaces } from "../workspaces/index.ts";
import type { ActionGrant, ActionPolicy } from "./intent.ts";

export type OwnerDecisionCallback = {
  (decision: boolean, result?: string): void;
  canPersist?: () => boolean;
};

export interface PolicyTreePort {
  decide(
    phase: string,
    on: string,
    conversationId: string,
    facts: Record<string, unknown>,
  ): {
    approval: string;
    blocked?: string;
    confirm?: boolean;
    reason?: string;
    title?: string;
  };
  evaluate(
    phase: string,
    on: string,
    conversationId: string,
    facts: Record<string, unknown>,
  ): Array<{ result: { plan: Array<{ type: string }> } }>;
}

export interface PolicyHost {
  s: Store;
  active: Map<string, AbortController>;
  waiting: Map<string, OwnerDecisionCallback>;
  behaviors: WeakMap<AbortSignal, { key: string; wake: () => void }>;
  workspaces: Workspaces;
  mcp: Connectors;
  tree: PolicyTreePort;
  runtime: Runtimes;
  post(
    conversationId: string,
    input: EventInput,
    phase?: string,
    owner?: AbortController,
  ): Promise<unknown>;
  approval(
    this: PolicyHost,
    conversationId: string,
    type: string,
    title: string,
    details: unknown,
  ): Item;
  checkAction(
    this: PolicyHost,
    run: RunContext,
    name: string,
    args: unknown,
    signal: AbortSignal,
    policy?: ActionPolicy,
  ): Promise<ActionGrant>;
  nativeApproval(
    this: PolicyHost,
    conversationId: string,
    title: string,
    details: Record<string, unknown> | undefined,
    signal: AbortSignal,
    canPersist?: () => boolean,
  ): Promise<boolean>;
  afterAction(this: PolicyHost, operation: Item): Promise<void>;
  requestMcp(
    this: PolicyHost,
    op: Item,
    details: Record<string, unknown>,
    cell?: AbortSignal,
  ): Promise<unknown> | { status: string; id: string };
  invokeMcp(
    work: PolicyHost,
    op: Item,
    details: {
      name?: string;
      connector?: string;
      args?: unknown;
      hash?: string;
    },
    approval?: Item,
  ): Promise<string>;
}
