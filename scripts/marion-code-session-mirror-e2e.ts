import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import type { CoderProcessRunner } from "../src/main/coder-cli";
import { CoderRelay } from "../src/main/coder-relay";
import { MarionCodeService, resolveMarionCodeServerEntry } from "../src/main/marion-code/marion-code-service";
import {
  MarionCodeSessionMirror,
  OBSERVED_SESSIONS_PATH,
  observedSessionTitle,
} from "../src/main/marion-code/marion-code-session-mirror";

const ROOT = resolve(import.meta.dirname, "..");
const REPORT_PATH = join(ROOT, ".marion-build", "marion-code-session-mirror-e2e-report.json");
const SCRATCH_PREFIX = "--scratch=";
const SESSION_ID = "6f0c2b8e-3d4a-4e5f-9a1b-2c3d4e5f6a7b";
const WAIT_LIMIT_MS = 60_000;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function scratchRoot(): string {
  const argument = process.argv.find((arg) => arg.startsWith(SCRATCH_PREFIX));
  const parent = argument ? resolve(argument.slice(SCRATCH_PREFIX.length)) : tmpdir();
  mkdirSync(parent, { recursive: true });
  return realpathSync(mkdtempSync(join(parent, "mirror-e2e-")));
}

function deferred<T = void>() {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    settle = done;
  });
  return { promise, settle };
}

async function waitFor<T>(label: string, read: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== null) return value;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

function claudeLine(cwd: string, role: "user" | "assistant", text: string, minute: number): string {
  const timestamp = `2026-12-13T10:${String(minute).padStart(2, "0")}:00.000Z`;
  const record =
    role === "user"
      ? { type: "user", cwd, sessionId: SESSION_ID, timestamp, message: { role: "user", content: text } }
      : {
          type: "assistant",
          cwd,
          sessionId: SESSION_ID,
          timestamp,
          message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text }] },
        };
  return `${JSON.stringify(record)}\n`;
}

interface TranscriptItem {
  readonly type: string;
  readonly text?: string;
  readonly message?: string;
}

