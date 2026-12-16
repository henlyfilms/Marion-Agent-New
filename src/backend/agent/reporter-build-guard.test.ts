import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import type { AgentRoleMode } from "@marion/contracts/ipc";
import { afterEach, describe, expect, it } from "vitest";
import { CodexReporterGuard } from "./codex-reporter-guard";
import { builderInstruction } from "./developer-instructions";
import {
  projectRepositoryOfEdit,
  REPORTER_BUILD_GUARD_REASON,
  reporterBuildGuardHook,
  reporterEditRefusal,
  reporterGuardApplies,
  reporterProjectEdit,
  reporterUsesProvider,
  roleAgentOfFolder,
  setAgentRoleSource,
} from "./reporter-build-guard";

const root = realpathSync(mkdtempSync(join(tmpdir(), "marion-reporter-guard-")));
const workspace = join(root, "Marion", "agents", "barry");
const shared = join(root, "Marion", "shared");
const repo = join(root, "Projects", "site");
const notes = join(root, "Documents");
for (const folder of [workspace, shared, notes, join(repo, ".git"), join(repo, "src")])
  mkdirSync(folder, { recursive: true });

function useRoles(roles: Readonly<Record<string, AgentRoleMode>>, byFolder: Readonly<Record<string, string>> = {}) {
  setAgentRoleSource({
    roleOf: ({ agentId, cwd }) => roles[agentId ?? byFolder[cwd ?? ""] ?? ""],
    reporterUses: (provider) => provider === "opencode" && Object.values(roles).includes("reporter"),
  });
}

