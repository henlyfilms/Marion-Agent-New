import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";

const SELF = resolve(import.meta.dirname, "external-sessions-fixture.ts");
const MINUTE = 60_000;

const id = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

export const FIXTURE = {
  claudeOpen: id(1),
  claudeClosed: id(2),
  claudeArchived: id(3),
  claudeTerminal: id(4),
  claudeMarion: id(5),
  codexOpen: id(11),
  codexClosed: id(12),
  codexSubagent: id(13),
  antigravityOpen: id(21),
  antigravityClosed: id(22),
} as const;

export function fixturePaths(home: string) {
  return {
    claude: join(home, ".claude"),
    claudeDesktop: join(home, "Library", "Application Support", "Claude", "claude-code-sessions"),
    codex: join(home, ".codex"),
    gemini: join(home, ".gemini"),
    log: join(home, "calls.jsonl"),
    live: join(home, "live.json"),
    bin: (name: string) => join(home, "bin", name),
    claudeTranscript: (session: string) => join(home, ".claude", "projects", "-work-site", `${session}.jsonl`),
    codexLock: (thread: string) => join(home, ".codex", "thread-writer-locks", `${thread}.lock`),
    antigravityStore: (session: string) => join(home, ".gemini", "antigravity", "conversations", `${session}.db`),
    antigravityTranscript: (session: string) =>
      join(home, ".gemini", "antigravity", "brain", session, ".system_generated", "logs", "transcript.jsonl"),
  };
}

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function addLine(path: string, record: DynamicRecord): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(record)}\n`);
}

function withDatabase<Result>(path: string, work: (database: DatabaseSync) => Result): Result {
  mkdirSync(dirname(path), { recursive: true });
  const database = new DatabaseSync(path, { timeout: 2_000 });
  try {
    return work(database);
  } finally {
    database.close();
  }
}

function claudeLine(session: string, role: "user" | "assistant", content: unknown, entrypoint = "claude-desktop") {
  return {
    type: role,
    uuid: randomUUID(),
    sessionId: session,
    entrypoint,
    cwd: "/work/site",
    timestamp: new Date().toISOString(),
    message: { role, content },
  };
}

function codexItem(home: string, thread: string, type: string, item: DynamicRecord): void {
  withDatabase(join(fixturePaths(home).codex, "thread_history_1.sqlite"), (database) =>
    database
      .prepare(
        "INSERT INTO thread_items SELECT ?, ?, ?, ?, ?, COALESCE(MAX(rollout_ordinal), 0) + 1 FROM thread_items WHERE thread_id = ?",
      )
      .run(thread, randomUUID(), type, JSON.stringify(item), Date.now(), thread),
  );
}

function antigravityStep(home: string, session: string, record: DynamicRecord): void {
  const path = fixturePaths(home).antigravityTranscript(session);
  const steps = existsSync(path) ? readFileSync(path, "utf8").split("\n").length : 1;
  addLine(path, { step_index: steps, created_at: new Date().toISOString(), ...record });
}

export function writeFixture(home: string): void {
  const paths = fixturePaths(home);
  const now = Date.now();
  const claudeSessions = [
    { session: FIXTURE.claudeOpen, title: "Fix the checkout form", minutes: 1, isArchived: false },
    { session: FIXTURE.claudeClosed, title: "Plan the data move", minutes: 40, isArchived: false },
    { session: FIXTURE.claudeArchived, title: "Old archived work", minutes: 50, isArchived: true },
  ];
  for (const { session, title, minutes, isArchived } of claudeSessions) {
    put(
      join(paths.claudeDesktop, "account", "space", `local_${session}.json`),
      JSON.stringify({
        cliSessionId: session,
        title,
        cwd: "/work/site",
        model: "claude-opus-5-5",
        effort: "medium",
        permissionMode: "bypassPermissions",
        isArchived,
        createdAt: now - (minutes + 60) * MINUTE,
        lastActivityAt: now - minutes * MINUTE,
      }),
    );
    addLine(paths.claudeTranscript(session), claudeLine(session, "user", `${title}, please.`));
    addLine(
      paths.claudeTranscript(session),
      claudeLine(session, "assistant", [
        { type: "tool_use", name: "Read", input: { file_path: "/work/site/form.ts" } },
        { type: "tool_use", name: "Bash", input: { command: "bun test", description: "Run the tests" } },
        { type: "text", text: "The first part is **done**. See `form.ts`." },
      ]),
    );
  }
  addLine(
    paths.claudeTranscript(FIXTURE.claudeTerminal),
    claudeLine(FIXTURE.claudeTerminal, "user", "Check the build", "cli"),
  );
  addLine(
    paths.claudeTranscript(FIXTURE.claudeMarion),
    claudeLine(FIXTURE.claudeMarion, "user", "A task from Marion Agent", "marion"),
  );
  withDatabase(join(paths.codex, "state_5.sqlite"), (database) => {
    database.exec(
      "PRAGMA journal_mode = WAL; CREATE TABLE threads (id TEXT, cwd TEXT, title TEXT, name TEXT, preview TEXT, first_user_message TEXT, model TEXT, reasoning_effort TEXT, originator TEXT, source TEXT, archived INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER)",
    );
    const add = database.prepare(
      "INSERT INTO threads VALUES (?, '/work/notes', ?, NULL, '', '', 'gpt-6.2-sol', 'medium', 'codex_desktop', ?, 0, ?, ?)",
    );
    add.run(FIXTURE.codexOpen, "Write the launch notes", "vscode", now - 90 * MINUTE, now - 3 * MINUTE);
    add.run(FIXTURE.codexClosed, "Compare two databases", "vscode", now - 200 * MINUTE, now - 60 * MINUTE);
    add.run(FIXTURE.codexSubagent, "Helper", '{"subagent":{"other":"guardian"}}', now, now);
  });
  withDatabase(join(paths.codex, "thread_history_1.sqlite"), (database) => {
    database.exec(
      "PRAGMA journal_mode = WAL; CREATE TABLE thread_items (thread_id TEXT, item_id TEXT, item_type TEXT, item_json TEXT, created_at_ms INTEGER, rollout_ordinal INTEGER); CREATE TABLE thread_turns (thread_id TEXT, status TEXT)",
    );
  });
  withDatabase(join(paths.codex, "queue_1.sqlite"), (database) => {
    database.exec("PRAGMA journal_mode = WAL; CREATE TABLE queued_items (id TEXT, thread_id TEXT, message TEXT)");
  });
  for (const thread of [FIXTURE.codexOpen, FIXTURE.codexClosed]) {
    codexItem(home, thread, "userMessage", { content: [{ type: "text", text: "Start with a short list." }] });
    codexItem(home, thread, "commandExecution", { command: "ls -la" });
    codexItem(home, thread, "agentMessage", { text: "1. First point\n2. Second point" });
    put(paths.codexLock(thread), "");
  }
  withDatabase(join(paths.gemini, "antigravity", "conversation_summaries.db"), (database) => {
    database.exec(
      "PRAGMA journal_mode = WAL; CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, preview TEXT, workspace_uris TEXT, status TEXT, not_fully_idle INTEGER, last_modified_time TEXT, last_user_input_time TEXT, parent_conversation_id TEXT, killed INTEGER)",
    );
    const add = database.prepare(
      `INSERT INTO conversation_summaries VALUES (?, ?, '', '["file:///work/home%20page"]', 'CASCADE_RUN_STATUS_IDLE', 0, ?, ?, '', 0)`,
    );
    const at = (minutes: number) => new Date(now - minutes * MINUTE).toISOString();
    add.run(FIXTURE.antigravityOpen, "Design the home page", at(5), at(5));
    add.run(FIXTURE.antigravityClosed, "Name the product", at(70), at(70));
  });
  for (const session of [FIXTURE.antigravityOpen, FIXTURE.antigravityClosed]) {
    put(paths.antigravityStore(session), "");
    antigravityStep(home, session, {
      type: "USER_INPUT",
      content: "<USER_REQUEST>Give me three ideas.</USER_REQUEST>",
    });
    antigravityStep(home, session, {
      type: "PLANNER_RESPONSE",
      content: "Here are three ideas.",
      tool_calls: [{ name: "view_file", args: { AbsolutePath: '"/work/home page/index.html"' } }],
    });
  }
  writeFileSync(
    paths.live,
    JSON.stringify([{ sessionId: FIXTURE.claudeOpen, pid: 1, cwd: "/work/site", kind: "interactive", status: "busy" }]),
  );
  for (const name of ["claude", "codex", "agy"]) {
    put(paths.bin(name), `#!/bin/sh\nexec "${process.execPath}" "${SELF}" ${name} "${home}" "$@"\n`);
    chmodSync(paths.bin(name), 0o755);
  }
}

