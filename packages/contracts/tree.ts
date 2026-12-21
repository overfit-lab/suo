import { z } from "zod";
import { stopTargetIds } from "./behavior.ts";
import { learningNodeIds } from "./learning.ts";

export const builtinSkillIds = [...learningNodeIds] as const;
export type BuiltinSkill = (typeof builtinSkillIds)[number];
export const isBuiltinSkillId = (id: string): id is BuiltinSkill =>
  (builtinSkillIds as readonly string[]).includes(id);

export const invariantIds = ["hard", "soft"] as const;
export type Invariant = (typeof invariantIds)[number];

export const providerFields = {
  memory: ["memory"],
  skills: ["skills"],
  tasks: ["tasks", "commitments"],
  profile: ["profile"],
  schedule: ["schedules", "intentions"],
} as const;
export type Provider = keyof typeof providerFields;
export const providerIds = Object.keys(providerFields) as [
  Provider,
  ...Provider[],
];
export const isProviderId = (id: string): id is Provider =>
  Object.hasOwn(providerFields, id);

export const comparisonIds = [
  "eq",
  "ne",
  "gt",
  "lt",
  "gte",
  "lte",
  "contains",
  "in",
  "exists",
] as const;
export type Comparison = (typeof comparisonIds)[number];
export const isComparisonId = (id: string): id is Comparison =>
  (comparisonIds as readonly string[]).includes(id);

export type Guard =
  | {
      path: string;
      op: Comparison;
      value?: unknown;
      ref?: string;
    }
  | { all: Guard[] }
  | { any: Guard[] }
  | { not: Guard };
const path = z.string().regex(/^[\w.:-]{1,120}$/);
export const guardSchema: z.ZodType<Guard> = z.lazy(() =>
  z.union([
    z
      .strictObject({
        path,
        op: z.enum(comparisonIds),
        value: z.unknown().optional(),
        ref: path.optional(),
      })
      .refine(
        (v) =>
          v.op === "exists" ||
          (v.ref
            ? v.value === undefined
            : v.op === "in"
              ? Array.isArray(v.value)
              : v.value !== undefined),
      ),
    z.strictObject({ all: z.array(guardSchema).min(1).max(24) }),
    z.strictObject({ any: z.array(guardSchema).min(1).max(24) }),
    z.strictObject({ not: guardSchema }),
  ]),
);
export const treeEdit = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("guard"), when: guardSchema.nullable() }),
  z.strictObject({
    op: z.literal("update"),
    title: z.string().trim().max(120).nullable().optional(),
    description: z.string().max(400).optional(),
    type: z.string().min(1).optional(),
    on: z
      .string()
      .regex(/^[\w.:-]{1,100}$/)
      .nullable()
      .optional(),
    when: guardSchema.nullable().optional(),
    template: z.string().max(4000).optional(),
    titleTemplate: z.string().max(400).nullable().optional(),
    reason: z.string().max(4000).optional(),
    agent: z.string().min(1).nullable().optional(),
    model: z.string().min(1).nullable().optional(),
    effort: z.string().min(1).nullable().optional(),
    policy: z.enum(["all", "any", "collect"]).optional(),
    seconds: z.number().finite().positive().max(2147483).optional(),
    count: z.number().int().min(0).max(3).optional(),
    target: z.enum(stopTargetIds).optional(),
    providers: z
      .array(z.enum(providerIds))
      .min(1)
      .max(providerIds.length)
      .nullable()
      .optional(),
    memory: z.array(z.string().min(1).max(350)).min(1).max(24).nullable().optional(),
    skillId: z.string().min(1).optional(),
    version: z.number().int().positive().optional(),
    output: z
      .string()
      .regex(/^[a-zA-Z][\w]{0,63}$/)
      .nullable()
      .optional(),
    path: z.string().min(1).optional(),
    comparison: z.enum(comparisonIds).optional(),
    value: z.unknown().optional(),
    ref: z.string().min(1).nullable().optional(),
  }),
  z.strictObject({
    op: z.literal("add"),
    title: z.string().trim().max(120).optional(),
    node: z.record(z.string(), z.any()),
    index: z.number().int().nonnegative().optional(),
  }),
  z.strictObject({ op: z.literal("remove") }),
  z.strictObject({
    op: z.literal("move"),
    parent: z.string().min(1),
    index: z.number().int().nonnegative(),
  }),
  z.strictObject({
    op: z.literal("wrap"),
    title: z.string().trim().min(1).max(80),
    type: z.enum(["selector", "sequence", "parallel", "cooldown"]),
    seconds: z.number().int().min(1).max(2147483).optional(),
  }),
  z.strictObject({ op: z.literal("unwrap") }),
]);
export type TreeEdit = z.infer<typeof treeEdit>;

export function ruleRequirements(
  root: { sharedRulesWhen?: Record<string, Guard> },
  branch: { rulesWhen?: Record<string, Guard> },
  phase: string,
) {
  return root.sharedRulesWhen?.[phase] ?? branch.rulesWhen?.[phase];
}
