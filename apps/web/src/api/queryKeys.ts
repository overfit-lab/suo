type Key = readonly unknown[];

const parts = (...items: readonly unknown[]): Key => items;

export const queryKeys = {
  shell: () => parts("shell"),
  messages: (...rest: readonly unknown[]) => parts("messages", ...rest),
  branch: (...rest: readonly unknown[]) => parts("branch", ...rest),
  work: () => parts("work"),
  calendar: () => parts("calendar"),
  library: () => parts("library"),
  automation: () => parts("automation"),
  inbox: (...rest: readonly unknown[]) => parts("inbox", ...rest),
  inboxPopover: (...rest: readonly unknown[]) =>
    parts("inbox-popover", ...rest),
  botTree: () => parts("bot-tree"),
  treeHistory: () => parts("tree-history"),
  treeCommits: () => parts("tree-commits"),
  treeDiff: (...rest: readonly unknown[]) => parts("tree-diff", ...rest),
  memory: (...rest: readonly unknown[]) => parts("memory", ...rest),
  memoryIndex: (...rest: readonly unknown[]) => parts("memory-index", ...rest),
  learning: (...rest: readonly unknown[]) => parts("learning", ...rest),
  feeds: () => parts("feeds"),
  channel: (kind: "qq" | "email" | "weixin") => parts("channels/" + kind),
  qq: () => parts("channels/qq"),
  weixin: () => parts("channels/weixin"),
  email: () => parts("channels/email"),
  webSettings: () => parts("web-settings"),
  taskActivity: (...rest: readonly unknown[]) =>
    parts("taskActivity", ...rest),
  search: (...rest: readonly unknown[]) => parts("search", ...rest),
  providers: () => parts("providers"),
  profile: (...rest: readonly unknown[]) => parts("profile", ...rest),
  options: (...rest: readonly unknown[]) => parts("options", ...rest),
  models: () => parts("models"),
  agents: (...rest: readonly unknown[]) => parts("agents", ...rest),
  projectUsage: (...rest: readonly unknown[]) =>
    parts("project-usage", ...rest),
  skill: (...rest: readonly unknown[]) => parts("skill", ...rest),
  skillEvidence: (...rest: readonly unknown[]) =>
    parts("skillEvidence", ...rest),
} as const;

export const queryDomains = {
  shell: [queryKeys.shell()],
  messages: [queryKeys.messages()],
  branch: [queryKeys.branch()],
  work: [queryKeys.work()],
  calendar: [queryKeys.calendar()],
  library: [queryKeys.library()],
  automation: [queryKeys.automation()],
  inbox: [queryKeys.inbox()],
  inboxPopover: [queryKeys.inboxPopover()],
  botTree: [queryKeys.botTree()],
  treeHistory: [queryKeys.treeHistory()],
  treeCommits: [queryKeys.treeCommits()],
  treeDiff: [queryKeys.treeDiff()],
  memory: [queryKeys.memory()],
  memoryIndex: [queryKeys.memoryIndex()],
  learning: [queryKeys.learning()],
  feeds: [queryKeys.feeds()],
  email: [queryKeys.email()],
  qq: [queryKeys.qq()],
  weixin: [queryKeys.weixin()],
  webSettings: [queryKeys.webSettings()],
  taskActivity: [queryKeys.taskActivity()],
  search: [queryKeys.search()],
  providers: [queryKeys.providers()],
  profile: [queryKeys.profile()],
  options: [queryKeys.options()],
  models: [queryKeys.models()],
  agents: [queryKeys.agents()],
  projectUsage: [queryKeys.projectUsage()],
  skill: [queryKeys.skill()],
  skillEvidence: [queryKeys.skillEvidence()],
} as const satisfies Record<string, readonly Key[]>;

export type QueryDomain = keyof typeof queryDomains;

function collect(domains: readonly QueryDomain[]): readonly Key[] {
  const seen = new Set<string>();
  const keys: Key[] = [];
  for (const domain of domains)
    for (const key of queryDomains[domain]) {
      const id = JSON.stringify(key);
      if (seen.has(id)) continue;
      seen.add(id);
      keys.push(key);
    }
  return keys;
}

export function keysForDomains(...domains: QueryDomain[]): readonly Key[] {
  return collect(domains);
}

export const ALL_QUERY_KEYS: readonly Key[] = collect(
  Object.keys(queryDomains) as QueryDomain[],
);

export const providerQueryKeys: readonly Key[] = keysForDomains(
  "shell",
  "providers",
  "models",
  "agents",
  "options",
);
