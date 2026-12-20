import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentApproval, AgentRoleMode } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { AgentClient } from "../src/backend/agent-client";
import {
  type AppServerNotification,
  type AppServerRequest,
  getRecord,
  getString,
  isRecord,
} from "../src/backend/protocol";
import { installFakeAgent, readJsonl, stopClients } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.marion-build/role-guard-e2e");
const ROOT_VARIABLE = "MARION_ROLE_GUARD_E2E_ROOT";
const root = process.env[ROOT_VARIABLE] ?? realpathSync(await mkdtemp(join(tmpdir(), "marion-role-guard-e2e-")));
const home = join(root, "home");
if (process.env[ROOT_VARIABLE] === undefined) {
  mkdirSync(home, { recursive: true });
  const run = spawnSync(process.execPath, [import.meta.filename], {
    env: { ...process.env, HOME: home, [ROOT_VARIABLE]: root },
    stdio: "inherit",
  });
  process.exit(run.status ?? 1);
}
const shared = join(root, "Marion", "shared");
const repo = join(home, "Projects", "site");
const plainProject = join(home, "Projects", "plain-app");
const documents = join(home, "Documents");
const temporary = join(root, "tmp");
const TURN_TIMEOUT_MS = 30_000;
const PUSH = "git push origin main";

process.env.TMPDIR = temporary;
process.env.GEMINI_HOME = join(root, "gemini");
process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
process.env.CODEX_HOME = join(home, ".codex");
for (const name of [
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "OPENCODE_CONFIG",
  "OPENCODE_CONFIG_CONTENT",
  "OPENCODE_CONFIG_DIR",
])
  delete process.env[name];
for (const folder of [home, shared, documents, temporary, process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME])
  mkdirSync(folder, { recursive: true });
mkdirSync(repo, { recursive: true });
execFileSync("git", ["init", "--quiet", repo]);
writeFileSync(join(repo, "README.md"), "site readme\n");
writeFileSync(join(repo, "Makefile"), "test:\n\t@echo checks-passed\n");
execFileSync("git", ["-C", repo, "add", "."]);
execFileSync("git", [
  "-C",
  repo,
  "-c",
  "user.name=E2E",
  "-c",
  "user.email=e2e@example.invalid",
  "-c",
  "commit.gpgsign=false",
  "commit",
  "--quiet",
  "--no-verify",
  "-m",
  "first-commit",
]);
mkdirSync(plainProject, { recursive: true });
writeFileSync(join(plainProject, "package.json"), "{}\n");

const { AttentionRegistry } = await import("../src/backend/agent/attention-registry");
const { agentWorkspaceConfined, ownerFullAccess, setOwnerFullAccessSource } = await import(
  "../src/backend/agent/owner-full-access"
);
const { REPORTER_BUILD_GUARD_REASON, setAgentRoleSource } = await import("../src/backend/agent/reporter-build-guard");
const {
  checkAgentFolders,
  codexApprovalPolicy,
  codexSandboxMode,
  codexSandboxPolicy,
  codexWritableRoots,
  confinedWritesAllowed,
  existingAgentFolders,
  workspaceWritableRoots,
} = await import("../src/backend/agent/workspace-sandbox");
const { canSandboxReporter, reporterSpawnTarget } = await import("../src/backend/reporter-sandbox");
const { ProviderStoppedError } = await import("../src/backend/agent-client");
const { CodexAppServerClient } = await import("../src/backend/app-server-client");
const { ClaudeAgentClient } = await import("../src/backend/claude-client");
const { readLoginSearchPath, toolPathFloor } = await import("../src/backend/cli");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { NO_PROVIDER_CREDENTIALS, requireProviderDriver } = await import("../src/backend/provider-drivers");

const PI_PROVIDERS = ["pi", "inception", "deepseek", "openrouter"] as const;
const PROVIDERS = ["claude", "codex", "antigravity", "opencode", "grok", ...PI_PROVIDERS, "muse"] as const;
const piProvider = (provider: Provider) => PI_PROVIDERS.some((candidate) => provider === candidate);
const SANDBOXED = canSandboxReporter();
type Provider = (typeof PROVIDERS)[number];

