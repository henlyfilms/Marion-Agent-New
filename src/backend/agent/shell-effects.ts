import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

export type ShellEffect = "reads" | "writes" | "unknown";

export interface ShellTouch {
  readonly effect: Exclude<ShellEffect, "reads">;
  readonly paths: readonly string[];
}

interface ShellWord {
  readonly text: string;
  readonly dynamic: boolean;
}

interface ShellStep {
  readonly words: ShellWord[];
  readonly redirects: ShellWord[];
}

interface ShellScript {
  readonly steps: ShellStep[];
  readonly nested: string[];
  readonly readable: boolean;
}

interface CommandEffect {
  readonly effect: ShellEffect;
  readonly targets?: readonly string[];
  readonly inFolder?: boolean;
  readonly nested?: readonly string[];
}

const READS: CommandEffect = { effect: "reads" };
const UNKNOWN: CommandEffect = { effect: "unknown" };
const WRITES_FOLDER: CommandEffect = { effect: "writes", inFolder: true };
const MAX_DEPTH = 4;
const HEREDOC = /<<-?[ \t]*(["']?)([A-Za-z_][\w-]*)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=\n|$)/gu;
const KNOWN_VARIABLE = /\$(?:HOME\b|\{HOME\}|PWD\b|\{PWD\})/gu;

function closingParenthesis(text: string, from: number): number {
  let depth = 1;
  let quote = "";
  for (let index = from; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (char === "\\" && quote !== "'") index += 1;
    else if (quote) quote = char === quote ? "" : quote;
    else if (char === "'" || char === '"') quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function readShell(command: string): ShellScript {
  const text = command.replace(HEREDOC, "$3\n");
  const steps: ShellStep[] = [];
  const nested: string[] = [];
  let step: ShellStep = { words: [], redirects: [] };
  let word = "";
  let started = false;
  let dynamic = false;
  let quote = "";
  let redirect: "none" | "file" | "skip" = "none";
  const endWord = () => {
    if (started) {
      const value = { text: word, dynamic };
      if (redirect === "file") step.redirects.push(value);
      else if (redirect === "none") step.words.push(value);
      redirect = "none";
    }
    word = "";
    started = false;
    dynamic = false;
  };
  const endStep = () => {
    endWord();
    redirect = "none";
    if (step.words.length > 0 || step.redirects.length > 0) steps.push(step);
    step = { words: [], redirects: [] };
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    const next = text[index + 1] ?? "";
    if (quote === "'") {
      if (char === "'") quote = "";
      else word += char;
      continue;
    }
    if (char === "\\") {
      if (next !== "\n") word += next;
      started ||= next !== "\n";
      index += 1;
      continue;
    }
    const substitution =
      (char === "$" && next === "(" && text[index + 2] !== "(") || (!quote && /[<>]/u.test(char) && next === "(");
    if (substitution) {
      const end = closingParenthesis(text, index + 2);
      if (end < 0) return { steps, nested, readable: false };
      nested.push(text.slice(index + 2, end));
      started = true;
      dynamic = true;
      index = end;
      continue;
    }
    if (char === "`") {
      const end = text.indexOf("`", index + 1);
      if (end < 0) return { steps, nested, readable: false };
      nested.push(text.slice(index + 1, end));
      started = true;
      dynamic = true;
      index = end;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = "";
      else {
        if (char === "$" && text.slice(index).search(KNOWN_VARIABLE) !== 0) dynamic = true;
        word += char;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
      continue;
    }
    if (char === "#" && !started) {
      const end = text.indexOf("\n", index);
      index = end < 0 ? text.length : end - 1;
      continue;
    }
    if (char === ">" || (char === "&" && next === ">")) {
      if (/^\d+$/u.test(word)) {
        word = "";
        started = false;
      }
      endWord();
      if (char === "&") index += 1;
      while (text[index + 1] === ">" || text[index + 1] === "|") index += 1;
      if (text[index + 1] === "&") {
        index += 1;
        redirect = /[\d-]/u.test(text[index + 1] ?? "") ? "skip" : "file";
      } else redirect = "file";
      continue;
    }
    if (char === "<") {
      endWord();
      while (text[index + 1] === "<" || text[index + 1] === "&") index += 1;
      redirect = "skip";
      continue;
    }
    if (";\n|&()".includes(char)) {
      endStep();
      continue;
    }
    if (/\s/u.test(char)) {
      endWord();
      continue;
    }
    if (char === "$" && text.slice(index).search(KNOWN_VARIABLE) !== 0) dynamic = true;
    word += char;
    started = true;
  }
  endStep();
  return { steps, nested, readable: quote === "" };
}

const PREFIXES: ReadonlySet<string> = new Set(
  "sudo env command builtin exec nohup time nice caffeinate doas then do else elif if while until ! { } timeout gtimeout stdbuf".split(
    " ",
  ),
);
const SHELLS: ReadonlySet<string> = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"]);

function commandWords(words: readonly ShellWord[]): ShellWord[] {
  let index = 0;
  while (index < words.length) {
    const text = words[index]?.text ?? "";
    if (/^[A-Za-z_]\w*=/u.test(text)) index += 1;
    else if (PREFIXES.has(programName(text))) {
      const timed = /timeout$/u.test(programName(text));
      index += 1;
      while ((words[index]?.text ?? "").startsWith("-")) index += 1;
      if (timed) index += 1;
    } else break;
  }
  return words.slice(index);
}

function programName(word: string): string {
  return (word.split("/").pop() ?? word).toLowerCase();
}

const READ_PROGRAMS: ReadonlySet<string> = new Set(
  "ls cat head tail less more bat rg grep egrep fgrep ag ack wc uniq diff cmp comm cut tr nl fold column od xxd hexdump strings file stat du df tree jq yq which whereis type echo printf pwd cd pushd popd dirs test [ [[ true false : basename dirname realpath readlink date uname whoami id ps top lsof env printenv export set unset local declare read return exit wait sleep seq expr md5 shasum sha256sum cksum mdls mdfind plutil sw_vers for in done fi case esac select function break continue eslint vitest jest pytest mocha mypy pyright cloc tokei scc otool nm codesign man help alias shopt setopt".split(
    " ",
  ),
);
const PATH_WRITERS: ReadonlySet<string> = new Set(
  "rm rmdir mv touch mkdir chmod chown chgrp truncate tee trash unlink shred mkfifo xattr chflags".split(" "),
);
const DESTINATION_WRITERS: ReadonlySet<string> = new Set("cp ln install rsync ditto scp".split(" "));
const FOLDER_WRITERS: ReadonlySet<string> = new Set("patch unzip".split(" "));
const FIX_FLAGS = /^(?:--fix\S*|--write|--apply\S*|--unsafe|--update|-u|--updateSnapshot|--in-place)$/u;

const GIT_READS: ReadonlySet<string> = new Set(
  "log show diff status blame annotate grep ls-files ls-tree ls-remote rev-parse rev-list describe shortlog cat-file for-each-ref name-rev merge-base show-ref show-branch whatchanged count-objects fsck verify-commit verify-tag check-ignore check-attr var version help fetch reflog range-diff diff-tree diff-index diff-files cherry".split(
    " ",
  ),
);
const GIT_LISTS: Readonly<Record<string, RegExp>> = {
  branch:
    /^(?:-[avrl]+|--list|--all|--remotes|--show-current|--contains|--merged|--no-merged|--sort\S*|--format\S*|--verbose|--points-at)$/u,
  tag: /^(?:-l|-n\d*|--list|--contains|--sort\S*|--points-at|--merged)$/u,
  stash: /^(?:list|show)$/u,
  remote: /^(?:-v|--verbose|show|get-url)$/u,
  worktree: /^list$/u,
  config: /^(?:--get\S*|--list|-l|get|list)$/u,
  submodule: /^(?:status|summary)$/u,
  bisect: /^(?:log|view)$/u,
  notes: /^(?:list|show)$/u,
};
const GIT_VALUE_FLAGS: ReadonlySet<string> = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);

function gitEffect(args: readonly string[]): CommandEffect & { readonly folder?: string } {
  let folder: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (GIT_VALUE_FLAGS.has(arg)) {
      if (arg === "-C" || arg === "--work-tree") folder = args[index + 1];
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) continue;
    const rest = args.slice(index + 1);
    const lists = GIT_LISTS[arg];
    const reads =
      GIT_READS.has(arg) || (lists !== undefined && (rest.length === 0 ? arg !== "stash" : lists.test(rest[0] ?? "")));
    const cloned = arg === "clone" ? positional(rest).at(-1) : undefined;
    const effect = reads ? READS : cloned ? { effect: "writes" as const, targets: [cloned] } : WRITES_FOLDER;
    return folder === undefined ? effect : { ...effect, folder };
  }
  return READS;
}

const SCRIPT_CHECK = /^(?:test|tests|lint|typecheck|type-check|check|tsc|verify|coverage|spec)(?:[:.-]|$)/u;
const SCRIPT_CHANGE = /fix|write|format|update|build|deploy|release|install/u;

function packageEffect(args: readonly string[]): CommandEffect {
  const [command, script] = positional(args);
  if (command === undefined || args.some((arg) => FIX_FLAGS.test(arg))) return UNKNOWN;
  if (/^(?:install|i|ci|add|remove|rm|uninstall|update|upgrade|up|init|link|prune|dedupe|version)$/u.test(command))
    return WRITES_FOLDER;
  if (/^(?:ls|list|outdated|view|info|why|audit|bin|root|whoami|search|pm)$/u.test(command)) return READS;
  const named = command === "run" || command === "exec" || command === "x" ? (script ?? "") : command;
  return SCRIPT_CHECK.test(named) && !SCRIPT_CHANGE.test(named) ? READS : UNKNOWN;
}

const TOOL_READS: Readonly<Record<string, RegExp>> = {
  cargo: /^(?:test|check|clippy|tree|metadata|search|nextest)$/u,
  go: /^(?:test|vet|list|env|version|doc)$/u,
  swift: /^(?:test|--version)$/u,
  xcodebuild: /^(?:test|-list|-version|-showBuildSettings)$/u,
  make: /^(?:test|check|lint|typecheck|-n)$/u,
  just: /^(?:test|check|lint|typecheck|--list)$/u,
  gradle: /^(?:test|check|tasks)$/u,
  gradlew: /^(?:test|check|tasks)$/u,
  mvn: /^(?:test|verify)$/u,
  deno: /^(?:test|check|lint)$/u,
  dotnet: /^(?:test|list)$/u,
  rake: /^(?:test|spec|-T)$/u,
  ruff: /^check$/u,
  biome: /^(?:check|lint|ci)$/u,
  prettier: /^(?:--check|-c|-l|--list-different)$/u,
  gh: /^(?:pr|issue|run|api|search|status|auth|repo|release|workflow)$/u,
  docker: /^(?:ps|images|logs|inspect|version|info)$/u,
};

function positional(args: readonly string[]): string[] {
  return args.filter((arg) => !arg.startsWith("-"));
}

function optionValue(args: readonly string[], names: readonly string[]): string | undefined {
  for (const [index, arg] of args.entries()) {
    if (names.includes(arg)) return args[index + 1];
    const name = names.find((candidate) => arg.startsWith(`${candidate}=`));
    if (name) return arg.slice(name.length + 1);
  }
  return undefined;
}

function commandEffect(program: string, args: readonly string[]): CommandEffect & { readonly folder?: string } {
  if (program === "git") return gitEffect(args);
  if (PATH_WRITERS.has(program)) return { effect: "writes", targets: positional(args) };
  if (DESTINATION_WRITERS.has(program)) {
    const target = optionValue(args, ["-t", "--target-directory"]) ?? positional(args).at(-1);
    return { effect: "writes", targets: target === undefined ? [] : [target] };
  }
  if (FOLDER_WRITERS.has(program)) {
    const target = optionValue(args, ["-d"]);
    if (program === "unzip" && args.some((arg) => /^-[a-z]*[ltpzv]/u.test(arg))) return READS;
    return target === undefined ? WRITES_FOLDER : { effect: "writes", targets: [target] };
  }
  if (program === "tar") {
    const [mode = ""] = args;
    if (/^-?[a-zA-Z]*t/u.test(mode)) return READS;
    const folder = optionValue(args, ["-C", "--directory"]);
    if (/^-?[a-zA-Z]*x/u.test(mode)) return folder ? { effect: "writes", targets: [folder] } : WRITES_FOLDER;
    return { effect: "writes", targets: positional(args.slice(1)).slice(0, 1) };
  }
  if (program === "dd")
    return { effect: "writes", targets: args.flatMap((arg) => (arg.startsWith("of=") ? [arg.slice(3)] : [])) };
  if (program === "sed" || program === "gsed" || program === "perl" || program === "ruby") {
    const inPlace = args.some((arg) => /^(?:-[a-zA-Z]*i\S*|--in-place\S*)$/u.test(arg));
    if (inPlace) return { effect: "writes", targets: positional(args) };
    return program.endsWith("sed") ? READS : UNKNOWN;
  }
  if (program === "awk" || program === "gawk")
    return args.some((arg) => /system\s*\(|>|inplace/u.test(arg)) ? UNKNOWN : READS;
  if (program === "sort") {
    const output = optionValue(args, ["-o", "--output"]);
    return output === undefined ? READS : { effect: "writes", targets: [output] };
  }
  if (program === "curl" || program === "wget") {
    const output = optionValue(args, ["-o", "--output", "-O", "--output-document", "-P"]);
    if (output && !output.startsWith("-") && !output.includes("://")) return { effect: "writes", targets: [output] };
    return program === "wget" || args.some((arg) => /^-[a-zA-Z]*O|^--remote-name/u.test(arg)) ? WRITES_FOLDER : READS;
  }
  if (program === "find" || program === "fd") {
    if (args.some((arg) => /^-(?:delete|fprint\S*|fls)$/u.test(arg)))
      return { effect: "writes", targets: positional(args).slice(0, 1), inFolder: positional(args).length === 0 };
    const exec = args.findIndex((arg) => /^-(?:exec|execdir|ok|okdir|x|X)$/u.test(arg));
    return exec < 0 ? READS : { effect: "reads", nested: [[...args.slice(exec + 1)].map(shellQuoted).join(" ")] };
  }
  if (program === "xargs") {
    const start = args.findIndex((arg) => !arg.startsWith("-") && !/^\d+$/u.test(arg) && arg !== "{}");
    if (start < 0) return READS;
    const inner = args.slice(start);
    return commandEffect(programName(inner[0] ?? ""), inner.slice(1)).effect === "reads" ? READS : WRITES_FOLDER;
  }
  if (["npm", "pnpm", "yarn", "bun", "npx", "bunx"].includes(program)) return packageEffect(args);
  if (/^python[\d.]*$/u.test(program))
    return args[0] === "-m" && /^(?:pytest|unittest|mypy|pyflakes|json\.tool)$/u.test(args[1] ?? "") ? READS : UNKNOWN;
  const toolReads = TOOL_READS[program];
  if (toolReads) return toolReads.test(args[0] ?? "") && !args.some((arg) => FIX_FLAGS.test(arg)) ? READS : UNKNOWN;
  if (program === "tsc") return args.includes("--noEmit") ? READS : UNKNOWN;
  if (READ_PROGRAMS.has(program)) return args.some((arg) => FIX_FLAGS.test(arg)) ? UNKNOWN : READS;
  return args.length === 1 && /^--?(?:version|help|v|h)$/u.test(args[0] ?? "") ? READS : UNKNOWN;
}

export function shellQuoted(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

function wordPath(text: string, folder: string, home: string): string | null {
  const expanded = text
    .replace(/^~(?=\/|$)/u, home)
    .replaceAll(/\$(?:HOME\b|\{HOME\})/gu, home)
    .replaceAll(/\$(?:PWD\b|\{PWD\})/gu, folder);
  if (expanded === "" || /^\w+:\/\//u.test(expanded)) return null;
  return isAbsolute(expanded) ? resolve(expanded) : join(folder, expanded);
}

function namedPath(word: ShellWord, folder: string, home: string): string | null {
  const text = word.text.replace(/^--?[\w-]+=/u, "");
  if (word.dynamic && !/^(?:~|\/|\$HOME|\$\{HOME\})/u.test(text)) return null;
  const fixed = word.dynamic ? text.slice(0, Math.max(text.slice(1).search(/\$/u) + 1, 0)) || text : text;
  return wordPath(fixed, folder, home);
}

export function shellTouches(command: string, cwd: string, home = homedir(), depth = 0): ShellTouch[] {
  if (depth > MAX_DEPTH) return [{ effect: "unknown", paths: [cwd] }];
  const script = readShell(command);
  const touches: ShellTouch[] = [];
  let folder = cwd;
  if (!script.readable) touches.push({ effect: "unknown", paths: [cwd] });
  for (const step of script.steps) {
    const redirected = step.redirects.flatMap((word) => namedPath(word, folder, home) ?? []);
    if (redirected.length > 0) touches.push({ effect: "writes", paths: redirected });
    const words = commandWords(step.words);
    const [first, ...rest] = words;
    if (first === undefined) continue;
    const program = programName(first.text);
    const args = rest.map((word) => word.text);
    if (program === "cd" || program === "pushd") {
      const target = rest.find((word) => !word.text.startsWith("-"));
      folder = target === undefined ? home : (namedPath(target, folder, home) ?? folder);
      continue;
    }
    if (program === "eval" || SHELLS.has(program)) {
      const flag = args.findIndex((arg) => /^-[a-z]*c$/u.test(arg));
      const inner = program === "eval" ? args.join(" ") : flag < 0 ? undefined : args[flag + 1];
      if (inner !== undefined) {
        touches.push(...shellTouches(inner, folder, home, depth + 1));
        continue;
      }
    }
    const found = commandEffect(program, args);
    const where = found.folder === undefined ? folder : (wordPath(found.folder, folder, home) ?? folder);
    for (const inner of found.nested ?? []) touches.push(...shellTouches(inner, where, home, depth + 1));
    if (found.effect === "reads") continue;
    const targets = (found.targets ?? []).flatMap((target) => {
      const word = rest.find((candidate) => candidate.text === target) ?? { text: target, dynamic: false };
      return namedPath(word, where, home) ?? [];
    });
    const mentioned =
      found.effect === "unknown" ? words.flatMap((word) => namedPath(word, where, home) ?? []) : targets;
    touches.push({
      effect: found.effect,
      paths: found.inFolder || found.effect === "unknown" ? [where, ...mentioned] : mentioned,
    });
  }
  for (const inner of script.nested) touches.push(...shellTouches(inner, folder, home, depth + 1));
  return touches;
}
