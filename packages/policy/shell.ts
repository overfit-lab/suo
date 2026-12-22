import { parse, forEachChild, type Command, type SyntaxNode } from "unbash";
import { basename, resolve } from "node:path";
import { credentialPath, strongest, type Effect } from "./effects.ts";

const readers = new Set(
  `ls dir cat type head tail less more wc stat file pwd rg grep egrep fgrep fd tree which where readlink realpath du df echo printf sort uniq cut tr basename dirname printenv true false test [ nl tac rev comm diff cmp md5sum sha256sum cksum uname whoami id hostname date jq bat column fold fmt expand unexpand paste join seq expr bc ps free uptime lscpu nproc arch getconf strings hexdump xxd od base64 lsblk lsof readelf objdump nm`.split(
    " ",
  ),
);
const gitReaders = new Set(
  `status log diff show rev-parse ls-files ls-tree describe shortlog blame grep cat-file for-each-ref name-rev merge-base rev-list show-ref count-objects`.split(
    " ",
  ),
);
const deleters = new Set([
  "rm",
  "rmdir",
  "unlink",
  "shred",
  "del",
  "erase",
  "rd",
  "remove-item",
]);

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

function programEffect(program: string, args: string[]): Effect {
  const [first, second] = args;
  if (deleters.has(program) || (program === "find" && args.includes("-delete")))
    return "delete";
  if (program === "git") return gitEffect(args);
  if (
    ["npm", "pnpm", "yarn", "cargo", "docker", "gh", "pip", "twine"].includes(
      program,
    )
  ) {
    if (first === "login" || (first === "auth" && second === "login"))
      return "login";
    if (
      args.includes("publish") ||
      first === "upload" ||
      first === "push" ||
      (first === "release" && second === "create")
    )
      return "publish";
    if (
      (first === "pr" && ["create", "merge"].includes(second)) ||
      (first === "issue" && second === "create")
    )
      return "send";
  }
  if (["scp", "rsync", "sftp", "sendmail", "mail"].includes(program))
    return "send";
  if (
    program === "curl" &&
    args.some(
      (arg, index) =>
        /^-[^-]*[dFT]/.test(arg) ||
        /^(?:--(?:data(?:-\w+)?|json|form|upload-file)\b|(?:-X|--request=)(?:POST|PUT|PATCH|DELETE))/i.test(
          arg,
        ) ||
        (["-X", "--request"].includes(arg) &&
          /^(POST|PUT|PATCH|DELETE)$/i.test(args[index + 1])),
    )
  )
    return "send";
  if (
    program === "wget" &&
    args.some((arg) => /^--(?:post|body|method)/.test(arg))
  )
    return "send";
  if (["mkfs", "shutdown", "reboot", "poweroff", "dd"].includes(program))
    return "irreversible";
  if (program === "find")
    return args.some((arg) => /^-(?:exec|ok|fprint|fls)/.test(arg))
      ? "change"
      : "read";
  if (program === "sed")
    return args.some((arg) => /^(?:-[a-zA-Z]*i|--in-place(?:=|$))/.test(arg))
      ? "change"
      : "read";
  if (program === "yq")
    return args.some((arg) => /^(?:-[a-zA-Z]*i|--inplace(?:=|$))/.test(arg))
      ? "change"
      : "read";
  if (readers.has(program)) {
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
  return "change";
}

const inlineInterpreters = /^(?:python[\d.]*|node|ruby|perl|deno|bun)$/;
const inlineDeletePattern =
  /(?:os|fs|fsp|promises|shutil|pathlib|File|FileUtils|Deno|Bun)\.(?:remove|rmdir|rmtree|unlink|rm|rmSync|unlinkSync)\s*\(|\b(?:unlinkSync|rmSync|rmtree)\s*\(/;
const inlineSendPattern =
  /(?:requests|httpx|axios|http|https|got|ky|superagent|urllib\.request|session|client)\.(?:post|put|patch|delete)\s*\(|\bfetch\s*\([^)]*\bmethod\s*:\s*["'`](?:POST|PUT|PATCH|DELETE)["'`]/i;
const quotedLiteralPattern = /(["'`])((?:\\.|(?!\1)[^\\\n])+)\1/g;

function extractInlineScripts(args: string[]) {
  const scripts: string[] = [];
  const indices = new Set<number>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (arg === "-c" || arg === "-e" || arg === "--eval" || /^-[a-zA-Z]*[ce]$/.test(arg)) {
      indices.add(i);
      if (i + 1 < args.length) {
        scripts.push(args[i + 1]);
        indices.add(i + 1);
        i++;
      }
    } else if (arg.startsWith("--eval=")) {
      scripts.push(arg.slice("--eval=".length));
      indices.add(i);
    }
  }
  return { scripts, indices };
}

function searchPatternIndices(program: string, args: string[], gitSub?: string) {
  const skip = new Set<number>();
  const isSearch =
    ["rg", "grep", "egrep", "fgrep"].includes(program) ||
    (program === "git" && gitSub === "grep");
  const isGitLog = program === "git" && gitSub === "log";
  if (!isSearch && !isGitLog) return skip;
  let explicitPattern = false;
  let endOfFlags = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!endOfFlags && arg === "--") {
      endOfFlags = true;
      continue;
    }
    if (isGitLog) {
      if (arg === "-S" || arg === "-G" || arg === "--grep") {
        if (i + 1 < args.length) skip.add(++i);
      } else if (/^(?:-[SG].+|--grep=)/.test(arg)) {
        skip.add(i);
      }
      continue;
    }
    if (!endOfFlags && (arg === "-e" || arg === "--regexp")) {
      explicitPattern = true;
      if (i + 1 < args.length) skip.add(++i);
      continue;
    }
    if (!endOfFlags && /^--regexp=/.test(arg)) {
      explicitPattern = true;
      skip.add(i);
      continue;
    }
    if (!endOfFlags && (arg === "-f" || arg === "--file")) {
      explicitPattern = true;
      i++;
      continue;
    }
    if (!endOfFlags && arg.startsWith("-")) continue;
    if (!explicitPattern) {
      skip.add(i);
      explicitPattern = true;
    }
  }
  return skip;
}

function cpTargets(args: string[]) {
  const sources: string[] = [];
  const destinations: string[] = [];
  const positional: string[] = [];
  let endOfFlags = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!endOfFlags && arg === "--") {
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && (arg === "-t" || arg === "--target-directory")) {
      if (i + 1 < args.length) destinations.push(args[++i]);
      continue;
    }
    if (!endOfFlags && arg.startsWith("--target-directory=")) {
      destinations.push(arg.slice("--target-directory=".length));
      continue;
    }
    if (!endOfFlags && (arg === "-S" || arg === "--suffix")) {
      i++;
      continue;
    }
    if (!endOfFlags && arg.startsWith("-") && arg !== "-") continue;
    positional.push(arg);
  }
  if (destinations.length) {
    sources.push(...positional);
  } else if (positional.length >= 2) {
    sources.push(...positional.slice(0, -1));
    destinations.push(positional[positional.length - 1]);
  } else {
    destinations.push(...positional);
  }
  return { sources, destinations };
}

type ShellTarget = { effect: Effect; path: string };
export function shellTargets(
  command: string,
  root: string,
  programs?: Set<string>,
): ShellTarget[] {
  const targets: ShellTarget[] = [];
  const add = (effect: Effect, path: string) => targets.push({ effect, path });
  function scan(source: string, base: string, depth: number) {
    if (depth > 12) {
      add("irreversible", base);
      return;
    }
    let cwd = base;
    const path = (value: string) =>
      resolve(cwd, value.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, root));
    function classify(node: Command) {
      if (!node.name) return;
      let program = basename(node.name.value);
      const args = node.args.map((arg) =>
        arg.type === "Word" ? arg.value : arg.text,
      );
      if (
        node.name.value !== program &&
        !/^\/(?:usr\/)?bin\/[^/]+$/.test(node.name.value)
      )
        add("change", cwd);
      while (
        [
          "env",
          "sudo",
          "command",
          "builtin",
          "exec",
          "nohup",
          "time",
          "xargs",
        ].includes(program) &&
        args.length
      ) {
        add("change", cwd);
        while (args.length && (/^-/.test(args[0]) || /^\w+=/.test(args[0])))
          args.shift();
        program = basename(args.shift() || "");
      }
      programs?.add(program);
      if (!program || /[$`]/.test(program)) add("irreversible", cwd);
      if (["cd", "pushd"].includes(program)) {
        cwd = path(args.find((arg) => !arg.startsWith("-")) || root);
        add(credentialPath(cwd) ? "credentials" : "read", cwd);
        return;
      }
      let directory = cwd;
      let customConfig = false;
      if (program === "git") {
        while (args[0]?.startsWith("-")) {
          const flag = args.shift()!;
          if (["-C", "--git-dir", "--work-tree"].includes(flag) && args.length)
            directory = resolve(directory, args.shift()!);
          else if (/^--(?:git-dir|work-tree)=/.test(flag))
            directory = path(flag.slice(flag.indexOf("=") + 1));
          else if (["-c", "--config-env", "--namespace"].includes(flag)) {
            args.shift();
            customConfig = true;
          } else if (/^(?:-c|--config-env=)/.test(flag)) customConfig = true;
        }
      }
      if (["sh", "bash", "dash", "zsh"].includes(program)) {
        const flag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
        if (flag >= 0 && args[flag + 1]) {
          scan(args[flag + 1], directory, depth + 1);
          return;
        }
      }
      if (program === "eval") {
        add("change", cwd);
        scan(args.join(" "), directory, depth + 1);
        return;
      }
      if (program === "find") {
        const index = args.findIndex((arg) =>
          ["-exec", "-execdir", "-ok", "-okdir"].includes(arg),
        );
        if (index >= 0)
          add(
            programEffect(
              basename(args[index + 1] || ""),
              args.slice(index + 2),
            ),
            directory,
          );
      }
      const gitSub = program === "git" ? args[0] : undefined;
      const isInline = inlineInterpreters.test(program);
      const inline = isInline
        ? extractInlineScripts(args)
        : { scripts: [] as string[], indices: new Set<number>() };
      const patternSkip = searchPatternIndices(program, args, gitSub);
      const effects = [programEffect(program, args)];
      if (
        customConfig ||
        node.prefix.some((part) => part.type === "Assignment")
      )
        effects.push("change");
      if (!["echo", "printf"].includes(program)) {
        if (
          credentialPath(directory) ||
          args.some(
            (arg, index) =>
              !patternSkip.has(index) &&
              !inline.indices.has(index) &&
              (credentialPath(arg) ||
                credentialPath(resolve(directory, arg))),
          )
        )
          effects.push("credentials");
        const script = args.join(" ");
        if (/\b(?:DROP\s+(?:TABLE|DATABASE)|TRUNCATE\s+TABLE)\b/i.test(script))
          effects.push("delete");
        if (isInline && inline.scripts.length) {
          for (const code of inline.scripts) {
            if (inlineDeletePattern.test(code)) effects.push("delete");
            if (inlineSendPattern.test(code)) effects.push("send");
            for (const match of code.matchAll(quotedLiteralPattern)) {
              const literal = match[2];
              if (credentialPath(literal)) effects.push("credentials");
              if (
                /^(?:\.{0,2}\/|[A-Za-z]:[\\/])/.test(literal) &&
                !literal.includes("://")
              )
                add("change", path(literal));
            }
          }
        }
      }
      const effect = strongest(effects);
      add(effect, directory);
      if (effect !== "read") {
        if (program === "cp") {
          const { sources, destinations } = cpTargets(args);
          for (const src of sources)
            if (src && !src.includes("://")) add("read", resolve(directory, src));
          for (const dst of destinations)
            if (dst && !dst.includes("://")) add(effect, resolve(directory, dst));
        } else {
          for (let i = 0; i < args.length; i++) {
            if (inline.indices.has(i)) continue;
            const value = args[i].replace(/^--?[\w-]+=/, "");
            if (value && !value.startsWith("-") && !value.includes("://"))
              add(effect, resolve(directory, value));
          }
        }
      }
    }
    function visit(node: SyntaxNode) {
      if (node.type === "Script" && "errors" in node && node.errors)
        add("irreversible", cwd);
      if (node.type === "Command") classify(node);
      if (node.type === "Redirect" && node.target) {
        const value = node.target.value;
        const fd =
          [">&", "<&"].includes(node.operator) && /^[\d-]+$/.test(value);
        if (!fd && value !== "/dev/null")
          add(
            credentialPath(value)
              ? "credentials"
              : node.operator === "<"
                ? "read"
                : "change",
            path(value),
          );
      }
      forEachChild(node, visit);
    }
    visit(parse(source));
  }
  try {
    scan(command, root, 0);
  } catch {
    add("irreversible", root);
  }
  return targets.length ? targets : [{ effect: "change", path: root }];
}
