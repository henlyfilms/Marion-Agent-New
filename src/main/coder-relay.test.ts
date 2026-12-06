import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import type { CoderRunReport, CoderRunStart } from "../backend/agent/personal-tools";
import { classifyClaudeCliFailure, classifyClaudeSpawnError, claudeCliFailureText } from "./claude-cli-failure";
import {
  autoModeConfigReadable,
  cloudAuthFromStatus,
  cloudSessionUrl,
  cloudSettingsSupportedFromHelp,
  cloudSupportFromHelp,
  managedCheckoutFolder,
  repositoryFromRemote,
} from "./cloud-session-cli";
import { type CoderCommand, type CoderProcessResult, coderCommand, parseCoderOutput } from "./coder-cli";
import { CoderRelay } from "./coder-relay";

const folders: string[] = [];

afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

async function tempFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "coder-relay-"));
  folders.push(folder);
  return folder;
}

function fakeRunner(results: CoderProcessResult[]) {
  const commands: { command: CoderCommand; cwd: string }[] = [];
  return {
    commands,
    runner: {
      run: (command: CoderCommand, cwd: string) => {
        commands.push({ command, cwd });
        return Effect.succeed(results.shift() ?? { exitCode: 0, stdout: "", stderr: "" });
      },
    },
  };
}

function run(folder: string, overrides: Partial<CoderRunStart> = {}): CoderRunStart {
  return {
    runId: "run1",
    agentId: "agent-1",
    provider: "claude",
    model: "claude-opus-5-5",
    effort: "medium",
    folder,
    prompt: "Fix the login redirect",
    newSession: false,
    label: "Claude Code in app",
    mcpServers: {},
    addDirs: [],
    ...overrides,
  };
}

function waitForReport(): { promise: Promise<CoderRunReport>; finished: (report: CoderRunReport) => void } {
  let finished: (report: CoderRunReport) => void = () => undefined;
  const promise = new Promise<CoderRunReport>((resolve) => {
    finished = resolve;
  });
  return { promise, finished };
}

const claudeResult = (text: string, sessionId: string) =>
  JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text, session_id: sessionId });

describe("coderCommand", () => {
  it("runs exactly the CLI of the provider that the agent asked for", () => {
    const base = { model: "m", effort: "medium" as const, prompt: "p", resumeId: null };
    expect(coderCommand({ ...base, provider: "claude" }).program).toBe("claude");
    expect(coderCommand({ ...base, provider: "codex" }).program).toBe("codex");
    expect(coderCommand({ ...base, provider: "gemini" }).program).toBe("gemini");
  });

  it("runs Claude Code in auto permission mode with the model and effort", () => {
    const { args } = coderCommand({
      provider: "claude",
      model: "claude-opus-5-5",
      effort: "medium",
      prompt: "p",
      resumeId: "s1",
    });
    expect(args).toEqual(
      expect.arrayContaining(["--permission-mode", "auto", "--model", "claude-opus-5-5", "--effort", "medium"]),
    );
    expect(args.slice(-2)).toEqual(["--resume", "s1"]);
  });

  it("passes the owner's higher efforts through to Claude Code and Codex", () => {
    const base = { prompt: "p", resumeId: null };
    expect(coderCommand({ ...base, provider: "claude", model: "claude-opus-5-5", effort: "max" }).args).toEqual(
      expect.arrayContaining(["--effort", "max"]),
    );
    expect(coderCommand({ ...base, provider: "codex", model: "gpt-6.2-sol", effort: "xhigh" }).args).toEqual(
      expect.arrayContaining(["-c", 'model_reasoning_effort="xhigh"']),
    );
    expect(coderCommand({ ...base, provider: "codex", model: "gpt-6.2-sol", effort: "minimal" }).args).toEqual(
      expect.arrayContaining(["-c", 'model_reasoning_effort="minimal"']),
    );
  });

  it("passes Codex sandbox options to exec before resuming a session", () => {
    const { args } = coderCommand({
      provider: "codex",
      model: "gpt-6.2-astra",
      effort: "medium",
      prompt: "Continue",
      resumeId: "s1",
    });
    expect(args.slice(-6)).toEqual([
      "--sandbox",
      "workspace-write",
      "--skip-git-repo-check",
      "resume",
      "s1",
      "Continue",
    ]);
  });

  it("asks no CLI for approvals when the owner turned on Full access", () => {
    const base = { model: "m", effort: "medium" as const, prompt: "p", resumeId: null, fullAccess: true };
    const claude = coderCommand({ ...base, provider: "claude" }).args;
    expect(claude).toEqual(
      expect.arrayContaining(["--permission-mode", "bypassPermissions", "--dangerously-skip-permissions"]),
    );
    const codex = coderCommand({ ...base, provider: "codex" }).args;
    expect(codex).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(codex).not.toContain("--sandbox");
    expect(coderCommand({ ...base, provider: "gemini" }).args).toEqual(
      expect.arrayContaining(["--approval-mode", "yolo"]),
    );
  });

  it("keeps the approval modes when Full access is off", () => {
    const base = { model: "m", effort: "medium" as const, prompt: "p", resumeId: null, fullAccess: false };
    expect(coderCommand({ ...base, provider: "claude" }).args).not.toContain("--dangerously-skip-permissions");
    expect(coderCommand({ ...base, provider: "codex" }).args).toEqual(
      expect.arrayContaining(["--sandbox", "workspace-write"]),
    );
    expect(coderCommand({ ...base, provider: "gemini" }).args).toEqual(
      expect.arrayContaining(["--approval-mode", "auto_edit"]),
    );
  });
});

