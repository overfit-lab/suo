import type { AgentEvent, EventHost, EventInput } from "../events/index.ts";
import type { PolicyHost } from "../policy/types.ts";
import type { Skills } from "../skills/index.ts";
import type { Store } from "../storage/index.ts";
import type { TaskHost } from "../tasks/types.ts";
import type { Tree } from "./index.ts";
import type { Cycle, Inbound } from "./execute.ts";

export interface BehaviorHost
  extends Omit<EventHost, "live">,
    PolicyHost,
    TaskHost {
  s: Store;
  tree: Tree;
  skills: Skills;
  scheduleDrain(): void;
  fire(
    this: BehaviorHost,
    conversationId: string,
    input: EventInput,
    phase?: string,
    inbound?: Inbound,
    started?: () => void,
    owner?: AbortController,
    cycle?: Cycle,
  ): Promise<any>;
  post(
    this: BehaviorHost,
    conversationId: string,
    input: EventInput,
    phase?: string,
    owner?: AbortController,
  ): Promise<any>;
  automatedReply(
    work: any,
    conversationId: string,
    text: string,
    event: AgentEvent,
    agent: string | undefined,
    signal: AbortSignal,
    model?: string,
    effort?: string,
    branch?: string,
  ): Promise<string | undefined>;
  canQueueAgent(
    work: any,
    conversationId: string,
    agent?: string,
  ): boolean;
}
