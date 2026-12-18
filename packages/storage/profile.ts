import {
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  profileFiles,
  profileLimit,
  type ProfileDocument,
} from "../contracts/profile.ts";
import { digest, ensure, uid, type Store } from "./index.ts";

function documentPath(s: Store, key: string) {
  ensure(Object.hasOwn(profileFiles, key), "请选择设定");
  return join(s.home, profileFiles[key as keyof typeof profileFiles]);
}
export function readProfile(s: Store, key: string): ProfileDocument {
  const path = documentPath(s, key);
  const file = lstatSync(path, { throwIfNoEntry: false });
  ensure(
    !file || (file.isFile() && file.size <= profileLimit * 4),
    "请检查设定文件的类型和大小",
  );
  const text = file ? readFileSync(path, "utf8") : "";
  ensure(
    text.length <= profileLimit,
    `设定文件最多可填写 ${profileLimit} 个字符`,
  );
  return { text, version: digest(text) };
}
export function writeProfile(
  s: Store,
  key: string,
  { text, version }: ProfileDocument,
) {
  ensure(
    typeof text === "string" &&
      text.length <= profileLimit &&
      !text.includes("\0"),
    `请填写 ${profileLimit} 个字符以内的文本`,
  );
  const path = documentPath(s, key);
  ensure(
    readProfile(s, key).version === version,
    "设定已在别处更改。请复制当前草稿，重新加载后再保存。",
    409,
  );
  const temp = path + "." + uid();
  try {
    writeFileSync(temp, text, { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
  return { text, version: digest(text) };
}
