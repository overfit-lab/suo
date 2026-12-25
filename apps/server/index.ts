import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  existsSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createServer } from "./app.ts";
process.umask(0o077);
const home = resolve(process.env.SUO_HOME || join(homedir(), ".suo"));
mkdirSync(home, { recursive: true, mode: 0o700 });
const lock = join(home, "server.pid");
const info = join(home, "connection.json");
try {
  writeFileSync(lock, String(process.pid), { flag: "wx" });
} catch {
  const pid = Number(readFileSync(lock, "utf8"));
  try {
    process.kill(pid, 0);
    console.error("梭已在运行。请用 npm run suo -- web 查看本机地址。");
    process.exit(1);
  } catch (e: any) {
    if (e.code !== "ESRCH") throw e;
    rmSync(lock);
    writeFileSync(lock, String(process.pid), { flag: "wx" });
  }
}
process.on("exit", () => {
  if (existsSync(lock) && readFileSync(lock, "utf8") === String(process.pid)) {
    rmSync(info, { force: true });
    rmSync(lock, { force: true });
  }
});
const { app, core, cliToken } = await createServer(
  home,
  process.argv.includes("--dev"),
);
const url = await app.listen({
  port: Number(process.env.SUO_PORT ?? 4317),
  host: "127.0.0.1",
});
core.runtime.url = url + "/api/v1";
core.start();
writeFileSync(info, JSON.stringify({ url, token: cliToken }), { mode: 0o600 });
console.log(
  `梭 · Suo\n${url}/\nCtrl+C 或 npm stop 停止服务 · npm run suo -- --help 查看命令`,
);
let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  await app.close();
  process.exit(0);
};
for (const name of ["SIGINT", "SIGTERM"] as const)
  process.once(name, () => void shutdown());
