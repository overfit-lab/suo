import {
  approval,
  checkAction,
  requestMcp,
  decide,
  invokeMcp,
} from "../policy/approvals.ts";
import { afterAction, nativeApproval } from "../policy/native.ts";
import { poll } from "../scheduler/index.ts";
import { Maintenance } from "../learning/maintenance.ts";
import { schedule } from "../scheduler/calendar.ts";
import { TaskSlots } from "../tasks/slots.ts";
import { Tasks } from "../tasks/index.ts";
import { fire, post } from "../behavior/execute.ts";
import { referencesSkill } from "../behavior/skillReferences.ts";
import { setRuleState } from "../behavior/versions.ts";
import { recover } from "./recovery.ts";
import { automatedReply, canQueueAgent } from "./agent.ts";
import { Search } from "../shared/net.ts";
import { FeedService } from "../feeds/service.ts";
import { EmailService } from "../email/service.ts";
import { Store } from "../storage/index.ts";
import { Projects } from "../projects/index.ts";
import { Workspaces } from "../workspaces/index.ts";
import { Conversations } from "../conversations/index.ts";
import { Memory } from "../memory/index.ts";
import { rememberChange } from "../learning/state.ts";
import { attachLearningListeners } from "../learning/signals.ts";
import { Tree } from "../behavior/index.ts";
import { Skills } from "../skills/index.ts";
import { Runtimes } from "../runtimes/index.ts";
import type { RunStream } from "../tasks/runs.ts";
import { Connectors } from "../mcp/index.ts";
import { registry } from "../tools/index.ts";
import { ProjectWatcher } from "../scheduler/watch.ts";
import {
  defaultHostKeyApprovalGateway,
  hostKeyApprovalDetails,
  hostKeyApprovalTitle,
  registerHostKeyApprovalGateway,
} from "../host/ssh.ts";
export { err } from "../shared/primitives.ts";

export abstract class Life {
  abstract scheduleDrain(): void;
  taskSlots = new TaskSlots();
  watcher = new ProjectWatcher();
  s: Store;
  workspaces: Workspaces;
  projects: Projects;
  conversations: Conversations;
  memory: Memory;
  maintenance: Maintenance;
  tasks: Tasks;
  tree: Tree;
  skills: Skills;
  runtime: Runtimes;
  mcp: Connectors;
  search: Search;
  feeds: FeedService;
  email: EmailService;
  active = new Map<string, AbortController>();
  behaviors = new WeakMap<AbortSignal, { key: string; wake: () => void }>();
  live = new Map<string, RunStream>();
  steering = new Map<string, (text: string, consumed: () => void) => void>();
  waiting = new Map<string, {
    (decision: boolean, result?: string): void;
    canPersist?: () => boolean;
  }>();
  unhandled = new Map<string, (key: string) => number | undefined>();
  busy = false;
  timer?: NodeJS.Timeout;
  closed = false;

  constructor(home: string) {
    this.s = new Store(home);
    this.maintenance = new Maintenance(this.s);
    attachLearningListeners(this.s);
    registerHostKeyApprovalGateway(this.s, {
      pending: (ssh) => defaultHostKeyApprovalGateway(this.s).pending(ssh),
      request: (input) => {
        this.approval(
          input.conversationId,
          "native",
          hostKeyApprovalTitle(input.ssh),
          hostKeyApprovalDetails(input),
        );
      },
    });
    this.workspaces = new Workspaces(this.s);
    this.projects = new Projects(this.s, this.workspaces);
    this.memory = new Memory(this.s, undefined, rememberChange);
    this.conversations = new Conversations(
      this.s,
      this.memory,
      this.workspaces,
    );
    this.projects.bootstrap();
    this.conversations.bootstrap();
    this.tasks = new Tasks(this);
    this.skills = new Skills(this, (skillId, reason) => {
      for (const rule of this.s.all("rule")) {
        if (rule.enabled && referencesSkill(rule.spec.root, new Set([skillId])))
          setRuleState(this.s, rule, false, { disabledReason: reason });
      }
    });
    this.runtime = new Runtimes(home, this.s);
    this.tree = new Tree(this.s, this.memory, (name, background) =>
      this.runtime.requireAgent(name, background),
    );
    this.mcp = new Connectors(this.s, this.runtime.credentials);
    this.search = new Search(this.runtime.credentials);
    this.feeds = new FeedService(this.s);
    this.email = new EmailService(this.s, this.runtime.credentials);
  }

  approval = approval;
  checkAction = checkAction;
  nativeApproval = nativeApproval;
  afterAction = afterAction;
  requestMcp = requestMcp;
  invokeMcp = invokeMcp;
  decide = decide;
  poll = poll;
  schedule = schedule;
  fire = fire;
  post = post;
  recover = recover;
  buildTools = registry;
  automatedReply = automatedReply;
  canQueueAgent = canQueueAgent;
}
