import { type TestContext } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "../apps/server/app.ts";
export async function setup(ctx: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "suo-protocol-"));
  const server = await createServer(home);
  const { app, core, cliToken } = server;
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  core.runtime.url = url + "/api/v1";
  core.start();
  ctx.after(async () => {
    await app.close();
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(
    join(home, "connection.json"),
    JSON.stringify({ url, token: cliToken }),
  );
  return { ...server, url: core.runtime.url, home };
}
