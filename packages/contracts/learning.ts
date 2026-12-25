import { z } from "zod";

const modelStages = [
  "memory_consolidation",
  "skill_extraction",
  "tree_evolution",
] as const;
export type Stage = (typeof modelStages)[number];
export const isModelStage = (id: unknown): id is Stage =>
  modelStages.some((stage) => stage === id);
export const learningNodeIds = [
  "experience_curation",
  ...modelStages,
  "distill",
] as const;
export type LearningNode = (typeof learningNodeIds)[number];
export const learningNodeNames = {
  experience_curation: "经历归整",
  memory_consolidation: "记忆整合",
  skill_extraction: "技能总结",
  tree_evolution: "行为树演化",
  distill: "提炼规则",
} satisfies Record<LearningNode, string>;
export const isLearningNodeId = (id: string): id is LearningNode =>
  (learningNodeIds as readonly string[]).includes(id);

export const thresholdFields = {
  reviewTurns: {
    describe: "Effective turns before memory consolidation",
    initial: 3,
    min: 1,
    max: 100,
  },
  memories: {
    describe: "Changed memories",
    initial: 5,
    min: 1,
    max: 100,
  },
  pressure: {
    describe: "Memory usage with changes (%)",
    initial: 75,
    min: 1,
    max: 100,
  },
  skillActions: {
    describe: "Substantive tool operations before skill extraction",
    initial: 4,
    min: 1,
    max: 100,
  },
  turns: {
    describe: "Cross-conversation effective turns before tree evolution",
    initial: 12,
    min: 1,
    max: 100,
  },
  matches: {
    describe: "Successful repetitions of the same request",
    initial: 2,
    min: 2,
    max: 20,
  },
} as const;
export type Threshold = keyof typeof thresholdFields;
export const thresholdIds = Object.keys(thresholdFields) as Threshold[];
export const thresholdsByNode = {
  experience_curation: [],
  memory_consolidation: ["reviewTurns", "memories", "pressure"],
  skill_extraction: ["skillActions"],
  tree_evolution: ["turns"],
  distill: ["matches"],
} satisfies Record<LearningNode, Threshold[]>;
export const thresholds = z.strictObject(
  Object.fromEntries(
    Object.entries(thresholdFields).map(([key, field]) => [
      key,
      z
        .number()
        .int()
        .min(field.min)
        .max(field.max)
        .default(field.initial)
        .describe(
          `${field.describe} (default ${field.initial}; ${field.min}-${field.max})`,
        ),
    ]),
  ) as Record<Threshold, z.ZodDefault<z.ZodNumber>>,
);
export type Limits = z.infer<typeof thresholds>;
