import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import type { AgentSummary } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { developerInstructions } from "../src/backend/agent/developer-instructions";
import { githubCliInstalled } from "../src/backend/agent/github-cli";
import { setOwnerFullAccessSource } from "../src/backend/agent/owner-full-access";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { AgentService } from "../src/backend/agent-service";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { MarionDatabase } from "../src/backend/marion-database";
import { createAgentDefaultsPreferenceStore } from "../src/main/agent-defaults-preference-store";
import { ApprovalAutomation } from "../src/main/approval-automation-store";
import { FullAccessPreferenceStore } from "../src/main/full-access-preference-store";

const OUT = resolve(import.meta.dirname, "../.marion-build/full-access-pull-request-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-full-access-pr-"));
const userData = join(root, "user-data");
const home = join(root, "home");
mkdirSync(home, { recursive: true });
mkdirSync(userData, { recursive: true });

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const report: { passed: boolean; steps: Step[] } = { passed: false, steps: [] };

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

const unused = () => Effect.die(new Error("Not used by this check."));
const agentBrowser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Marion",
      GIT_AUTHOR_EMAIL: "marion@example.invalid",
      GIT_COMMITTER_NAME: "Marion",
      GIT_COMMITTER_EMAIL: "marion@example.invalid",
    },
  }).trim();
}

const agentDefaults = createAgentDefaultsPreferenceStore(join(userData, "marion-agent-defaults-v1.json"));
const database = new MarionDatabase(userData);
const store = new AgentStore(userData, home, database, () => agentDefaults.get());
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
let agents: AgentService | null = null;

try {
  await runCauseEffect(agentDefaults.load());
  await runCauseEffect(store.initialize());
  await runCauseEffect(mailbox.initialize());
  const fullAccess = new FullAccessPreferenceStore(join(userData, "marion-full-access-v1.json"));
  await runCauseEffect(fullAccess.load());
  const approvalFile = join(userData, "marion-approval-automation-v3.json");
  const approvals = new ApprovalAutomation({
    path: approvalFile,
    initial: { defaultAutoApprove: true, autoApproveOverrides: {} },
    knownAgentIds: () => store.list().map((agent) => agent.id),
    fullAccess: () => fullAccess.enabled(),
  });
  const service = new AgentService({ store, mailbox, browser: agentBrowser, approvalAutomation: approvals });
  agents = service;
  const agent = await runCauseEffect(
    service.createAgentProfile({ name: "Coder", description: "Coder", avatarSeed: "coder", avatarHue: null }),
  );
  const workspaceAgent: AgentSummary = { ...agent, access: "workspace" };

  await step("Full access is off by default and the agent keeps its own approval setting", async () => {
    assert.equal(fullAccess.enabled(), false);
    await runCauseEffect(approvals.set({ agentId: agent.id, autoApprove: false }));
    assert.equal(approvals.autoApproves(agent.id), false);
    return approvals.current();
  });

  await step("Turning it on approves for every agent and keeps the saved per-agent values", async () => {
    const savedBefore = readFileSync(approvalFile, "utf8");
    const changes: boolean[] = [];
    const unsubscribe = fullAccess.subscribe((preference) => changes.push(preference.enabled));
    await runCauseEffect(fullAccess.set({ enabled: true }));
    unsubscribe();
    assert.deepEqual(changes, [true]);
    assert.equal(approvals.autoApproves(agent.id), true);
    assert.equal(approvals.savedAutoApproves(agent.id), false);
    assert.equal(readFileSync(approvalFile, "utf8"), savedBefore, "The per-agent file does not change.");
    const file = JSON.parse(readFileSync(join(userData, "marion-full-access-v1.json"), "utf8"));
    assert.deepEqual(file, { version: 1, enabled: true });
    return file;
  });

  await step("A workspace-only agent is told it has full access while the switch is on", async () => {
    const prompt = () =>
      developerInstructions(workspaceAgent, store.sharedRoot, [], store.automationRoot, store.agentDefaults());
    assert.ok(prompt().includes("You have full local computer"));
    setOwnerFullAccessSource(() => false);
    assert.ok(!prompt().includes("You have full local computer"));
    setOwnerFullAccessSource(() => approvals.fullAccess());
    return "ok";
  });

  await step("Turning it off restores the previous per-agent setting exactly", async () => {
    await runCauseEffect(fullAccess.set({ enabled: false }));
    assert.equal(approvals.autoApproves(agent.id), false);
    const reloaded = new FullAccessPreferenceStore(join(userData, "marion-full-access-v1.json"));
    await runCauseEffect(reloaded.load());
    assert.equal(reloaded.enabled(), false);
    return approvals.current();
  });

  await step("Agents get the pull request steps only when GitHub or gh is there", async () => {
    const prompt = (via: "connector" | "gh" | null) =>
      developerInstructions(agent, store.sharedRoot, [], store.automationRoot, store.agentDefaults(), {
        githubPullRequests: via,
      });
    assert.ok(prompt("connector").includes("create_pull_request tool of your GitHub MCP server"));
    assert.ok(prompt("gh").includes("gh pr create --base"));
    assert.ok(!prompt(null).includes("To open a pull request"));
    return "ok";
  });

  await step("gh on the search path is found", async () => {
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    const gh = join(bin, process.platform === "win32" ? "gh.exe" : "gh");
    writeFileSync(gh, "#!/bin/sh\nexit 0\n");
    chmodSync(gh, 0o755);
    process.env.PATH = [bin, process.env.PATH ?? ""].join(delimiter);
    assert.equal(await Effect.runPromise(githubCliInstalled()), true);
    return gh;
  });

  await step("The git steps of the instruction push a new branch to the remote", async () => {
    const origin = join(root, "origin.git");
    const clone = join(root, "clone");
    git(root, "init", "--bare", "--initial-branch=main", origin);
    git(root, "clone", origin, clone);
    writeFileSync(join(clone, "README.md"), "start\n");
    git(clone, "add", "README.md");
    git(clone, "commit", "-m", "Start");
    git(clone, "push", "origin", "HEAD:main");
    git(clone, "switch", "-c", "marion/fix-readme");
    writeFileSync(join(clone, "README.md"), "fixed\n");
    git(clone, "commit", "-am", "Fix the README");
    git(clone, "push", "-u", "origin", "marion/fix-readme");
    const branches = git(origin, "branch", "--list");
    assert.ok(branches.includes("marion/fix-readme"));
    assert.equal(git(origin, "rev-parse", "main") === git(origin, "rev-parse", "marion/fix-readme"), false);
    return branches;
  });

  report.passed = true;
} catch (error) {
  process.exitCode = 1;
  if (!report.steps.some((entry) => !entry.passed))
    report.steps.push({ name: "setup", passed: false, error: error instanceof Error ? error.message : String(error) });
} finally {
  if (agents) await runCauseEffect(agents.stop()).catch(() => undefined);
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify({ passed: report.passed, steps: report.steps.length })}\n`);
}