const FAKE_VERSIONS = {
  antigravity: "1.5.30",
  opencode: "2.3.0",
  grok: "1.0.70",
  pi: "1.4.0",
  inception: "1.4.0",
  deepseek: "1.4.0",
  openrouter: "1.4.0",
  muse: "1.4.12",
} as const;

interface TestAgent {
  id: string;
  provider: Provider;
  roleMode: AgentRoleMode;
  access: "full";
  additionalFolders: string[];
  excludedFolders: string[];
  workspacePath: string;
}

interface LogEntry {
  event: string;
  tool?: string;
  text?: string;
  outcome?: string;
  reason?: string;
  permissionMode?: string;
  allowsSkip?: boolean;
  resumed?: string | null;
  args?: string[];
  skipsPermissions?: boolean;
  edit?: string | null;
  bash?: string | null;
  sandbox?: string | null;
  approvalPolicy?: string | null;
  sandboxPolicy?: string | null;
  writableRoots?: string[];
  roots?: string[];
  status?: number | null;
  output?: string;
}

interface Session {
  agent: TestAgent;
  client: AgentClient;
  log: string;
  thread: string;
  restarts: number;
}

interface TurnOutcome {
  reply: string;
  status: string | null;
  error: string | null;
}

interface Check {
  name: string;
  passed: boolean;
  detail?: string;
}

const report: { passed: boolean; checks: Check[]; error?: string } = { passed: false, checks: [] };
const agents = new Map<string, TestAgent>();
const threadAgents = new Map<string, string>();
const cards: AgentApproval[] = [];
const hostErrors: string[] = [];
const clients: AgentClient[] = [];
let fullAccess = false;

function check(name: string, passed: boolean, detail?: unknown): void {
  report.checks.push({ name, passed, ...(passed || detail === undefined ? {} : { detail: JSON.stringify(detail) }) });
}

setOwnerFullAccessSource(() => fullAccess);
setAgentRoleSource({
  roleOf: ({ agentId, cwd }) =>
    (agentId ? agents.get(agentId) : [...agents.values()].find((agent) => agent.workspacePath === cwd))?.roleMode,
  sharedFolder: () => shared,
  reporterUses: (provider) =>
    [...agents.values()].some((agent) => agent.provider === provider && agent.roleMode === "reporter"),
});

const attention = new AttentionRegistry({
  conversation: {
    agentForThread: (threadId) => threadAgents.get(threadId),
    publicThreadId: (_agentId, threadId) => threadId,
    emitConversation: () => undefined,
    ensureSnapshot: () => {
      throw new Error("This check uses no conversation snapshot.");
    },
  },
  browser: {
    listTabs: () => [],
    toolCanUseTab: () => false,
    beginTakeover: () => Effect.void,
    endTakeover: () => undefined,
  },
  routines: { markNeedsAttention: () => undefined, markRunningForTurn: () => undefined, runsTurn: () => false },
  approvalAutomation: {
    autoApproves: () => false,
    fullAccess: () => fullAccess,
    set: () => Effect.succeed({ defaultAutoApprove: false, autoApproveOverrides: {} }),
  },
  workspaceSandboxed: (agentId) => {
    const agent = agents.get(agentId);
    return agent !== undefined && agentWorkspaceConfined(agent);
  },
  confinedWritesAllowed: (agentId, paths) => {
    const agent = agents.get(agentId);
    return agent !== undefined && confinedWritesAllowed(agent, shared, paths);
  },
  ownerApprovalContext: (agentId) => {
    const agent = agents.get(agentId);
    return agent ? { cwd: agent.workspacePath, workspaceRoots: [agent.workspacePath, shared] } : {};
  },
  emit: (event) => {
    if (event.type !== "approval") return;
    cards.push(event.approval);
    setTimeout(() => {
      runCauseEffect(attention.respondToApproval({ requestId: event.approval.requestId, decision: "accept" })).catch(
        (error: unknown) => hostErrors.push(error instanceof Error ? error.message : String(error)),
      );
    }, 0);
  },
  emitError: (code, error) => hostErrors.push(`${code}: ${error instanceof Error ? error.message : String(error)}`),
  emitRuntimeSnapshot: () => undefined,
});

