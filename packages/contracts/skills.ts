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
