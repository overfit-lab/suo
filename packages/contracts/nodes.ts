export const phaseIds = [
  "event",
  "context",
  "before_action",
  "after_action",
] as const;
export type Phase = (typeof phaseIds)[number];
export type TriggerPhase = Phase | "approval";
export const triggerPhaseIds: readonly TriggerPhase[] = [
  ...phaseIds,
  "approval",
];

export const branchIds = [
  "root",
  "safety",
  "context_assembly",
  "dispatch",
  "self_maintenance",
] as const;
export type Parent = (typeof branchIds)[number];

export const actionIds = [
  "remind",
  "message",
  "agent",
  "skill",
  "nothing",
  "stop",
  "inject",
  "ask",
] as const;
export type ActionId = (typeof actionIds)[number];

export const actionsFor: Record<Phase, string[]> = {
  event: ["remind", "message", "agent", "skill", "nothing", "stop"],
  context: ["inject"],
  before_action: ["ask", "stop", "nothing"],
  after_action: ["remind", "message", "agent", "skill", "nothing", "stop"],
};
export const approvalActions: string[] = ["ask"];

export type NodeCategory = "branch" | "modifier" | "action" | "condition";

export interface NodeFieldLimit {
  readonly min: number;
  readonly max: number;
  readonly integer?: boolean;
  readonly exclusiveMin?: boolean;
  readonly message: string;
}

export interface NodeSpec {
  readonly category: NodeCategory;
  readonly childKind: "none" | "one" | "many";
  readonly fields: readonly string[];
  readonly defaults?: Readonly<Record<string, unknown>>;
  readonly limits?: Readonly<Record<string, NodeFieldLimit>>;
  /** Runtime phases where this node type is accepted. */
  readonly phases: readonly TriggerPhase[];
}

const anyPhase: readonly TriggerPhase[] = triggerPhaseIds;
const actionPhases = (ids: readonly string[]): readonly TriggerPhase[] =>
  triggerPhaseIds.filter((phase) =>
    phase === "approval"
      ? ids.some((id) => approvalActions.includes(id))
      : ids.some((id) => actionsFor[phase].includes(id)),
  );

const composite = {
  category: "branch" as const,
  childKind: "many" as const,
  fields: ["title", "description", "when", "on", "guard"] as readonly string[],
  phases: anyPhase,
};