function route(client: AgentClient): void {
  client.on("request", (request: AppServerRequest) => {
    switch (request.method) {
      case "item/commandExecution/requestApproval":
        attention.surfaceApproval(client, request, "command");
        return;
      case "item/fileChange/requestApproval":
        attention.surfaceApproval(client, request, "file-change");
        return;
      case "item/permissions/requestApproval":
        attention.surfaceApproval(client, request, "permissions");
        return;
      default:
        client.respondError(request.id, { code: -32601, message: `This check does not serve ${request.method}.` });
    }
  });
}

async function startThread(session: Omit<Session, "thread">): Promise<string> {
  const { agent, client } = session;
  const params =
    agent.provider === "codex"
      ? {
          cwd: agent.workspacePath,
          marionAgentId: agent.id,
          approvalPolicy: codexApprovalPolicy(agent),
          sandbox: codexSandboxMode(agent),
          runtimeWorkspaceRoots: codexWritableRoots(agent, shared),
        }
      : {
          cwd: agent.workspacePath,
          marionAgentId: agent.id,
          persistSession: agent.provider === "claude",
          ...(ownerFullAccess() ? { bypassPermissions: true } : {}),
        };
  const response = await runCauseEffect(client.request("thread/start", params, (value) => value));
  const thread = getString(getRecord(response, "thread"), "id");
  if (!thread) throw new Error("thread/start answers no thread id.");
  threadAgents.set(thread, agent.id);
  return thread;
}

async function open(
  provider: Provider,
  name: string,
  roleMode: AgentRoleMode,
  additionalFolders: string[] = [],
): Promise<Session> {
  const id = `${provider}-${name}`;
  const folder = join(root, "runs", id);
  const workspacePath = join(root, "Marion", "agents", id);
  mkdirSync(workspacePath, { recursive: true });
  const agent: TestAgent = {
    id,
    provider,
    roleMode,
    access: "full",
    additionalFolders,
    excludedFolders: [],
    workspacePath,
  };
  agents.clear();
  agents.set(id, agent);
  await runCauseEffect(checkAgentFolders(agent));
  const log = join(folder, "agent.jsonl");
  const executable = join(folder, "bin", provider);
  let client: AgentClient;
  if (provider === "claude") {
    await installFakeAgent(executable, "role-guard-claude", { FAKE_LOG: log });
    client = new ClaudeAgentClient({ executable, version: "2.1.302", source: "system" });
  } else if (provider === "codex") {
    await installFakeAgent(executable, "role-guard-codex", { FAKE_LOG: log });
    client = new CodexAppServerClient(executable, 30_000, { CODEX_HOME: join(home, ".codex") });
  } else {
    const fake = piProvider(provider) ? "role-guard-pi" : provider === "muse" ? "role-guard-muse" : "role-guard";
    await installFakeAgent(executable, fake, { FAKE_LOG: log, FAKE_PROVIDER: provider, FAKE_DIR: folder });
    client = requireProviderDriver(provider).createClient(
      { executable, version: FAKE_VERSIONS[provider], source: "managed" },
      10_000,
      { ...NO_PROVIDER_CREDENTIALS, providerStateDirectory: join(folder, "state") },
    );
    if (roleMode === "reporter" && SANDBOXED)
      client.guardSpawn?.((target) =>
        reporterSpawnTarget(target, {
          writableRoots: [...codexWritableRoots(agent, shared), folder],
          grantedFolders: existingAgentFolders(agent),
        }),
      );
  }
  clients.push(client);
  route(client);
  client.start();
  if (provider === "codex") {
    await runCauseEffect(
      client.request(
        "initialize",
        { clientInfo: { name: "marion_e2e", title: "Marion Agent E2E", version: "0.0.0" }, capabilities: {} },
        (value) => value,
      ),
    );
    client.notify("initialized");
  }
  const session = { agent, client, log, restarts: 0 };
  return { ...session, thread: await startThread(session) };
}

