import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { MarionStatsImportResult, MarionStatsRange, MarionStatsSummary } from "@marion/contracts/ipc";
import { Effect } from "effect";
import {
  databaseRows,
  optionalNumberColumn,
  optionalStringColumn,
  requiredNumberColumn,
  requiredStringColumn,
} from "../src/backend/database/database-rows";
import { migrateMarionDatabase } from "../src/backend/marion-database-schema";
import type { LocalStatsAgent } from "../src/backend/marion-stats/marion-stats-records";
import { MarionStatsStore } from "../src/backend/marion-stats/marion-stats-store";
import { MarionStatsService } from "../src/main/marion-stats/marion-stats-service";
import { OLD_MARION_DATABASE_FILE, OLD_MARION_DATABASE_FOLDER } from "../src/main/marion-stats/old-stats-reader";

const repository = join(dirname(fileURLToPath(import.meta.url)), "..");
const reportPath = join(repository, ".marion-build", "marion-stats-import-e2e.json");
const root = await mkdtemp(join(tmpdir(), "marion-stats-import-e2e-"));
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 25, 15, 30);
const at = (daysAgo: number, hour = 10) => Date.UTC(2026, 10, 25 - daysAgo, hour, 0);
const OWNER = "user_owner";

const OLD_SCHEMA = `
CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, avatar_url TEXT, created_at INTEGER NOT NULL);
CREATE TABLE desktop_workspace (slot INTEGER PRIMARY KEY CHECK (slot = 1), user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE bots (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', instructions TEXT NOT NULL DEFAULT '',
  avatar_shape TEXT NOT NULL DEFAULT 'marionberry', avatar_color TEXT NOT NULL DEFAULT 'blue',
  avatar_stem_color TEXT DEFAULT '#4f8a3a', mode TEXT NOT NULL DEFAULT 'personal', is_primary INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0, effort TEXT NOT NULL DEFAULT 'medium', generation INTEGER NOT NULL DEFAULT 1,
  next_seq INTEGER NOT NULL DEFAULT 1, rev INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  voice TEXT NOT NULL DEFAULT 'luna', chat_provider TEXT, chat_model TEXT,
  parent_bot_id TEXT, hidden INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL DEFAULT 'agent', members TEXT,
  avatar_glow INTEGER NOT NULL DEFAULT 0, avatar_image TEXT, deleted_at INTEGER
);
CREATE TABLE rows (
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE, generation INTEGER NOT NULL, seq INTEGER NOT NULL,
  updated_seq INTEGER NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, generation, seq)
);
CREATE TABLE app_secrets (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE agent_sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE, provider TEXT NOT NULL, kind TEXT NOT NULL,
  title TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', request TEXT NOT NULL DEFAULT '', status TEXT NOT NULL,
  error TEXT, chat_generation INTEGER, folder_path TEXT, folder_label TEXT, model TEXT, model_label TEXT, effort TEXT,
  tokens_in INTEGER, tokens_out INTEGER, started_at INTEGER NOT NULL, ended_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0, active_calls INTEGER NOT NULL DEFAULT 0,
  role TEXT, agent TEXT, group_id TEXT, rotated TEXT, updated_at INTEGER NOT NULL, cloud_url TEXT
);
`;

interface Comparison {
  userMessages: number;
  totalMessages: number;
  chats: number;
  runs: number;
  tokens: number;
  streak: MarionStatsSummary["streak"];
}

interface Report {
  status: "running" | "pass" | "fail";
  oldDatabase?: string;
  extracted?: { agents: number; messages: number; runs: number };
  firstImport?: MarionStatsImportResult;
  secondImport?: MarionStatsImportResult;
  exportImport?: MarionStatsImportResult;
  comparisons?: Partial<Record<MarionStatsRange, Comparison>>;
  mergedAgent?: unknown;
  oldDatabaseUnchanged?: boolean;
  runningOldApp?: unknown;
  refusals?: string[];
  reason?: string;
}

const report: Report = { status: "running" };

