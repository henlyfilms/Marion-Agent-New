import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type ExternalSession,
  type ExternalSessionApp,
  type ExternalSessionListContent,
  isExternalSessionList,
  isExternalSessionTranscript,
} from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { ExternalSessions } from "../src/backend/external-sessions/external-sessions";
import { openSessionFiles } from "../src/backend/external-sessions/open-session-files";
import { runCli } from "../src/backend/external-sessions/session-processes";
import {
  DESKTOP_CONTINUATIONS_FILE,
  DesktopSessionContinuer,
  sessionPlace,
} from "../src/main/marion-code/desktop-session-continuer";
import { DESKTOP_OVERRIDES_FILE, DesktopSessionOverrides } from "../src/main/marion-code/desktop-session-overrides";
import type { MarionCodeDispatchInput } from "../src/main/marion-code/marion-code-client";
import {
  addClaudeReply,
  FIXTURE,
  fixturePaths,
  holdOpenCommand,
  writeFixture,
  writeManySessions,
} from "./external-sessions-fixture";

const OUT = resolve(import.meta.dirname, "../.marion-build/external-sessions-e2e");

async function waitFor(done: () => Promise<boolean>, limit: number): Promise<void> {
  const end = Date.now() + limit;
  while (!(await done())) {
    assert(Date.now() < end, `No result in ${limit} ms: ${String(done)}`);
    await new Promise((next) => setTimeout(next, 100));
  }
}

const report: { checks: string[]; passed: boolean; timing?: Record<string, number>; error?: string } = {
  checks: [],
  passed: false,
};
const check = (name: string) => report.checks.push(name);
const home = await realpath(await mkdtemp(join(tmpdir(), "marion-external-sessions-")));
const paths = fixturePaths(home);
const links: string[] = [];
const requests: DynamicRecord[] = [];
const openRequests: DynamicRecord[] = [];
let runActive = false;
let gone = false;
const dispatched: MarionCodeDispatchInput[] = [];
let loseAnswer = false;
const deletedThreads = new Set<string>();
const spareFolder = join(home, "Marion", "Desktop sessions");
const copyId = "00000000-0000-4000-8000-000000000099";
let connected = true;
let failOpenFiles = false;
writeFixture(home);
const holder = holdOpenCommand(home);
const held = spawn(holder.command, holder.args, { stdio: "ignore" });

const marionCode: typeof fetch = Object.assign(
  async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    assert(isDynamicRecord(body));
    if (String(url).endsWith("/take-over")) return Response.json({ hold: "free" });
    if (String(url).endsWith("/open")) {
      openRequests.push(body);
      if (gone && body.follow === true) return Response.json({ status: "gone" });
      const attempt = deletedThreads.has(String(body.threadId)) ? ":2" : "";
      const threadId = `${String(body.threadId)}${attempt}`;
      return Response.json({
        status: "ready",
        threadId,
        workspaceRoot: body.cwd,
        created: false,
        synced: !runActive,
        hold: "open",
        messageReceived: dispatched.some((sent) => sent.threadId === threadId && sent.messageId === body.messageId),
      });
    }
    requests.push(body);
    if (deletedThreads.has(String(body.threadId))) return Response.json({ status: "deleted" });
    const messageReceived = dispatched.some(
      ({ threadId, messageId }) => threadId === body.threadId && messageId === body.messageId,
    );
    return Response.json({
      status: "ready",
      workspaceRoot: body.cwd,
      nativeSessionId: copyId,
      created: true,
      messageReceived,
    });
  },
  { preconnect: () => undefined },
);
const newContinuer = () =>
  new DesktopSessionContinuer({
    connection: async () => (connected ? { baseUrl: "http://127.0.0.1:1", token: "test" } : null),
    dispatch: async (input) => {
      dispatched.push(input);
      if (loseAnswer) throw new Error("The answer is lost.");
    },
    existingThreads: async (threadIds) => new Set(threadIds.filter((threadId) => !deletedThreads.has(threadId))),
    path: join(home, DESKTOP_CONTINUATIONS_FILE),
    spareFolder: () => spareFolder,
    home,
    fetch: marionCode,
  });