export const nodeSpecs = {
  selector: composite,
  sequence: composite,
  parallel: {
    ...composite,
    fields: [...composite.fields, "policy"],
    defaults: { policy: "all" },
  },
  retry: {
    category: "modifier",
    childKind: "one",
    fields: ["title", "description", "when", "on", "guard", "count"],
    defaults: { count: 1 },
    limits: {
      count: {
        min: 0,
        max: 3,
        integer: true,
        message: "重试次数应为 0 至 3 次",
      },
    },
    phases: anyPhase,
  },
  cooldown: {
    category: "modifier",
    childKind: "one",
    fields: ["title", "description", "when", "on", "guard", "seconds"],
    defaults: { seconds: 60 },
    limits: {
      seconds: {
        min: 0,
        max: 2147483,
        exclusiveMin: true,
        message: "请填写有效时长",
      },
    },
    phases: anyPhase,
  },
  timeout: {
    category: "modifier",
    childKind: "one",
    fields: ["title", "description", "when", "on", "guard", "seconds"],
    defaults: { seconds: 60 },
    limits: {
      seconds: {
        min: 0,
        max: 2147483,
        exclusiveMin: true,
        message: "请填写有效时长",
      },
    },
    phases: anyPhase,
  },
  inverter: {
    category: "modifier",
    childKind: "one",
    fields: ["title", "description", "when", "on", "guard"],
    phases: anyPhase,
  },
  force_success: {
    category: "modifier",
    childKind: "one",
    fields: ["title", "description", "when", "on", "guard"],
    phases: anyPhase,
  },
  condition: {
    category: "condition",
    childKind: "none",
    fields: [
      "title",
      "description",
      "when",
      "on",
      "guard",
      "path",
      "op",
      "value",
      "ref",
    ],
    phases: anyPhase,
  },
  agent: {
    category: "action",
    childKind: "none",
    fields: [
      "title",
      "description",
      "when",
      "on",
      "guard",
      "agent",
      "model",
      "effort",
      "reason",
      "output",
    ],
    phases: actionPhases(["agent"]),
  },
  skill: {
    category: "action",
    childKind: "none",
    fields: [
      "title",
      "description",
      "when",
      "on",
      "guard",
      "skillId",
      "input",
      "output",
    ],
    phases: actionPhases(["skill"]),
  },
  remind: {
    category: "action",
    childKind: "none",
    fields: [
      "title",
      "description",
      "when",
      "on",
      "guard",
      "template",
      "titleTemplate",
    ],
    phases: actionPhases(["remind"]),
  },
  message: {
    category: "action",
    childKind: "none",
    fields: [
      "title",
      "description",
      "when",
      "on",
      "guard",
      "template",
    ],
    phases: actionPhases(["message"]),
  },
  inject: {
    category: "action",
    childKind: "none",
    fields: [
      "title",
      "description",
      "when",
      "on",
      "guard",
      "template",
      "providers",
      "memory",
    ],
    phases: actionPhases(["inject"]),
  },
  ask: {
    category: "action",
    childKind: "none",
    fields: ["title", "description", "when", "on", "guard"],
    phases: actionPhases(["ask"]),
  },
  stop: {
    category: "action",
    childKind: "none",
    fields: ["title", "description", "when", "on", "guard", "target"],
    phases: actionPhases(["stop"]),
  },
  nothing: {
    category: "action",
    childKind: "none",
    fields: ["title", "description", "when", "on", "guard"],
    phases: actionPhases(["nothing"]),
  },
} as const satisfies Record<string, NodeSpec>;

export type NodeType = keyof typeof nodeSpecs;
export const nodeTypeIds = Object.keys(nodeSpecs) as NodeType[];
export const branches: string[] = nodeTypeIds.filter(
  (type) => nodeSpecs[type].category === "branch",
);
export const modifiers: string[] = nodeTypeIds.filter(
  (type) => nodeSpecs[type].category === "modifier",
);

const allFields = new Set<string>([
  "type",
  ...Object.values(nodeSpecs).flatMap((spec) => spec.fields),
]);

export function nodeTypeFields(type: string): readonly string[] {
  const spec = nodeSpecs[type as NodeType];
  return spec?.fields ?? [];
}

export function nodeDefaults(type: string): Readonly<Record<string, unknown>> {
  return (nodeSpecs[type as NodeType] as NodeSpec | undefined)?.defaults ?? {};
}

export function nodeFieldLimits(
  type: string,
): Readonly<Record<string, NodeFieldLimit>> {
  return (nodeSpecs[type as NodeType] as NodeSpec | undefined)?.limits ?? {};
}

export function isNodeFieldAllowed(type: string, field: string): boolean {
  return nodeTypeFields(type).includes(field);
}

export function isNodeType(value: string): value is NodeType {
  return Object.hasOwn(nodeSpecs, value);
}

export function isNodeCategory(
  type: string,
  category: NodeCategory,
): boolean {
  return nodeSpecs[type as NodeType]?.category === category;
}

export function allowedNodeTypes(phase: TriggerPhase): NodeType[] {
  return nodeTypeIds.filter((type) =>
    nodeSpecs[type].phases.includes(phase),
  );
}

export function nodeAllowedInPhase(
  type: string,
  phase: TriggerPhase,
): boolean {
  const spec = nodeSpecs[type as NodeType];
  return !!spec?.phases.includes(phase);
}

export function editableNodeFields(): ReadonlySet<string> {
  return allFields;
}

export function defaultChildType(type: NodeType): NodeType {
  if (type === "condition") return "condition";
  return branches.includes(type as never) || modifiers.includes(type as never)
    ? "condition"
    : type;
}

export function phaseActions(phase: TriggerPhase): readonly string[] {
  return phase === "approval" ? approvalActions : actionsFor[phase];
}
