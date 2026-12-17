import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";
import { type AgentRoleMode, agentEditsProjects } from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { isPathInside } from "../path-containment";
import { ownerFullAccess } from "./owner-full-access";
import { shellTouches } from "./shell-effects";

const REPORTER_EDIT_TOOLS: ReadonlySet<string> = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const REPORTER_SHELL_TOOLS: ReadonlySet<string> = new Set(["Bash", "Monitor"]);
const PROJECT_MARKERS = [
  ".hg",
  ".svn",
  ".jj",
  "package.json",
  "deno.json",
  "tsconfig.json",
  "pyproject.toml",
  "setup.py",
  "requirements.txt",
  "Cargo.toml",
  "go.mod",
  "Package.swift",
  "Podfile",
  "Gemfile",
  "composer.json",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "CMakeLists.txt",
  "Makefile",
  "pubspec.yaml",
  "mix.exs",
] as const;

export const REPORTER_BUILD_GUARD_REASON =
  "You are the Reporter: you plan, review and report, and Builders change project code. Send this change to a Builder with marion.ask_coder (folder for a local Builder, or repo with location cloud), then review its report. You can still read files and run read-only checks.";

export const REPORTER_SANDBOX_NOTE =
  "Your commands run with a write limit because you are the Reporter. They can write in your workspace, the shared folder, the temporary folders, and as a new file directly in Desktop, Documents, Downloads or a folder that the owner gave you. Send a change of a project to a Builder with marion.ask_coder. Do not look for a way around the limit.";

export interface AgentRoleKey {
  readonly agentId?: string | null | undefined;
  readonly cwd?: string | null | undefined;
}

export interface AgentRoleSource {
  roleOf(key: AgentRoleKey): AgentRoleMode | undefined;
  reporterUses(provider: string): boolean;
  sharedFolder?(): string;
}

const NO_AGENT_ROLES: AgentRoleSource = { roleOf: () => undefined, reporterUses: () => false };

let roleSource: AgentRoleSource = NO_AGENT_ROLES;

export function setAgentRoleSource(source: AgentRoleSource | null): void {
  roleSource = source ?? NO_AGENT_ROLES;
}

export function roleAgentOfFolder<T extends { readonly workspacePath: string; readonly roleMode?: AgentRoleMode }>(
  agents: readonly T[],
  cwd: string,
): T | undefined {
  const folder = resolve(cwd);
  const matches = agents.filter((agent) => resolve(agent.workspacePath) === folder);
  return matches.find((agent) => !agentEditsProjects(agent)) ?? matches[0];
}

export function reporterGuardApplies(key: AgentRoleKey): boolean {
  return !agentEditsProjects({ roleMode: roleSource.roleOf(key) });
}

export function reporterUsesProvider(provider: string): boolean {
  return roleSource.reporterUses(provider);
}

export function reporterSharedFolder(): string | undefined {
  return roleSource.sharedFolder?.();
}

function editedPath(toolInput: unknown): string | null {
  if (!isDynamicRecord(toolInput)) return null;
  const path = toolInput.file_path ?? toolInput.notebook_path;
  return typeof path === "string" && path.trim() !== "" ? path : null;
}

function gitWorkTreeRoot(path: string, exists: (path: string) => boolean): string | null {
  let folder = path;
  for (;;) {
    if (exists(resolve(folder, ".git"))) return folder;
    const parent = dirname(folder);
    if (parent === folder) return null;
    folder = parent;
  }
}

export function projectRepositoryOfEdit(
  cwd: string,
  targetPaths: readonly string[],
  exists: (path: string) => boolean = existsSync,
): string | null {
  for (const path of targetPaths) {
    if (path.trim() === "") continue;
    const target = isAbsolute(path) ? resolve(path) : resolve(cwd, path);
    if (isPathInside(cwd, target)) continue;
    const root = gitWorkTreeRoot(target, exists);
    if (root !== null && !isPathInside(root, cwd)) return root;
  }
  return null;
}

function realTarget(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realTarget(parent), basename(path));
  }
}

function markedProjectRoot(path: string, exists: (path: string) => boolean): string | null {
  const home = homedir();
  for (let folder = path; ; folder = dirname(folder)) {
    if (isPathInside(folder, home)) return null;
    if (PROJECT_MARKERS.some((name) => exists(join(folder, name)))) return folder;
  }
}

export function isProjectFolder(path: string): boolean {
  const real = realTarget(resolve(path));
  return (gitWorkTreeRoot(real, existsSync) ?? markedProjectRoot(real, existsSync)) !== null;
}

