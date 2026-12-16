import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import type { HookCallbackMatcher, Options } from "@anthropic-ai/claude-agent-sdk";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { isPathInside } from "../path-containment";
import { composioCall, isComposioTool } from "./composio-gate";

export const OWNER_APPROVAL_REQUIRED_PARAM = "ownerApprovalRequired";

export type OwnerApprovalReason =
  | "external-send"
  | "spending"
  | "deletion"
  | "publishing"
  | "app-quit"
  | "connected-app"
  | "unreadable";

export type ChangeRequester = "owner" | "agent";

export function changeMayStopTurn(requestedBy: ChangeRequester, turnAwaitsOwnerApproval: boolean): boolean {
  return requestedBy === "owner" || !turnAwaitsOwnerApproval;
}

export interface OwnerApprovalContext {
  readonly cwd?: string | null | undefined;
  readonly workspaceRoots?: readonly string[] | undefined;
}

const SHELL_TOOLS: ReadonlySet<string> = new Set([
  "bash",
  "shell",
  "local_shell",
  "exec",
  "exec_command",
  "execute",
  "execute_command",
  "run_command",
  "run_shell_command",
  "terminal",
  "command",
]);

const COMMAND_KEYS = ["command", "cmd", "commands", "script", "argv"] as const;

const OWNER_TOOLS_OF_APP: Readonly<Record<string, OwnerApprovalReason>> = {
  delete_agent: "deletion",
  delete_routine: "deletion",
};

const APP_NAMESPACE = /marion/u;

const NAME_RULES: ReadonlyArray<readonly [RegExp, OwnerApprovalReason]> = [
  [
    /(^|_)(send|reply|forward)(_an?)?_(email|emails|mail|message|messages|sms|text|dm|tweet|reply|draft)($|_)/u,
    "external-send",
  ],
  [
    /(^|_)(gmail|outlook|mail|email|imessage|whatsapp|telegram|slack|discord|twitter|x)_(\w+_)?send($|_)/u,
    "external-send",
  ],
  [
    /(^|_)(draft_send|send_draft|chat_post_message|post_tweet|create_tweet|post_status|post_message)($|_)/u,
    "external-send",
  ],
  [
    /(^|_)(purchase|buy|checkout|pay|create_payment|create_charge|charge_card|place_order|create_order|send_money|transfer_funds|send_payment)($|_)/u,
    "spending",
  ],
  [/(^|_)(delete|destroy|purge|erase|trash|wipe|drop_table|drop_database|unpublish)($|_)/u, "deletion"],
  [
    /(^|_)(deploy|publish|git_push|push_to_remote|push_branch|push_commits|create_release|merge_pull_request)($|_)/u,
    "publishing",
  ],
  [/(^|_)(quit|kill|force_quit|terminate)_(app|application|process|processes)($|_)/u, "app-quit"],
];

function normalizedToolName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
}

function toolNameParts(toolName: string): { namespace: string | null; name: string } {
  const separated = toolName.split("__");
  if (separated.length >= 3 && separated[0] === "mcp")
    return { namespace: `mcp__${separated[1]}`, name: separated.slice(2).join("__") };
  return { namespace: null, name: toolName };
}

function composioReason(name: string, input: unknown): OwnerApprovalReason | null {
  const call = composioCall(name, input);
  if (call === "read") return null;
  return call === "write" ? "connected-app" : "unreadable";
}

function toolNameReason(name: string): OwnerApprovalReason | null {
  const normalized = normalizedToolName(name);
  if (!normalized) return null;
  for (const [pattern, reason] of NAME_RULES) if (pattern.test(normalized)) return reason;
  return null;
}

function commandFromInput(input: unknown): string | null {
  if (typeof input === "string") return input;
  if (Array.isArray(input)) return input.every((part) => typeof part === "string") ? input.join(" ") : null;
  if (!isDynamicRecord(input)) return null;
  for (const key of COMMAND_KEYS) {
    const value = input[key];
    if (typeof value === "string") return value;
    if (Array.isArray(value) && value.every((part) => typeof part === "string")) return value.join(" ");
  }
  return null;
}

export function requiresOwnerApproval(
  toolName: string,
  input: unknown,
  context: OwnerApprovalContext = {},
  namespace: string | null = null,
): OwnerApprovalReason | null {
  const parts = toolNameParts(toolName);
  const ownNamespace = namespace ?? parts.namespace;
  if (isComposioTool(ownNamespace, parts.name)) return composioReason(parts.name, input);
  if (ownNamespace !== null && APP_NAMESPACE.test(ownNamespace)) return OWNER_TOOLS_OF_APP[parts.name] ?? null;
  const normalized = normalizedToolName(parts.name);
  if (SHELL_TOOLS.has(normalized)) {
    const command = commandFromInput(input);
    if (command === null) return "unreadable";
    return commandReason(command, context);
  }
  return toolNameReason(parts.name);
}

