import { existsSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { isPathInside } from "../path-containment";

const REPORTER_EDIT_TOOLS: ReadonlySet<string> = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export const REPORTER_BUILD_GUARD_REASON =
  "You are the Reporter: you plan, review and report, and Builders change project code. Send this change to a Builder with marion.ask_coder (folder for a local Builder, or repo with location cloud), then review its report. You can still read files and run read-only checks.";

function editedPath(toolInput: unknown): string | null {
  if (!isDynamicRecord(toolInput)) return null;
  const path = toolInput.file_path ?? toolInput.notebook_path;
  return typeof path === "string" && path.trim() !== "" ? path : null;
}

export function gitWorkTreeRoot(path: string, exists: (path: string) => boolean = existsSync): string | null {
  let folder = path;
  for (;;) {
    if (exists(resolve(folder, ".git"))) return folder;
    const parent = dirname(folder);
    if (parent === folder) return null;
    folder = parent;
  }
}

export function reporterProjectEdit(
  toolName: string,
  toolInput: unknown,
  cwd: string,
  exists: (path: string) => boolean = existsSync,
): string | null {
  if (!REPORTER_EDIT_TOOLS.has(toolName)) return null;
  const path = editedPath(toolInput);
  if (path === null) return null;
  const target = isAbsolute(path) ? resolve(path) : resolve(cwd, path);
  if (isPathInside(cwd, target)) return null;
  const root = gitWorkTreeRoot(dirname(target), exists);
  if (root === null || isPathInside(root, cwd)) return null;
  return root;
}

export function reporterBuildGuardHook(cwd: string): HookCallbackMatcher {
  return {
    hooks: [
      async (input) => {
        if (input.hook_event_name !== "PreToolUse") return {};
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
