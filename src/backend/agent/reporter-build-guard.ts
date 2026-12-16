import { existsSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";
import { type AgentRoleMode, agentEditsProjects } from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { isPathInside } from "../path-containment";

const REPORTER_EDIT_TOOLS: ReadonlySet<string> = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export const REPORTER_BUILD_GUARD_REASON =
  "You are the Reporter: you plan, review and report, and Builders change project code. Send this change to a Builder with marion.ask_coder (folder for a local Builder, or repo with location cloud), then review its report. You can still read files and run read-only checks.";

export interface AgentRoleKey {
  readonly agentId?: string | null | undefined;
  readonly cwd?: string | null | undefined;
}

export interface AgentRoleSource {
  roleOf(key: AgentRoleKey): AgentRoleMode | undefined;
  reporterUses(provider: string): boolean;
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

export function reporterEditRefusal(
  key: AgentRoleKey,
  cwd: string,
  targetPaths: readonly string[],
  exists: (path: string) => boolean = existsSync,
): string | null {
  if (!reporterGuardApplies(key)) return null;
  return projectRepositoryOfEdit(cwd, targetPaths, exists);
}

export function reporterProjectEdit(
  toolName: string,
  toolInput: unknown,
  cwd: string,
  exists: (path: string) => boolean = existsSync,
): string | null {
  if (!REPORTER_EDIT_TOOLS.has(toolName)) return null;
  const path = editedPath(toolInput);
  return path === null ? null : projectRepositoryOfEdit(cwd, [path], exists);
}

export function reporterBuildGuardHook(cwd: string, applies: () => boolean): HookCallbackMatcher {
  return {
    hooks: [
      async (input) => {
        if (input.hook_event_name !== "PreToolUse" || !applies()) return {};
        if (reporterProjectEdit(input.tool_name, input.tool_input, cwd) === null) return {};
        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: REPORTER_BUILD_GUARD_REASON,
          },
        };
      },
    ],
  };
}