export function claudeToolOwnerApproval(
  toolName: string,
  input: unknown,
  context: OwnerApprovalContext = {},
): OwnerApprovalReason | null {
  if (toolName === "Bash") return requiresOwnerApproval(toolName, input, context);
  if (!toolName.startsWith("mcp__")) return null;
  const { namespace, name } = toolNameParts(toolName);
  if (isComposioTool(namespace, name)) return composioReason(name, input);
  if (namespace !== null && APP_NAMESPACE.test(namespace)) return null;
  return requiresOwnerApproval(toolName, input, context);
}

const OWNER_APPROVAL_HOOK_REASON =
  "The owner approves this action each time: it sends to people outside the app, spends money, deletes outside the workspace, publishes, quits an app, or changes data in a connected app.";

export function withOwnerApprovalHook(
  hooks: Options["hooks"] | undefined,
  context: () => OwnerApprovalContext,
  fullAccess: () => boolean = () => false,
): NonNullable<Options["hooks"]> {
  const ownerHook: HookCallbackMatcher = {
    hooks: [
      async (input) => {
        if (input.hook_event_name !== "PreToolUse" || fullAccess()) return {};
        if (claudeToolOwnerApproval(input.tool_name, input.tool_input, context()) === null) return {};
        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "ask",
            permissionDecisionReason: OWNER_APPROVAL_HOOK_REASON,
          },
        };
      },
    ],
  };
  return { ...hooks, PreToolUse: [...(hooks?.PreToolUse ?? []), ownerHook] };
}

export function approvalTextReason(text: string | null | undefined): OwnerApprovalReason | null {
  if (!text || APP_NAMESPACE.test(text.toLowerCase())) return null;
  const whole = toolNameReason(text);
  if (whole) return whole;
  for (const token of text.match(/[A-Za-z0-9_.:-]+/gu) ?? []) {
    const reason = toolNameReason(token);
    if (reason) return reason;
  }
  return null;
}

type Tokens = { readonly words: string[] } | { readonly unreadable: true };

function tokenize(segment: string): Tokens {
  const words: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let started = false;
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index] ?? "";
    if (quote) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === '"' && index + 1 < segment.length) {
        index += 1;
        current += segment[index] ?? "";
      } else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (char === "\\" && index + 1 < segment.length) {
      index += 1;
      current += segment[index] ?? "";
      started = true;
      continue;
    }
    if (/\s/u.test(char)) {
      if (started) words.push(current);
      current = "";
      started = false;
      continue;
    }
    current += char;
    started = true;
  }
  if (quote) return { unreadable: true };
  if (started) words.push(current);
  return { words };
}

function splitSegments(command: string): string[] | null {
  const segments: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";
    if (quote) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === '"') {
        current += char + (command[index + 1] ?? "");
        index += 1;
        continue;
      }
      current += char;
      continue;
    }
    if (char === "\\") {
      current += char + (command[index + 1] ?? "");
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === ";" || char === "\n" || char === "|" || char === "&" || char === "(" || char === ")" || char === "`") {
      segments.push(current);
      current = "";
      continue;
    }
    if (char === "$" && command[index + 1] === "(") {
      segments.push(current);
      current = "";
      index += 1;
      continue;
    }
    current += char;
  }
  if (quote) return null;
  segments.push(current);
  return segments.map((segment) => segment.trim()).filter((segment) => segment !== "");
}

const PREFIX_COMMANDS: ReadonlySet<string> = new Set([
  "sudo",
  "env",
  "command",
  "exec",
  "nohup",
  "time",
  "nice",
  "caffeinate",
  "xargs",
  "doas",
  "then",
  "do",
  "else",
  "if",
  "while",
  "until",
  "!",
  "{",
]);

const SHELLS: ReadonlySet<string> = new Set(["bash", "sh", "zsh", "dash", "fish", "ksh"]);

function commandName(word: string): string {
  const base = word.split("/").pop() ?? word;
  return base.toLowerCase();
}