describe("parseCoderOutput", () => {
  it("reads the Codex thread and its last answer", () => {
    const stdout = [
      JSON.stringify({ type: "thread.started", thread_id: "t-1" }),
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Done." } }),
    ].join("\n");
    expect(parseCoderOutput("codex", stdout)).toEqual({ text: "Done.", sessionId: "t-1", error: null, usage: null });
  });

  it("reads a Claude error result", () => {
    const stdout = JSON.stringify({ type: "result", is_error: true, result: "Model not found", session_id: "s" });
    expect(parseCoderOutput("claude", stdout).error).toBe("Model not found");
  });
});

describe("CoderRelay", () => {
  it("tells a headless Claude Code run to wait for its subagents and reports one that did not finish", async () => {
    const folder = await tempFolder();
    const stdout = [
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "t1", name: "Task", input: { description: "Write the tests" } },
            { type: "tool_use", id: "t2", name: "Task", input: { description: "Update the docs" } },
          ],
        },
      }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1" }] } }),
      claudeResult("Done.", "session-1"),
    ].join("\n");
    const { commands, runner } = fakeRunner([{ exitCode: 0, stdout, stderr: "" }]);
    const relay = new CoderRelay({ path: join(folder, "approvals.json"), runner, stateDirectory: folder });
    const report = waitForReport();
    await Effect.runPromise(relay.start(run(folder), report.finished));
    expect(await report.promise).toMatchObject({
      status: "completed",
      unfinishedSubagents: [{ id: "t2", label: "Update the docs", state: "running" }],
    });
    const args = commands[0]?.command.args ?? [];
    expect(args[args.indexOf("--append-system-prompt") + 1]).toMatch(/wait for each one to finish/u);
    expect(commands[0]?.command.environment).toMatchObject({ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" });
  });

  it("tells a headless Codex run to wait for its agents and reports one that still ran when exec exited", async () => {
    const folder = await tempFolder();
    const stdout = [
      { type: "thread.started", thread_id: "session-1" },
      {
        type: "item.completed",
        item: {
          id: "c1",
          type: "collab_tool_call",
          tool: "spawn_agent",
          sender_thread_id: "session-1",
          receiver_thread_ids: ["child-1"],
          prompt: "Update the docs",
          status: "completed",
          agents_states: { "child-1": { status: "running" } },
        },
      },
      { type: "item.completed", item: { id: "m1", type: "agent_message", text: "Done." } },
      { type: "turn.completed", usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } },
    ]
      .map((event) => JSON.stringify(event))
      .join("\n");
    const { commands, runner } = fakeRunner([{ exitCode: 0, stdout, stderr: "" }]);
    const relay = new CoderRelay({ path: join(folder, "approvals.json"), runner, stateDirectory: folder });
    const report = waitForReport();
    await Effect.runPromise(relay.start(run(folder, { provider: "codex", model: "gpt-6.2-sol" }), report.finished));
    expect(await report.promise).toMatchObject({
      status: "completed",
      text: "Done.",
      unfinishedSubagents: [{ id: "child-1", label: "Update the docs", state: "running" }],
    });
    const args = commands[0]?.command.args ?? [];
    expect(args[args.indexOf("-c", args.indexOf("-c") + 1) + 1]).toMatch(
      /^developer_instructions=".*wait for each one to finish/u,
    );
    expect(args.at(-1)).toBe("Fix the login redirect");
  });

  it("gives a headless Gemini run the foreground rule and reports its single final result as complete", async () => {
    const folder = await tempFolder();
    const stdout = JSON.stringify({
      session_id: "g-1",
      response: "Done.",
      stats: { tools: { totalCalls: 1, byName: { codebase_investigator: { count: 1, success: 1, fail: 0 } } } },
    });
    const { commands, runner } = fakeRunner([{ exitCode: 0, stdout, stderr: "" }]);
    const relay = new CoderRelay({ path: join(folder, "approvals.json"), runner, stateDirectory: folder });
    const report = waitForReport();
    await Effect.runPromise(relay.start(run(folder, { provider: "gemini", model: "gemini-4-neon" }), report.finished));
    const finished = await report.promise;
    expect(finished).toMatchObject({ status: "completed", text: "Done." });
    expect(finished.unfinishedSubagents).toBeUndefined();
    const args = commands[0]?.command.args ?? [];
    expect(args[args.indexOf("-p") + 1]).toMatch(/wait for each one to finish[\s\S]*\n\nFix the login redirect$/u);
  });

  it("runs in the folder, reports the answer and continues the same session next time", async () => {
    const folder = await tempFolder();
    const { commands, runner } = fakeRunner([
      { exitCode: 0, stdout: claudeResult("Fixed it.", "session-1"), stderr: "" },
      { exitCode: 0, stdout: claudeResult("Again.", "session-1"), stderr: "" },
    ]);
    const relay = new CoderRelay({ path: join(folder, "approvals.json"), runner, stateDirectory: folder });
    const first = waitForReport();
    await Effect.runPromise(relay.start(run(folder), first.finished));
    expect(await first.promise).toMatchObject({ status: "completed", text: "Fixed it.", provider: "claude" });
    expect(commands[0]?.cwd).toBe(folder);
    const second = waitForReport();
    await Effect.runPromise(relay.start(run(folder), second.finished));
    await second.promise;
    expect(commands[1]?.command.args).toEqual(expect.arrayContaining(["--resume", "session-1"]));
    const fresh = waitForReport();
    await Effect.runPromise(relay.start(run(folder, { newSession: true }), fresh.finished));
    await fresh.promise;
    expect(commands[2]?.command.args).not.toContain("--resume");
  });

  it("does not resume a session whose subagents did not finish, so the next run cannot replay them", async () => {
    const folder = await tempFolder();
    const unfinished = [
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "t1", name: "Task", input: { description: "Audit the app" } }] },
      }),
      claudeResult("Partly done.", "session-2"),
    ].join("\n");
    const { commands, runner } = fakeRunner([
      { exitCode: 0, stdout: claudeResult("Fixed it.", "session-1"), stderr: "" },
      { exitCode: 0, stdout: unfinished, stderr: "" },
      { exitCode: 0, stdout: claudeResult("Checked.", "session-3"), stderr: "" },
    ]);
    const path = join(folder, "approvals.json");
    const relay = new CoderRelay({ path, runner, stateDirectory: folder });
    for (const runId of ["run1", "run2"]) {
      const report = waitForReport();
      await Effect.runPromise(relay.start(run(folder, { runId }), report.finished));
      await report.promise;
    }
    expect(commands[1]?.command.args).toEqual(expect.arrayContaining(["--resume", "session-1"]));
    const restarted = new CoderRelay({ path, runner, stateDirectory: folder });
    await Effect.runPromise(restarted.load());
    const third = waitForReport();
    await Effect.runPromise(restarted.start(run(folder, { runId: "run3" }), third.finished));
    await third.promise;
    expect(commands).toHaveLength(3);
    expect(commands[2]?.command.args).not.toContain("--resume");
  });

  it("reports a failed run with the CLI error and does not retry another provider", async () => {
    const folder = await tempFolder();
    const { commands, runner } = fakeRunner([{ exitCode: 1, stdout: "", stderr: "codex: not signed in" }]);
    const relay = new CoderRelay({ path: join(folder, "approvals.json"), runner, stateDirectory: folder });
    const report = waitForReport();
    await Effect.runPromise(relay.start(run(folder, { provider: "codex", model: "gpt-6.2-sol" }), report.finished));
    expect(await report.promise).toMatchObject({ status: "failed", error: "codex: not signed in" });
    expect(commands.map((entry) => entry.command.program)).toEqual(["codex"]);
  });

  it("preserves partial results and the pinned provider after a nested quota failure", async () => {
    const folder = await tempFolder();
    const error = "You've hit your usage limit.";
    const stdout = [
      { type: "thread.started", thread_id: "session-1" },
      { type: "item.completed", item: { type: "agent_message", text: "Edited the first file." } },
      { type: "turn.failed", error: { message: error } },
    ]
      .map((event) => JSON.stringify(event))
      .join("\n");
    const { commands, runner } = fakeRunner([{ exitCode: 1, stdout, stderr: "" }]);
    const relay = new CoderRelay({ path: join(folder, "approvals.json"), runner, stateDirectory: folder });
    const report = waitForReport();
    await Effect.runPromise(relay.start(run(folder, { provider: "codex", model: "gpt-6.2-sol" }), report.finished));
    expect(await report.promise).toMatchObject({ status: "failed", error, text: "Edited the first file." });
    expect(commands.map((entry) => entry.command.program)).toEqual(["codex"]);

    const restarted = new CoderRelay({ path: join(folder, "approvals.json"), runner, stateDirectory: folder });
    await Effect.runPromise(restarted.load());
    expect(commands).toHaveLength(1);

    const continued = waitForReport();
    await Effect.runPromise(
      restarted.start(
        run(folder, {
          provider: "codex",
          model: "gpt-6.2-sol",
          prompt: "Inspect the first file, then finish the rest.",
        }),
        continued.finished,
      ),
    );
    await continued.promise;
    expect(commands).toHaveLength(2);
    expect(commands[1]?.command.args.slice(-3)).toEqual([
      "resume",
      "session-1",
      "Inspect the first file, then finish the rest.",
    ]);
  });

  it("reports Gemini quota failure from a formatted CLI result without switching providers", async () => {
    const folder = await tempFolder();
    const error = "Quota exhausted. Resets in 2 hours 40 minutes.";
    const stdout = JSON.stringify({ session_id: "session-1", error: { message: error, code: 429 } }, null, 2);
    const { commands, runner } = fakeRunner([{ exitCode: 1, stdout, stderr: "" }]);
    const relay = new CoderRelay({ path: join(folder, "approvals.json"), runner, stateDirectory: folder });
    const report = waitForReport();
    await Effect.runPromise(relay.start(run(folder, { provider: "gemini", model: "gemini-4-neon" }), report.finished));
    expect(await report.promise).toMatchObject({ status: "failed", error, provider: "gemini" });
    expect(commands.map((entry) => entry.command.program)).toEqual(["gemini"]);
  });

  it("refuses a folder that does not exist", async () => {
    const folder = await tempFolder();
    const relay = new CoderRelay({
      path: join(folder, "approvals.json"),
      runner: fakeRunner([]).runner,
      stateDirectory: folder,
    });
    const outcome = await Effect.runPromise(Effect.result(relay.start(run(join(folder, "missing")), () => undefined)));
    expect(outcome._tag).toBe("Failure");
  });

  it("approves every folder and runs without approvals while Full access is on", async () => {
    const folder = await tempFolder();
    let fullAccess = true;
    const { commands, runner } = fakeRunner([{ exitCode: 0, stdout: claudeResult("Done.", "s"), stderr: "" }]);
    const relay = new CoderRelay({
      path: join(folder, "approvals.json"),
      runner,
      stateDirectory: folder,
      fullAccess: () => fullAccess,
      environment: () => ({ GH_CONFIG_DIR: "/tools/gh" }),
    });
    expect(relay.folderApproved("agent-1", folder)).toBe(true);
    const report = waitForReport();
    await Effect.runPromise(relay.start(run(folder), report.finished));
    await report.promise;
    expect(commands[0]?.command.args).toEqual(expect.arrayContaining(["--permission-mode", "bypassPermissions"]));
    expect(commands[0]?.command.environment).toEqual({
      GH_CONFIG_DIR: "/tools/gh",
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
    });
    fullAccess = false;
    expect(relay.folderApproved("agent-1", folder)).toBe(false);
  });

  it("keeps folder approvals per agent", async () => {
    const folder = await tempFolder();
    const relay = new CoderRelay({
      path: join(folder, "approvals.json"),
      runner: fakeRunner([]).runner,
      stateDirectory: folder,
    });
    expect(relay.folderApproved("agent-1", folder)).toBe(false);
    await Effect.runPromise(relay.approveFolder("agent-1", folder));
    expect(relay.folderApproved("agent-1", folder)).toBe(true);
    expect(relay.folderApproved("agent-2", folder)).toBe(false);
    const reloaded = new CoderRelay({
      path: join(folder, "approvals.json"),
      runner: fakeRunner([]).runner,
      stateDirectory: folder,
    });
    await Effect.runPromise(reloaded.load());
    expect(reloaded.folderApproved("agent-1", folder)).toBe(true);
  });
});