function buildOldDatabase(path: string): void {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(OLD_SCHEMA);
  db.prepare("INSERT INTO users VALUES (?, ?, ?, NULL, 0)").run(OWNER, "owner@example.com", "Owner");
  db.prepare("INSERT INTO users VALUES (?, ?, ?, NULL, 0)").run("user_other", "other@example.com", "Other");
  db.prepare("INSERT INTO desktop_workspace VALUES (1, ?)").run(OWNER);
  db.prepare("INSERT INTO app_secrets VALUES ('composio', 'secret-value-never-read')").run();
  const bot = db.prepare(`INSERT INTO bots (id, user_id, name, label, avatar_shape, avatar_color, avatar_stem_color,
    avatar_glow, kind, hidden, parent_bot_id, deleted_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  bot.run("bot_barry", OWNER, "Barry", "Helper", "marionberry", "violet", "#4f8a3a", 1, "agent", 0, null, null, 1, 1);
  bot.run("bot_otto", OWNER, "Otto", "Research", "strawberry", "#0eafa2", null, 0, "agent", 0, null, null, 2, 2);
  bot.run("bot_room", OWNER, "Team room", "", "marionberry", "blue", null, 0, "room", 0, null, null, 3, 3);
  bot.run("bot_sub", OWNER, "Sub", "", "marionberry", "blue", null, 0, "agent", 1, "bot_barry", null, 4, 4);
  bot.run("bot_gone", OWNER, "Gone", "", "marionberry", "blue", null, 0, "agent", 0, null, at(3), 5, 5);
  bot.run("bot_other", "user_other", "Stranger", "", "marionberry", "blue", null, 0, "agent", 0, null, null, 6, 6);
  let seq = 0;
  const row = db.prepare("INSERT INTO rows VALUES (?, ?, ?, ?, 'message', ?, ?)");
  const message = (botId: string, generation: number, createdAt: number, body: unknown) => {
    seq++;
    row.run(botId, generation, seq, seq, typeof body === "string" ? body : JSON.stringify(body), createdAt);
  };
  const user = (botId: string, generation: number, createdAt: number, from?: string) =>
    message(botId, generation, createdAt, {
      type: "message",
      role: "user",
      text: "private text",
      ...(from ? { from: { kind: from } } : {}),
    });
  const reply = (botId: string, generation: number, createdAt: number, usage?: unknown) =>
    message(botId, generation, createdAt, {
      type: "message",
      role: "assistant",
      text: "private answer",
      ...(usage ? { usage } : {}),
    });
  for (const daysAgo of [0, 1, 2, 4, 5, 6, 7, 20, 45, 90]) {
    user("bot_barry", daysAgo > 30 ? 1 : 2, at(daysAgo, 9));
    reply("bot_barry", daysAgo > 30 ? 1 : 2, at(daysAgo, 9) + 1000, [
      { provider: "local", model: "qwen3", label: "Qwen 3", input: 1200, output: 300 },
    ]);
  }
  user("bot_otto", 1, at(1, 14));
  reply("bot_otto", 1, at(1, 14) + 500, [{ provider: "claude", model: "claude-opus-5-5", input: 5000, output: 900 }]);
  user("bot_otto", 1, at(3, 22), "bot");
  user("bot_otto", 1, at(3, 23), "routine");
  reply("bot_otto", 1, at(3, 23) + 10, [{ provider: "mystery", input: -5, output: "x" }]);
  message("bot_otto", 1, at(2, 8), "{not json");
  message("bot_otto", 1, at(2, 8) + 5, { type: "message", role: "system", text: "note" });
  user("bot_room", 3, at(10, 16));
  user("bot_sub", 1, at(1, 11));
  reply("bot_sub", 1, at(1, 11) + 10, [{ provider: "local", model: "qwen3", input: 99_999, output: 1 }]);
  user("bot_gone", 1, at(2, 11));
  user("bot_other", 1, at(2, 11));
  db.prepare("INSERT INTO rows VALUES ('bot_barry', 2, 9999, 9999, 'card', '{\"status\":\"pending\"}', ?)").run(at(1));
  let runs = 0;
  const session = db.prepare(`INSERT INTO agent_sessions (id, user_id, bot_id, provider, kind, title, request, status,
    folder_path, folder_label, model, model_label, tokens_in, tokens_out, started_at, ended_at, duration_ms, updated_at)
    VALUES (?, ?, ?, ?, ?, 'Task', 'private request', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const run = (
    botId: string,
    provider: string,
    kind: string,
    status: string,
    startedAt: number,
    extra: {
      folder?: string;
      label?: string;
      model?: string;
      modelLabel?: string;
      input?: number;
      output?: number;
      duration?: number;
      ended?: boolean;
    } = {},
  ) => {
    runs++;
    const duration = extra.duration ?? 60_000;
    session.run(
      `run_${runs}`,
      OWNER,
      botId,
      provider,
      kind,
      status,
      extra.folder ?? null,
      extra.label ?? null,
      extra.model ?? null,
      extra.modelLabel ?? null,
      extra.input ?? null,
      extra.output ?? null,
      startedAt,
      extra.ended === false ? null : startedAt + duration,
      duration,
      startedAt,
    );
  };
  run("bot_barry", "codex", "ask_subscription", "completed", at(0, 11), {
    folder: "/Users/henly/Code/app",
    model: "gpt-6.2-sol",
    modelLabel: "GPT-6.2 Sol",
    input: 10_000,
    output: 2000,
    duration: 300_000,
  });
  run("bot_barry", "codex", "ask_subscription", "failed", at(2, 12), {
    folder: "/Users/henly/Code/app",
    model: "gpt-6.2-sol",
    input: 4000,
    output: 100,
  });
  run("bot_otto", "claude", "subscription_bot", "completed", at(1, 14), {
    model: "claude-opus-5-5",
    modelLabel: "Opus",
    input: 5000,
    output: 900,
  });
  run("bot_otto", "gemini", "orchestrate", "stopped", at(5, 15), {
    folder: "/Users/henly/Notes",
    label: "Notes",
    model: "gemini-4-neon",
    input: 700,
    output: 70,
  });
  run("bot_otto", "weird", "team_delegate", "completed", at(60, 15), { input: 100, output: 10 });
  run("bot_barry", "claude", "cloud", "running", at(0, 15), { ended: false, duration: 0 });
  run("bot_sub", "claude", "ask_subscription", "completed", at(1, 15), { input: 77_777, output: 7 });
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
}

interface OldTotals {
  userMessages: number;
  totalMessages: number;
  chats: number;
  runs: number;
  completedRuns: number;
  tokens: number;
  tokensIn: number;
  agentTimeMs: number;
  activeDays: number;
  streakCurrent: number;
  streakLongest: number;
  bots: Record<string, { messages: number; totalMessages: number; runs: number; tokens: number; chats: number }>;
  providers: Record<string, { runs: number; tokens: number; completed: number }>;
  folders: string[];
}

function oldStats(path: string, range: MarionStatsRange): OldTotals {
  const url = pathToFileURL(path);
  url.searchParams.set("immutable", "1");
  const db = new DatabaseSync(url, { readOnly: true });
  const dayOf = (ts: number) => Math.floor(ts / DAY);
  const today = dayOf(NOW);
  const filter = "b.user_id = ? AND COALESCE(b.hidden, 0) = 0 AND b.deleted_at IS NULL";
  const messages = databaseRows(
    db
      .prepare(
        `SELECT r.bot_id, r.generation, r.created_at,
        CASE WHEN json_valid(r.body) THEN json_extract(r.body, '$.role') END AS role,
        CASE WHEN json_valid(r.body) THEN json_extract(r.body, '$.from.kind') END AS from_kind,
        CASE WHEN json_valid(r.body) THEN json_extract(r.body, '$.usage') END AS usage
       FROM rows r JOIN bots b ON b.id = r.bot_id WHERE ${filter} AND r.kind = 'message'`,
      )
      .all(OWNER),
  ).map((row) => ({
    bot_id: requiredStringColumn(row, "bot_id"),
    generation: requiredNumberColumn(row, "generation"),
    created_at: requiredNumberColumn(row, "created_at"),
    role: optionalStringColumn(row, "role"),
    from_kind: optionalStringColumn(row, "from_kind"),
    usage: optionalStringColumn(row, "usage"),
  }));
  const sessions = databaseRows(
    db
      .prepare(`SELECT s.* FROM agent_sessions s JOIN bots b ON b.id = s.bot_id WHERE s.user_id = ? AND ${filter}`)
      .all(OWNER, OWNER),
  ).map((row) => ({
    bot_id: requiredStringColumn(row, "bot_id"),
    provider: requiredStringColumn(row, "provider"),
    kind: requiredStringColumn(row, "kind"),
    status: requiredStringColumn(row, "status"),
    folder_path: optionalStringColumn(row, "folder_path"),
    tokens_in: optionalNumberColumn(row, "tokens_in"),
    tokens_out: optionalNumberColumn(row, "tokens_out"),
    started_at: requiredNumberColumn(row, "started_at"),
    duration_ms: requiredNumberColumn(row, "duration_ms"),
  }));
  db.close();
  const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
  const sent = (row: (typeof messages)[number]) =>
    row.role === "user" && row.from_kind !== "bot" && row.from_kind !== "routine";
  const all = new Set<number>();
  let first = Number.POSITIVE_INFINITY;
  for (const row of messages) {
    const day = dayOf(row.created_at);
    if (day < first) first = day;
    if (sent(row)) all.add(day);
  }
  for (const row of sessions) {
    const day = dayOf(row.started_at);
    if (day < first) first = day;
    all.add(day);
  }
  const sorted = [...all].sort((a, b) => a - b);
  let longest = 0;
  let streakRun = 0;
  sorted.forEach((day, index) => {
    streakRun = index > 0 && day - (sorted[index - 1] ?? 0) === 1 ? streakRun + 1 : 1;
    longest = Math.max(longest, streakRun);
  });
  let cursor = all.has(today) ? today : today - 1;
  let current = 0;
  while (all.has(cursor)) {
    current++;
    cursor--;
  }
  const length = range === "7d" ? 7 : range === "30d" ? 30 : Math.max(7, today - first + 1);
  const from = today - length + 1;
  const inRange = (day: number) => (range === "all" ? day <= today : day >= from && day <= today);
  const result: OldTotals = {
    userMessages: 0,
    totalMessages: 0,
    chats: 0,
    runs: 0,
    completedRuns: 0,
    tokens: 0,
    tokensIn: 0,
    agentTimeMs: 0,
    activeDays: 0,
    streakCurrent: current,
    streakLongest: longest,
    bots: {},
    providers: {},
    folders: [],
  };
  const active = new Set<number>();
  const chats = new Map<string, Set<number>>();
  const bot = (id: string) => {
    result.bots[id] ??= { messages: 0, totalMessages: 0, runs: 0, tokens: 0, chats: 0 };
    return result.bots[id];
  };
  const provider = (id: string) => {
    result.providers[id] ??= { runs: 0, tokens: 0, completed: 0 };
    return result.providers[id];
  };
  for (const row of messages) {
    const day = dayOf(row.created_at);
    if (!inRange(day)) continue;
    const stat = bot(row.bot_id);
    chats.set(row.bot_id, (chats.get(row.bot_id) ?? new Set()).add(row.generation));
    stat.totalMessages++;
    result.totalMessages++;
    if (sent(row)) {
      stat.messages++;
      result.userMessages++;
      active.add(day);
    }
    if (row.role !== "assistant" || !row.usage) continue;
    const list = JSON.parse(row.usage);
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const input = num(item.input);
      const output = num(item.output);
      stat.tokens += input + output;
      result.tokens += input + output;
      result.tokensIn += input;
      const name = ["local", "claude", "codex", "gemini"].includes(item.provider) ? item.provider : "local";
      if (name === "local") {
        const local = provider("local");
        local.runs++;
        local.tokens += input + output;
      }
    }
  }
  for (const row of sessions) {
    const day = dayOf(row.started_at);
    if (!inRange(day)) continue;
    const input = num(row.tokens_in);
    const output = num(row.tokens_out);
    const name = ["claude", "codex", "gemini"].includes(row.provider) ? row.provider : "claude";
    const stat = bot(row.bot_id);
    stat.runs++;
    result.runs++;
    result.agentTimeMs +=
      row.status === "running" || row.status === "waiting" ? Math.max(0, NOW - row.started_at) : num(row.duration_ms);
    active.add(day);
    if (row.kind !== "subscription_bot") {
      stat.tokens += input + output;
      result.tokens += input + output;
      result.tokensIn += input;
    }
    const entry = provider(name === "gemini" ? "antigravity" : name);
    entry.runs++;
    entry.tokens += input + output;
    if (row.status === "completed") {
      entry.completed++;
      result.completedRuns++;
    }
    if (row.folder_path && !result.folders.includes(row.folder_path)) result.folders.push(row.folder_path);
  }
  for (const [id, set] of chats) {
    bot(id).chats = set.size;
    result.chats += set.size;
  }
  result.activeDays = active.size;
  return result;
}

function compare(summary: MarionStatsSummary, expected: OldTotals, keyOf: (botId: string) => string): Comparison {
  assert.equal(summary.totals.userMessages, expected.userMessages, "userMessages");
  assert.equal(summary.totals.totalMessages, expected.totalMessages, "totalMessages");
  assert.equal(summary.totals.chats, expected.chats, "chats");
  assert.equal(summary.totals.runs, expected.runs, "runs");
  assert.equal(summary.totals.completedRuns, expected.completedRuns, "completedRuns");
  assert.equal(summary.totals.tokens.total, expected.tokens, "tokens");
  assert.equal(summary.totals.tokens.input, expected.tokensIn, "tokens in");
  assert.equal(summary.totals.agentTimeMs, expected.agentTimeMs, "agentTimeMs");
  assert.equal(summary.totals.activeDays, expected.activeDays, "activeDays");
  assert.equal(summary.streak.current, expected.streakCurrent, "streak current");
  assert.equal(summary.streak.longest, expected.streakLongest, "streak longest");
  for (const [botId, stat] of Object.entries(expected.bots)) {
    const row = summary.agents.find((agent) => agent.key === keyOf(botId));
    assert.ok(row, `agent ${botId}`);
    assert.equal(row.messages, stat.messages, `${botId} messages`);
    assert.equal(row.totalMessages, stat.totalMessages, `${botId} totalMessages`);
    assert.equal(row.runs, stat.runs, `${botId} runs`);
    assert.equal(row.tokens.total, stat.tokens, `${botId} tokens`);
    assert.equal(row.chats, stat.chats, `${botId} chats`);
  }
  assert.equal(summary.agents.length, Object.keys(expected.bots).length, "agent count");
  for (const [provider, stat] of Object.entries(expected.providers)) {
    const row = summary.providers.find((entry) => entry.provider === provider);
    assert.ok(row, `provider ${provider}`);
    assert.equal(row.runs, stat.runs, `${provider} runs`);
    assert.equal(row.tokens.total, stat.tokens, `${provider} tokens`);
    assert.equal(row.completed, stat.completed, `${provider} completed`);
  }
  assert.deepEqual(
    summary.insights.topFolders.map((folder) => folder.path).sort(),
    [...expected.folders].sort(),
    "folders",
  );
  return {
    userMessages: summary.totals.userMessages,
    totalMessages: summary.totals.totalMessages,
    chats: summary.totals.chats,
    runs: summary.totals.runs,
    tokens: summary.totals.tokens.total,
    streak: summary.streak,
  };
}

async function digest(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

function newDatabase(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  migrateMarionDatabase(db);
  return db;
}

function service(
  db: DatabaseSync,
  downloads: string,
  agents: LocalStatsAgent[] = [],
  links: Record<string, string> = {},
) {
  return new MarionStatsService({
    store: new MarionStatsStore({ database: { connection: db } }),
    agents: () => Effect.succeed(agents),
    linkedAgentId: (sourceId) => links[sourceId] ?? null,
    avatarColor: (color) => (color?.startsWith("#") ? `#${color.slice(1)}` : color === "violet" ? "#b474f4" : null),
    downloadsDirectory: () => downloads,
    now: () => new Date(NOW),
  });
}

const run = Effect.runPromise;

async function main(): Promise<void> {
  const home = join(root, "home");
  const folder = join(home, ...OLD_MARION_DATABASE_FOLDER);
  await mkdir(folder, { recursive: true });
  const oldPath = join(folder, OLD_MARION_DATABASE_FILE);
  buildOldDatabase(oldPath);
  report.oldDatabase = oldPath;
  const before = await digest(oldPath);
  const filesBefore = (await readdir(folder)).sort();
  const downloads = join(root, "Downloads");
  await mkdir(downloads, { recursive: true });

  const db = newDatabase();
  const stats = service(db, downloads);
  const first = await run(stats.importFile(oldPath));
  report.firstImport = first;
  assert.equal(first.source, "database");
  assert.deepEqual(first.read, { agents: 3, messages: 28, runs: 6 });
  assert.deepEqual(first.added, first.read);
  assert.ok(first.downloadFile, "download file");
  const exported = JSON.parse(await readFile(first.downloadFile, "utf8"));
  report.extracted = { agents: exported.agents.length, messages: exported.messages.length, runs: exported.runs.length };
  assert.equal(exported.format, "marion-agent-stats");
  assert.equal(exported.version, 1);
  const exportText = JSON.stringify(exported);
  for (const secret of ["private text", "private answer", "private request", "secret-value-never-read", "Stranger"])
    assert.ok(!exportText.includes(secret), `the export has no ${secret}`);

  const comparisons: Partial<Record<MarionStatsRange, Comparison>> = {};
  const importedKey = (botId: string) => `imported:${botId}`;
  for (const range of ["7d", "30d", "all"] as const) {
    const summary = await run(stats.summary({ range, timeZone: "UTC" }));
    comparisons[range] = compare(summary, oldStats(oldPath, range), importedKey);
  }
  report.comparisons = comparisons;

  const second = await run(stats.importFile(oldPath));
  report.secondImport = second;
  assert.deepEqual(second.added, { agents: 0, messages: 0, runs: 0 }, "re-import adds nothing");
  assert.ok(second.downloadFile && second.downloadFile !== first.downloadFile, "a second copy gets a new name");
  const allAgain = await run(stats.summary({ range: "all", timeZone: "UTC" }));
  compare(allAgain, oldStats(oldPath, "all"), importedKey);

  const fromExport = newDatabase();
  const exportService = service(fromExport, downloads);
  const viaExport = await run(exportService.importFile(first.downloadFile));
  report.exportImport = viaExport;
  assert.equal(viaExport.source, "export");
  assert.equal(viaExport.downloadFile, null);
  assert.deepEqual(viaExport.added, first.read);
  const exportSummary = await run(exportService.summary({ range: "all", timeZone: "UTC" }));
  const withoutLocalStart = (summary: MarionStatsSummary) => ({
    ...summary,
    sources: { ...summary.sources, localSince: null },
  });
  assert.deepEqual(
    withoutLocalStart(exportSummary),
    withoutLocalStart(allAgain),
    "an export gives the same stats as the database",
  );

  const merged = newDatabase();
  merged.exec(`INSERT INTO agent_usage_activity VALUES
    ('agent-local-barry', 'message:m1', '', 'turn-1', 'claude', 'claude-opus-5-5', 'user', '${new Date(at(0, 13)).toISOString()}'),
    ('agent-local-barry', 'message:m2', '', 'turn-1', 'claude', 'claude-opus-5-5', 'assistant', '${new Date(at(0, 13) + 5000).toISOString()}'),
    ('agent-local-barry', 'turn:s1:turn-1', 's1', 'turn-1', 'claude', 'claude-opus-5-5', 'turn', '${new Date(at(0, 13)).toISOString()}'),
    ('agent-deleted', 'message:m3', '', 'turn-9', 'codex', 'gpt-6.2-sol', 'user', '${new Date(at(0, 13)).toISOString()}');
    INSERT INTO agent_usage_records (agent_id, record_id, session_id, turn_id, provider, model, occurred_at, tokens_json, estimated_cost_usd, rate_basis, recorded_at) VALUES
    ('agent-local-barry', 'record-1', 's1', 'turn-1', 'claude', 'claude-opus-5-5', '${new Date(at(0, 13) + 4000).toISOString()}',
     '{"uncachedInput":800,"cachedInput":200,"cacheCreation":null,"output":150}', 0.01, 'estimate', '${new Date(at(0, 13) + 4000).toISOString()}');`);
  const coderRun = {
    id: "work-run-1",
    kind: "coder",
    provider: "codex",
    model: "gpt-6.2-sol",
    effort: null,
    title: "Fix the build",
    folder: "/Users/henly/Code/new-app",
    url: null,
    status: "completed",
    startedAt: new Date(at(0, 12)).toISOString(),
    endedAt: new Date(at(0, 12) + 120_000).toISOString(),
    steps: [],
    error: null,
  };
  merged
    .prepare(
      `INSERT INTO projection_threads (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence)
       VALUES ('thread-barry', 'agent-local-barry', 'Chat', NULL, ?, ?, 1)`,
    )
    .run(new Date(at(0, 12)).toISOString(), new Date(at(0, 12)).toISOString());
  merged
    .prepare(
      `INSERT INTO projection_thread_messages
         (thread_id, message_id, turn_id, author, status, item_type, created_at, ordinal, message_json, last_event_sequence)
       VALUES ('thread-barry', 'work-run:1', 'turn-2', 'assistant', 'completed', 'work_run', ?, 0, ?, 2)`,
    )
    .run(
      new Date(at(0, 12)).toISOString(),
      JSON.stringify({ id: "work-run:1", itemType: "work_run", text: "", workRun: coderRun }),
    );
  const local: LocalStatsAgent = { id: "agent-local-barry", name: "Barry", title: "Chief", avatar: null };
  const mergedService = service(merged, downloads, [local], { bot_barry: "agent-local-barry" });
  const mergedImport = await run(mergedService.importFile(first.downloadFile));
  assert.equal(mergedImport.linkedAgents, 1);
  const mergedSummary = await run(mergedService.summary({ range: "30d", timeZone: "UTC" }));
  const oldThirty = oldStats(oldPath, "30d");
  const barry = mergedSummary.agents.find((agent) => agent.key === "agent-local-barry");
  assert.ok(barry, "linked agent row");
  assert.equal(barry.agentId, "agent-local-barry");
  assert.equal(barry.imported, false);
  assert.equal(barry.messages, (oldThirty.bots.bot_barry?.messages ?? 0) + 1, "linked agent adds the new messages");
  assert.equal(barry.totalMessages, (oldThirty.bots.bot_barry?.totalMessages ?? 0) + 2);
  assert.equal(barry.tokens.total, (oldThirty.bots.bot_barry?.tokens ?? 0) + 1150, "linked agent adds the new tokens");
  assert.equal(barry.chats, (oldThirty.bots.bot_barry?.chats ?? 0) + 1);
  assert.ok(!mergedSummary.agents.some((agent) => agent.key === "imported:bot_barry"), "no second Barry row");
  assert.ok(!mergedSummary.agents.some((agent) => agent.key === "agent-deleted"), "a removed agent is left out");
  assert.equal(mergedSummary.totals.userMessages, oldThirty.userMessages + 1);
  const claude = mergedSummary.providers.find((provider) => provider.provider === "claude");
  assert.equal(claude?.runs, (oldThirty.providers.claude?.runs ?? 0) + 1, "a local turn counts as a claude run");
  assert.equal(barry.runs, (oldThirty.bots.bot_barry?.runs ?? 0) + 1, "a coder work run counts as a run");
  assert.equal(mergedSummary.totals.runs, oldThirty.runs + 1);
  assert.equal(mergedSummary.totals.agentTimeMs, oldThirty.agentTimeMs + 120_000);
  assert.ok(
    mergedSummary.insights.topFolders.some((entry) => entry.path === "/Users/henly/Code/new-app"),
    "the coder folder shows",
  );
  report.mergedAgent = barry;

  const refusals: string[] = [];
  const notMarion = join(root, "other.db");
  const other = new DatabaseSync(notMarion);
  other.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY)");
  other.close();
  const garbage = join(root, "garbage.json");
  await writeFile(garbage, '{"format":"marion-agent-stats","version":9}');
  const text = join(root, "notes.txt");
  await writeFile(text, "hello");
  for (const path of [notMarion, garbage, text]) {
    const outcome = await Effect.runPromise(Effect.result(stats.importFile(path)));
    assert.equal(outcome._tag, "Failure", `refuses ${path}`);
    if (outcome._tag === "Failure")
      refusals.push(
        String(outcome.failure.cause instanceof Error ? outcome.failure.cause.message : outcome.failure.cause),
      );
  }
  report.refusals = refusals;

  const after = await digest(oldPath);
  const filesAfter = (await readdir(folder)).sort();
  assert.equal(after, before, "the old database is unchanged");
  assert.deepEqual(
    filesAfter.filter((name) => !filesBefore.includes(name)),
    [],
    "no file is added next to the old database",
  );
  assert.deepEqual(
    filesBefore.filter((name) => !filesAfter.includes(name) && !/-(?:wal|shm)$/u.test(name)),
    [],
    "no file next to the old database is removed",
  );
  report.oldDatabaseUnchanged = true;

  const running = new DatabaseSync(oldPath);
  running.exec("PRAGMA wal_autocheckpoint = 0");
  running
    .prepare("INSERT INTO rows VALUES ('bot_barry', 2, 50000, 50000, 'message', ?, ?)")
    .run(JSON.stringify({ type: "message", role: "user", text: "new" }), at(0, 14));
  const whileRunning = await run(stats.importFile(oldPath));
  running.close();
  assert.deepEqual(whileRunning.added, { agents: 0, messages: 1, runs: 0 }, "reads the log of a running old app");
  report.runningOldApp = whileRunning.added;
  report.status = "pass";
}

try {
  await main();
} catch (error) {
  report.status = "fail";
  report.reason = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
}
process.stdout.write(`marion-stats-import-e2e: ${report.status} (${reportPath})\n`);
if (report.status !== "pass") {
  process.stderr.write(`${report.reason ?? ""}\n`);
  process.exitCode = 1;
}
