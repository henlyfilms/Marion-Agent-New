import { homedir } from "node:os";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import {
  approvalTextReason,
  claudeToolOwnerApproval,
  commandReason,
  requiresOwnerApproval,
  withOwnerApprovalHook,
} from "./owner-approval-rules";

const workspace = { cwd: "/Users/henly/Marion/agents/daniel", workspaceRoots: ["/Users/henly/Marion/agents/daniel"] };

describe("requiresOwnerApproval for shell commands", () => {
  it.each([
    ["git push origin main", "publishing"],
    ["cd repo && git -C . push --force", "publishing"],
    ["gh release create v1.2.0 --notes x", "publishing"],
    ["gh pr merge 12 --squash", "publishing"],
    ["gh repo delete me/x --yes", "deletion"],
    ["npm publish --access public", "publishing"],
    ["bun publish", "publishing"],
    ["yarn npm publish", "publishing"],
    ["npm unpublish pkg@1.0.0", "deletion"],
    ["vercel deploy --prod", "publishing"],
    ["npx vercel --prod", "publishing"],
    ["bunx wrangler deploy", "publishing"],
    ["npm run deploy", "publishing"],
    ["bun run release:mac", "publishing"],
    ["bun run build", null],
    ["vercel", "publishing"],
    ["wrangler pages deploy dist", "publishing"],
    ["firebase deploy", "publishing"],
    ["docker push ghcr.io/x/y", "publishing"],
    ["cargo publish", "publishing"],
    ["terraform apply -auto-approve", "publishing"],
    ["rm -rf ~/Documents", "deletion"],
    ["rm -rf /", "deletion"],
    ["rm -rf ../other-agent", "deletion"],
    ["rm $HOME/file", "deletion"],
    ["rm -rf build", null],
    ["rm -rf /Users/henly/Marion/agents/daniel/tmp", null],
    ["find /Users/henly/Desktop -name '*.log' -delete", "deletion"],
    ["osascript -e 'tell application \"Safari\" to quit'", "app-quit"],
    ["osascript -e 'tell application \"Mail\" to send newMessage'", "external-send"],
    ["killall Safari", "app-quit"],
    ["pkill -f Electron", "app-quit"],
    ["kill -9 4123", "app-quit"],
    ["kill %1", null],
    ["kill $SERVER_PID", null],
    ["sudo shutdown -h now", "app-quit"],
    ["launchctl bootout gui/501/com.example", "app-quit"],
    ["echo hi | sendmail bob@example.com", "external-send"],
    ["bash -c 'git push'", "publishing"],
    ['sh -lc "npm publish"', "publishing"],
    ["FOO=1 env BAR=2 git push", "publishing"],
    ["stripe payment_intents create --amount 500", "spending"],
    ["git status && git log --oneline -5", null],
    ["ls -la; cat README.md | head", null],
    ["npm test", null],
    ["echo 'git push is not run here'", null],
  ])("%s", (command, reason) => {
    expect(requiresOwnerApproval("Bash", { command }, workspace)).toBe(reason);
  });

  it("fails closed when the command cannot be read", () => {
    expect(requiresOwnerApproval("Bash", {}, workspace)).toBe("unreadable");
    expect(requiresOwnerApproval("shell", { command: 42 }, workspace)).toBe("unreadable");
    expect(commandReason("echo 'unclosed", workspace)).toBe("unreadable");
    expect(requiresOwnerApproval("exec_command", null, workspace)).toBe("unreadable");
  });

  it("reads an argv command", () => {
    expect(requiresOwnerApproval("shell", { command: ["git", "push"] }, workspace)).toBe("publishing");
    expect(requiresOwnerApproval("shell", { command: ["ls", "-la"] }, workspace)).toBeNull();
  });

  it("treats a home path as outside the workspace when no workspace is known", () => {
    expect(commandReason("rm -rf ~/Library/Caches/x")).toBe("deletion");
    expect(commandReason(`rm -rf ${homedir()}`)).toBe("deletion");
    expect(commandReason("rm -rf node_modules")).toBeNull();
  });
});

