import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { builderInstruction } from "./developer-instructions";
import { REPORTER_BUILD_GUARD_REASON, reporterBuildGuardHook, reporterProjectEdit } from "./reporter-build-guard";

const root = realpathSync(mkdtempSync(join(tmpdir(), "marion-reporter-guard-")));
const workspace = join(root, "Marion", "agents", "barry");
const shared = join(root, "Marion", "shared");
const repo = join(root, "Projects", "site");
for (const folder of [workspace, shared, join(repo, ".git"), join(repo, "src")]) mkdirSync(folder, { recursive: true });

describe("Reporter build guard", () => {
  it("blocks the Reporter's own edits in a project repository only", () => {
    expect(reporterProjectEdit("Edit", { file_path: join(repo, "src", "app.ts") }, workspace)).toBe(repo);
    expect(reporterProjectEdit("Write", { file_path: join(repo, "new", "file.ts") }, workspace)).toBe(repo);
    expect(reporterProjectEdit("NotebookEdit", { notebook_path: join(repo, "a.ipynb") }, workspace)).toBe(repo);
    expect(reporterProjectEdit("Edit", { file_path: join(workspace, "notes.md") }, workspace)).toBeNull();
    expect(reporterProjectEdit("Write", { file_path: "notes.md" }, workspace)).toBeNull();
    expect(reporterProjectEdit("Write", { file_path: join(shared, "handoff.md") }, workspace)).toBeNull();
    expect(reporterProjectEdit("Read", { file_path: join(repo, "src", "app.ts") }, workspace)).toBeNull();
    expect(reporterProjectEdit("Edit", { file_path: join(repo, "src", "app.ts") }, join(repo, "src"))).toBeNull();
  });

  it("denies through the PreToolUse hook with a Builder hand-off reason", async () => {
    const [hook] = reporterBuildGuardHook(workspace).hooks;
    const input = (file_path: string) =>
      ({
        hook_event_name: "PreToolUse",
        tool_name: "Edit",
        tool_input: { file_path },
        tool_use_id: "t",
        session_id: "s",
        transcript_path: "",
        cwd: workspace,
      }) satisfies HookInput;
    const signal = new AbortController().signal;
    expect(await hook?.(input(join(repo, "src", "app.ts")), "t", { signal })).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: REPORTER_BUILD_GUARD_REASON,
      },
    });
    expect(await hook?.(input(join(workspace, "notes.md")), "t", { signal })).toEqual({});
  });

  it("tells the Reporter its Builder location", () => {
    expect(builderInstruction({ builderLocation: "cloud" })).toMatch(/Builder location is Cloud/);
    expect(builderInstruction({ builderLocation: "cloud" })).toMatch(/Do not look for a local clone/);
    expect(builderInstruction({})).toMatch(/Builder location is Local/);
    expect(builderInstruction({})).toMatch(/location "cloud" and repo/);
  });
});
