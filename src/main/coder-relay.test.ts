import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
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
import { CoderRelay } from "./coder-relay";
import type { BuilderThreadOutcome, BuilderThreadRunner, BuilderThreadStart } from "./marion-code/builder-thread-runs";

const folders: string[] = [];

afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

async function tempFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "coder-relay-"));
  folders.push(folder);
  return folder;
}

function fakeThreads(outcome: Partial<BuilderThreadOutcome> = {}) {
  const starts: BuilderThreadStart[] = [];
  const threads: BuilderThreadRunner = {
    run: (start) => {
      starts.push(start);
      start.threadReady({ threadId: "thread:project:p1:t1", resumed: false });
      return Effect.succeed({
        threadId: "thread:project:p1:t1",
        resumed: false,
        status: "completed",
        text: "Done.",
        error: null,
        usage: null,
        ...outcome,
      });
    },
    follow: () => Effect.succeed(null),
    idle: () => Effect.succeed(false),
    watch: () => ({ close: () => undefined }),
  };
  return { starts, threads };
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

describe("CoderRelay", () => {
  it("refuses a folder that does not exist", async () => {
    const folder = await tempFolder();
    const relay = new CoderRelay({
      path: join(folder, "approvals.json"),
      threads: fakeThreads().threads,
    });
    const outcome = await Effect.runPromise(Effect.result(relay.start(run(join(folder, "missing")), () => undefined)));
    expect(outcome._tag).toBe("Failure");
  });

  it("updates all live threads and detaches when the host quits", async () => {
    const folder = await tempFolder();
    let full = false;
    const { threads } = fakeThreads();
    const active: BuilderThreadStart[] = [];
    threads.run = (start) => {
      active.push(start);
      start.threadReady({ threadId: start.runId, resumed: true });
      return Effect.promise(
        () =>
          new Promise<BuilderThreadOutcome>((resolve) => {
            start.shutdown?.addEventListener(
              "abort",
              () =>
                resolve({
                  threadId: start.runId,
                  resumed: true,
                  status: "stopped",
                  text: "",
                  error: null,
                  usage: null,
                }),
              { once: true },
            );
          }),
      );
    };
    const relay = new CoderRelay({ path: join(folder, "approvals.json"), threads, fullAccess: () => full });
    const reported = vi.fn();
    const ended = vi.fn();
    await Effect.runPromise(relay.start(run(folder), reported, undefined, ended));
    await Effect.runPromise(relay.start(run(await tempFolder(), { runId: "run2" }), reported, undefined, ended));
    await vi.waitFor(() => expect(active).toHaveLength(2));
    const setRuntimeMode = vi.fn(() => Effect.void);
    for (const enabled of [true, false]) {
      full = enabled;
      await Effect.runPromise(relay.syncRuntimeMode({ setRuntimeMode }));
      for (const id of ["run1", "run2"])
        expect(setRuntimeMode).toHaveBeenCalledWith(id, enabled ? "full-access" : "auto");
    }
    relay.dispose();
    await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(2));
    expect(reported).not.toHaveBeenCalled();
    expect(active.every((start) => start.shutdown?.aborted)).toBe(true);
  });

  it("keeps the same thread and asks for approvals on an immediate follow-up with Full access off", async () => {
    const folder = await tempFolder();
    const { starts, threads } = fakeThreads();
    const relay = new CoderRelay({ path: join(folder, "approvals.json"), threads });
    const report = waitForReport();
    await Effect.runPromise(relay.start(run(folder), report.finished));
    await report.promise;
    expect(starts[0]?.runtimeMode).toBe("auto");
    const next = waitForReport();
    await Effect.runPromise(relay.start(run(folder, { runId: "run2" }), next.finished));
    await next.promise;
    expect(starts[1]?.threadId).toBe("thread:project:p1:t1");
    expect(starts[1]?.runtimeMode).toBe("auto");
  });

  it("approves every folder and runs without approvals while Full access is on", async () => {
    const folder = await tempFolder();
    let fullAccess = true;
    const { starts, threads } = fakeThreads();
    const relay = new CoderRelay({
      path: join(folder, "approvals.json"),
      threads,
      fullAccess: () => fullAccess,
    });
    expect(relay.folderApproved("agent-1", folder)).toBe(true);
    const report = waitForReport();
    await Effect.runPromise(relay.start(run(folder), report.finished));
    const finished = await report.promise;
    expect(starts[0]?.runtimeMode).toBe("full-access");
    expect(finished.usage?.marionCodeThreadId).toBe("thread:project:p1:t1");
    fullAccess = false;
    expect(relay.folderApproved("agent-1", folder)).toBe(false);
  });

  it("starts no Builder on a provider that is off", async () => {
    const folder = await tempFolder();
    for (const provider of ["opencode", "ollama"] as const) {
      const { starts, threads } = fakeThreads();
      const relay = new CoderRelay({
        path: join(folder, "approvals.json"),
        threads,
        offProviders: () => [provider],
      });
      const outcome = await Effect.runPromise(
        Effect.result(relay.start({ ...run(folder), runId: `off-${provider}`, provider }, () => undefined)),
      );
      expect(outcome._tag).toBe("Failure");
      expect(starts).toHaveLength(0);
      const report = waitForReport();
      await Effect.runPromise(relay.start(run(folder), report.finished));
      await report.promise;
      expect(starts).toHaveLength(1);
    }
  });

  it("starts an Ollama Builder with OpenCode off and not installed", async () => {
    const folder = await tempFolder();
    const { starts, threads } = fakeThreads();
    const asked: string[] = [];
    const relay = new CoderRelay({
      path: join(folder, "approvals.json"),
      threads,
      offProviders: () => ["opencode"],
      commandAvailable: (command) =>
        Effect.sync(() => {
          asked.push(command);
          return false;
        }),
      ollamaServer: () => Effect.succeed({ reachable: true, address: "http://127.0.0.1:11434" }),
    });
    const report = waitForReport();
    await Effect.runPromise(relay.start({ ...run(folder), provider: "ollama" }, report.finished));
    await report.promise;
    expect(starts).toHaveLength(1);
    expect(asked).toEqual([]);
  });

  it("shows the part of the plan limit that a run used", async () => {
    const folder = await tempFolder();
    const readings = [
      { usedPercent: 20, resetsAt: 1_800_000_000_000 },
      { usedPercent: 26, resetsAt: 1_800_000_000_000 },
    ];
    const tokens = { input: 10, cached: 0, cacheWrite: 0, output: 5, reasoning: 0 };
    const relay = new CoderRelay({
      path: join(folder, "approvals.json"),
      threads: fakeThreads({
        usage: {
          model: null,
          context: null,
          usage: {
            tokens,
            costUsd: null,
            limit: null,
            taskPercent: 0,
            taskBasis: "tokens",
            sessions: 1,
            contextTokens: null,
          },
        },
      }).threads,
      planUsage: () => Effect.sync(() => readings.shift() ?? null),
    });
    const report = waitForReport();
    await Effect.runPromise(relay.start(run(folder), report.finished));
    const finished = await report.promise;
    expect(finished.usage?.usage).toMatchObject({
      limit: { kind: "five-hour", startPercent: 20, usedPercent: 26 },
      taskPercent: 6,
      taskBasis: "limit",
    });
  });

  it("keeps folder approvals per agent", async () => {
    const folder = await tempFolder();
    const relay = new CoderRelay({
      path: join(folder, "approvals.json"),
      threads: fakeThreads().threads,
    });
    expect(relay.folderApproved("agent-1", folder)).toBe(false);
    await Effect.runPromise(relay.approveFolder("agent-1", folder));
    expect(relay.folderApproved("agent-1", folder)).toBe(true);
    expect(relay.folderApproved("agent-2", folder)).toBe(false);
    const reloaded = new CoderRelay({
      path: join(folder, "approvals.json"),
      threads: fakeThreads().threads,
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
});
