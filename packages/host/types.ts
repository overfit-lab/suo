import { HOST_LIMITS } from "./limits.ts";
import type { ExecutionPolicy } from "./sandbox.ts";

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
  size: number;
  mtimeMs: number;
};

export type HostEntry = { name: string; folder: boolean };

export type HostBytes = {
  data: Uint8Array;
  bytes: number;
  mtimeMs: number;
};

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

export type HostLimits = Readonly<typeof HOST_LIMITS>;

export type HostCapabilities = {
  readonly limits: HostLimits;
  readonly paths: {
    readonly relativeOnly: boolean;
    readonly rejectSensitive: true;
    readonly rejectSymlinks: true;
    readonly rejectHardlinks: true;
  };
  readonly files: {
    readonly text: true;
    readonly binary: true;
    readonly lineReader: false;
  };
};

export function hostCapabilities(relativeOnly: boolean): HostCapabilities {
  return {
    limits: HOST_LIMITS,
    paths: {
      relativeOnly,
      rejectSensitive: true,
      rejectSymlinks: true,
      rejectHardlinks: true,
    },
    files: { text: true, binary: true, lineReader: false },
  };
}

export interface Host {
  readonly kind: "local" | "ssh";
  readonly capabilities: HostCapabilities;
  inspect(folder: string): Promise<{ directory: string; identity: string }>;
  lstat(root: string, rel: string): Promise<HostStat>;
  readText(root: string, rel: string): Promise<HostFile>;
  readBytes(root: string, rel: string): Promise<HostBytes>;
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
    policy?: ExecutionPolicy,
  ): HostJob;
}
