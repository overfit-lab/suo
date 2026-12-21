import {
  approval,
  checkAction,
  nativeApproval,
  afterAction,
  requestMcp,
  decide,
} from "../permissions/actions.ts";
import { poll } from "../scheduler/index.ts";
import { watchLearningSettings } from "../learning/state.ts";
import { schedule } from "../scheduler/calendar.ts";
import { TaskSlots } from "../tasks/slots.ts";
import { task, controlTask } from "../tasks/index.ts";
import { fire, post } from "../behavior/execute.ts";
import { recover } from "./recovery.ts";
import { Search } from "../tools/web.ts";
import { FeedService } from "../feeds/service.ts";
import { EmailService } from "../email/service.ts";
import { Store } from "../storage/index.ts";
import { initializeDefaultProject } from "../permissions/defaultProject.ts";
import { Memory } from "../memory/index.ts";
import { Chats } from "../context/index.ts";
import { Tree } from "../behavior/index.ts";
import { Skills } from "../skills/index.ts";
import { Runtimes } from "../runtimes/index.ts";
import { Connectors } from "../tools/mcp.ts";
export { err } from "./problem.ts";
import { ProjectWatcher } from "../scheduler/watch.ts";
export abstract class Life {
  abstract scheduleDrain(): void;
  taskSlots = new TaskSlots();
  watcher = new ProjectWatcher();
  s: Store;
  memory: Memory;
  chats: Chats;
  tree: Tree;
  skills: Skills;
  runtime: Runtimes;
  mcp: Connectors;
  search: Search;
  feeds: FeedService;
  email: EmailService;
  active = new Map<string, AbortController>();
  behaviors = new WeakMap<AbortSignal, { key: string; wake: () => void }>();
  live = new Map<string, any>();
  steering = new Map<string, (text: string, consumed: () => void) => void>();
  waiting = new Map<string, (decision: boolean, result?: string) => void>();
  unhandled = new Map<string, (key: string) => number | undefined>();
  busy = false;
  timer?: NodeJS.Timeout;
  closed = false;
  constructor(home: string) {
    this.s = new Store(home);
    watchLearningSettings(this.s);
    initializeDefaultProject(this.s);
    this.memory = new Memory(this.s);
    this.chats = new Chats(this.s, this.memory);

    this.skills = new Skills(this);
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
  decide = decide;
  poll = poll;
  schedule = schedule;
  task = task;
  controlTask = controlTask;
  fire = fire;
  post = post;
  recover = recover;
}