describe("Claude cloud sessions", () => {
  it("finds the session link and the --cloud option", () => {
    expect(cloudSessionUrl("View: https://claude.ai/code/session_01AbC-9 now")).toBe(
      "https://claude.ai/code/session_01AbC-9",
    );
    expect(cloudSessionUrl("https://example.com/code/session_1")).toBeNull();
    expect(cloudSupportFromHelp("  --cloud            Run in a cloud session")).toBe(true);
    expect(cloudSupportFromHelp("  --continue  Continue")).toBe(false);
    expect(repositoryFromRemote("git@github.com:henlyfilms/Marion-Agent-New.git")).toBe("henlyfilms/Marion-Agent-New");
    expect(repositoryFromRemote("https://github.com/henlyfilms/site")).toBe("henlyfilms/site");
    expect(repositoryFromRemote("https://other.example/github.com/henlyfilms/site")).toBeNull();
    expect(repositoryFromRemote("https://oauth2:token@github.com/henlyfilms/site.git")).toBe("henlyfilms/site");
    expect(repositoryFromRemote("ssh://git@github.com:22/henlyfilms/site.git")).toBe("henlyfilms/site");
    expect(repositoryFromRemote("http://github.com/henlyfilms/site/")).toBe("henlyfilms/site");
    expect(repositoryFromRemote("https://github.com.evil.example/henlyfilms/site")).toBeNull();
    expect(repositoryFromRemote("https://github.com@evil.example/henlyfilms/site")).toBeNull();
    expect(repositoryFromRemote("https://github.com/henlyfilms/site/tree/main")).toBeNull();
  });

  it("reads the cloud settings, sign-in and Auto mode that Claude Code 2.1.337 reports", () => {
    const help = [
      "  --cloud [description|session_id|url]  Create a cloud session with the given",
      "  --effort <level>                      Effort level for the current session",
      "  --model <model>                       Model for the current session. Use an",
      "  --permission-mode <mode>              Permission mode to use for the session",
      '                                        (choices: "acceptEdits", "auto",',
      '                                        "bypassPermissions", "manual",',
      '                                        "dontAsk", "plan")',
      "  --permission-prompts <target>         Who answers permission prompts with",
    ].join("\n");
    expect(cloudSettingsSupportedFromHelp(help)).toBe(true);
    expect(cloudSettingsSupportedFromHelp(help.replace('"auto",', '"manual",'))).toBe(false);
    expect(cloudSettingsSupportedFromHelp(help.replace("--effort <level>", "--level"))).toBe(false);
    expect(
      cloudAuthFromStatus('{\n  "loggedIn": true,\n  "authMethod": "oauth_token",\n  "apiProvider": "firstParty"\n}'),
    ).toEqual({ kind: "signed-in" });
    expect(cloudAuthFromStatus('Command failed\n{"loggedIn": false}')).toEqual({ kind: "signed-out" });
    expect(cloudAuthFromStatus('{"loggedIn": true, "apiProvider": "bedrock"}')).toEqual({
      kind: "other-provider",
      provider: "bedrock",
    });
    expect(cloudAuthFromStatus("error: unknown command 'auth'")).toEqual({ kind: "unknown" });
    expect(autoModeConfigReadable('{\n  "allow": []\n}')).toBe(true);
    expect(autoModeConfigReadable("error: unknown command 'auto-mode'")).toBe(false);
    expect(managedCheckoutFolder("/data", "HenlyFilms/Marion-Agent-New")).toBe("/data/henlyfilms__marion-agent-new");
  });
});

