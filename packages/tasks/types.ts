import type { Tools } from "../contracts/tools.ts";
import type { RunContext } from "../contracts/run.ts";
import type { ContextHost, ContextTreePort } from "../context/types.ts";
import type { Conversations } from "../conversations/index.ts";
import type { EventInput } from "../events/index.ts";
import type { Memory } from "../memory/index.ts";
import type { PolicyHost, PolicyTreePort } from "../policy/types.ts";
import type { Runtimes } from "../runtimes/index.ts";
import type { Store } from "../storage/index.ts";
import type { Workspaces } from "../workspaces/index.ts";
import type { Tasks } from "./index.ts";
import type { RunStream } from "./runs.ts";
import type { TaskSlots } from "./slots.ts";
import type { Subagents } from "./subagents.ts";
import type { WorkerOutcome } from "./worker.ts";

export interface TaskInbound {
  readOnly?: boolean;
  response?: string;
  signal: AbortSignal;
  runContext?: RunContext;
  agent?: string;
  model?: string;
  effort?: string;
  fallback: string;
  run: (
    agent: string,
    instructions: string | undefined,
    signal: AbortSignal,
    branch?: string,
    model?: string,
    effort?: string,
  ) => Promise<string | void>;
}

export interface TaskHost
  extends Omit<ContextHost, "tree">,
    Omit<PolicyHost, "tree"> {
  s: Store;
  tree: ContextTreePort & PolicyTreePort;
  taskSlots: TaskSlots;
  live: Map<string, RunStream>;
  active: Map<string, AbortController>;
  steering: Map<string, (text: string, consumed: () => void) => void>;
  workspaces: Workspaces;
  conversations: Conversations;
  memory: Memory;
  runtime: Runtimes;
  tasks: Tasks;
  scheduleDrain(): void;
  fire(
    conversationId: string,
    input: EventInput,
    phase?: string,
    inbound?: TaskInbound,
    started?: () => void,
    owner?: AbortController,
    cycle?: any,
  ): Promise<any>;
  buildTools(
    work: any,
    run: RunContext,
    signal: AbortSignal,
    options?: {
      task?: any;
      budget?: any;
      subagents?: Subagents;
      outcome?: (value: WorkerOutcome) => void;
    },
  ): Tools;
}