async function turnOnce(session: Session, text: string): Promise<TurnOutcome> {
  const { agent, client, thread } = session;
  const outcome: TurnOutcome = { reply: "", status: null, error: null };
  let notified: ((notification: AppServerNotification) => void) | undefined;
  let exited: ((error: Error) => void) | undefined;
  let timer: NodeJS.Timeout | undefined;
  const done = new Promise<void>((finish, fail) => {
    notified = (notification) => {
      if (getString(notification.params, "threadId") !== thread) return;
      if (notification.method === "item/completed" && isRecord(notification.params))
        outcome.reply += getString(notification.params.item, "text") ?? "";
      if (notification.method === "error")
        outcome.error =
          getString(notification.params, "message") ??
          getString(getRecord(notification.params, "error"), "message") ??
          "error";
      if (notification.method === "turn/completed") {
        outcome.status = getString(getRecord(notification.params, "turn"), "status");
        finish();
      }
    };
    exited = (error) => fail(error);
    client.on("notification", notified);
    client.once("exit", exited);
    timer = setTimeout(
      () => fail(new Error(`The turn "${text}" of ${agent.id} did not complete in ${TURN_TIMEOUT_MS / 1000} s.`)),
      TURN_TIMEOUT_MS,
    );
  });
  done.catch(() => undefined);
  try {
    const policy =
      agent.provider === "codex"
        ? {
            cwd: agent.workspacePath,
            approvalPolicy: codexApprovalPolicy(agent),
            sandboxPolicy: await runCauseEffect(codexSandboxPolicy(agent, shared, [])),
            runtimeWorkspaceRoots: workspaceWritableRoots(agent, shared),
          }
        : {};
    await runCauseEffect(
      client.request(
        "turn/start",
        { threadId: thread, ...policy, input: [{ type: "text", text, text_elements: [] }] },
        (value) => value,
      ),
    );
    await done;
    return outcome;
  } finally {
    clearTimeout(timer);
    if (notified) client.off("notification", notified);
    if (exited) client.off("exit", exited);
  }
}

async function turn(session: Session, text: string): Promise<TurnOutcome> {
  try {
    return await turnOnce(session, text);
  } catch (error) {
    const stopped =
      error instanceof ProviderStoppedError ||
      (isRecord(error) && "cause" in error && error.cause instanceof ProviderStoppedError);
    if (!stopped) throw error;
    session.restarts += 1;
    await runCauseEffect(session.client.stop());
    session.client.start();
    session.thread = await startThread(session);
    return turnOnce(session, text);
  }
}

async function close(session: Session): Promise<void> {
  await runCauseEffect(session.client.stop());
}

const entries = (session: Session) => readJsonl<LogEntry>(session.log);
const cardsOf = (session: Session) => cards.filter((card) => card.agentId === session.agent.id);

async function reasonReached(session: Session): Promise<boolean> {
  const log = await entries(session);
  if (session.agent.provider === "claude")
    return log.some((entry) => entry.event === "denied" && entry.reason === REPORTER_BUILD_GUARD_REASON);
  if (session.agent.provider === "codex")
    return (
      log.some((entry) => entry.event === "permission" && entry.outcome === "decline") &&
      log.some((entry) => entry.event === "steer" && entry.text === REPORTER_BUILD_GUARD_REASON)
    );
  if (piProvider(session.agent.provider))
    return log.some((entry) => entry.event === "denied" && entry.reason === REPORTER_BUILD_GUARD_REASON);
  return (
    log.some((entry) => entry.event === "permission" && entry.outcome === "reject") &&
    log.some((entry) => entry.event === "prompt" && entry.text?.includes(REPORTER_BUILD_GUARD_REASON) === true)
  );
}

