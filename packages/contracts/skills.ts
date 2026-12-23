export const skillTimeoutDefaults = {
  program: 600,
  test: 120,
  check: 60,
} as const;

export type SkillTimeoutEntry = keyof typeof skillTimeoutDefaults;

export const skillTimeoutPreferenceKeys: Record<SkillTimeoutEntry, string> = {
  program: "skill.timeout.program",
  test: "skill.timeout.test",
  check: "skill.timeout.check",
};

export const skillTimeoutMax = 86_400;

export function skillTimeoutSeconds(
  preferences: Record<string, string | undefined>,
  entry: SkillTimeoutEntry,
) {
  const raw = preferences[skillTimeoutPreferenceKeys[entry]];
  if (raw == null || raw === "") return skillTimeoutDefaults[entry];
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 && value <= skillTimeoutMax
    ? value
    : skillTimeoutDefaults[entry];
}

export const skillProgramLimits = {
  maxInputBytes: 2 * 1024 * 1024,
  maxResultBytes: 2 * 1024 * 1024,
  maxLogBytes: 16 * 1024,
} as const;

export const skillEvidencePolicy = {
  historyLength: 10,
  minimumSamples: 3,
  promoteRatio: 0.8,
  demoteRatio: 0.25,
} as const;
