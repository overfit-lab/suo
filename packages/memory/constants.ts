export const priority = {
  scoped: 4,
  project: 3,
  private: 2,
  conversation: 1,
} as const;

export const clock = () => Date.now() / 1000;