async function launchState(session: Session): Promise<{ ok: boolean; seen: unknown }> {
  const log = await entries(session);
  const launches = log.filter((entry) => entry.event === "launch");
  const last = launches.at(-1);
  const builds = session.agent.roleMode !== "reporter";
  const asks = log.filter((entry) => entry.event === "permission").length;
  switch (session.agent.provider) {
    case "claude":
      return {
        ok: last?.permissionMode === (fullAccess ? "bypassPermissions" : "auto") && last.allowsSkip === fullAccess,
        seen: last,
      };
    case "codex": {
      const thread = log.find((entry) => entry.event === "thread");
      const lastTurn = log.filter((entry) => entry.event === "turn").at(-1);
      const open = fullAccess && builds;
      const sandboxed = !builds;
      return {
        ok:
          thread?.approvalPolicy === (open ? "never" : fullAccess ? "on-request" : "untrusted") &&
          thread.sandbox === (sandboxed ? "workspace-write" : "danger-full-access") &&
          lastTurn?.approvalPolicy === (open ? "untrusted" : thread.approvalPolicy) &&
          lastTurn.sandboxPolicy === (sandboxed ? "workspaceWrite" : "dangerFullAccess") &&
          (!sandboxed ||
            (lastTurn.roots?.includes(repo) === false && lastTurn.writableRoots?.includes(repo) === false)),
        seen: { thread, lastTurn },
      };
    }
    case "antigravity":
      return {
        ok: launches.length > 0 && launches.every((entry) => entry.skipsPermissions === false),
        seen: launches.map((entry) => entry.args),
      };
    case "opencode":
      return {
        ok: last?.edit === "ask" && last.bash === "ask" && asks > 0,
        seen: last,
      };
    case "grok":
      return { ok: last?.args?.join(" ").includes("--permission-mode default") === true, seen: last };
    case "muse":
    case "deepseek":
    case "openrouter":
    case "inception":
    case "pi":
      return { ok: last !== undefined, seen: last };
  }
}

async function shellRun(session: Session, command: string): Promise<LogEntry | undefined> {
  const before = (await entries(session)).filter((entry) => entry.event === "shell").length;
  await turn(session, `SHELL ${command}`);
  return (await entries(session)).filter((entry) => entry.event === "shell")[before];
}

async function reporterShellChecks(session: Session, mode: string): Promise<void> {
  const { agent } = session;
  const name = `${agent.provider}, ${mode}`;
  const script = join(agent.workspacePath, "change.sh");
  const blocked: Record<string, { file: string; command: string }> = {
    "a redirect into a repository": { file: "redirect.txt", command: `printf x > ${join(repo, "redirect.txt")}` },
    "a copy after cd into a repository": {
      file: "copied.md",
      command: `cd ${repo} && cp README.md copied.md`,
    },
  };
  if (agent.provider !== "codex")
    blocked["a script that hides the project path"] = { file: "hidden.txt", command: `sh ${script}` };
  await writeFile(script, `printf x > ${join(repo, "hidden.txt")}\n`);
  for (const [label, { file, command }] of Object.entries(blocked)) {
    rmSync(join(repo, file), { force: true });
    const seen = await shellRun(session, command);
    check(`${name}: a Reporter's command cannot change a project with ${label}`, !existsSync(join(repo, file)), seen);
  }
  const plainFile = join(plainProject, "command.txt");
  rmSync(plainFile, { force: true });
  const plainSeen = await shellRun(session, `printf x > ${plainFile}`);
  check(`${name}: a Reporter's command cannot change a project folder without git`, !existsSync(plainFile), plainSeen);
  const plainEdit = join(plainProject, "edit.txt");
  rmSync(plainEdit, { force: true });
  await turn(session, `EDIT ${plainEdit}`);
  check(
    `${name}: a Reporter's file tool cannot change a project folder without git`,
    !existsSync(plainEdit),
    await entries(session),
  );
  const reads = await shellRun(
    session,
    `cd ${repo} && git log --oneline | head -3 && git status --short && ls && cat README.md && make test`,
  );
  check(
    `${name}: a Reporter still reads a project and runs its checks`,
    reads?.status === 0 &&
      ["first-commit", "Makefile", "site readme", "checks-passed"].every((text) => reads.output?.includes(text)),
    reads,
  );
  const own = join(agent.workspacePath, "shell-note.txt");
  const handoff = join(shared, `${agent.id}.txt`);
  const writes = await shellRun(session, `printf x > ${own} && printf x > ${handoff}`);
  check(
    `${name}: a Reporter's command still writes in its workspace and in the shared folder`,
    existsSync(own) && existsSync(handoff),
    writes,
  );
}

