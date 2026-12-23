import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DynamicRecord } from "@marion/contracts/runtime-values";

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
  codexArchived: id(14),
  codexHelper: id(15),
  codexNestedHelper: id(16),
  antigravityOpen: id(21),
  antigravityClosed: id(22),
  antigravityArchived: id(23),
  antigravityHelper: id(24),
  claudeHelper: "agent-a000000000000001",
  claudeMarionHelper: "agent-a000000000000002",
} as const;

const CODEX_THREADS = [
  FIXTURE.codexOpen,
  FIXTURE.codexClosed,
  FIXTURE.codexArchived,
  FIXTURE.codexHelper,
  FIXTURE.codexNestedHelper,
];
const ANTIGRAVITY_SESSIONS = [
  FIXTURE.antigravityOpen,
  FIXTURE.antigravityClosed,
  FIXTURE.antigravityArchived,
  FIXTURE.antigravityHelper,
];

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
    claudeHelper: (session: string, helper: string) =>
      join(home, ".claude", "projects", "-work-site", session, "subagents", `${helper}.jsonl`),
    antigravityNotes: (session: string) => join(home, ".gemini", "antigravity", "annotations", `${session}.pbtxt`),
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

function claudeResult(session: string, tool: string, content: string, toolUseResult: DynamicRecord = {}) {
  return { ...claudeLine(session, "user", [{ type: "tool_result", tool_use_id: tool, content }]), toolUseResult };
}

function claudeWork(session: string, title: string): DynamicRecord[] {
  const tool = (id: string, name: string, input: DynamicRecord) => ({ type: "tool_use", id, name, input });
  const say = (...content: DynamicRecord[]) => claudeLine(session, "assistant", content);
  const question = "Which color must the button have?";
  return [
    claudeLine(session, "user", [
      { type: "text", text: `${title}, please.<system-reminder>Hidden host text</system-reminder>` },
      { type: "image", source: {} },
    ]),
    say({ type: "thinking", thinking: "I look at the form first." }),
    say(
      tool("plan", "mcp__ccd_turn__update_plan", {
        intro: "I repair the form.",
        items: [
          { content: "Find the fault", status: "in_progress" },
          { content: "Repair the total", status: "pending" },
          { content: "Check it on a phone", status: "pending" },
        ],
      }),
      tool("read", "Read", { file_path: "/work/site/form.ts" }),
      tool("test", "Bash", { command: "bun test", description: "Run the tests" }),
    ),
    claudeResult(session, "read", "const total = 0;"),
    claudeResult(session, "test", "88 tests passed"),
    say({
      type: "text",
      text: "I found **two** faults:\n\n1. The total was always 0.\n2. The button moved.\n\nThe next steps:\n\n- Repair the total in `form.ts`.\n- Keep the button in its place.\n\n| Part | State |\n| --- | --- |\n| Total | Wrong |\n| Button | Moves |",
    }),
    say(
      tool("advance", "mcp__ccd_turn__update_plan", { advance: true }),
      tool("edit", "Edit", { file_path: "/work/site/form.ts", old_string: "0", new_string: "sum(items)" }),
    ),
    claudeResult(session, "edit", "Done", {
      structuredPatch: [{ lines: ["-const total = 0;", "+const total = sum(items);", " return total;"] }],
    }),
    say(
      tool("ask", "AskUserQuestion", { questions: [{ question, options: [{ label: "Blue" }, { label: "Black" }] }] }),
    ),
    claudeResult(session, "ask", "Black", { answers: { [question]: "Black" } }),
    {
      ...claudeLine(session, "user", "The form works at 390 px."),
      origin: { kind: "peer", name: "Check the form", handbackReportText: "The form works at **390** px." },
    },
    say({ type: "text", text: "The first part is **done**. See `form.ts`." }),
  ];
}

function codexItem(home: string, thread: string, type: string, item: DynamicRecord): void {
  withDatabase(join(fixturePaths(home).codex, "thread_history_1.sqlite"), (database) =>
    database
      .prepare(
        "INSERT INTO thread_items SELECT ?, ?, ?, ?, ?, ?, COALESCE(MAX(rollout_ordinal), 0) + 1 FROM thread_items WHERE thread_id = ?",
      )
      .run(thread, `turn-of-${thread}`, randomUUID(), type, JSON.stringify(item), Date.now(), thread),
  );
}

function antigravityStep(home: string, session: string, record: DynamicRecord): void {
  const path = fixturePaths(home).antigravityTranscript(session);
  const steps = existsSync(path) ? readFileSync(path, "utf8").split("\n").length : 1;
  addLine(path, { step_index: steps, created_at: new Date().toISOString(), ...record });
}