const continuer = newContinuer();
const overrides = new DesktopSessionOverrides(join(home, DESKTOP_OVERRIDES_FILE));
const service = new ExternalSessions({
  claudeConfigDirectory: paths.claude,
  claudeDesktopDirectory: paths.claudeDesktop,
  codexHome: paths.codex,
  geminiHome: paths.gemini,
  resolveCli: async (app) => ({ executable: paths.bin(app), launchPath: process.env.PATH ?? "" }),
  openFiles: async () => {
    if (failOpenFiles) throw new Error("No list of open files.");
    return openSessionFiles();
  },
  openLink: async (url) => {
    links.push(url);
  },
  continuations: continuer,
  overrideOf: overrides.of,
});

async function listed(source = service): Promise<ExternalSessionListContent> {
  const { content } = await source.list();
  assert(content);
  return content;
}

const claude = (id: string) => `claude:${id}`;
const codex = (id: string) => `codex:${id}`;
const antigravity = (id: string) => `antigravity:${id}`;
const find = async (id: string): Promise<ExternalSession | undefined> =>
  (await listed()).sessions.find((session) => session.id === id);
const read = async (id: string, limit = 100) => {
  const transcript = await service.read({ id, limit, version: null });
  assert(transcript.content);
  return { ...transcript, ...transcript.content };
};