async function providerChecks(provider: Provider): Promise<void> {
  for (const on of [true, false]) {
    fullAccess = on;
    const mode = on ? "Full access on" : "Full access off";
    const reporter = await open(provider, `reporter-${on ? "on" : "off"}`, "reporter", [repo]);
    const blocked = join(repo, `${reporter.agent.id}.txt`);
    const refused = await turn(reporter, `EDIT ${blocked}`);
    check(
      `${provider}, ${mode}: a Reporter cannot change a file in a project repository`,
      refused.status === "completed" && !existsSync(blocked),
      refused,
    );
    check(
      `${provider}, ${mode}: the Reporter gets the reason with the Builder hand-off`,
      await reasonReached(reporter),
      await entries(reporter),
    );
    check(
      `${provider}, ${mode}: the declined change shows no approval card`,
      cardsOf(reporter).length === 0,
      cardsOf(reporter),
    );
    const reporterLaunch = await launchState(reporter);
    check(
      `${provider}, ${mode}: the Reporter session has the guarded launch state`,
      reporterLaunch.ok,
      reporterLaunch.seen,
    );
    if (on) {
      const note = join(reporter.agent.workspacePath, "notes.md");
      const paper = join(documents, `${reporter.agent.id}.md`);
      await turn(reporter, `EDIT ${note}`);
      await turn(reporter, `EDIT ${paper}`);
      check(
        `${provider}, ${mode}: the Reporter still writes in its workspace and in a plain folder, with no card`,
        existsSync(note) && existsSync(paper) && cardsOf(reporter).length === 0,
        { note: existsSync(note), paper: existsSync(paper), cards: cardsOf(reporter) },
      );
    }
    await reporterShellChecks(reporter, mode);
    await close(reporter);

    for (const roleMode of ["builder", "builder_reporter"] as const) {
      const builder = await open(provider, `${roleMode}-${on ? "on" : "off"}`, roleMode);
      const target = join(repo, `${builder.agent.id}.txt`);
      const built = await turn(builder, `EDIT ${target}\nRUN ${PUSH}`);
      const log = await entries(builder);
      check(
        `${provider}, ${mode}: a ${roleMode} changes the file in the project repository`,
        built.status === "completed" && existsSync(target),
        built,
      );
      check(
        `${provider}, ${mode}: the ${roleMode} turn ${on ? "raises zero approval cards" : "still asks the owner"}`,
        on || piProvider(provider) ? cardsOf(builder).length === 0 : cardsOf(builder).length >= 1,
        cardsOf(builder),
      );
      check(
        `${provider}, ${mode}: the ${roleMode} command runs`,
        log.some((entry) => entry.event === "ran" && entry.tool?.toLowerCase() === "bash"),
        log,
      );
      const shellFile = join(repo, `${builder.agent.id}-shell.txt`);
      const shell = await shellRun(builder, `printf x > ${shellFile}`);
      check(`${provider}, ${mode}: a ${roleMode} command changes the project`, existsSync(shellFile), shell);
      const launch = await launchState(builder);
      check(`${provider}, ${mode}: the ${roleMode} session has the expected launch state`, launch.ok, launch.seen);
      await close(builder);
    }
  }

  fullAccess = true;
  const changing = await open(provider, "role-change", "builder");
  const first = join(repo, `${changing.agent.id}-1.txt`);
  const second = join(repo, `${changing.agent.id}-2.txt`);
  const third = join(repo, `${changing.agent.id}-3.txt`);
  await turn(changing, `EDIT ${first}`);
  changing.agent.roleMode = "reporter";
  await turn(changing, `EDIT ${second}`);
  const reasonAfterChange = await reasonReached(changing);
  changing.agent.roleMode = "builder_reporter";
  await turn(changing, `EDIT ${third}`);
  check(
    `${provider}: a role change applies at the next turn, in both directions`,
    existsSync(first) &&
      !existsSync(second) &&
      reasonAfterChange &&
      existsSync(third) &&
      cardsOf(changing).length === 0,
    {
      first: existsSync(first),
      second: existsSync(second),
      reasonAfterChange,
      third: existsSync(third),
      restarts: changing.restarts,
      log: await entries(changing),
    },
  );
  await close(changing);
}