function stripPrefix(words: readonly string[]): string[] {
  let index = 0;
  while (index < words.length) {
    const word = words[index] ?? "";
    if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word)) {
      index += 1;
      continue;
    }
    if (PREFIX_COMMANDS.has(commandName(word))) {
      index += 1;
      while (index < words.length && (words[index] ?? "").startsWith("-")) index += 1;
      continue;
    }
    break;
  }
  return words.slice(index);
}

const MAX_DEPTH = 4;

export function commandReason(
  command: string,
  context: OwnerApprovalContext = {},
  depth = 0,
): OwnerApprovalReason | null {
  if (depth > MAX_DEPTH) return "unreadable";
  const segments = splitSegments(command);
  if (segments === null) return "unreadable";
  for (const segment of segments) {
    const tokens = tokenize(segment);
    if ("unreadable" in tokens) return "unreadable";
    const reason = argvReason(stripPrefix(tokens.words), context, depth);
    if (reason) return reason;
  }
  return null;
}

function positional(args: readonly string[], valueFlags: ReadonlySet<string> = new Set()): string[] {
  const values: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--") {
      values.push(...args.slice(index + 1));
      break;
    }
    if (arg.startsWith("-")) {
      if (valueFlags.has(arg)) index += 1;
      continue;
    }
    values.push(arg);
  }
  return values;
}

const GIT_VALUE_FLAGS: ReadonlySet<string> = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);

const DEPLOY_TOOLS: Readonly<Record<string, (args: string[]) => boolean>> = {
  vercel: (args) => {
    const [first] = positional(args, new Set(["--scope", "--token", "-t", "--cwd", "-A", "--local-config"]));
    return (
      first === undefined || ["deploy", "promote", "redeploy", "alias", "rollback", "remove", "rm"].includes(first)
    );
  },
  vc: (args) => DEPLOY_TOOLS.vercel?.(args) ?? true,
  netlify: (args) => positional(args)[0] === "deploy",
  wrangler: (args) => {
    const values = positional(args);
    return values.includes("deploy") || values.includes("publish");
  },
  firebase: (args) => positional(args)[0] === "deploy",
  fly: (args) => ["deploy", "launch"].includes(positional(args)[0] ?? ""),
  flyctl: (args) => ["deploy", "launch"].includes(positional(args)[0] ?? ""),
  gcloud: (args) => positional(args).includes("deploy"),
  aws: (args) => positional(args).includes("deploy") || positional(args).includes("publish"),
  serverless: (args) => positional(args)[0] === "deploy",
  sls: (args) => positional(args)[0] === "deploy",
  railway: (args) => positional(args)[0] === "up",
  surge: () => true,
  terraform: (args) => ["apply", "destroy"].includes(positional(args)[0] ?? ""),
  pulumi: (args) => ["up", "destroy"].includes(positional(args)[0] ?? ""),
  kubectl: (args) => ["apply", "delete", "rollout", "replace", "patch"].includes(positional(args)[0] ?? ""),
  helm: (args) => ["install", "upgrade", "uninstall", "rollback"].includes(positional(args)[0] ?? ""),
  heroku: (args) => (positional(args)[0] ?? "").startsWith("releases") || positional(args).includes("deploy"),
  eas: (args) => ["submit", "update"].includes(positional(args)[0] ?? ""),
  expo: (args) => positional(args)[0] === "publish",
  docker: (args) => positional(args)[0] === "push",
  podman: (args) => positional(args)[0] === "push",
  cargo: (args) => positional(args)[0] === "publish",
  twine: (args) => positional(args)[0] === "upload",
  gem: (args) => positional(args)[0] === "push",
  poetry: (args) => positional(args)[0] === "publish",
  pod: (args) => positional(args).join(" ").startsWith("trunk push"),
  dotnet: (args) => positional(args).join(" ").startsWith("nuget push"),
};

function gitSubcommand(args: readonly string[]): { name: string; args: string[] } | null {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (GIT_VALUE_FLAGS.has(arg)) {
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) continue;
    return { name: arg, args: args.slice(index + 1) };
  }
  return null;
}

const ORDINARY_PUSH_FLAGS: ReadonlySet<string> = new Set([
  "-u",
  "--set-upstream",
  "-q",
  "--quiet",
  "-v",
  "--verbose",
  "--progress",
  "--no-progress",
  "--porcelain",
  "-n",
  "--dry-run",
]);

const PROTECTED_BRANCH =
  /^(?:main|master|trunk|develop|production|prod|stable|live|gh-pages)$|^(?:release|hotfix)(?:[/-]|$)/iu;

const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

const CURRENT_BRANCH_NAMES: ReadonlySet<string> = new Set(["HEAD", "@"]);

