import type { Effect } from "./effects.ts";

// Program effect rules classify commands into read / change / delete / send /
// publish / login / irreversible. Normal development tools and interpreters
// default to "change" (allowed in Auto, confirmed in Ask); "irreversible" is
// reserved for genuinely destructive system/disk operations.
type ProgramRule = Effect | ((args: string[], program: string) => Effect);

const readers =
  `ls dir cat type head tail less more wc stat file pwd rg grep egrep fgrep fd tree which where readlink realpath du df echo printf sort uniq cut tr basename dirname printenv true false test [ nl tac rev comm diff cmp md5sum sha256sum cksum uname whoami id hostname date jq bat column fold fmt expand unexpand paste join seq expr bc ps free uptime lscpu nproc arch getconf strings hexdump xxd od base64 lsblk lsof readelf objdump nm`.split(
    " ",
  );
const gitReaders = new Set(
  `status log diff show rev-parse ls-files ls-tree describe shortlog blame grep cat-file for-each-ref name-rev merge-base rev-list show-ref count-objects`.split(
    " ",
  ),
);
export const shells = new Set(["sh", "bash", "dash", "zsh", "ksh", "fish"]);
export const interpreters =
  /^(?:python[\d.]*|pypy[\d.]*|node(?:js)?|ruby|perl(?:5)?|php[\d.]*|deno|bun|lua[\d.]*|luajit|Rscript|java|julia)$/;
const awkPrograms = new Set(["awk", "gawk", "mawk", "nawk"]);

function helpOrVersion(args: string[]): boolean {
  return (
    args.length > 0 &&
    args.every((arg) => /^(?:-v|-V|-version|--version|-h|--help)$/.test(arg))
  );
}

function readerEffect(args: string[], program: string): Effect {
  if (
    args.some((arg) =>
      /^--(?:pre|exec|output|files0-from|compress-program|exec-batch|set)(?:=|$)/.test(
        arg,
      ),
    ) ||
    (program === "sort" && args.some((arg) => arg.startsWith("-o"))) ||
    (program === "fd" && args.some((arg) => /^-[xX]/.test(arg))) ||
    (program === "date" && args.some((arg) => arg.startsWith("-s"))) ||
    (program === "hostname" && args.length > 0) ||
    (program === "uniq" &&
      args.filter((arg) => !arg.startsWith("-")).length > 1)
  )
    return "change";
  return "read";
}

function awkEffect(args: string[]): Effect {
  if (helpOrVersion(args)) return "read";
  if (
    args.some(
      (arg) =>
        /^-(?:i|.*inplace)/.test(arg) ||
        /\bsystem\s*\(/.test(arg) ||
        /[>|]/.test(arg),
    )
  )
    return "change";
  return "read";
}

function gitEffect([sub, ...args]: string[]): Effect {
  if (sub === "push") return "send";
  if (
    sub === "rm" ||
    sub === "clean" ||
    (sub === "reset" && args.includes("--hard")) ||
    (sub === "worktree" && args[0] === "remove") ||
    (["branch", "tag"].includes(sub) &&
      args.some((arg) => ["-D", "-d", "--delete"].includes(arg)))
  )
    return "delete";
  if (args.some((arg) => /^--(?:output|ext-diff|textconv)(=|$)/.test(arg)))
    return "change";
  if (
    gitReaders.has(sub) ||
    (sub === "remote" && args[0] === "-v") ||
    (sub === "worktree" && args[0] === "list")
  )
    return "read";
  if (
    ["branch", "tag"].includes(sub) &&
    args.every((arg) => /^(-a|-r|-v+|--all|--list|--show-current)$/.test(arg))
  )
    return "read";
  return "change";
}

function packageEffect([first, second]: string[]): Effect {
  if (first === "login" || (first === "auth" && second === "login"))
    return "login";
  if (
    ["publish", "upload", "push"].includes(first) ||
    (first === "release" && second === "create")
  )
    return "publish";
  if (
    (first === "pr" && ["create", "merge"].includes(second)) ||
    (first === "issue" && second === "create")
  )
    return "send";
  return "change";
}

function curlEffect(args: string[]): Effect {
  if (
    args.some(
      (arg, index) =>
        /^-[^-]*[dFT]/.test(arg) ||
        /^(?:--(?:data(?:-\w+)?|json|form|upload-file)\b|(?:-X|--request=)(?:POST|PUT|PATCH|DELETE))/i.test(
          arg,
        ) ||
        (["-X", "--request"].includes(arg) &&
          /^(POST|PUT|PATCH|DELETE)$/i.test(args[index + 1] ?? "")),
    )
  )
    return "send";
  return "change";
}

function wgetEffect(args: string[]): Effect {
  return args.some((arg) => /^--(?:post|body|method)/.test(arg))
    ? "send"
    : "change";
}

function findEffect(args: string[]): Effect {
  if (args.includes("-delete")) return "delete";
  if (args.some((arg) => /^-(?:exec|ok|execdir|okdir|fprint|fls)/.test(arg)))
    return "change";
  return "read";
}

function sedEffect(args: string[]): Effect {
  return args.some((arg) => /^(?:-[a-zA-Z]*i|--in-place(?:=|$))/.test(arg))
    ? "change"
    : "read";
}

function yqEffect(args: string[]): Effect {
  return args.some((arg) => /^(?:-[a-zA-Z]*i|--in-?place(?:=|$))/.test(arg))
    ? "change"
    : "read";
}

const programRules: Record<string, ProgramRule> = {};
function define(effect: Effect, names: string) {
  for (const name of names.split(" ")) programRules[name] = effect;
}
for (const name of readers) programRules[name] = readerEffect;
for (const name of awkPrograms) programRules[name] = awkEffect;
define("delete", "rm rmdir unlink shred del erase rd remove-item");
define(
  "irreversible",
  "mkfs shutdown reboot poweroff dd halt wipefs fdisk parted format format-volume clear-disk stop-computer restart-computer",
);
define("send", "scp rsync sftp sendmail mail");
define(
  "change",
  "touch mkdir mv cp ln chmod chown chgrp tar unzip zip gzip gunzip bzip2 xz patch install tee truncate fallocate mktemp mkfifo",
);
for (const name of shells) programRules[name] = "change";
for (const name of [
  "npm",
  "pnpm",
  "yarn",
  "cargo",
  "docker",
  "gh",
  "pip",
  "twine",
])
  programRules[name] = packageEffect;
programRules.git = gitEffect;
programRules.find = findEffect;
programRules.sed = sedEffect;
programRules.yq = yqEffect;
programRules.curl = curlEffect;
programRules.wget = wgetEffect;

export function programEffect(program: string, args: string[]): Effect {
  if (program.startsWith("mkfs")) return "irreversible";
  if (interpreters.test(program)) return helpOrVersion(args) ? "read" : "change";
  const rule = programRules[program];
  if (rule === undefined) return "change";
  return typeof rule === "function" ? rule(args, program) : rule;
}

export function interpreterEffect(args: string[]): Effect {
  return helpOrVersion(args) ? "read" : "change";
}