describe("Reporter build guard", () => {
  afterEach(() => setAgentRoleSource(null));

  it("finds the project repository of a change outside the workspace", () => {
    expect(projectRepositoryOfEdit(workspace, [join(repo, "src", "app.ts")])).toBe(repo);
    expect(projectRepositoryOfEdit(workspace, [join(repo, "new", "deep", "file.ts")])).toBe(repo);
    expect(projectRepositoryOfEdit(workspace, [repo])).toBe(repo);
    expect(projectRepositoryOfEdit(workspace, [join(workspace, "notes.md"), join(repo, "a.ts")])).toBe(repo);
    expect(projectRepositoryOfEdit(workspace, ["notes.md", join(shared, "handoff.md")])).toBeNull();
    expect(projectRepositoryOfEdit(workspace, [join(notes, "report.md")])).toBeNull();
    expect(projectRepositoryOfEdit(join(repo, "src"), [join(repo, "src", "app.ts")])).toBeNull();
    expect(projectRepositoryOfEdit(join(repo, "src"), [join(repo, "README.md")])).toBeNull();
    expect(projectRepositoryOfEdit(workspace, ["", "  "])).toBeNull();
  });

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

  it("applies to the reporter role only and reads the role each time", () => {
    const roles: Record<string, AgentRoleMode> = { r: "reporter", b: "builder", h: "builder_reporter" };
    useRoles(roles, { [workspace]: "r" });
    expect(reporterGuardApplies({ agentId: "r" })).toBe(true);
    expect(reporterGuardApplies({ agentId: "b" })).toBe(false);
    expect(reporterGuardApplies({ agentId: "h" })).toBe(false);
    expect(reporterGuardApplies({ agentId: "unknown" })).toBe(false);
    expect(reporterGuardApplies({ cwd: workspace })).toBe(true);
    expect(reporterUsesProvider("opencode")).toBe(true);
    expect(reporterUsesProvider("codex")).toBe(false);
    const target = [join(repo, "src", "app.ts")];
    expect(reporterEditRefusal({ agentId: "r" }, workspace, target)).toBe(repo);
    expect(reporterEditRefusal({ agentId: "b" }, workspace, target)).toBeNull();
    expect(reporterEditRefusal({ agentId: "h" }, workspace, target)).toBeNull();
    roles.r = "builder";
    expect(reporterEditRefusal({ agentId: "r" }, workspace, target)).toBeNull();
    roles.b = "reporter";
    expect(reporterEditRefusal({ agentId: "b" }, workspace, target)).toBe(repo);
  });

  it("denies through the PreToolUse hook with a Builder hand-off reason, for a Reporter only", async () => {
    let reporter = true;
    const [hook] = reporterBuildGuardHook(workspace, () => reporter).hooks;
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
    reporter = false;
    expect(await hook?.(input(join(repo, "src", "app.ts")), "t", { signal })).toEqual({});
  });

  it("names the Builder tool in the reason", () => {
    expect(REPORTER_BUILD_GUARD_REASON).toContain("marion.ask_coder");
  });

  it("declines a Codex Reporter's file change, patch and write grant in a project repository", () => {
    useRoles({ c: "reporter" }, { [workspace]: "c" });
    const guard = new CodexReporterGuard();
    const noParent = () => undefined;
    guard.noteRequest("thread/start", { cwd: workspace }, { thread: { id: "t1" } });
    guard.noteNotification("item/started", {
      threadId: "t1",
      turnId: "u1",
      item: { type: "fileChange", id: "i1", changes: [{ path: join(repo, "src", "app.ts") }] },
    });
    guard.noteNotification("item/started", {
      threadId: "t1",
      turnId: "u1",
      item: { type: "fileChange", id: "i2", changes: [{ path: join(notes, "report.md") }] },
    });
    const fileChange = (itemId: string) => ({ threadId: "t1", turnId: "u1", itemId });
    expect(guard.refusal("item/fileChange/requestApproval", fileChange("i1"), noParent)).toEqual({
      threadId: "t1",
      turnId: "u1",
      repository: repo,
      result: { decision: "decline" },
    });
    expect(guard.refusal("item/fileChange/requestApproval", fileChange("i2"), noParent)).toBeNull();
    expect(guard.reporterChangePaths("item/fileChange/requestApproval", fileChange("i2"), noParent)).toEqual([
      join(notes, "report.md"),
    ]);
    expect(guard.reporterChangePaths("item/commandExecution/requestApproval", fileChange("i2"), noParent)).toEqual([]);
    expect(guard.refusal("item/commandExecution/requestApproval", fileChange("i1"), noParent)).toBeNull();
    expect(
      guard.refusal("item/fileChange/requestApproval", { threadId: "child", turnId: "u2", grantRoot: repo }, (id) =>
        id === "child" ? "t1" : undefined,
      )?.repository,
    ).toBe(repo);
    expect(
      guard.refusal(
        "item/permissions/requestApproval",
        { threadId: "t1", turnId: "u1", permissions: { fileSystem: { write: [join(root, "Projects")] } } },
        noParent,
      )?.result,
    ).toEqual({ permissions: {}, scope: "turn" });
    expect(
      guard.refusal(
        "item/permissions/requestApproval",
        { threadId: "t1", turnId: "u1", permissions: { fileSystem: { write: [join(workspace, "out")] } } },
        noParent,
      ),
    ).toBeNull();
    expect(
      guard.refusal("applyPatchApproval", { conversationId: "t1", fileChanges: { [join(repo, "a.ts")]: {} } }, noParent)
        ?.result,
    ).toEqual({ decision: { denied: { rejection: REPORTER_BUILD_GUARD_REASON } } });
    guard.noteNotification("turn/completed", { threadId: "t1", turn: { id: "u1" } });
    expect(guard.refusal("item/fileChange/requestApproval", fileChange("i1"), noParent)).toBeNull();
    useRoles({ c: "builder_reporter" }, { [workspace]: "c" });
    guard.noteNotification("item/started", {
      threadId: "t1",
      turnId: "u3",
      item: { type: "fileChange", id: "i3", changes: [{ path: join(repo, "src", "app.ts") }] },
    });
    expect(guard.refusal("item/fileChange/requestApproval", fileChange("i3"), noParent)).toBeNull();
    expect(guard.reporterChangePaths("item/fileChange/requestApproval", fileChange("i3"), noParent)).toEqual([]);
  });

  it("fails closed to the Reporter when agents share one folder", () => {
    const agents = [
      { id: "builder", workspacePath: workspace, roleMode: "builder_reporter" as const },
      { id: "reporter", workspacePath: `${workspace}/.`, roleMode: "reporter" as const },
      { id: "alone", workspacePath: notes, roleMode: "builder" as const },
    ];
    expect(roleAgentOfFolder(agents, workspace)?.id).toBe("reporter");
    expect(roleAgentOfFolder([...agents].reverse(), workspace)?.id).toBe("reporter");
    expect(roleAgentOfFolder(agents, notes)?.id).toBe("alone");
    expect(roleAgentOfFolder(agents, repo)).toBeUndefined();
  });

  it("judges a Codex thread by its agent when two agents share one folder", () => {
    useRoles({ builder: "builder_reporter", reporter: "reporter" }, { [workspace]: "builder" });
    const guard = new CodexReporterGuard();
    const noParent = () => undefined;
    guard.noteRequest("thread/start", { cwd: workspace, marionAgentId: "reporter" }, { thread: { id: "r1" } });
    guard.noteRequest("thread/start", { cwd: workspace, marionAgentId: "builder" }, { thread: { id: "b1" } });
    const change = (threadId: string) => ({ threadId, turnId: "u1", itemId: "i1", grantRoot: repo });
    expect(guard.refusal("item/fileChange/requestApproval", change("r1"), noParent)?.repository).toBe(repo);
    expect(guard.refusal("item/fileChange/requestApproval", change("b1"), noParent)).toBeNull();
  });

  it("tells each role its Builder location", () => {
    for (const roleMode of ["reporter", "builder_reporter", "builder"] as const) {
      expect(builderInstruction({ builderLocation: "cloud", roleMode })).toMatch(/Builder location is Cloud/);
      expect(builderInstruction({ builderLocation: "cloud", roleMode })).toMatch(/Do not look for a local clone/);
      expect(builderInstruction({ roleMode })).toMatch(/Builder location is Local/);
      expect(builderInstruction({ roleMode })).toMatch(/location "cloud" and repo/);
    }
  });
});