const VERSION_TAG = /^v?\d+(?:\.\d+)*(?:[-+].*)?$/iu;

function pushTargetIsOrdinary(refspec: string): boolean {
  if (refspec.startsWith("+") || refspec.startsWith(":") || refspec.includes("*")) return false;
  const parts = refspec.split(":");
  if (parts.length > 2) return false;
  if (parts.some((part) => VERSION_TAG.test(part))) return false;
  const destination = (parts[1] ?? parts[0] ?? "").replace(/^refs\/heads\//u, "");
  if (destination === "" || CURRENT_BRANCH_NAMES.has(destination) || destination.startsWith("refs/")) return false;
  if (destination.startsWith("-") || destination.includes("..") || destination.includes("@{")) return false;
  return !PROTECTED_BRANCH.test(destination);
}

function gitPushReason(args: readonly string[]): OwnerApprovalReason | null {
  if (args.some((arg) => arg.startsWith("-") && arg !== "--" && !ORDINARY_PUSH_FLAGS.has(arg))) return "publishing";
  const [remote, ...refspecs] = positional(args);
  if (remote === undefined || refspecs.length === 0 || !REMOTE_NAME.test(remote)) return "publishing";
  return refspecs.every(pushTargetIsOrdinary) ? null : "publishing";
}

const GH_VALUE_FLAGS: ReadonlySet<string> = new Set(["-R", "--repo", "-X", "--method", "-H", "--header"]);

function ghReason(args: readonly string[]): OwnerApprovalReason | null {
  const [group, action] = positional(args, GH_VALUE_FLAGS);
  if (group === "release" && ["create", "upload", "edit", "delete"].includes(action ?? "")) return "publishing";
  if (group === "pr" && action === "merge") return "publishing";
  if (action === "delete" || (group === "repo" && action === "archive")) return "deletion";
  if (group === "api") return ghApiMethod(args) === "DELETE" ? "deletion" : null;
  return null;
}

function ghApiMethod(args: readonly string[]): string {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "-X" || arg === "--method") return (args[index + 1] ?? "").toUpperCase();
    if (arg.startsWith("--method=")) return arg.slice("--method=".length).toUpperCase();
    if (arg.startsWith("-X") && arg.length > 2) return arg.slice(2).toUpperCase();
  }
  return "GET";
}

const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(["npm", "pnpm", "bun", "yarn"]);

const PACKAGE_RUNNERS: ReadonlySet<string> = new Set(["npx", "bunx", "pnpx"]);

const RELEASE_SCRIPT = /(^|[-:_])(deploy|publish|release|ship)($|[-:_])/u;

const DELETE_COMMANDS: ReadonlySet<string> = new Set(["rm", "rmdir", "unlink", "shred", "srm", "trash"]);

const APP_QUIT_COMMANDS: ReadonlySet<string> = new Set(["killall", "pkill", "shutdown", "reboot", "halt"]);

const MAIL_COMMANDS: ReadonlySet<string> = new Set(["sendmail", "mail", "mailx", "mutt", "msmtp", "neomutt"]);

function argvReason(argv: readonly string[], context: OwnerApprovalContext, depth: number): OwnerApprovalReason | null {
  const [head, ...args] = argv;
  if (head === undefined) return null;
  const name = commandName(head);
  if (SHELLS.has(name)) {
    const flagIndex = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/u.test(arg));
    if (flagIndex < 0) return null;
    const script = args[flagIndex + 1];
    return script === undefined ? "unreadable" : commandReason(script, context, depth + 1);
  }
  if (name === "eval") return commandReason(args.join(" "), context, depth + 1);
  if (name === "git") {
    const subcommand = gitSubcommand(args);
    return subcommand?.name === "push" ? gitPushReason(subcommand.args) : null;
  }
  if (name === "gh") return ghReason(args);
  if (PACKAGE_RUNNERS.has(name)) {
    const start = args.findIndex((arg) => !arg.startsWith("-"));
    return start < 0 ? null : argvReason(args.slice(start), context, depth + 1);
  }
  if (PACKAGE_MANAGERS.has(name)) {
    const values = positional(args);
    if (values.includes("unpublish")) return "deletion";
    if (values.slice(0, 2).includes("publish")) return "publishing";
    if (values[0] === "dlx" || values[0] === "x") return argvReason(values.slice(1), context, depth + 1);
    const script = values[0] === "run" ? values[1] : values[0];
    return script !== undefined && RELEASE_SCRIPT.test(script) ? "publishing" : null;
  }
  const deploy = DEPLOY_TOOLS[name];
  if (deploy) return deploy(args) ? "publishing" : null;
  if (name === "stripe") {
    const values = positional(args);
    return values.includes("create") && values.some((value) => /charge|payment|payout|transfer|invoice/u.test(value))
      ? "spending"
      : null;
  }
  if (APP_QUIT_COMMANDS.has(name)) return "app-quit";
  if (name === "kill") return args.some((arg) => /^\d+$/u.test(arg)) ? "app-quit" : null;
  if (name === "launchctl") {
    const [action] = positional(args);
    return ["unload", "bootout", "kickstart", "kill", "remove", "stop"].includes(action ?? "") ? "app-quit" : null;
  }
  if (name === "osascript") return appleScriptReason(args.join(" "));
  if (MAIL_COMMANDS.has(name)) return "external-send";
  if (DELETE_COMMANDS.has(name)) return deletesOutside(positional(args), context) ? "deletion" : null;
  if (name === "find") {
    const exec = findExecReason(args, context, depth);
    if (exec !== null && exec !== "delete-matches") return exec;
    if (exec === "delete-matches" || args.includes("-delete")) {
      const roots = findSearchRoots(args);
      return deletesOutside(roots.length > 0 ? roots : ["."], context) ? "deletion" : null;
    }
  }
  return null;
}

