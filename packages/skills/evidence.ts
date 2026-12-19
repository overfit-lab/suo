export function recentEvidence<T extends { passed: boolean }>(
  prior: T[],
  outcome: T,
) {
  const history = [...prior, outcome].slice(-10);
  const ratio = history.filter((row) => row.passed).length / history.length;
  return { history, ratio, demote: history.length >= 3 && ratio < 0.25 };
}