describe("repeated repo-scoped GitHub work", () => {
  it.each([
    ["git push -u origin claude/fix-usage-rail", null],
    ["git push origin feature/release-tracking", null],
    ["git push origin HEAD:refs/heads/batch/release-usage-checks", null],
    ["git -C /Users/henly/Marion/agents/daniel/repo push --set-upstream origin fix-1", null],
    ["git push --dry-run origin topic", null],
    ["gh pr create --fill --base main", null],
    ["gh pr comment 12 --body 'Fixed'", null],
    ["gh pr view 12 --json state", null],
    ["gh issue comment 7 --body ok", null],
    ["gh run view 123 --log-failed", null],
    ["gh api repos/henlyfilms/Marion-Agent-New/pulls/12/comments", null],
    ["git push", "publishing"],
    ["git push origin", "publishing"],
    ["git push origin HEAD", "publishing"],
    ["git push origin @", "publishing"],
    ["git push origin v1.2.3", "publishing"],
    ["git push origin 2.0.0-beta.1", "publishing"],
    ["git push origin v1.2.3:feature", "publishing"],
    ["git push origin HEAD:v2", "publishing"],
    ["git push origin @:feature", null],
    ["git push origin main", "publishing"],
    ["git push origin feature:master", "publishing"],
    ["git push origin release/0.82", "publishing"],
    ["git push origin gh-pages", "publishing"],
    ["git push --force origin feature", "publishing"],
    ["git push -f origin feature", "publishing"],
    ["git push -uf origin feature", "publishing"],
    ["git push --force-with-lease origin feature", "publishing"],
    ["git push origin +feature", "publishing"],
    ["git push origin :feature", "publishing"],
    ["git push --delete origin feature", "publishing"],
    ["git push --tags origin", "publishing"],
    ["git push origin refs/tags/v1.0.0", "publishing"],
    ["git push --mirror origin", "publishing"],
    ["git push --no-verify origin feature", "publishing"],
    ["git push https://github.com/someone/else.git feature", "publishing"],
    ["git push origin 'feature/*'", "publishing"],
    ["gh pr merge 12 --squash", "publishing"],
    ["gh release create v1.0.0", "publishing"],
    ["gh repo delete henlyfilms/x --yes", "deletion"],
    ["gh repo archive henlyfilms/x", "deletion"],
    ["gh issue delete 7 --yes", "deletion"],
    ["gh secret delete TOKEN", "deletion"],
    ["gh api -X DELETE repos/henlyfilms/x/git/refs/heads/feature", "deletion"],
    ["gh api --method=delete repos/henlyfilms/x/releases/1", "deletion"],
  ])("%s", (command, reason) => {
    expect(requiresOwnerApproval("Bash", { command }, workspace)).toBe(reason);
  });

  it("does not ask again for the same ordinary push, and keeps asking for a force push", () => {
    const ordinary = "git push -u origin claude/fix-usage-rail";
    expect([1, 2, 3].map(() => claudeToolOwnerApproval("Bash", { command: ordinary }, workspace))).toEqual([
      null,
      null,
      null,
    ]);
    const forced = "git push --force origin claude/fix-usage-rail";
    expect([1, 2].map(() => claudeToolOwnerApproval("Bash", { command: forced }, workspace))).toEqual([
      "publishing",
      "publishing",
    ]);
  });

  it("keeps payments and external sends in a command that also pushes a branch", () => {
    expect(commandReason("git push origin topic && echo done | sendmail bob@example.com", workspace)).toBe(
      "external-send",
    );
    expect(commandReason("git push origin topic; stripe charges create --amount 900", workspace)).toBe("spending");
    expect(commandReason("git push origin topic && rm -rf ~/Documents", workspace)).toBe("deletion");
  });
});