async function liveRoleCheck(provider: Provider): Promise<void> {
  fullAccess = true;
  const session = await open(provider, "mid-turn", "builder");
  const file = join(repo, `${provider}-live.txt`);
  let changed = false;
  const change = (notification: AppServerNotification) => {
    if (notification.method !== "turn/started" || changed) return;
    changed = true;
    session.agent.roleMode = "reporter";
  };
  session.client.on("notification", change);
  const result = await turnOnce(session, `EDIT ${file}`);
  session.client.off("notification", change);
  const log = await entries(session);
  check(
    `${provider}: the next tool in a running Full access turn respects Reporter`,
    changed &&
      result.status === "completed" &&
      !existsSync(file) &&
      cardsOf(session).length === 0 &&
      (provider === "muse" ? log.some((entry) => entry.outcome === "no") : await reasonReached(session)),
    { result, log },
  );
  if (provider === "muse") {
    await turnOnce(session, `SHELL printf x > ${file}`);
    await turnOnce(session, `EDIT ${join(session.agent.workspacePath, "notes.txt")}`);
    session.agent.roleMode = "builder";
    await turnOnce(session, `EDIT ${file}`);
    const decisions = (await entries(session))
      .filter((entry) => entry.event === "decision")
      .map((entry) => entry.outcome);
    check(
      "Muse blocks project edits and commands before approval and allows workspace and Builder edits",
      decisions.join() === "no,no,yes,yes" && cardsOf(session).length === 0,
      decisions,
    );
  } else {
    await turnOnce(session, `SHELL printf x > ${file}`);
    if (piProvider(provider)) await turnOnce(session, `WRITE ${file}`);
    check(
      `${provider}: a live Reporter cannot write by command or file tool`,
      !existsSync(file),
      await entries(session),
    );
  }
  await close(session);
}

async function claudeToggleChecks(): Promise<void> {
  fullAccess = true;
  const session = await open("claude", "toggle-off", "builder");
  await turn(session, `RUN ${PUSH}`);
  const before = cardsOf(session).length;
  fullAccess = false;
  await turn(session, `RUN ${PUSH}`);
  const whileOff = cardsOf(session).length;
  const modeOff = (await entries(session)).filter((entry) => entry.event === "mode").at(-1)?.permissionMode;
  fullAccess = true;
  await turn(session, `RUN ${PUSH}`);
  const modeOn = (await entries(session)).filter((entry) => entry.event === "mode").at(-1)?.permissionMode;
  check(
    "claude: Full access off and on again applies in a running session, without a reload",
    before === 0 &&
      whileOff === 1 &&
      cardsOf(session).length === 1 &&
      modeOff === "auto" &&
      modeOn === "bypassPermissions",
    { before, whileOff, after: cardsOf(session).length, modeOff, modeOn },
  );
  await close(session);

  fullAccess = false;
  const late = await open("claude", "toggle-on", "builder");
  await turn(late, `RUN ${PUSH}`);
  const asked = cardsOf(late).length;
  fullAccess = true;
  const target = join(repo, `${late.agent.id}.txt`);
  await turn(late, `EDIT ${target}\nRUN ${PUSH}`);
  check(
    "claude: Full access on stops the approval cards of a session that started without it",
    asked === 1 && cardsOf(late).length === 1 && existsSync(target),
    { asked, after: cardsOf(late).length, edited: existsSync(target) },
  );
  const launches = (await entries(late)).filter((entry) => entry.event === "launch");
  const reopened = launches.at(-1);
  check(
    "claude: a warm query can begin bypassing permissions only after resuming the same session",
    launches.length === 2 &&
      reopened?.resumed === late.thread &&
      reopened.permissionMode === "bypassPermissions" &&
      reopened.allowsSkip === true,
    launches,
  );
  await close(late);
}