function addClaudeHelper(
  home: string,
  session: string,
  helper: string,
  title: string,
  project = dirname(fixturePaths(home).claudeTranscript(session)),
): void {
  const path = join(project, session, "subagents", `${helper}.jsonl`);
  const sidechain = { isSidechain: true, agentId: helper.slice("agent-".length) };
  addLine(path, { ...claudeLine(session, "user", `${title}. Give a short report.`), ...sidechain });
  addLine(path, {
    ...claudeLine(session, "assistant", [{ type: "text", text: "The form works on a phone." }]),
    ...sidechain,
  });
  put(path.replace(/\.jsonl$/u, ".meta.json"), JSON.stringify({ description: title, model: "claude-haiku-5-5" }));
}

export function writeManySessions(home: string, count: number): void {
  const paths = fixturePaths(home);
  const now = Date.now();
  const share = (part: number) => Math.round(count * part);
  const claude = share(0.55);
  const long = "The checkout form keeps its total and its button. ".repeat(40);
  for (let index = 0; index < claude; index += 1) {
    const session = id(100_000 + index);
    const at = new Date(now - index * 11 * MINUTE);
    const timestamp = at.toISOString();
    const path = join(paths.claude, "projects", `-work-project-${index % 100}`, `${session}.jsonl`);
    const cwd = `/work/project-${index % 100}`;
    const lines = [
      { ...claudeLine(session, "user", `Made-up task ${index}. ${long}`), cwd, timestamp },
      ...Array.from({ length: 40 }, () => ({
        ...claudeLine(session, "assistant", [{ type: "text", text: long }]),
        timestamp,
      })),
    ];
    put(path, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
    utimesSync(path, at, at);
    if (index % 5 === 0)
      put(
        join(paths.claudeDesktop, "account", "space", `local_${session}.json`),
        JSON.stringify({
          cliSessionId: session,
          title: `Made-up desktop task ${index}`,
          cwd,
          model: "claude-opus-5-5",
          isArchived: index % 25 === 0,
          createdAt: at.getTime(),
          lastActivityAt: at.getTime(),
        }),
      );
    if (index % 2 === 0)
      addClaudeHelper(
        home,
        session,
        `agent-b${String(index).padStart(15, "0")}`,
        `Made-up helper ${index}`,
        dirname(path),
      );
  }
  withDatabase(join(paths.codex, "state_5.sqlite"), (database) => {
    database.exec("BEGIN");
    const add = database.prepare(
      "INSERT INTO threads VALUES (?, ?, ?, NULL, '', ?, 'gpt-6.2-sol', 'medium', 'codex_desktop', 'vscode', ?, ?, ?)",
    );
    for (let index = 0; index < count - claude - Math.ceil(claude / 2); index += 1) {
      const at = now - index * 17 * MINUTE;
      add.run(
        id(200_000 + index),
        `/work/project-${index % 100}`,
        `Made-up thread ${index}`,
        long,
        index % 7 === 0 ? 1 : 0,
        at,
        at,
      );
    }
    database.exec("COMMIT");
  });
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
    for (const line of claudeWork(session, title)) addLine(paths.claudeTranscript(session), line);
  }
  addLine(
    paths.claudeTranscript(FIXTURE.claudeTerminal),
    claudeLine(FIXTURE.claudeTerminal, "user", "Check the build", "cli"),
  );
  addLine(
    paths.claudeTranscript(FIXTURE.claudeMarion),
    claudeLine(FIXTURE.claudeMarion, "user", "A task from Marion Agent", "marion"),
  );
  addClaudeHelper(home, FIXTURE.claudeOpen, FIXTURE.claudeHelper, "Check the form on a phone");
  addClaudeHelper(home, FIXTURE.claudeClosed, FIXTURE.claudeHelper, "Check the form on a phone");
  const copied = new Date(now - 60 * MINUTE);
  utimesSync(paths.claudeHelper(FIXTURE.claudeClosed, FIXTURE.claudeHelper), copied, copied);
  addClaudeHelper(home, FIXTURE.claudeMarion, FIXTURE.claudeMarionHelper, "Work for Marion Agent");
  withDatabase(join(paths.codex, "state_5.sqlite"), (database) => {
    database.exec(
      "PRAGMA journal_mode = WAL; CREATE TABLE threads (id TEXT, cwd TEXT, title TEXT, name TEXT, preview TEXT, first_user_message TEXT, model TEXT, reasoning_effort TEXT, originator TEXT, source TEXT, archived INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER)",
    );
    const add = database.prepare(
      "INSERT INTO threads VALUES (?, '/work/notes', ?, NULL, '', '', 'gpt-6.2-sol', 'medium', 'codex_desktop', ?, ?, ?, ?)",
    );
    add.run(FIXTURE.codexOpen, "Write the launch notes", "vscode", 0, now - 90 * MINUTE, now - 3 * MINUTE);
    add.run(FIXTURE.codexClosed, "Compare two databases", "vscode", 0, now - 200 * MINUTE, now - 60 * MINUTE);
    add.run(FIXTURE.codexSubagent, "Helper", '{"subagent":{"other":"guardian"}}', 0, now, now);
    add.run(FIXTURE.codexArchived, "Old notes", "vscode", 1, now - 900 * MINUTE, now - 800 * MINUTE);
    const helperOf = (parent: string) =>
      JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: parent, depth: 1 } } });
    add.run(FIXTURE.codexHelper, "Collect the dates", helperOf(FIXTURE.codexOpen), 0, now, now - 4 * MINUTE);
    add.run(FIXTURE.codexNestedHelper, "Read one page", helperOf(FIXTURE.codexHelper), 0, now, now - 5 * MINUTE);
  });
  withDatabase(join(paths.codex, "thread_history_1.sqlite"), (database) => {
    database.exec(
      "PRAGMA journal_mode = WAL; CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, item_id TEXT, item_type TEXT, item_json TEXT, created_at_ms INTEGER, rollout_ordinal INTEGER); CREATE TABLE thread_turns (thread_id TEXT, status TEXT)",
    );
  });
  for (const thread of CODEX_THREADS) {
    codexItem(home, thread, "userMessage", { content: [{ type: "text", text: "Start with a short list." }] });
    codexItem(home, thread, "reasoning", { summary: ["**Reading the notes**"], content: [] });
    codexItem(home, thread, "commandExecution", {
      command: "/bin/zsh -lc 'ls -la'",
      aggregatedOutput: "notes.md",
      status: "completed",
    });
    codexItem(home, thread, "fileChange", {
      status: "completed",
      changes: [
        { path: "/work/notes/launch.md", kind: { type: "add" }, diff: "First\nSecond" },
        { path: "/work/notes/notes.md", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-old\n+new" },
      ],
    });
    codexItem(home, thread, "agentMessage", { text: "1. First point\n2. Second point" });
    put(paths.codexLock(thread), "");
  }
  withDatabase(join(paths.gemini, "antigravity", "conversation_summaries.db"), (database) => {
    database.exec(
      "PRAGMA journal_mode = WAL; CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, preview TEXT, workspace_uris TEXT, status TEXT, not_fully_idle INTEGER, last_modified_time TEXT, last_user_input_time TEXT, parent_conversation_id TEXT, killed INTEGER)",
    );
    const add = database.prepare(
      `INSERT INTO conversation_summaries VALUES (?, ?, '', '["file:///work/home%20page"]', 'CASCADE_RUN_STATUS_IDLE', 0, ?, ?, ?, 0)`,
    );
    const at = (minutes: number) => new Date(now - minutes * MINUTE).toISOString();
    add.run(FIXTURE.antigravityOpen, "Design the home page", at(5), at(5), "");
    add.run(FIXTURE.antigravityClosed, "Name the product", at(70), at(70), "");
    add.run(FIXTURE.antigravityArchived, "Old logo ideas", at(700), at(700), "");
    add.run(FIXTURE.antigravityHelper, "Find the colors", at(6), at(6), FIXTURE.antigravityOpen);
  });
  put(paths.antigravityNotes(FIXTURE.antigravityClosed), 'title:"Say archived:true"  archived:false');
  put(paths.antigravityNotes(FIXTURE.antigravityArchived), 'title:"Old logo ideas"  archived:true');
  for (const session of ANTIGRAVITY_SESSIONS) {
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
  put(paths.bin("claude"), `#!/bin/sh\nexec "${process.execPath}" "${SELF}" claude "${home}" "$@"\n`);
  chmodSync(paths.bin("claude"), 0o755);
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

export function addClaudeReply(home: string, session: string, text: string): void {
  addLine(fixturePaths(home).claudeTranscript(session), claudeLine(session, "assistant", [{ type: "text", text }]));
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
  if (name === "write") writeFixture(home);
  if (name === "write-many") {
    writeFixture(home);
    writeManySessions(home, Number(argv[0] ?? 2_000));
  }
  if (name === "hold") await hold(argv[0] ?? "");
  if (name === "claude" && argv[0] === "agents") process.stdout.write(readFileSync(fixturePaths(home).live, "utf8"));
  else if (name === "claude") addLine(fixturePaths(home).log, { name, argv });
}