describe("requiresOwnerApproval for tool names", () => {
  it.each([
    ["mcp__gmail__send_email", "external-send"],
    ["mcp__google__gmail_send_message", "external-send"],
    ["mcp__gmail__send_draft", "external-send"],
    ["mcp__slack__chat_post_message", "external-send"],
    ["sendEmail", "external-send"],
    ["mcp__shop__purchase", "spending"],
    ["mcp__stripe__create_payment", "spending"],
    ["mcp__drive__delete_file", "deletion"],
    ["mcp__vercel__deploy_project", "publishing"],
    ["mcp__npm__publish", "publishing"],
    ["mcp__github__create_release", "publishing"],
    ["mcp__github__merge_pull_request", "publishing"],
    ["mcp__system__quit_app", "app-quit"],
    ["mcp__gmail__list_messages", null],
    ["mcp__drive__read_file", null],
    ["mcp__stripe__list_payments", null],
    ["mcp__github__get_deployment", null],
  ])("%s", (name, reason) => {
    expect(requiresOwnerApproval(name, {})).toBe(reason);
  });

  it("keeps app tools to the app list", () => {
    expect(requiresOwnerApproval("send_message", {}, {}, "marion")).toBeNull();
    expect(requiresOwnerApproval("send_to_channel", {}, {}, "marion")).toBeNull();
    expect(requiresOwnerApproval("delete_agent", {}, {}, "marion")).toBe("deletion");
    expect(requiresOwnerApproval("mcp__marion__delete_agent", {})).toBe("deletion");
    expect(requiresOwnerApproval("mcp__marion__send_message", {})).toBeNull();
  });

  it("asks only for Claude shell and MCP tools", () => {
    expect(claudeToolOwnerApproval("SendMessage", { to: "x" })).toBeNull();
    expect(claudeToolOwnerApproval("Write", { file_path: "/etc/hosts" })).toBeNull();
    expect(claudeToolOwnerApproval("Bash", { command: "git push" })).toBe("publishing");
    expect(claudeToolOwnerApproval("mcp__gmail__send_email", {})).toBe("external-send");
    expect(claudeToolOwnerApproval("mcp__marion__delete_agent", {})).toBeNull();
    expect(claudeToolOwnerApproval("mcp__editor_marion_a1__delete_routine", {})).toBeNull();
  });

  it("reads approval text", () => {
    expect(approvalTextReason("Send email to Bob")).toBe("external-send");
    expect(approvalTextReason('Allow the gmail server to run tool "send_email"?')).toBe("external-send");
    expect(approvalTextReason("Read the calendar")).toBeNull();
    expect(approvalTextReason(null)).toBeNull();
    expect(approvalTextReason("mcp__marion__delete_agent")).toBeNull();
  });

  it("requires approval for find deletion commands with leading flags outside workspace", () => {
    const context = { cwd: "/workspace/agent", workspaceRoots: ["/workspace/agent"] };
    expect(requiresOwnerApproval("shell", { command: "find -L /Users/henly/Documents -delete" }, context)).toBe(
      "deletion",
    );
    expect(requiresOwnerApproval("shell", { command: "find -P / -delete" }, context)).toBe("deletion");
    expect(requiresOwnerApproval("shell", { command: "find -H /outside -exec rm -rf {} +" }, context)).toBe("deletion");
    expect(requiresOwnerApproval("shell", { command: "find -f /outside -delete" }, context)).toBe("deletion");
    expect(requiresOwnerApproval("shell", { command: "find -L . -name '*.tmp' -delete" }, context)).toBeNull();
    for (const command of [
      "find -- /Users/henly/Documents -delete",
      "find -Lx /Users/henly/Documents -delete",
      "find -sL /Users/henly -delete",
      "find /Users/henly -exec /bin/rm {} +",
      "find /outside -execdir unlink {} \\;",
      "find /outside -ok rm {} \\;",
    ]) {
      expect(requiresOwnerApproval("shell", { command }, context), command).toBe("deletion");
    }
    expect(requiresOwnerApproval("shell", { command: "find . -name '*.tmp' -exec /bin/rm {} +" }, context)).toBeNull();
    expect(
      requiresOwnerApproval("shell", { command: "find . -name '*.ts' -exec grep -l rm {} +" }, context),
    ).toBeNull();
    expect(requiresOwnerApproval("shell", { command: "find . -exec sh -c 'rm -rf /Users/henly/x' \\;" }, context)).toBe(
      "deletion",
    );
  });
});

describe("the Claude owner approval hook", () => {
  const push = {
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command: "git push origin main" },
    tool_use_id: "t",
    session_id: "s",
    transcript_path: "",
    cwd: workspace.cwd,
  } satisfies HookInput;
  const signal = new AbortController().signal;

  it("asks for an owner action, and stops asking while Full access is on", async () => {
    let fullAccess = false;
    const hooks = withOwnerApprovalHook(
      undefined,
      () => workspace,
      () => fullAccess,
    );
    const hook = hooks.PreToolUse?.[0]?.hooks[0];
    expect(await hook?.(push, "t", { signal })).toMatchObject({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" },
    });
    fullAccess = true;
    expect(await hook?.(push, "t", { signal })).toEqual({});
    fullAccess = false;
    expect(await hook?.(push, "t", { signal })).toMatchObject({ hookSpecificOutput: { permissionDecision: "ask" } });
  });

  it("asks when no Full access source is given", async () => {
    const hook = withOwnerApprovalHook(undefined, () => workspace).PreToolUse?.[0]?.hooks[0];
    expect(await hook?.(push, "t", { signal })).toMatchObject({ hookSpecificOutput: { permissionDecision: "ask" } });
  });
});
