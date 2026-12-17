import {
  approval,
  checkAction,
  nativeApproval,
  afterAction,
  requestMcp,
  decide,
} from "../permissions/actions.ts";
import { poll } from "../scheduler/index.ts";
import { schedule, meeting, meetings } from "../scheduler/calendar.ts";
import { task, controlTask } from "../tasks/index.ts";
import { fire, step } from "../behavior/execute.ts";
import { recover } from "./recovery.ts";
import { Search } from "../tools/web.ts";
import { Store } from "../storage/index.ts";
import { Memory } from "../memory/index.ts";
import { Chats } from "../context/index.ts";
import { Tree } from "../behavior/index.ts";
import { Skills } from "../skills/index.ts";
import { Runtimes } from "../runtimes/index.ts";
import { Connectors } from "../tools/mcp.ts";
export { err } from "./problem.ts";
export class Life {
  s: Store;
  memory: Memory;
  chats: Chats;
  tree: Tree;
  skills: Skills;
  runtime: Runtimes;
  mcp: Connectors;
  search: Search;
  active = new Map<string, AbortController>();
  live = new Map<string, any>();
  waiting = new Map<string, (decision: boolean, result?: string) => void>();
  unhandled = new Map<string, (key: string) => number | undefined>();
  busy = false;
  timer?: NodeJS.Timeout;
  closed = false;
  constructor(home: string) {
    this.s = new Store(home);
    this.memory = new Memory(this.s);
    this.chats = new Chats(this.s, this.memory);
    this.tree = new Tree(this.s, this.memory);
    this.skills = new Skills(this.s);
    this.runtime = new Runtimes(home, this.s);
    this.mcp = new Connectors(this.s);
    this.search = new Search(this.runtime.credentials);
  }
  approval = approval;
  checkAction = checkAction;
  nativeApproval = nativeApproval;
  afterAction = afterAction;
  requestMcp = requestMcp;
  decide = decide;
  poll = poll;
  schedule = schedule;
  meeting = meeting;
  meetings = meetings;
  task = task;
  controlTask = controlTask;
  fire = fire;
  step = step;
  recover = recover;
}
