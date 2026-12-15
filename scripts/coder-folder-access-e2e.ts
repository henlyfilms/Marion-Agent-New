import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentSummary } from "@marion/contracts/ipc";
import { Deferred, Effect } from "effect";
import { agentFolderRefusal, grantAgentFolder } from "../src/backend/agent/agent-folder-grant";
import type { ToolApprovalDecision } from "../src/backend/agent/attention-registry";
import {
  type CoderRunStart,
  handlePersonalTool,
  type PersonalToolContext,
  type PersonalToolsHost,
} from "../src/backend/agent/personal-tools";
import { QuotaReservations } from "../src/backend/agent/quota-reservations";
import { ToolOperationFailed } from "../src/backend/agent/tool-operation";
import { resolveClaudeCli } from "../src/backend/cli";

import { createClaudeCloudHost } from "../src/main/cloud-session-cli";
import type { CoderRelay } from "../src/main/coder-relay";
import { startBuilderThreadHarness, waitUntil } from "./builder-thread-fakes/harness";

const OUT = resolve(import.meta.dirname, "../.marion-build/coder-folder-access-e2e");
const root = realpathSync(await mkdtemp(join(tmpdir(), "marion-coder-folder-")));
const sharedRoot = join(root, "Marion", "shared");
const userData = join(root, "user-data");
const workspace = join(root, "Marion", "agents", "barry");
const project = join(root, "Desktop", "CLAUDE CODE", "projects", "hub", "Marion Life", "main");
for (const folder of [sharedRoot, userData, workspace, project]) mkdirSync(folder, { recursive: true });

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const report: { passed: boolean; steps: Step[] } = { passed: false, steps: [] };
const builders = await startBuilderThreadHarness("marion-coder-folder-access");
const builderFolder = builders.repository("builder-project");
const builderPrompts = (marker: string) =>
  builders.fakeLog().filter((entry) => entry.method === "session/prompt" && entry.prompt?.includes(marker)).length;

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  try {
    const value = await run();
    report.steps.push({ name, passed: true, detail: value });
    return value;
  } catch (error) {
    report.steps.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

let agent: AgentSummary = {
  id: "barry",
  name: "Barry",
  title: "Coding lead",
  description: "",
  notifications: false,
  provider: "claude",
  model: "claude-opus-5-5",
  reasoningEffort: "medium",
  threadId: null,
  workspacePath: workspace,
  preview: "",
  updatedAt: null,
  avatarSeed: "barry",
  avatarHue: null,
  avatarUrl: null,
  additionalFolders: [],
};

const grantHost = {
  agent: (agentId: string) => (agentId === agent.id ? agent : undefined),
  sharedRoot,
  userDataPath: userData,
  saveFolders: (_agentId: string, folders: string[]) =>
    Effect.sync(() => {
      agent = { ...agent, additionalFolders: folders };
    }),
};

const started: CoderRunStart[] = [];
const terminals: Array<(() => void) | undefined> = [];
let builderSignals = 0;
const approvedFolders = new Set<string>();
const host: PersonalToolsHost = {
  coder: {
    folderApproved: (_agentId, folder) => approvedFolders.has(folder),
    approveFolder: (_agentId, folder) => Effect.sync(() => void approvedFolders.add(folder)),
    running: () => [],
    start: (run, _finished, _progress, terminal) =>
      Effect.sync(() => {
        started.push(run);
        terminals.push(terminal);
      }),
  },
  cloud: {
    preflight: ({ folder, repo }) =>
      Effect.succeed({
        folder: folder ?? "/managed",
        repo: repo ?? "example/project",
        managed: folder === null,
        fingerprint: "f",
      }),
    launch: () => Effect.succeed({ url: "https://claude.ai/code/session_test" }),
  },
};

function context(options: { ownerFullAccess: boolean; answer: ToolApprovalDecision; cards: string[] }) {
  const value: PersonalToolContext = {
    agent,
    grantedFolders: agent.additionalFolders ?? [],
    fullAccess: options.ownerFullAccess,
    ownerFullAccess: options.ownerFullAccess,
    executionThreadId: "thread",
    providerState: () => ({
      status: { id: "claude", state: "available", message: null },
      limited: false,
      resetsAt: null,
    }),
    approve: (reason) =>
      Effect.sync(() => {
        options.cards.push(reason);
        return options.answer;
      }),
    folderRefusal: (folder) => agentFolderRefusal(grantHost, agent.id, folder),
    grantFolder: (folder) => grantAgentFolder(grantHost, agent.id, folder),
    showWorkRun: () => {},
    builderRunsChanged: () => {
      builderSignals += 1;
    },
    coderMcpServers: () => Effect.succeed({}),
    settleCoderRun: () => Effect.void,
    showSetting: () => {},
    redact: (text) => text,
  };
  return value;
}

function askCoder(folder: string) {
  return {
    threadId: "thread",
    turnId: "turn",
    callId: "call",
    namespace: null,
    tool: "ask_coder",
    arguments: { provider: "claude", folder, prompt: "Fix the four Marion Life bugs." },
  };
}

function resultText(response: { success: boolean; contentItems: ReadonlyArray<{ type: string; text?: string }> }) {
  return response.contentItems.map((item) => item.text ?? "").join("\n");
}

try {
  await step(
    "Claude cloud verifies sign-in, Auto mode and GitHub access with the resolved executable before and after approval",
    async () => {
      const cliDir = join(root, ".local", "bin");
      const executable = join(cliDir, "claude");
      const trace = join(root, "claude-cloud-trace");
      const fakeGitHub = join(root, "fake-github");
      mkdirSync(cliDir, { recursive: true });
      writeFileSync(
        executable,
        `#!/bin/sh
printf '%s\\n' "$*" >> "${trace}"
if [ "$1" = auth ] && [ -f "${trace}.auth-no-node" ]; then printf '%s\\n' 'env: node: No such file or directory' >&2; exit 127; fi
if [ "$1" = --permission-mode ] && [ -f "${trace}.launch-fail" ]; then cat "${trace}.launch-fail" >&2; exit "$(cat "${trace}.launch-exit")"; fi
case ":$PATH:" in
  *":${cliDir}:"*) ;;
  *) exit 1 ;;
esac
case "$1" in
  --version) printf '%s\\n' '2.1.337 (Claude Code)' ;;
  --help)
    if [ -f "${trace}.no-cloud" ]; then
      printf '%s\\n' '--continue'
      exit 0
    fi
    printf '%s\\n' '  --cloud [description]  Create a cloud session' '  --effort <level>  Effort' '  --model <model>  Model' '  --permission-mode <mode>  Mode' '      (choices: "acceptEdits", "auto",' '      "plan")' ;;
  auth)
    if [ -f "${trace}.signed-out" ]; then printf '%s\\n' '{"loggedIn": false}'; exit 1; fi
    printf '%s\\n' '{"loggedIn": true, "authMethod": "oauth_token", "apiProvider": "firstParty"}' ;;
  auto-mode) printf '%s\\n' '{"allow": []}' ;;
  --permission-mode)
    [ "$2" = auto ] && [ "$3" = --model ] && [ "$4" = claude-opus-5-5 ] &&
    [ "$5" = --effort ] && [ "$6" = medium ] && [ "$7" = --cloud ] || exit 1
    printf '%s\\n' "cwd=$(pwd)" >> "${trace}"
    printf '%s\\n' 'https://claude.ai/code/session_stub' ;;
  *) exit 1 ;;
esac
`,
        { mode: 0o755 },
      );
      for (const repo of ["example/project", "example/other"]) {
        const bare = join(fakeGitHub, `${repo}.git`);
        const seed = join(root, "seed", repo);
        mkdirSync(seed, { recursive: true });
        execFileSync("git", ["init", "--quiet", "-b", "main", seed]);
        execFileSync("git", [
          "-C",
          seed,
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@t",
          "commit",
          "--quiet",
          "--allow-empty",
          "-m",
          "seed",
        ]);
        execFileSync("git", ["clone", "--quiet", "--bare", seed, bare]);
      }
      const gitEnvironment = () => ({
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: `url.file://${fakeGitHub}/.insteadOf`,
        GIT_CONFIG_VALUE_0: "https://github.com/",
        GIT_CONFIG_KEY_1: "protocol.file.allow",
        GIT_CONFIG_VALUE_1: "always",
      });
      execFileSync("git", ["init", "--quiet", workspace]);
      execFileSync("git", ["-C", workspace, "remote", "add", "origin", "https://github.com/example/project.git"]);
      const { PATH, MARION_CLAUDE_PATH } = process.env;
      process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
      process.env.MARION_CLAUDE_PATH = executable;
      const checkoutRoot = join(root, "cloud-checkouts");
      const resolveStub = () => resolveClaudeCli({ bundledExecutable: null });
      const cloudHost = (resolveCli: () => ReturnType<typeof resolveClaudeCli> = resolveStub) =>
        createClaudeCloudHost({ resolveCli, gitEnvironment, checkoutRoot });
      const processTrace = () => readFileSync(trace, "utf8").trim().split("\n");
      const launches = () => processTrace().filter((line) => line.includes("--cloud"));
      const cards: string[] = [];
      const call = (
        cli: ReturnType<typeof createClaudeCloudHost>,
        answer: ToolApprovalDecision,
        args: { repo?: string; folder?: string },
        onApproval?: () => void,
      ) => {
        const toolContext = context({ ownerFullAccess: false, answer, cards });
        const approve = toolContext.approve;
        if (onApproval)
          toolContext.approve = (reason) => approve(reason).pipe(Effect.tap(() => Effect.sync(onApproval)));
        return Effect.runPromise(
          handlePersonalTool(
            { ...askCoder(workspace), tool: "start_cloud_session", arguments: { goal: "Check the layout", ...args } },
            { ...host, cloud: cli },
            toolContext,
          ),
        );
      };
      const inWorkspace = { folder: workspace, repo: "example/project" };
      try {
        const missing = cloudHost(() => resolveClaudeCli({ systemCandidates: [], bundledExecutable: null }));
        const absent = await call(missing, "accept", inWorkspace);
        assert.equal(absent.success, false);
        assert.match(resultText(absent), /cannot find Claude Code on this Mac/);
        assert.deepEqual(cards, []);

        writeFileSync(`${trace}.no-cloud`, "");
        const unavailable = await call(cloudHost(), "accept", inWorkspace);
        assert.equal(unavailable.success, false);
        assert.match(resultText(unavailable), /has no --cloud option\. Run `claude update`/);
        await rm(`${trace}.no-cloud`);

        writeFileSync(`${trace}.signed-out`, "");
        const signedOut = await call(cloudHost(), "accept", inWorkspace);
        assert.equal(signedOut.success, false);
        assert.match(resultText(signedOut), /signed out\. Run `claude auth login`/);
        await rm(`${trace}.signed-out`);
        assert.deepEqual(cards, []);

        const noRepo = await call(cloudHost(), "accept", {});
        assert.equal(noRepo.success, false);
        assert.match(resultText(noRepo), /Give the exact GitHub repository/);
        const wrongRepo = await call(cloudHost(), "accept", { folder: workspace, repo: "example/other" });
        assert.equal(wrongRepo.success, false);
        assert.match(resultText(wrongRepo), /origin does not match example\/other/);
        const unreachable = await call(cloudHost(), "accept", { repo: "example/missing" });
        assert.equal(unreachable.success, false);
        assert.match(resultText(unreachable), /cannot reach example\/missing on GitHub/);
        assert.deepEqual(cards, []);

        for (const answer of ["decline", "cancel"] as const) {
          const rejected = await call(cloudHost(), answer, inWorkspace);
          assert.equal(rejected.success, false);
          assert.match(resultText(rejected), /did not approve/);
        }
        assert.equal(cards.length, 2);
        assert.deepEqual(launches(), []);

        const changedOrigin = await call(cloudHost(), "accept", inWorkspace, () => {
          execFileSync("git", ["-C", workspace, "remote", "set-url", "origin", "https://github.com/example/other.git"]);
        });
        assert.equal(changedOrigin.success, false);
        assert.match(resultText(changedOrigin), /origin does not match example\/project/);
        execFileSync("git", ["-C", workspace, "remote", "set-url", "origin", "https://github.com/example/project.git"]);
        assert.deepEqual(launches(), []);

        const fromFolder = await call(cloudHost(), "accept", { folder: workspace });
        assert.equal(fromFolder.success, true, resultText(fromFolder));
        assert.match(resultText(fromFolder), /https:\/\/claude\.ai\/code\/session_stub/);
        assert.match(
          cards.at(-1) ?? "",
          /Builder in the cloud: Claude Opus 5\.5 Medium in Auto mode on claude\.ai for example\/project/,
        );

        const managed = await call(cloudHost(), "accept", { repo: "example/project" });
        assert.equal(managed.success, true, resultText(managed));
        assert.match(cards.at(-1) ?? "", /from a fresh GitHub checkout/);
        const managedAgain = await call(cloudHost(), "accept", { repo: "Example/Project" });
        assert.equal(managedAgain.success, true, resultText(managedAgain));
        assert.deepEqual(launches(), [
          "--permission-mode auto --model claude-opus-5-5 --effort medium --cloud Check the layout",
          "--permission-mode auto --model claude-opus-5-5 --effort medium --cloud Check the layout",
          "--permission-mode auto --model claude-opus-5-5 --effort medium --cloud Check the layout",
        ]);
        const folders = processTrace()
          .filter((line) => line.startsWith("cwd="))
          .map((line) => line.slice(4));
        assert.deepEqual(folders, [
          workspace,
          join(checkoutRoot, "example__project"),
          join(checkoutRoot, "example__project"),
        ]);

        const cardsBefore = cards.length;
        writeFileSync(`${trace}.auth-no-node`, "");
        const noNode = await call(cloudHost(), "accept", inWorkspace);
        await rm(`${trace}.auth-no-node`);
        assert.equal(noNode.success, false);
        assert.match(resultText(noNode), /not a sign-in problem/u);
        assert.doesNotMatch(resultText(noNode), /auth login|codex|gemini/iu);
        assert.equal(cards.length, cardsBefore);

        const launchFailure = async (message: string, exit: number) => {
          writeFileSync(`${trace}.launch-fail`, `${message}\n`);
          writeFileSync(`${trace}.launch-exit`, String(exit));
          try {
            return resultText(await call(cloudHost(), "accept", inWorkspace));
          } finally {
            await rm(`${trace}.launch-fail`);
            await rm(`${trace}.launch-exit`);
          }
        };
        const policy = await launchFailure("Error: Remote sessions are disabled by your organization's policy.", 1);
        assert.match(policy, /does not allow this/u);
        assert.match(policy, /not retryable/u);
        assert.doesNotMatch(policy, /auth login|codex|gemini/iu);
        const signIn = await launchFailure("Invalid API key · Please run /login", 1);
        assert.match(signIn, /needs a new sign-in.*claude auth login/u);
        assert.doesNotMatch(signIn, /codex|gemini/iu);
        const finder = await launchFailure("env: node: No such file or directory", 127);
        assert.match(finder, /not a sign-in problem/u);
        assert.doesNotMatch(finder, /auth login|codex|gemini/iu);
        return { launches: launches().length, cards: cards.length, classified: ["discovery", "policy", "auth"] };
      } finally {
        if (PATH === undefined) delete process.env.PATH;
        else process.env.PATH = PATH;
        if (MARION_CLAUDE_PATH === undefined) delete process.env.MARION_CLAUDE_PATH;
        else process.env.MARION_CLAUDE_PATH = MARION_CLAUDE_PATH;
      }
    },
  );

  await step("The Builder location decides cloud or local, and Cloud is a hard rule", async () => {
    const launches: string[] = [];
    const cloudHost: PersonalToolsHost = {
      ...host,
      cloud: {
        preflight: ({ folder, repo }) =>
          Effect.succeed({
            folder: folder ?? "/managed",
            repo: repo ?? "example/project",
            managed: folder === null,
            fingerprint: "f",
          }),
        launch: ({ plan }) =>
          Effect.sync(() => {
            launches.push(plan.repo);
            return { url: "https://claude.ai/code/session_route" };
          }),
      },
    };
    const run = async (
      location: "local" | "cloud" | undefined,
      args: { provider?: string; folder?: string; repo?: string; location?: string },
    ) => {
      const saved = agent;
      agent = { ...agent, ...(location === "cloud" ? { builderLocation: "cloud" as const } : {}) };
      try {
        const cards: string[] = [];
        return await Effect.runPromise(
          handlePersonalTool(
            { ...askCoder(project), arguments: { prompt: "Fix the bug.", ...args } },
            cloudHost,
            context({ ownerFullAccess: true, answer: "accept", cards }),
          ),
        );
      } finally {
        agent = saved;
      }
    };
    const before = started.length;
    const setting = await run("cloud", { provider: "claude", folder: project, repo: "example/project" });
    assert.equal(setting.success, true, resultText(setting));
    assert.match(resultText(setting), /"location":"cloud"/);
    const settingNoFolder = await run("cloud", { repo: "example/site" });
    assert.equal(settingNoFolder.success, true, resultText(settingNoFolder));
    const askedLocal = await run("cloud", {
      provider: "claude",
      folder: project,
      repo: "example/project",
      location: "local",
    });
    assert.equal(askedLocal.success, true, resultText(askedLocal));
    assert.match(resultText(askedLocal), /"location":"cloud"/);
    const codex = await run("cloud", { provider: "codex", folder: project, repo: "example/project" });
    assert.equal(codex.success, false);
    assert.match(resultText(codex), /cloud Builders run only on Claude/);
    const perRequest = await run(undefined, { provider: "claude", location: "cloud", repo: "example/project" });
    assert.equal(perRequest.success, true, resultText(perRequest));
    assert.deepEqual(launches, ["example/project", "example/site", "example/project", "example/project"]);
    assert.equal(started.length, before);
    const local = await run(undefined, { provider: "claude", folder: project });
    assert.equal(local.success, true, resultText(local));
    assert.match(resultText(local), /"location":"local"/);
    assert.equal(started.length, before + 1);
    assert.equal(launches.length, 4);
    return { cloudLaunches: launches.length, localRuns: started.length - before };
  });

  await step("A stale signed-out status is checked again live before a Builder is refused", async () => {
    const cards: string[] = [];
    const before = started.length;
    let state: "sign-in-required" | "available" = "sign-in-required";
    let rechecks = 0;
    const toolContext = context({ ownerFullAccess: true, answer: "accept", cards });
    toolContext.providerState = () => ({
      status: { id: "claude", state, message: null },
      limited: false,
      resetsAt: null,
    });
    toolContext.refreshProvider = () =>
      Effect.sync(() => {
        rechecks += 1;
        state = "available";
      });
    const response = await Effect.runPromise(handlePersonalTool(askCoder(project), host, toolContext));
    assert.equal(response.success, true, resultText(response));
    assert.equal(rechecks, 1);
    assert.equal(started.length, before + 1);
    const stillOut = context({ ownerFullAccess: true, answer: "accept", cards });
    stillOut.providerState = () => ({
      status: { id: "claude", state: "sign-in-required", message: null },
      limited: false,
      resetsAt: null,
    });
    stillOut.refreshProvider = () => Effect.void;
    const refused = await Effect.runPromise(handlePersonalTool(askCoder(project), host, stillOut));
    assert.equal(refused.success, false);
    assert.match(resultText(refused), /signed out/);
    return { rechecks };
  });

  await step("Full access runs the coder in a folder that the owner has not given", async () => {
    const cards: string[] = [];
    const signalsBefore = builderSignals;
    const response = await Effect.runPromise(
      handlePersonalTool(askCoder(project), host, context({ ownerFullAccess: true, answer: "decline", cards })),
    );
    assert.equal(response.success, true, resultText(response));
    assert.equal(builderSignals, signalsBefore + 1, "The sidebar learns that the Builder started.");
    terminals.at(-1)?.();
    assert.equal(builderSignals, signalsBefore + 2, "The sidebar learns that the Builder ended.");
    assert.equal(cards.length, 0);
    assert.equal(started.at(-1)?.folder, project);
    assert.deepEqual(agent.additionalFolders, []);
    return { folder: project, cards: cards.length };
  });

  await step("Without Full access a declined card runs nothing and gives no folder", async () => {
    const cards: string[] = [];
    const before = started.length;
    const response = await Effect.runPromise(
      handlePersonalTool(askCoder(project), host, context({ ownerFullAccess: false, answer: "decline", cards })),
    );
    assert.equal(response.success, false);
    assert.equal(cards.length, 1);
    assert.match(cards[0] ?? "", /Give Barry access to/);
    assert.ok(cards[0]?.includes(project));
    assert.equal(started.length, before);
    assert.deepEqual(agent.additionalFolders, []);
    return { card: cards[0] };
  });

  await step("Without Full access an accepted card adds the folder and runs the coder", async () => {
    const cards: string[] = [];
    const before = started.length;
    const response = await Effect.runPromise(
      handlePersonalTool(askCoder(project), host, context({ ownerFullAccess: false, answer: "accept", cards })),
    );
    assert.equal(response.success, true, resultText(response));
    assert.equal(cards.length, 1);
    assert.equal(started.length, before + 1);
    assert.equal(started.at(-1)?.folder, project);
    assert.deepEqual(agent.additionalFolders, [project]);
    return { folders: agent.additionalFolders };
  });

  await step("A folder that was given runs again with no card", async () => {
    const cards: string[] = [];
    const response = await Effect.runPromise(
      handlePersonalTool(askCoder(project), host, context({ ownerFullAccess: false, answer: "decline", cards })),
    );
    assert.equal(response.success, true, resultText(response));
    assert.equal(cards.length, 0);
    return { cards: cards.length };
  });

  await step("Marion Agent data folders are never given, even with Full access", async () => {
    const cards: string[] = [];
    writeFileSync(join(userData, "marion.db"), "");
    const response = await Effect.runPromise(
      handlePersonalTool(askCoder(userData), host, context({ ownerFullAccess: true, answer: "accept", cards })),
    );
    assert.equal(response.success, false);
    assert.match(resultText(response), /does not give agents/);
    assert.equal(cards.length, 0);
    return { text: resultText(response) };
  });

  await step("A missing folder says that it does not exist", async () => {
    const cards: string[] = [];
    const response = await Effect.runPromise(
      handlePersonalTool(
        askCoder(join(root, "missing")),
        host,
        context({ ownerFullAccess: false, answer: "accept", cards }),
      ),
    );
    assert.equal(response.success, false);
    assert.match(resultText(response), /does not exist/);
    assert.equal(cards.length, 0);
    return { text: resultText(response) };
  });

  await step("A selected model that hits its quota during approval does not launch", async () => {
    const cards: string[] = [];
    const before = started.length;
    const toolContext = context({ ownerFullAccess: false, answer: "accept", cards });
    let checked = false;
    toolContext.providerState = (provider, model) => {
      assert.equal(provider, "claude");
      assert.equal(model, "claude-sonnet-5-5");
      const limited = checked;
      checked = true;
      return { status: { id: "claude", state: "available", message: null }, limited, resetsAt: null };
    };
    const request = askCoder(workspace);
    const response = await Effect.runPromise(
      handlePersonalTool(
        { ...request, arguments: { ...request.arguments, model: "claude-sonnet-5-5" } },
        host,
        toolContext,
      ),
    );
    assert.equal(response.success, false);
    assert.match(resultText(response), /usage limit/);
    assert.equal(cards.length, 1);
    assert.equal(started.length, before);
  });

  await step("The quota reserve includes active work and checks every applicable window", async () => {
    const window = { usedPercent: 96, windowDurationMins: 10_080, resetsAt: 2_000_000_000 };
    const usage = { limits: [{ id: "default", primary: null, secondary: window }] };
    const ledger = new QuotaReservations();
    const claude = { provider: "claude", accountId: null, model: "claude-opus-5-5" } as const;
    assert.equal(ledger.reading(claude, usage).check()?.limited, false);
    assert.ok("lease" in ledger.reading(claude, usage).reserve());
    assert.ok("lease" in ledger.reading(claude, usage).reserve());
    assert.equal(ledger.reading(claude, usage).check()?.limited, true);
    const groupedUsage = {
      limits: [
        {
          id: "default",
          primary: { ...window, usedPercent: 10 },
          secondary: null,
          groups: [
            { name: "Gemini Neon", models: ["gemini neon"], primary: { ...window, usedPercent: 100 }, secondary: null },
          ],
        },
      ],
    };
    const gemini = { provider: "antigravity", accountId: null, model: "gemini-4-neon" } as const;
    assert.equal(ledger.reading(gemini, groupedUsage).check()?.limited, true);
    assert.equal(ledger.reading({ ...gemini, model: "gemini-4-flash" }, groupedUsage).check(), null);
    assert.equal(
      new QuotaReservations()
        .reading(claude, {
          limits: [...usage.limits, { id: "unreadable", primary: null, secondary: null, readFailed: true }],
        })
        .check(),
      null,
    );
  });

  await step("A limited Builder hands off before launch only with an approved backup list", async () => {
    const cards: string[] = [];
    const toolContext = context({ ownerFullAccess: false, answer: "accept", cards });
    toolContext.providerState = (provider) => ({
      status: { id: provider === "gemini" ? "antigravity" : provider, state: "available", message: null },
      limited: provider === "claude",
      resetsAt: null,
    });
    toolContext.readProviderReserve = (provider) => Effect.succeed(toolContext.providerState(provider));
    const request = askCoder(workspace);
    const before = started.length;
    assert.equal((await Effect.runPromise(handlePersonalTool(request, host, toolContext))).success, false);
    assert.equal(started.length, before);
    const multi = { ...request, arguments: { ...request.arguments, quota_fallbacks: ["gemini"] } };
    toolContext.approve = (reason) =>
      Effect.sync(() => {
        cards.push(reason);
        return "decline" as const;
      });
    const declined = await Effect.runPromise(handlePersonalTool(multi, host, toolContext));
    assert.equal(declined.success, false);
    assert.match(cards.at(-1) ?? "", /Gemini/);
    assert.equal(started.length, before);
    toolContext.approve = () => Effect.succeed("accept");
    const outcome = await Effect.runPromise(handlePersonalTool(multi, host, toolContext));
    assert.match(resultText(outcome), /handedOffFrom/);
    assert.equal(started.length, before + 1);
    assert.equal(started.at(-1)?.provider, "gemini");
    assert.equal(started.at(-1)?.newSession, true);
  });

  await step("Restart recovers an interrupted Builder even with no provider session or output", async () => {
    const run = started.at(-1);
    assert.ok(run?.recovery);
    const options = { path: join(userData, "coder.json") };
    const hold = {
      ...run,
      folder: builderFolder,
      provider: "antigravity" as const,
      model: "gemini-4-neon",
      prompt: "FAKE:STALL Wait.",
    };
    const relay = builders.relay(options);
    await Effect.runPromise(relay.start(hold, () => {}));
    await waitUntil(() => builderPrompts("FAKE:STALL") === 1, 60_000, "the interrupted Builder to start");
    const restarted = builders.relay(options);
    await Effect.runPromise(restarted.load());
    const restored: string[] = [];
    const recover = () =>
      restarted.recoverInterrupted(({ agentId, recovery }) =>
        Effect.sync(() => {
          assert.equal(agentId, run.agentId);
          assert.equal(recovery.handoff, run.prompt);
          restored.push(recovery.card.id);
        }),
      );
    await Effect.runPromise(recover());
    await Effect.runPromise(recover());
    assert.deepEqual(restored, [run.runId]);
    assert.equal(builderPrompts("FAKE:STALL"), 1, "Unverified work must not relaunch");
    relay.dispose();
  });

  await step("Keep the Builder checkpoint until its report is saved", async () => {
    const run = started.at(-1);
    assert.ok(run?.recovery);
    const reporting = await Effect.runPromise(Deferred.make<void>());
    const allowReport = await Effect.runPromise(Deferred.make<void>());
    const finalized = await Effect.runPromise(Deferred.make<void>());
    const relay = builders.relay({
      path: join(userData, "coder.json"),
      finished: () => {
        Effect.runSync(Deferred.succeed(finalized, undefined));
      },
    });
    const quick = { ...run, folder: builderFolder, provider: "antigravity" as const, model: "gemini-4-neon" };
    await Effect.runPromise(
      relay.start(quick, () =>
        Deferred.succeed(reporting, undefined).pipe(Effect.andThen(Deferred.await(allowReport))),
      ),
    );
    try {
      await Effect.runPromise(Deferred.await(reporting));
      const stored = JSON.parse(readFileSync(join(userData, "marion-coder-recovery-v1.json"), "utf8"));
      assert.ok(stored.runs[run.runId]);
      assert.equal(
        relay.running().some(({ runId }) => runId === run.runId),
        true,
      );
    } finally {
      await Effect.runPromise(Deferred.succeed(allowReport, undefined));
    }
    await Effect.runPromise(Deferred.await(finalized));
    const stored = JSON.parse(readFileSync(join(userData, "marion-coder-recovery-v1.json"), "utf8"));
    assert.equal(stored.runs[run.runId], undefined);
  });

  await step("Concurrent Builder launches cannot spend the same reserve", async () => {
    const before = started.length;
    const first = await Effect.runPromise(Deferred.make<void>());
    const release = await Effect.runPromise(Deferred.make<void>());
    const hostWithDelayedStart: PersonalToolsHost = {
      ...host,
      coder: {
        ...host.coder,
        start: (run) =>
          Deferred.succeed(first, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(Effect.sync(() => void started.push(run))),
          ),
      },
    };
    const toolContext = context({ ownerFullAccess: true, answer: "accept", cards: [] });
    toolContext.readProviderReserve = (provider) =>
      Effect.succeed({ ...toolContext.providerState(provider), limited: started.length > before });
    const input = askCoder(workspace);
    const request = { ...input, arguments: { ...input.arguments, quota_fallbacks: ["gemini"] } };
    const one = Effect.runPromise(handlePersonalTool(request, hostWithDelayedStart, toolContext));
    await Effect.runPromise(Deferred.await(first));
    const two = Effect.runPromise(
      handlePersonalTool({ ...request, callId: "second-reserve-call" }, hostWithDelayedStart, toolContext),
    );
    await Effect.runPromise(Deferred.succeed(release, undefined));
    const results = await Promise.all([one, two]);
    assert.equal(results.filter((result) => result.success).length, 1);
    assert.equal(started.length, before + 1);
  });

  await step("Builder launch shares overlapping reservations and returns capacity at terminal exit", async () => {
    const ledger = new QuotaReservations();
    const scope = { provider: "claude", model: "claude-opus-5-5", accountId: null } as const;
    const resetsAt = Math.floor(Date.now() / 1_000) + 600;
    const read = (accountId: string | null, end = resetsAt) =>
      ledger.reading(
        { ...scope, accountId },
        {
          limits: [
            {
              id: "claude",
              primary: { usedPercent: 96, windowDurationMins: 60, resetsAt: end },
              secondary: null,
            },
          ],
        },
      );
    const reporter = read(null).reserve();
    assert.ok("lease" in reporter);
    assert.equal("lease" in read(null, resetsAt + 10).reserve(), false);
    const otherAccount = read("account-other").reserve();
    const nextWindow = read(null, resetsAt + 3_600).reserve();
    assert.ok("lease" in otherAccount);
    assert.ok("lease" in nextWindow);
    otherAccount.lease();
    nextWindow.lease();

    const toolContext = context({ ownerFullAccess: true, answer: "accept", cards: [] });
    toolContext.readQuota = () => Effect.succeed(read(null));
    const call = askCoder(workspace);
    const launches: Array<() => void> = [];
    let rejectLaunch = false;
    const scopedHost: PersonalToolsHost = {
      ...host,
      coder: {
        ...host.coder,
        start: (_run, _finished, _progress, terminal) => {
          if (rejectLaunch) return Effect.fail(new ToolOperationFailed({ cause: new Error("Fake launch rejected") }));
          return Effect.sync(() => {
            assert.ok(terminal);
            launches.push(terminal);
          });
        },
      },
    };
    assert.equal((await Effect.runPromise(handlePersonalTool(call, scopedHost, toolContext))).success, false);
    assert.equal(launches.length, 0);
    reporter.lease();
    assert.equal((await Effect.runPromise(handlePersonalTool(call, scopedHost, toolContext))).success, true);
    assert.equal("lease" in read(null).reserve(), false);
    launches[0]?.();
    const routine = read(null).reserve();
    assert.ok("lease" in routine);
    routine.lease();
    rejectLaunch = true;
    await assert.rejects(Effect.runPromise(handlePersonalTool({ ...call, callId: "reject" }, scopedHost, toolContext)));
    const afterRejection = read(null).reserve();
    assert.ok("lease" in afterRejection);
    afterRejection.lease();
  });

  await step("Reserve lost during approval tries only separately approved backups", async () => {
    const before = started.length;
    const cards: string[] = [];
    const toolContext = context({ ownerFullAccess: false, answer: "accept", cards });
    const input = askCoder(workspace);
    const request = {
      ...input,
      arguments: { ...input.arguments, prompt: "Review this change.", quota_fallbacks: ["gemini"] },
    };
    const scopedHost: PersonalToolsHost = {
      ...host,
      coder: { ...host.coder, folderApproved: () => false },
    };
    toolContext.readProviderReserve = (provider) =>
      Effect.succeed({
        status: { id: provider === "gemini" ? "antigravity" : provider, state: "available", message: null },
        limited: provider === "claude" && cards.length > 0,
        resetsAt: null,
      });
    toolContext.approve = (reason) =>
      Effect.sync(() => {
        cards.push(reason);
        return reason.includes("Gemini") ? "decline" : "accept";
      });
    const declined = await Effect.runPromise(handlePersonalTool(request, scopedHost, toolContext));
    assert.equal(declined.success, false);
    assert.match(cards[0] ?? "", /Claude/);
    assert.match(cards[1] ?? "", /Gemini/);
    assert.equal(started.length, before);

    cards.length = 0;
    toolContext.approve = (reason) =>
      Effect.sync(() => {
        cards.push(reason);
        return "accept";
      });
    const result = await Effect.runPromise(handlePersonalTool(request, scopedHost, toolContext));
    assert.equal(result.success, true, resultText(result));
    assert.equal(cards.length, 2);
    assert.equal(started.length, before + 1);
    assert.equal(started.at(-1)?.provider, "gemini");

    cards.length = 0;
    const readReserve = toolContext.readProviderReserve;
    toolContext.readProviderReserve = (provider, model) =>
      readReserve(provider, model).pipe(
        Effect.map(
          (state) =>
            state && {
              ...state,
              limited: state.limited || provider === "gemini",
            },
        ),
      );
    const unavailable = await Effect.runPromise(handlePersonalTool(request, scopedHost, toolContext));
    assert.equal(unavailable.success, false);
    assert.equal(cards.length, 1);
    assert.equal(started.length, before + 1);
  });

  await step("A parked request survives restart and concurrent wakes launch once after fresh approval", async () => {
    const cards: string[] = [];
    const options = { path: join(userData, "parked-coder.json") };
    const first = builders.relay(options);
    await Effect.runPromise(first.load());
    await Effect.runPromise(first.approveFolder(agent.id, workspace));
    const ctx = context({ ownerFullAccess: false, answer: "accept", cards });
    const reset = Date.now() + 100;
    let limited = true;
    let signedOut = false;
    ctx.providerState = (provider) => ({
      status: {
        id: provider === "gemini" ? "antigravity" : provider,
        state: signedOut ? "sign-in-required" : "available",
        message: null,
      },
      limited,
      resetsAt: limited ? reset : null,
    });
    ctx.readProviderReserve = (provider) => Effect.succeed(ctx.providerState(provider));
    const call = askCoder(workspace);
    const request = { ...call, arguments: { ...call.arguments, quota_fallbacks: ["gemini"] } };
    const before = await Effect.runPromise(handlePersonalTool(request, { ...host, coder: first }, ctx));
    const parked = JSON.parse(resultText(before));
    assert.equal(parked.status, "parked");
    assert.equal(parked.wakeAt, reset);
    assert.equal(cards.length, 0);
    first.dispose();
    const claudeTurns = () => builders.fakeLog().filter((entry) => entry.fake === "claude" && entry.prompt).length;
    const turnsBefore = claudeTurns();
    const launches = () => claudeTurns() - turnsBefore;
    let wakes = 0;
    const woke = await Effect.runPromise(Deferred.make<void>());
    const waking = await Effect.runPromise(Deferred.make<void>());
    const releaseWake = await Effect.runPromise(Deferred.make<void>());
    const completed = await Effect.runPromise(Deferred.make<void>());
    const restarted = builders.relay({
      ...options,
      finished: () => Effect.runSync(Deferred.succeed(completed, undefined)),
    });
    await Effect.runPromise(restarted.load());
    assert.equal(restarted.parked(agent.id, parked.runId)?.wakeAt, reset);
    assert.equal(restarted.folderApproved(agent.id, workspace), true);
    const resumed = { ...call, arguments: { resume_request_id: parked.runId } };
    const resumedHost = { ...host, coder: restarted };
    try {
      restarted.waiting.start(() =>
        Effect.gen(function* () {
          wakes += 1;
          yield* Deferred.succeed(waking, undefined);
          yield* Deferred.await(releaseWake);
          limited = false;
          const result = yield* handlePersonalTool(resumed, resumedHost, ctx).pipe(
            Effect.mapError((failure) => new ToolOperationFailed({ cause: failure })),
          );
          assert.equal(JSON.parse(resultText(result)).status, "started");
          yield* Deferred.succeed(woke, undefined);
          return { status: "discarded" } as const;
        }),
      );
      await Effect.runPromise(Deferred.await(waking).pipe(Effect.timeout("5 seconds")));
      const concurrent = [Effect.runPromise(restarted.waiting.sweep()), Effect.runPromise(restarted.waiting.sweep())];
      await Effect.runPromise(Deferred.succeed(releaseWake, undefined));
      await Effect.runPromise(Deferred.await(woke).pipe(Effect.timeout("5 seconds")));
      await Promise.all(concurrent);
      await Effect.runPromise(Deferred.await(completed));
      assert.equal(wakes, 1);
      assert.equal(launches(), 1);
      assert.match(cards[0] ?? "", /Claude Code/);
      assert.equal(
        await Effect.runPromise(handlePersonalTool(resumed, resumedHost, ctx)).then((result) => result.success),
        false,
      );
      assert.equal(restarted.parked(agent.id, parked.runId), undefined);

      const declinedRunId = "0123456789abcdef";
      await Effect.runPromise(
        restarted.park({
          agentId: agent.id,
          runId: declinedRunId,
          wakeAt: null,
          wakeStopped: "completed",
          generation: 1,
          request: { provider: "claude", folder: workspace, prompt: "Review the output." },
        }),
      );
      ctx.approve = () => Effect.succeed("decline");
      const declined = { ...resumed, arguments: { resume_request_id: declinedRunId } };
      const refusal = await Effect.runPromise(handlePersonalTool(declined, resumedHost, ctx));
      assert.match(resultText(refusal), /did not approve/);
      assert.equal(restarted.parked(agent.id, declinedRunId), undefined);
      await Effect.runPromise(restarted.waiting.sweep(Date.now() + 60 * 60_000));
      assert.equal((await Effect.runPromise(handlePersonalTool(declined, resumedHost, ctx))).success, false);
      assert.equal(wakes, 1);
      assert.equal(launches(), 1);

      signedOut = true;
      limited = true;
      const unavailable = await Effect.runPromise(
        handlePersonalTool({ ...request, callId: "signed-out" }, resumedHost, ctx),
      );
      assert.equal(unavailable.success, false);
      assert.match(resultText(unavailable), /signed out/);
    } finally {
      restarted.dispose();
    }
  });

  await step("A late Builder limit survives restart and continues only verified unfinished work once", async () => {
    const state = join(userData, "late-quota");
    const folder = join(workspace, "late-quota-project");
    mkdirSync(folder, { recursive: true });
    mkdirSync(state, { recursive: true });
    const completedPath = join(folder, "completed.txt");
    const outputPath = join(folder, "remaining.txt");
    const completed = "first change\n";
    const originalPrompt = `FAKE:LIMIT:${completedPath} Write the first change, then write the remaining result.`;
    const remaining = `EDIT ${outputPath} Write the result to remaining.txt.`;
    const waitForStop = async (relay: CoderRelay) => {
      for (let n = 0; n < 3_000 && relay.running().length > 0; n += 1) {
        await new Promise((done) => setTimeout(done, 10));
      }
      assert.equal(relay.running().length, 0);
    };
    const claudeTurns = () => builders.fakeLog().filter((entry) => entry.fake === "claude" && entry.prompt).length;
    const codexTurns = () =>
      builders.fakeLog().filter((entry) => entry.fake === "codex" && entry.method === "turn/start");
    const codexThreads = () =>
      builders.fakeLog().filter((entry) => entry.fake === "codex" && entry.method === "thread/start").length;
    const claudeBefore = claudeTurns();
    const codexBefore = codexTurns().length;
    const threadsBefore = codexThreads();
    const launches = () => claudeTurns() - claudeBefore + codexTurns().length - codexBefore;
    const options = { path: join(state, "folders.json") };
    const relay = builders.relay(options);
    const toolContext = context({ ownerFullAccess: true, answer: "accept", cards: [] });
    toolContext.providerState = (provider) => ({
      status: { id: provider === "gemini" ? "antigravity" : provider, state: "available", message: null },
      limited: false,
      resetsAt: null,
    });
    const ledger = new QuotaReservations();
    let quotaReadable = true;
    toolContext.readQuota = (provider, model) =>
      Effect.succeed(
        ledger.reading(
          { provider: provider === "gemini" ? "antigravity" : provider, model, accountId: null },
          {
            limits: quotaReadable
              ? [
                  {
                    id: provider,
                    primary: { usedPercent: 10, resetsAt: 2_000_000_000, windowDurationMins: 300 },
                    secondary: null,
                  },
                ]
              : [],
          },
        ),
      );
    toolContext.settleCoderRun = () =>
      Effect.fail(new ToolOperationFailed({ cause: new Error("Fixture closed before report enqueue.") }));
    const start = askCoder(folder);
    const response = await Effect.runPromise(
      handlePersonalTool(
        { ...start, arguments: { ...start.arguments, prompt: originalPrompt, quota_fallbacks: ["codex"] } },
        { ...host, coder: relay },
        toolContext,
      ),
    );
    assert.equal(response.success, true);
    const runId = JSON.parse(resultText(response)).runId;
    assert.ok(typeof runId === "string");
    await waitForStop(relay);
    assert.equal(readFileSync(completedPath, "utf8"), completed);
    assert.equal(launches(), 1);
    assert.equal(claudeTurns() - claudeBefore, 1);
    assert.equal(relay.continuation(agent.id, runId), undefined);
    relay.dispose();

    const restarted = builders.relay(options);
    await Effect.runPromise(restarted.load());
    const reports: string[] = [];
    const recover = () =>
      restarted.recoverInterrupted(({ recovery }) =>
        Effect.sync(() => {
          assert.equal(recovery.card.id, runId);
          assert.ok(recovery.completion);
          reports.push(recovery.completion.text);
        }),
      );
    try {
      await Effect.runPromise(recover());
      await Effect.runPromise(recover());
      assert.equal(reports.length, 1);
      assert.match(reports[0] ?? "", /continue_run_id/);
      assert.deepEqual(
        restarted.continuation(agent.id, runId)?.routes.map(({ provider }) => provider),
        ["claude", "codex"],
      );
      toolContext.settleCoderRun = () => Effect.void;
      const proposal = {
        ...start,
        callId: "review",
        arguments: {
          continue_run_id: runId,
          provider: "codex",
          observed_file: {
            path: "completed.txt",
            sha256: createHash("sha256").update(readFileSync(completedPath)).digest("hex"),
          },
          completed_work: "The first change is present in completed.txt.",
          remaining_work: remaining,
        },
      };
      const call = (arguments_: unknown, callId = proposal.callId) =>
        Effect.runPromise(
          handlePersonalTool(
            { ...proposal, callId, arguments: arguments_ },
            { ...host, coder: restarted },
            toolContext,
          ),
        );
      let approvals = 0;
      toolContext.approve = (reason, reconciliation) =>
        Effect.sync(() => {
          approvals += 1;
          assert.equal(reconciliation, true);
          assert.match(reason, /first change is present/);
          assert.match(reason, /Write the result to remaining\.txt/);
          return "decline" as const;
        });
      assert.equal((await call({ ...proposal.arguments, provider: "gemini" })).success, false);
      assert.equal(
        (await call({ ...proposal.arguments, observed_file: { path: "completed.txt", sha256: "0".repeat(64) } }))
          .success,
        false,
      );
      quotaReadable = false;
      assert.equal((await call(proposal.arguments)).success, false);
      quotaReadable = true;
      assert.equal(approvals, 0);
      assert.equal((await call(proposal.arguments)).success, false);
      assert.equal(approvals, 1);
      assert.equal(launches(), 1);

      toolContext.approve = (_, reconciliation) =>
        Effect.sync(() => {
          assert.equal(reconciliation, true);
          appendFileSync(completedPath, "changed after review\n");
          return "accept" as const;
        });
      assert.match(resultText(await call(proposal.arguments)), /reviewed file changed/i);
      assert.equal(launches(), 1);
      writeFileSync(completedPath, completed);
      let folderAllowed = true;
      toolContext.continuationFolderAllowed = () => folderAllowed;
      toolContext.approve = () =>
        Effect.sync(() => {
          folderAllowed = false;
          return "accept" as const;
        });
      assert.match(resultText(await call(proposal.arguments)), /folder changed/);
      assert.equal(launches(), 1);
      folderAllowed = true;
      toolContext.approve = (_, reconciliation) =>
        Effect.sync(() => {
          assert.equal(reconciliation, true);
          return "accept" as const;
        });
      const attempts = await Promise.all([call(proposal.arguments, "one"), call(proposal.arguments, "two")]);
      assert.equal(attempts.filter(({ success }) => success).length, 1);
      await waitForStop(restarted);
      assert.equal(launches(), 2);
      const resumed = codexTurns().at(-1);
      assert.match(resumed?.prompt ?? "", /Write the result to remaining\.txt/);
      assert.ok(!(resumed?.prompt ?? "").includes(originalPrompt));
      assert.equal(codexThreads() - threadsBefore, 1);
      assert.equal(readFileSync(completedPath, "utf8"), completed);
      assert.equal(readFileSync(outputPath, "utf8"), "remaining change\n");
      assert.equal(restarted.continuation(agent.id, runId), undefined);
      const fresh = builders.relay(options);
      await Effect.runPromise(fresh.load());
      assert.equal(fresh.continuation(agent.id, runId), undefined);
      fresh.dispose();
    } finally {
      restarted.dispose();
    }
  });

  report.passed = true;
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await builders.dispose();
  await rm(root, { recursive: true, force: true });
}

process.stdout.write(`Report: ${join(OUT, "report.json")}\n`);
