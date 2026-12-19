export function transport(backend: string) {
  return !backend || backend.startsWith("pi/") ? "pi" : "acp";
}

export function capabilities(backend: string) {
  const native = transport(backend) === "pi";
  const trusted = process.env.SUO_TRUSTED_WORKERS?.split(",").some(
    (entry) => entry.trim() === backend,
  );
  return {
    localTools: native,
    background: !!backend && (native || !!trusted),
    audited: native,
    steer: native,
  };
}