export function projectFolderOfEdit(
  cwd: string,
  targetPaths: readonly string[],
  exists: (path: string) => boolean = existsSync,
): string | null {
  const workspaces = [...new Set([resolve(cwd), realTarget(resolve(cwd))])];
  const shared = reporterSharedFolder();
  const handoffFolders = shared === undefined ? [] : [shared, realTarget(shared)];
  for (const path of targetPaths) {
    if (path.trim() === "") continue;
    const real = realTarget(isAbsolute(path) ? resolve(path) : resolve(cwd, path));
    if (workspaces.some((workspace) => isPathInside(workspace, real))) continue;
    const root =
      gitWorkTreeRoot(real, exists) ??
      (handoffFolders.some((folder) => isPathInside(folder, real)) ? null : markedProjectRoot(real, exists));
    if (root !== null && !workspaces.some((workspace) => isPathInside(root, workspace))) return root;
  }
  return null;
}

export function reporterEditRefusal(
  key: AgentRoleKey,
  cwd: string,
  targetPaths: readonly string[],
  exists: (path: string) => boolean = existsSync,
): string | null {
  if (!reporterGuardApplies(key)) return null;
  return projectFolderOfEdit(cwd, targetPaths, exists);
}

export type ReporterShellCheck = "sandboxed" | "unsandboxed";

export function projectFolderOfCommand(
  command: string,
  cwd: string,
  workspace: string,
  check: ReporterShellCheck,
  exists: (path: string) => boolean = existsSync,
): string | null {
  for (const touch of shellTouches(command, cwd)) {
    if (touch.effect === "unknown" && (check === "sandboxed" || !ownerFullAccess())) continue;
    const project = projectFolderOfEdit(workspace, touch.paths, exists);
    if (project !== null) return project;
  }
  return null;
}

export function reporterCommandRefusal(
  key: AgentRoleKey,
  command: string,
  cwd: string,
  workspace: string,
  check: ReporterShellCheck,
): string | null {
  return reporterGuardApplies(key) ? projectFolderOfCommand(command, cwd, workspace, check) : null;
}

export function reporterProjectEdit(
  toolName: string,
  toolInput: unknown,
  cwd: string,
  exists: (path: string) => boolean = existsSync,
): string | null {
  if (!REPORTER_EDIT_TOOLS.has(toolName)) return null;
  const path = editedPath(toolInput);
  return path === null ? null : projectFolderOfEdit(cwd, [path], exists);
}

function shellCommand(toolName: string, toolInput: unknown): string | null {
  if (!REPORTER_SHELL_TOOLS.has(toolName) || !isDynamicRecord(toolInput)) return null;
  return typeof toolInput.command === "string" ? toolInput.command : null;
}

export interface ReporterShellSandbox {
  apply(reporter: boolean): boolean;
}

const NO_SHELL_SANDBOX: ReporterShellSandbox = { apply: () => false };

function denied(reason: string) {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse" as const,
      permissionDecision: "deny" as const,
      permissionDecisionReason: reason,
    },
  };
}

export function reporterBuildGuardHook(
  cwd: string,
  applies: () => boolean,
  sandbox: ReporterShellSandbox = NO_SHELL_SANDBOX,
): HookCallbackMatcher {
  return {
    hooks: [
      async (input) => {
        if (input.hook_event_name !== "PreToolUse") return {};
        const reporter = applies();
        const command = shellCommand(input.tool_name, input.tool_input);
        if (command !== null) {
          const check = sandbox.apply(reporter) ? "sandboxed" : "unsandboxed";
          return reporter && projectFolderOfCommand(command, input.cwd || cwd, cwd, check) !== null
            ? denied(REPORTER_BUILD_GUARD_REASON)
            : {};
        }
        return reporter && reporterProjectEdit(input.tool_name, input.tool_input, cwd) !== null
          ? denied(REPORTER_BUILD_GUARD_REASON)
          : {};
      },
    ],
  };
}

const SANDBOX_REFUSAL = /Operation not permitted|EPERM|Read-only file system/u;

export function reporterSandboxNoteHook(applies: () => boolean): HookCallbackMatcher {
  return {
    hooks: [
      async (input) => {
        if (input.hook_event_name !== "PostToolUse" && input.hook_event_name !== "PostToolUseFailure") return {};
        if (shellCommand(input.tool_name, input.tool_input) === null || !applies()) return {};
        const output = input.hook_event_name === "PostToolUse" ? JSON.stringify(input.tool_response) : input.error;
        if (!SANDBOX_REFUSAL.test(output ?? "")) return {};
        return {
          hookSpecificOutput: {
            hookEventName: input.hook_event_name,
            additionalContext: REPORTER_SANDBOX_NOTE,
          },
        };
      },
    ],
  };
}
