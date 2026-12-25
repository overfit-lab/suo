export interface ContextSectionUsage {
  id: string;
  tokens: number;
  budget: number | null;
}

export interface ContextUsage {
  used: number | null;
  window: number | null;
  remaining: number | null;
  ratio: number | null;
  cacheHitRate: number | null;
  cacheRead: number;
  cacheTotal: number;
  source: "reported" | "estimated" | "unknown";
  external: boolean;
  messages: number;
  canCompact: boolean;
  compaction?: string;
  sections: ContextSectionUsage[];
}