async function run(): Promise<void> {
  const scratch = scratchRoot();
  const home = join(scratch, "home");
  const claudeHome = join(home, ".claude");
  const project = join(scratch, "work", "demo-app");
  const transcriptDir = join(claudeHome, "projects", project.replace(/[^A-Za-z0-9]/g, "-"));
  const transcriptPath = join(transcriptDir, `${SESSION_ID}.jsonl`);
  mkdirSync(project, { recursive: true });
  mkdirSync(transcriptDir, { recursive: true });
  process.env.HOME = home;
  process.env.CLAUDE_CONFIG_DIR = claudeHome;

  const service = new MarionCodeService({
    dataDir: join(scratch, "marion-code-data"),
    serverEntryPath: resolveMarionCodeServerEntry({
      isPackaged: false,
      resourcesPath: join(ROOT, ".marion-build"),
      sourceRoot: ROOT,
    }),
    workingDirectory: scratch,
  });
  const mirror = new MarionCodeSessionMirror({
    connection: () => service.connection(),
    title: (session) => observedSessionTitle("Bolt", session.prompt),
    intervalMs: 250,
  });
  const steps: string[] = [];
  const firstWrite = deferred();
  const release = deferred();
  const runner: CoderProcessRunner = {
    run: (_command, cwd, _signal, onStdout) =>
      Effect.promise(async () => {
        writeFileSync(transcriptPath, claudeLine(cwd, "user", "Fix the login form", 0));
        appendFileSync(transcriptPath, claudeLine(cwd, "assistant", "Reading the form", 1));
        const init = `${JSON.stringify({ type: "system", subtype: "init", session_id: SESSION_ID, cwd })}\n`;
        onStdout?.(init);
        firstWrite.settle();
        await release.promise;
        const result = `${JSON.stringify({ type: "result", result: "Done", session_id: SESSION_ID, is_error: false })}\n`;
        onStdout?.(result);
        return { exitCode: 0, stdout: `${init}${result}`, stderr: "" };
      }),
  };
  const relay = new CoderRelay({
    path: join(scratch, "state", "marion-coder-folders-v1.json"),
    stateDirectory: join(scratch, "state", "provider-state"),
    runner,
    sessions: mirror,
  });
  mkdirSync(join(scratch, "state"), { recursive: true });
  const finished = deferred();

  try {
    await Effect.runPromise(relay.load());
    const started = await Effect.runPromise(service.ensureStarted());
    assert(started.state === "ready", `Marion Code did not start: ${started.error ?? started.state}`);
    const connection = await Effect.runPromise(service.connection());
    assert(connection !== null, "Expected a Marion Code connection when ready.");
    const threadId = `marion-agent:claudeAgent:${SESSION_ID}`;
    const authorized = { authorization: `Bearer ${connection.token}`, "x-t3-orchestration-protocol": "2" };
    const transcript = async (): Promise<readonly TranscriptItem[] | null> => {
      const response = await fetch(
        `${connection.baseUrl}/api/orchestration/threads/${encodeURIComponent(threadId)}/transcript`,
        { headers: authorized },
      );
      if (!response.ok) return null;
      const body = await response.json();
      if (typeof body !== "object" || body === null || !("items" in body) || !Array.isArray(body.items)) return null;
      return body.items.map((entry: { readonly item: TranscriptItem }) => entry.item);
    };
    const texts = (items: readonly TranscriptItem[]) =>
      items.flatMap((item) =>
        item.type === "user_message" || item.type === "assistant_message" ? [item.text ?? ""] : [],
      );
    const notice = (items: readonly TranscriptItem[]) =>
      items.find((item) => item.type === "system_notice")?.message ?? "";

    const unauthenticated = await fetch(`${connection.baseUrl}${OBSERVED_SESSIONS_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert(unauthenticated.status === 401, `Expected 401 without a token, got ${unauthenticated.status}`);
    const fromPage = await fetch(`${connection.baseUrl}${OBSERVED_SESSIONS_PATH}`, {
      method: "POST",
      headers: { ...authorized, origin: "https://example.com", "content-type": "application/json" },
      body: "{}",
    });
    assert(fromPage.status === 403, `Expected 403 from a page origin, got ${fromPage.status}`);
    steps.push("route refuses requests without the host token and requests from pages");

    await Effect.runPromise(
      relay.start(
        {
          runId: "run-mirror-1",
          agentId: "agent-bolt",
          provider: "claude",
          model: "claude-opus-5-5",
          effort: "medium",
          folder: project,
          prompt: "Fix the login form\nKeep the tests green.",
          newSession: true,
          label: "Claude Code",
          mcpServers: {},
          addDirs: [],
        },
        () => undefined,
        undefined,
        () => finished.settle(),
      ),
    );
    await firstWrite.promise;

    const live = await waitFor("the running session thread", async () => {
      const items = await transcript();
      return items && texts(items).length === 2 ? items : null;
    });
    assert(notice(live).startsWith("Marion Agent is running this session."), `Unexpected notice: ${notice(live)}`);
    assert(
      texts(live).join("|") === "Fix the login form|Reading the form",
      `Unexpected messages: ${texts(live).join("|")}`,
    );
    steps.push("session appears as a thread while it runs");

    appendFileSync(transcriptPath, claudeLine(project, "assistant", "Fixed the validation", 2));
    const updated = await waitFor("the new message", async () => {
      const items = await transcript();
      return items && texts(items).length === 3 ? items : null;
    });
    assert(texts(updated).at(-1) === "Fixed the validation", "The new message did not reach the thread.");
    steps.push("a new transcript message reaches the thread while the session runs");

    const projects = await fetch(`${connection.baseUrl}/api/projects`, { headers: authorized });
    assert(projects.ok, `Could not read projects: ${projects.status}`);
    const projectSnapshot = JSON.stringify(await projects.json());
    assert(projectSnapshot.includes(project), "No Marion Code project holds the session folder.");
    steps.push("thread sits under the project of the session folder");

    appendFileSync(transcriptPath, claudeLine(project, "assistant", "Done", 3));
    release.settle();
    await finished.promise;
    const settled = await waitFor("the finished notice", async () => {
      const items = await transcript();
      return items && notice(items).startsWith("Marion Agent finished this session.") ? items : null;
    });
    assert(texts(settled).at(-1) === "Done", "The last message did not reach the thread.");
    await waitFor("the mirror to settle", async () => (mirror.sessions().length === 0 ? true : null));
    steps.push("the thread updates once more when the session finishes");

    const thread = await fetch(`${connection.baseUrl}/api/orchestration/threads/${encodeURIComponent(threadId)}`, {
      headers: authorized,
    });
    assert(thread.ok, `Could not read the thread: ${thread.status}`);
    const snapshot = JSON.stringify(await thread.json());
    assert(snapshot.includes("Bolt: Fix the login form"), "The thread title does not name the agent and task.");
    assert(snapshot.includes('"Marion Agent"'), "The thread is not tagged Marion Agent.");
    steps.push("thread title names the agent and the task, and the thread is tagged");

    mkdirSync(join(ROOT, ".marion-build"), { recursive: true });
    writeFileSync(REPORT_PATH, `${JSON.stringify({ status: "passed", scratch, threadId, steps }, null, 2)}\n`);
    process.stdout.write(`Marion Code session mirror E2E passed. Report: ${REPORT_PATH}\n`);
  } finally {
    mirror.dispose();
    relay.dispose();
    await Effect.runPromise(service.dispose());
  }
}

run().catch((error: unknown) => {
  mkdirSync(join(ROOT, ".marion-build"), { recursive: true });
  writeFileSync(
    REPORT_PATH,
    `${JSON.stringify({ status: "failed", error: error instanceof Error ? error.message : String(error) }, null, 2)}\n`,
  );
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
});