export function holdOpenCommand(home: string): { command: string; args: string[] } {
  const paths = fixturePaths(home);
  const program = (name: string) => {
    const path = join(home, "apps", name);
    mkdirSync(dirname(path), { recursive: true });
    if (!existsSync(path)) copyFileSync(process.execPath, path, constants.COPYFILE_FICLONE);
    return `"${path}" "${SELF}" hold "${home}" `;
  };
  return {
    command: "/bin/sh",
    args: [
      "-c",
      `${program("codex")}"${paths.codexLock(FIXTURE.codexOpen)}" & ${program("language_server")}"${paths.antigravityStore(FIXTURE.antigravityOpen)}" & wait`,
    ],
  };
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function standardInput(): Promise<string> {
  let text = "";
  for await (const chunk of process.stdin) text += String(chunk);
  return text;
}

async function answer(text: string): Promise<string> {
  if (text.includes("SLOW")) await wait(20_000);
  if (text.includes("FAIL")) {
    process.stderr.write("The model is not available now.\n");
    process.exit(1);
  }
  await wait(400);
  return `Answer to: ${text}`;
}

async function fakeClaude(home: string, argv: string[]): Promise<void> {
  const paths = fixturePaths(home);
  if (argv[0] === "agents") {
    process.stdout.write(readFileSync(paths.live, "utf8"));
    return;
  }
  const session = argv[argv.indexOf("--resume") + 1] ?? "";
  if (argv.includes("--desktop")) return;
  const text = await standardInput();
  const target = argv.includes("--fork-session") ? (argv[argv.indexOf("--session-id") + 1] ?? "") : session;
  if (target !== session)
    writeFileSync(
      paths.claudeTranscript(target),
      readFileSync(paths.claudeTranscript(session), "utf8").replaceAll(session, target),
    );
  addLine(paths.claudeTranscript(target), claudeLine(target, "user", text, "sdk-cli"));
  addLine(
    paths.claudeTranscript(target),
    claudeLine(target, "assistant", [{ type: "text", text: await answer(text) }]),
  );
}

type Rpc = (method: string, params: DynamicRecord, notify: (method: string, params: DynamicRecord) => void) => unknown;

async function serve(handle: Rpc): Promise<void> {
  const write = (value: DynamicRecord) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`);
  for await (const line of createInterface({ input: process.stdin })) {
    const message = JSON.parse(line);
    if (message.id === undefined || typeof message.method !== "string") continue;
    const result = await handle(message.method, message.params, (method, params) => write({ method, params }));
    write({ id: message.id, result: isDynamicRecord(result) ? result : {} });
  }
}

async function fakeCodex(home: string, argv: string[]): Promise<void> {
  const queue = join(fixturePaths(home).codex, "queue_1.sqlite");
  if (argv[0] === "queue") {
    const thread = argv[argv.indexOf("--thread") + 1] ?? "";
    const text = argv.find((value) => value.startsWith("--message="))?.slice("--message=".length) ?? "";
    withDatabase(queue, (database) =>
      database.prepare("INSERT INTO queued_items VALUES (?, ?, ?)").run(randomUUID(), thread, text),
    );
    return;
  }
  const drain = async (threadId: string, notify: (method: string, params: DynamicRecord) => void) => {
    for (;;) {
      const next = withDatabase(queue, (database) => {
        const row = database.prepare("SELECT id, message FROM queued_items WHERE thread_id = ? LIMIT 1").get(threadId);
        if (row) database.prepare("DELETE FROM queued_items WHERE id = ?").run(String(row.id));
        return row;
      });
      if (!next) return;
      const text = String(next.message);
      notify("turn/started", { threadId });
      codexItem(home, threadId, "userMessage", { content: [{ type: "text", text }] });
      codexItem(home, threadId, "agentMessage", { text: await answer(text) });
      notify("turn/completed", { threadId, turn: { status: "completed" } });
    }
  };
  await serve((method, params, notify) => {
    if (method === "thread/resume") void wait(50).then(() => drain(String(params.threadId), notify));
    return {};
  });
}

async function fakeAntigravity(home: string): Promise<void> {
  await serve(async (method, params) => {
    if (method !== "session/prompt" || !Array.isArray(params.prompt)) return {};
    const session = String(params.sessionId);
    const [first] = params.prompt.filter(isDynamicRecord);
    const text = String(first?.text);
    antigravityStep(home, session, { type: "USER_INPUT", content: `<USER_REQUEST>${text}</USER_REQUEST>` });
    antigravityStep(home, session, { type: "PLANNER_RESPONSE", content: await answer(text), tool_calls: [] });
    return { stopReason: "end_turn" };
  });
}

async function hold(path: string): Promise<void> {
  const { open } = await import("node:fs/promises");
  const file = await open(path, "r");
  const parent = process.ppid;
  while (process.ppid === parent) await wait(500);
  await file.close();
}

if (import.meta.main) {
  const [name, home, ...argv] = process.argv.slice(2);
  if (!name || !home) throw new Error("Give a program name and a home folder.");
  if (argv[0] === "--version" || argv[0] === "-v") process.stdout.write("2.1.354\n");
  else {
    if (name !== "hold" && argv[0] !== "agents") addLine(fixturePaths(home).log, { name, argv });
    if (name === "write") writeFixture(home);
    if (name === "hold") await hold(argv[0] ?? "");
    if (name === "claude") await fakeClaude(home, argv);
    if (name === "codex") await fakeCodex(home, argv);
    if (name === "agy") await fakeAntigravity(home);
  }
}
