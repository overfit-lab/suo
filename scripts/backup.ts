import { homedir } from "node:os";
import { resolve, join } from "node:path";
import { exportHome, restoreHome } from "../packages/storage/backup.ts";
process.umask(0o077);
const [op, file, directory] = process.argv.slice(2),
  pass = process.env.SUO_BACKUP_PASSWORD || "";
try {
  if (op === "export" && file)
    await exportHome(
      resolve(process.env.SUO_HOME || join(homedir(), ".suo")),
      resolve(file),
      pass,
    );
  else if (op === "restore" && file && directory)
    await restoreHome(resolve(file), resolve(directory), pass);
  else
    throw new Error(
      "npm run backup -- export <文件> 或 npm run backup -- restore <文件> <新目录>",
    );
  console.log("完成");
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