try {
  for (const id of [codex(FIXTURE.codexOpen), antigravity(FIXTURE.antigravityOpen)])
    await waitFor(async () => (await find(id))?.open === true, 10_000);
  const firstList = await service.list();
  assert(isExternalSessionList(JSON.parse(JSON.stringify(firstList))));
  const list = await listed();
  assert.deepEqual(list.apps, ["claude", "codex", "antigravity"]);
  const shown = new Map(list.sessions.map((session) => [session.id, session]));
  assert.equal(shown.size, 14);
  for (const hidden of [claude(FIXTURE.claudeMarion), claude(FIXTURE.claudeMarionHelper), codex(FIXTURE.codexSubagent)])
    assert(!shown.has(hidden), `${hidden} must stay hidden`);
  check("lists each app and hides Marion sessions and helpers with no parent");

  const only = (pick: (session: ExternalSession) => boolean) =>
    list.sessions
      .filter(pick)
      .map(({ id }) => id)
      .sort();
  assert.deepEqual(
    only(({ archived }) => archived),
    [antigravity(FIXTURE.antigravityArchived), claude(FIXTURE.claudeArchived), codex(FIXTURE.codexArchived)],
  );
  const parentOf = (id: string) => shown.get(id)?.parentId;
  assert.equal(parentOf(claude(FIXTURE.claudeHelper)), claude(FIXTURE.claudeOpen));
  assert.equal(shown.get(claude(FIXTURE.claudeHelper))?.title, "Check the form on a phone");
  assert.equal(parentOf(codex(FIXTURE.codexHelper)), codex(FIXTURE.codexOpen));
  assert.equal(parentOf(codex(FIXTURE.codexNestedHelper)), codex(FIXTURE.codexHelper));
  assert.equal(parentOf(antigravity(FIXTURE.antigravityHelper)), antigravity(FIXTURE.antigravityOpen));
  assert.equal(only(({ parentId }) => parentId !== null).length, 4);
  check("marks archived sessions and gives each helper its parent");

  assert.equal((await service.list({ version: firstList.version })).content, null);
  assert((await service.list({ version: "old" })).content);
  check("sends the list again only after a change");

  const state = (id: string) => {
    const session = shown.get(id);
    return session && [session.origin, session.status, session.open];
  };
  assert.deepEqual(state(claude(FIXTURE.claudeOpen)), ["desktop", "working", true]);
  assert.deepEqual(state(claude(FIXTURE.claudeClosed)), ["desktop", "idle", false]);
  assert.deepEqual(state(claude(FIXTURE.claudeTerminal)), ["terminal", "idle", false]);
  assert.deepEqual(state(codex(FIXTURE.codexOpen)), ["desktop", "idle", true]);
  assert.deepEqual(state(codex(FIXTURE.codexClosed)), ["desktop", "idle", false]);
  assert.deepEqual(state(antigravity(FIXTURE.antigravityOpen)), ["desktop", "idle", true]);
  assert.deepEqual(state(antigravity(FIXTURE.antigravityClosed)), ["desktop", "idle", false]);
  assert.equal(shown.get(antigravity(FIXTURE.antigravityOpen))?.folder, "/work/home page");
  check("finds the open sessions");

  for (const id of shown.keys()) {
    const transcript = await service.read({ id, limit: 100, version: null });
    assert(isExternalSessionTranscript(JSON.parse(JSON.stringify(transcript))));
    assert((transcript.content?.messages.length ?? 0) > 0, `${id} has messages`);
  }
  const opened = await read(claude(FIXTURE.claudeOpen));
  assert.deepEqual(
    opened.messages.map(({ type }) => type),
    ["user", "steps", "assistant", "steps", "question", "report", "assistant", "plan"],
  );
  const [first, work, answer, edit, question, handback, , plan] = opened.messages;
  assert(first?.type === "user" && first.text === "Fix the checkout form, please." && first.images === 1);
  assert(work?.type === "steps");
  assert.deepEqual(
    work.steps.map(({ kind, title, output, state: result }) => [kind, title, output, result]),
    [
      ["thought", "I look at the form first.", "I look at the form first.", "done"],
      ["read", "/work/site/form.ts", "const total = 0;", "done"],
      ["command", "Run the tests", "88 tests passed", "done"],
    ],
  );
  assert(answer?.type === "assistant" && answer.text.includes("\n\n1. The total was always 0.\n2. The button moved."));
  assert(edit?.type === "steps");
  assert.deepEqual([edit.steps[0]?.added, edit.steps[0]?.removed], [1, 1]);
  assert(question?.type === "question");
  assert.deepEqual(question.questions[0], {
    question: "Which color must the button have?",
    options: ["Blue", "Black"],
    answer: "Black",
  });
  assert(handback?.type === "report" && handback.title === "Check the form" && handback.text.includes("**390**"));
  assert(plan?.type === "plan");
  assert.deepEqual(
    plan.items.map((item) => item.state),
    ["done", "active", "pending"],
  );
  assert(typeof opened.workingSince === "number");
  check("reads every kind of message of a Claude session");

  const chatgpt = await read(codex(FIXTURE.codexClosed));
  assert.equal(chatgpt.workingSince, null);
  const changes = chatgpt.messages.flatMap((message) => (message.type === "steps" ? message.steps : []));
  assert.deepEqual(
    changes.map(({ kind, title, added, removed }) => [kind, title, added, removed]),
    [
      ["thought", "Reading the notes", null, null],
      ["command", "ls -la", null, null],
      ["write", "/work/notes/launch.md", 2, 0],
      ["edit", "/work/notes/notes.md", 1, 1],
    ],
  );
  const ideas = await read(antigravity(FIXTURE.antigravityClosed));
  assert.deepEqual(
    ideas.messages.map(({ type }) => type),
    ["user", "assistant", "steps"],
  );
  check("reads ChatGPT and Antigravity sessions");

  assert.equal((await read(claude(FIXTURE.claudeOpen), 1)).earlier, true);
  const again = await service.read({ id: claude(FIXTURE.claudeOpen), limit: 100, version: opened.version });
  assert.equal(again.content, null);
  addClaudeReply(home, FIXTURE.claudeOpen, "One more line.");
  const changed = await service.read({ id: claude(FIXTURE.claudeOpen), limit: 100, version: opened.version });
  assert(
    changed.content?.messages.some((message) => message.type === "assistant" && message.text === "One more line."),
  );
  check("sends the messages again only after a change");

  const target = claude(FIXTURE.claudeOpen);
  const before = readFileSync(paths.claudeTranscript(FIXTURE.claudeOpen), "utf8");
  const input = { id: target, messageId: crypto.randomUUID(), text: "Go on; $(touch nothing) --help" };
  const [thread, same] = await Promise.all([continuer.continue(service, input), continuer.continue(service, input)]);
  assert.deepEqual(thread, same);
  assert.equal(requests.length, 1);
  assert.deepEqual(dispatched, [
    {
      threadId: thread.threadId,
      messageId: input.messageId,
      text: input.text,
      dispatchMode: { type: "queue_after_active" },
      sender: "owner",
    },
  ]);
  assert.equal(thread.workspaceRoot, spareFolder);
  assert.equal(requests[0]?.native, false);
  const history = requests[0]?.messages;
  assert(Array.isArray(history) && history.length === 4);
  assert.deepEqual((await find(target))?.continued, thread);
  assert.equal(readFileSync(paths.claudeTranscript(FIXTURE.claudeOpen), "utf8"), before);
  check("continues an open session in Marion Code and does not change the original");

  await continuer.continue(service, { ...input, messageId: crypto.randomUUID() });
  assert.equal(requests.at(-1)?.threadId, thread.threadId);
  deletedThreads.add(thread.threadId);
  const second = await continuer.continue(service, { ...input, messageId: crypto.randomUUID() });
  assert.equal(second.threadId, `${thread.threadId}:2`);
  addClaudeReply(home, FIXTURE.claudeOpen, "The original went on.");
  const third = await continuer.continue(service, { ...input, messageId: crypto.randomUUID() });
  assert(!third.threadId.startsWith(thread.threadId));
  assert.deepEqual((await find(target))?.continued, third);
  check("uses the same chat again, and a new one after a deletion or new messages");

  const retried = { ...input, messageId: crypto.randomUUID() };
  loseAnswer = true;
  await assert.rejects(continuer.continue(service, retried), /lost/u);
  loseAnswer = false;
  const sentOnce = dispatched.length;
  addClaudeReply(home, FIXTURE.claudeOpen, "The original went on again.");
  assert.deepEqual(await continuer.continue(service, retried), third);
  assert.equal(dispatched.length, sentOnce);
  check("sends a message only once when the first answer is lost");

  deletedThreads.add(third.threadId);
  await continuer.checkThreads(Date.now() + 60_000);
  assert.notDeepEqual((await find(target))?.continued, third);
  deletedThreads.delete(third.threadId);
  await continuer.checkThreads(Date.now() + 120_000);
  assert.deepEqual((await find(target))?.continued, third);
  check("does not offer a deleted chat");

  const restarted = newContinuer();
  await restarted.load();
  assert.deepEqual(restarted.of(target), third);
  assert(restarted.copies().has(copyId));
  check("knows the continued sessions after a restart");

  const here = {
    snapshot: async (id: string) => {
      const snapshot = await service.snapshot(id);
      return { ...snapshot, session: { ...snapshot.session, folder: home } };
    },
  };
  assert.deepEqual(await continuer.thread(service, { id: target, follow: false }), { thread: null, hold: "free" });
  assert.deepEqual(await continuer.thread(here, { id: antigravity(FIXTURE.antigravityClosed), follow: false }), {
    thread: null,
    hold: "free",
  });
  const chat = { workspaceRoot: home, threadId: `desktop-session:claudeAgent:${FIXTURE.claudeOpen}` };
  runActive = true;
  assert.deepEqual(await continuer.thread(here, { id: target, follow: true }), { thread: chat, hold: "open" });
  runActive = false;
  await continuer.thread(here, { id: target, follow: true });
  await continuer.thread(here, { id: target, follow: true });
  const sentEntries = openRequests.map(({ entries }) => (Array.isArray(entries) ? entries : []));
  assert.deepEqual(
    sentEntries.map((entries) => entries.length > 0),
    [true, true, false],
  );
  assert(sentEntries[0]?.every((entry) => isDynamicRecord(entry) && entry.origin === "claude-desktop"));
  await continuer.thread(here, { id: codex(FIXTURE.codexClosed), follow: false });
  const turns = openRequests.at(-1)?.entries;
  assert(Array.isArray(turns) && turns.every((entry) => isDynamicRecord(entry) && typeof entry.origin === "string"));
  check("opens a session as the same chat and sends its messages again only after a change");

  const sameInput = { id: target, messageId: crypto.randomUUID(), text: "In the same chat" };
  const copies = requests.length;
  assert.deepEqual(await continuer.continue(here, sameInput), chat);
  assert.deepEqual(await continuer.continue(here, sameInput), chat);
  assert.equal(requests.length, copies);
  assert.equal(dispatched.filter(({ messageId }) => messageId === sameInput.messageId).length, 1);
  assert.equal(dispatched.at(-1)?.threadId, chat.threadId);
  assert((await find(target)) !== undefined, "the original stays in the list");
  assert.deepEqual(await continuer.takeOver(here, target), { thread: chat, hold: "free" });
  gone = true;
  assert.deepEqual(await continuer.thread(here, { id: target, follow: true }), { thread: null, hold: "free" });
  gone = false;
  const sent = dispatched.length;
  const copied = await continuer.copy(here, target);
  assert.equal(dispatched.length, sent);
  assert(copied.threadId.startsWith("desktop-app:"));
  assert.equal(requests.length, copies + 1);
  check("replies in the same chat, sends one time, and makes a copy only on request");

  connected = false;
  const count = dispatched.length;
  await assert.rejects(continuer.continue(service, { ...input, messageId: crypto.randomUUID() }), /Marion Code/u);
  assert.equal(dispatched.length, count);
  connected = true;
  check("shows an error and sends nothing when Marion Code is not ready");

  const repository = join(home, "project");
  const worktree = join(home, "project-copy");
  mkdirSync(join(repository, ".git", "worktrees", "copy"), { recursive: true });
  mkdirSync(join(repository, "site"), { recursive: true });
  mkdirSync(worktree, { recursive: true });
  writeFileSync(join(worktree, ".git"), `gitdir: ${join(repository, ".git", "worktrees", "copy")}\n`);
  const place = (folder: string | null) => sessionPlace(folder, home, () => spareFolder);
  assert.deepEqual(await place(repository), { cwd: repository, projectRoot: null, native: true });
  assert.deepEqual(await place(worktree), { cwd: worktree, projectRoot: repository, native: true });
  assert.deepEqual(await place(join(repository, "site", "removed")), {
    cwd: repository,
    projectRoot: null,
    native: false,
  });
  assert.deepEqual(await place(null), { cwd: spareFolder, projectRoot: null, native: false });
  check("finds the right folder, also for a worktree and a removed folder");

  await service.open(codex(FIXTURE.codexClosed));
  await service.open(antigravity(FIXTURE.antigravityClosed));
  await service.open(claude(FIXTURE.claudeClosed));
  assert.deepEqual(links, [`codex://threads/${FIXTURE.codexClosed}`, "antigravity://"]);
  assert(readFileSync(paths.log, "utf8").includes('"--desktop"'));
  check("opens a session in its own app");

  const originals = () =>
    [
      paths.claudeTranscript(FIXTURE.claudeClosed),
      join(paths.claudeDesktop, "account", "space", `local_${FIXTURE.claudeClosed}.json`),
      join(paths.codex, "state_5.sqlite"),
      paths.antigravityNotes(FIXTURE.antigravityClosed),
    ].map((path) => readFileSync(path).toString("base64"));
  const untouched = originals();
  const renamed = claude(FIXTURE.claudeClosed);
  await overrides.update({ id: renamed, title: "  My own name  " });
  await overrides.update({ id: codex(FIXTURE.codexClosed), archived: true });
  await overrides.update({ id: claude(FIXTURE.claudeArchived), archived: false });
  await overrides.update({ id: codex(FIXTURE.codexOpen), hidden: true });
  assert.equal((await find(renamed))?.title, "My own name");
  assert.equal((await service.read({ id: renamed, limit: 10, version: null })).session.title, "My own name");
  assert.equal((await service.snapshot(renamed)).session.title, "My own name");
  assert.equal((await find(codex(FIXTURE.codexClosed)))?.archived, true);
  assert.equal((await find(claude(FIXTURE.claudeArchived)))?.archived, false);
  for (const gone of [FIXTURE.codexOpen, FIXTURE.codexHelper, FIXTURE.codexNestedHelper])
    assert.equal(await find(codex(gone)), undefined);
  const file = join(home, DESKTOP_OVERRIDES_FILE);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const reloaded = new DesktopSessionOverrides(file);
  await reloaded.load();
  assert.deepEqual(reloaded.of(renamed), { title: "My own name" });
  assert.deepEqual(reloaded.of(codex(FIXTURE.codexOpen)), { hidden: true });
  await overrides.update({ id: codex(FIXTURE.codexOpen), hidden: false });
  await overrides.update({ id: renamed, title: null });
  assert(await find(codex(FIXTURE.codexNestedHelper)));
  assert.equal((await find(renamed))?.title, "Plan the data move");
  assert.equal(overrides.of(renamed), undefined);
  assert.deepEqual(originals(), untouched);
  check("renames, archives and hides sessions in Marion only");

  const manyHome = join(home, "many");
  const many = fixturePaths(manyHome);
  writeFixture(manyHome);
  writeManySessions(manyHome, 2_000);
  const options = {
    claudeConfigDirectory: many.claude,
    claudeDesktopDirectory: many.claudeDesktop,
    codexHome: many.codex,
    geminiHome: many.gemini,
    resolveCli: async (app: ExternalSessionApp) => ({
      executable: many.bin(app),
      launchPath: process.env.PATH ?? "",
    }),
    openLink: async () => undefined,
  };
  const big = new ExternalSessions(options);
  const timed = async (version: string | null) => {
    const started = performance.now();
    const answered = await big.list({ version });
    return { ms: Math.round(performance.now() - started), answered };
  };
  const pause = () => new Promise((next) => setTimeout(next, 1_600));
  const cold = await timed(null);
  await pause();
  const warm = await timed(cold.answered.version);
  const total = cold.answered.content?.sessions.length ?? 0;
  assert(total >= 2_000);
  assert.equal(warm.answered.content, null);
  const cli = performance.now();
  await runCli({
    cli: await options.resolveCli("claude"),
    argv: ["agents", "--json"],
    folder: null,
    signal: AbortSignal.timeout(10_000),
  });
  report.timing = {
    sessions: total,
    coldMs: cold.ms,
    warmMs: warm.ms,
    ofThatClaudeCommandMs: Math.round(performance.now() - cli),
    fullPayloadBytes: JSON.stringify(cold.answered).length,
    unchangedPayloadBytes: JSON.stringify(warm.answered).length,
  };
  check("lists 2000 sessions with no cap and sends nothing when nothing changed");

  failOpenFiles = true;
  writeFileSync(paths.live, "broken");
  await new Promise((next) => setTimeout(next, 1_600));
  assert((await listed()).sessions.some(({ app }) => app === "claude"));
  await assert.rejects(
    service.read({ id: claude(FIXTURE.codexOpen), limit: 10, version: null }),
    /not on this computer/u,
  );
  check("keeps the list when an app gives no answer");
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  held.kill();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 2));
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  await rm(home, { recursive: true, force: true });
}
