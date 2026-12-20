import type { GitView } from "./sandbox.ts";
export type HostFile = {
  content: string;
  hash: string;
  bytes: number;
  mode: number;
};

export type HostStat = {
  exists: boolean;
  directory: boolean;
  file: boolean;
  symlink: boolean;
  nlink: number;
};

export type HostEntry = { name: string; folder: boolean };

export type HostExecState = {
  status:
    | "running"
    | "completed"
    | "failed"
    | "timeout"
    | "cancelled"
    | "output_limit";
  exitCode: number | null;
  output: string;
  truncated: boolean;
};

export type HostJob = {
  state: HostExecState;
  done: Promise<void>;
  cancel(): void;
};

export interface Host {
  readonly kind: "local" | "ssh";
  inspect(folder: string): Promise<{ directory: string; identity: string }>;
  lstat(root: string, rel: string): Promise<HostStat>;
  readText(root: string, rel: string): Promise<HostFile>;
  skillFolders(root: string): Promise<string[]>;
  readSkill(root: string, rel: string, limit?: number): Promise<string>;
  writeText(
    root: string,
    rel: string,
    content: string,
    prior?: Pick<HostFile, "hash" | "mode" | "bytes">,
  ): Promise<{ hash: string; bytes: number }>;
  readdir(root: string, rel: string): Promise<HostEntry[]>;
  exec(
    root: string,
    command: string,
    seconds: number,
    signal: AbortSignal,
    isolated?: boolean | GitView,
  ): HostJob;
}
