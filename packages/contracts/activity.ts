export type ActivityStep = {
  id: string;
  title: string;
  native?: boolean;
  subject?: string;
  command?: string;
  status: string;
  error?: string;
  created: number;
  updated: number;
  repeated?: number;
  receipt?: {
    id?: string;
    status?: string;
    bytes?: number;
    process?: string;
    exitCode?: number;
    count?: number;
    characters?: number;
    more?: boolean;
  };
};
export type Activity = {
  created: number;
  updated: number;
  status: string;
  steps: ActivityStep[];
  plan?: { text: string; status: "in_progress" | "pending" | "completed" }[];
  usage?: {
    reported: boolean;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cost: number;
    compactions: number;
    recoveries: number;
    summaryRequests: number;
    requests: number;
  };
};
