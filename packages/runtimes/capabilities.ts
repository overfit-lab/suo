import {
  parseBackend,
  transportOf,
  type RuntimeCapabilities,
} from "../contracts/models.ts";
import { adapterDescriptor } from "./adapters.ts";

export function transport(backend: string) {
  return transportOf(backend);
}

/** 能力来自传输层默认值，并由外部助手的描述符按需覆盖。 */
export function capabilities(backend: string): RuntimeCapabilities {
  const parsed = parseBackend(backend);
  const native = parsed.transport === "pi";
  const base: RuntimeCapabilities = {
    localTools: native,
    background: !!backend,
    audited: native,
    steer: true,
  };
  if (!parsed.provider || native) return base;
  return {
    ...base,
    ...adapterDescriptor(parsed.provider).capabilities,
  };
}
