// The bridge protocol uses local identifiers. Only the MCP client sees a prefix.
export function toolNames(pi: boolean) {
  const prefix = pi ? "" : "suo_";
  return {
    prefix,
    exposed: (id: string) => prefix + id,
    local: (name: string) =>
      name.startsWith(prefix) ? name.slice(prefix.length) : name,
  };
}