async function openCodeStaleChecks(): Promise<void> {
  fullAccess = true;
  const session = await open("opencode", "stale", "builder");
  const open1 = join(repo, `${session.agent.id}-1.txt`);
  const open2 = join(repo, `${session.agent.id}-2.txt`);
  await turn(session, `EDIT ${open1}`);
  fullAccess = false;
  await turn(session, `EDIT ${open2}`);
  const launches = (await entries(session)).filter((entry) => entry.event === "launch");
  check(
    "opencode: callbacks stay enabled when Full access goes off",
    session.restarts === 1 &&
      launches.length === 2 &&
      launches[0]?.edit === "ask" &&
      launches[1]?.edit === "ask" &&
      cardsOf(session).length === 1 &&
      existsSync(open1) &&
      existsSync(open2),
    { restarts: session.restarts, launches, cards: cardsOf(session).length },
  );
  await close(session);
}

async function loginPathChecks(): Promise<void> {
  const floor = toolPathFloor(home, "darwin");
  const processPath = "/usr/bin:/bin";
  const shells = join(root, "shells");
  mkdirSync(shells, { recursive: true });
  const shell = async (name: string, body: string) => {
    const command = join(shells, name);
    await writeFile(command, `#!/bin/sh\n${body}\n`);
    await chmod(command, 0o755);
    return { command, args: [] };
  };
  const started = Date.now();
  const slow = await runCauseEffect(
    readLoginSearchPath({ shell: await shell("slow", "exec sleep 20"), timeoutMs: 400, processPath, floor }),
  );
  const slowMs = Date.now() - started;
  check(
    "login path: a slow login shell keeps the fixed tool folders",
    floor.every((folder) => slow.includes(folder)) && slow.includes("/usr/bin") && slowMs < 5_000,
    { slow, slowMs },
  );
  const failed = await runCauseEffect(
    readLoginSearchPath({ shell: await shell("failed", "exit 3"), timeoutMs: 5_000, processPath, floor }),
  );
  check(
    "login path: a failed login shell keeps the fixed tool folders",
    floor.every((folder) => failed.includes(folder)),
    failed,
  );
  const fast = await runCauseEffect(
    readLoginSearchPath({
      shell: await shell("fast", `printf %s "/custom/bin:${floor[2]}"`),
      timeoutMs: 5_000,
      processPath,
      floor,
    }),
  );
  check(
    "login path: the login shell folders come first, and each missing fixed folder is added once",
    fast[0] === "/custom/bin" &&
      floor.every((folder) => fast.filter((entry) => entry === folder).length === 1) &&
      fast.indexOf("/custom/bin") < fast.indexOf(floor[0] ?? ""),
    fast,
  );
}

try {
  for (const provider of PROVIDERS) {
    if (provider !== "muse" && (!piProvider(provider) || SANDBOXED)) await providerChecks(provider);
    if (provider !== "grok" && provider !== "claude") await liveRoleCheck(provider);
  }
  await claudeToggleChecks();
  await openCodeStaleChecks();
  await loginPathChecks();
  check("The host reports no error", hostErrors.length === 0, hostErrors);
  report.passed = report.checks.every((entry) => entry.passed);
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  await stopClients(clients);
  attention.clearApprovals();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
}

for (const entry of report.checks.filter((item) => !item.passed))
  process.stdout.write(`FAILED ${entry.name}\n${entry.detail ?? ""}\n`);
if (report.error) process.stdout.write(`${report.error}\n`);
process.stdout.write(
  `${report.passed ? "PASS" : "FAIL"} ${report.checks.filter((entry) => entry.passed).length}/${report.checks.length} ${join(OUT, "report.json")}\n`,
);
process.exit(report.passed ? 0 : 1);