describe("Claude CLI failure classes", () => {
  it("tells a missing executable, an account policy, a sign-in problem and a lost session apart", () => {
    const spawnMissing = Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" });
    expect(classifyClaudeSpawnError(spawnMissing)).toBe("discovery");
    expect(classifyClaudeCliFailure({ text: "env: node: No such file or directory", exitCode: 127 })).toBe("discovery");
    expect(classifyClaudeCliFailure({ text: "/usr/bin/env: ‘node’: No such file or directory" })).toBe("discovery");
    expect(classifyClaudeCliFailure({ text: "Remote sessions are disabled by your organization's policy." })).toBe(
      "policy",
    );
    expect(classifyClaudeCliFailure({ text: "API Error: 403 forbidden for repository example/project" })).toBe(
      "policy",
    );
    expect(classifyClaudeCliFailure({ text: "Invalid API key · Please run /login" })).toBe("auth");
    expect(classifyClaudeCliFailure({ text: "OAuth token has expired. Please run /login" })).toBe("auth");
    expect(classifyClaudeCliFailure({ text: "No conversation found with session ID: 1f2e" })).toBe("session-missing");
    expect(classifyClaudeCliFailure({ text: "Claude AI usage limit reached|1767225600" })).toBe("other");
    expect(classifyClaudeCliFailure({ text: "Something else broke" })).toBe("other");
  });

  it("never asks for a new sign-in or another provider for a discovery or policy failure", () => {
    const discovery = claudeCliFailureText("discovery", "env: node: No such file or directory");
    const policy = claudeCliFailureText("policy", "Remote sessions are disabled by your organization's policy.");
    for (const text of [discovery, policy]) {
      expect(text).not.toMatch(/auth login|codex|gemini/iu);
      expect(text).toMatch(/does not fix it|not a sign-in problem/u);
    }
    expect(claudeCliFailureText("auth", "Invalid API key · Please run /login")).toMatch(/claude auth login/u);
  });

  it("reports a lost resumed session, forgets it and starts a new session on the next run", async () => {
    const folder = await tempFolder();
    const { commands, runner } = fakeRunner([
      { exitCode: 0, stdout: claudeResult("Fixed it.", "session-1"), stderr: "" },
      { exitCode: 1, stdout: "", stderr: "No conversation found with session ID: session-1" },
      { exitCode: 0, stdout: claudeResult("Again.", "session-2"), stderr: "" },
    ]);
    const relay = new CoderRelay({ path: join(folder, "approvals.json"), runner, stateDirectory: folder });
    const reports: CoderRunReport[] = [];
    for (const runId of ["run1", "run2", "run3"]) {
      const report = waitForReport();
      await Effect.runPromise(relay.start(run(folder, { runId }), report.finished));
      reports.push(await report.promise);
    }
    expect(commands[1]?.command.args).toEqual(expect.arrayContaining(["--resume", "session-1"]));
    expect(reports[1]).toMatchObject({ status: "failed" });
    expect(reports[1]?.error).toMatch(/not available to the account that is signed in now/u);
    expect(reports[1]?.error).not.toMatch(/auth login/u);
    expect(commands[2]?.command.args).not.toContain("--resume");
    expect(reports[2]).toMatchObject({ status: "completed", text: "Again." });
  });

  it("names a Claude Code that cannot start as a PATH problem, not as a sign-in problem", async () => {
    const folder = await tempFolder();
    const runner = {
      run: () => Effect.fail(Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" })),
    };
    const relay = new CoderRelay({ path: join(folder, "approvals.json"), runner, stateDirectory: folder });
    const report = waitForReport();
    await Effect.runPromise(relay.start(run(folder), report.finished));
    const finished = await report.promise;
    expect(finished.status).toBe("failed");
    expect(finished.error).toMatch(/not a sign-in problem/u);
    expect(finished.error).not.toMatch(/auth login/u);
  });
});
