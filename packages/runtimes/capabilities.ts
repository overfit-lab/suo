export function transport(backend: string) {
  return !backend || backend.startsWith("pi/") ? "pi" : "acp";
}

export function capabilities(backend: string) {
  const native = transport(backend) === "pi";
  return {
    localTools: native,
    background: !!backend,
    audited: native,
    steer: native,
  };
}