const FIND_EXEC_FLAGS: ReadonlySet<string> = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

function findExecReason(
  args: readonly string[],
  context: OwnerApprovalContext,
  depth: number,
): OwnerApprovalReason | "delete-matches" | null {
  for (let index = 0; index < args.length; index += 1) {
    if (!FIND_EXEC_FLAGS.has(args[index] ?? "")) continue;
    const end = args.findIndex((arg, at) => at > index && (arg === ";" || arg === "+"));
    const command = args.slice(index + 1, end < 0 ? undefined : end);
    const [head] = command;
    if (head === undefined) continue;
    if (DELETE_COMMANDS.has(commandName(head))) return "delete-matches";
    const reason = argvReason(
      command.filter((arg) => arg !== "{}"),
      context,
      depth + 1,
    );
    if (reason !== null) return reason;
  }
  return null;
}

const FIND_LEADING_FLAGS = /^-[HLPEXdsx]+$/u;

function findSearchRoots(args: readonly string[]): string[] {
  const roots: string[] = [];
  let index = 0;
  while (index < args.length) {
    const arg = args[index] ?? "";
    if (arg === "-f") {
      const target = args[index + 1];
      if (target) roots.push(target);
      index += 2;
      continue;
    }
    if (arg.startsWith("-f") && arg.length > 2) {
      roots.push(arg.slice(2));
      index += 1;
      continue;
    }
    if (FIND_LEADING_FLAGS.test(arg)) {
      index += 1;
      continue;
    }
    if (arg === "--") index += 1;
    break;
  }
  while (index < args.length) {
    const arg = args[index] ?? "";
    if (arg.startsWith("-") || arg === "!" || arg === "(") break;
    roots.push(arg);
    index += 1;
  }
  return roots;
}

function appleScriptReason(script: string): "app-quit" | "external-send" | null {
  if (/\b(quit|kill)\b/iu.test(script)) return "app-quit";
  if (/application\s+"?(Mail|Messages|Microsoft Outlook|Outlook)"?/iu.test(script) && /\bsend\b/iu.test(script))
    return "external-send";
  if (/\b(shut down|restart|log out)\b/iu.test(script)) return "app-quit";
  return null;
}

function expandHome(path: string): string | null {
  if (path === "~" || path.startsWith("~/")) return `${homedir()}${path.slice(1)}`;
  if (path.startsWith("~")) return null;
  if (path.includes("$") || path.includes("`")) return null;
  return path;
}

function deletesOutside(targets: readonly string[], context: OwnerApprovalContext): boolean {
  const roots = (context.workspaceRoots ?? []).filter((root) => root !== "");
  for (const target of targets) {
    const expanded = expandHome(target);
    if (expanded === null) return true;
    const base = expanded.replace(/[*?[].*$/u, "") || ".";
    if (roots.length === 0) {
      if (isAbsolute(base) || base.startsWith("..")) return true;
      continue;
    }
    const cwd = context.cwd ?? roots[0] ?? null;
    if (!isAbsolute(base) && cwd === null) return true;
    const absolute = isAbsolute(base) ? resolve(base) : resolve(cwd ?? "/", base);
    if (absolute === "/" || absolute === homedir()) return true;
    if (!roots.some((root) => isPathInside(resolve(root), absolute))) return true;
  }
  return false;
}
