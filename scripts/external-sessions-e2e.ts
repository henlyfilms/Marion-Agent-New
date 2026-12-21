import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type ExternalSession, isExternalSessionList, isExternalSessionTranscript } from "@marion/contracts/ipc";
import { ExternalSessions } from "../src/backend/external-sessions/external-sessions";
import { openSessionFiles } from "../src/backend/external-sessions/open-session-files";
import { FIXTURE, fixturePaths, holdOpenCommand, writeFixture } from "./external-sessions-fixture";

const OUT = resolve(import.meta.dirname, "../.marion-build/external-sessions-e2e");
async function waitFor(done: () => Promise<boolean>, limit: number): Promise<void> {
  const end = Date.now() + limit;
  while (!(await done())) {
    assert(Date.now() < end, `No result in ${limit} ms: ${String(done)}`);
    await new Promise((next) => setTimeout(next, 100));
  }
}

const report: { checks: string[]; passed: boolean; error?: string } = { checks: [], passed: false };
const check = (name: string) => report.checks.push(name);
const home = await mkdtemp(join(tmpdir(), "marion-external-sessions-"));
const paths = fixturePaths(home);
const links: string[] = [];
let failOpenFiles = false;
writeFixture(home);
const holder = holdOpenCommand(home);
const held = spawn(holder.command, holder.args, { stdio: "ignore" });

const service = new ExternalSessions({
  claudeConfigDirectory: paths.claude,
  claudeDesktopDirectory: paths.claudeDesktop,
  codexHome: paths.codex,
  geminiHome: paths.gemini,
  claudePluginSource: resolve(import.meta.dirname, "../resources/claude-replies"),
  resolveCli: async (app) => ({
    executable: paths.bin(app === "antigravity" ? "agy" : app),
    launchPath: process.env.PATH ?? "",
  }),
  openFiles: async () => {
    if (failOpenFiles) throw new Error("No list of open files.");
    return openSessionFiles();
  },
  openLink: async (url) => {
    links.push(url);
  },
});

const claude = (id: string) => `claude:${id}`;
const codex = (id: string) => `codex:${id}`;
const antigravity = (id: string) => `antigravity:${id}`;
const find = async (id: string): Promise<ExternalSession | undefined> =>
  (await service.list()).sessions.find((session) => session.id === id);
const texts = async (id: string) => (await service.read({ id, limit: 100 })).messages.map(({ text }) => text);
const reply = (id: string, text: string, copy = false) => service.reply({ id, text, copy });
const answered = (id: string, text: string) =>
  waitFor(async () => (await texts(id)).includes(`Answer to: ${text}`) && !(await find(id))?.replying, 15_000);
const calls = () => readFileSync(paths.log, "utf8");

try {
  await waitFor(async () => (await find(codex(FIXTURE.codexOpen)))?.open === true, 10_000);
  const list = await service.list();
  assert(isExternalSessionList(JSON.parse(JSON.stringify(list))));
  assert.deepEqual(list.apps, ["claude", "codex", "antigravity"]);
  const shown = new Map(list.sessions.map((session) => [session.id, session]));
  assert.equal(shown.size, 7);
  for (const hidden of [claude(FIXTURE.claudeArchived), claude(FIXTURE.claudeMarion), codex(FIXTURE.codexSubagent)])
    assert(!shown.has(hidden), `${hidden} must stay hidden`);
  check("lists each app and hides archived, helper and Marion sessions");

  const state = (id: string) => {
    const session = shown.get(id);
    return session && [session.origin, session.status, session.open, session.reply];
  };
  assert.deepEqual(state(claude(FIXTURE.claudeOpen)), ["desktop", "working", true, "connect"]);
  assert.deepEqual(state(claude(FIXTURE.claudeClosed)), ["desktop", "idle", false, "send"]);
  assert.deepEqual(state(claude(FIXTURE.claudeTerminal)), ["terminal", "idle", false, "send"]);
  assert.deepEqual(state(codex(FIXTURE.codexOpen)), ["desktop", "idle", true, "queue"]);
  assert.deepEqual(state(codex(FIXTURE.codexClosed)), ["desktop", "idle", false, "send"]);
  assert.deepEqual(state(antigravity(FIXTURE.antigravityOpen)), ["desktop", "idle", true, "app"]);
  assert.deepEqual(state(antigravity(FIXTURE.antigravityClosed)), ["desktop", "idle", false, "send"]);
  assert.equal(shown.get(antigravity(FIXTURE.antigravityOpen))?.folder, "/work/home page");
  check("finds the open sessions and the safe way to reply to each");

  for (const id of shown.keys()) {
    const transcript = await service.read({ id, limit: 100 });
    assert(isExternalSessionTranscript(JSON.parse(JSON.stringify(transcript))));
    assert(transcript.messages.length > 0, `${id} has messages`);
  }
  const opened = await service.read({ id: claude(FIXTURE.claudeOpen), limit: 100 });
  assert.deepEqual(
    opened.messages.map(({ role }) => role),
    ["user", "tool", "assistant"],
  );
  assert.equal(opened.messages[1]?.text, "Read: /work/site/form.ts\nBash: Run the tests");
  assert.equal((await service.read({ id: claude(FIXTURE.claudeOpen), limit: 1 })).earlier, true);
  check("reads the messages and joins the tool steps");

  const closed = [claude(FIXTURE.claudeClosed), codex(FIXTURE.codexClosed), antigravity(FIXTURE.antigravityClosed)];
  for (const id of closed) assert.equal((await reply(id, "One")).state, "sent");
  assert.equal((await find(closed[0] ?? ""))?.replying, true);
  await Promise.all(closed.map((id) => reply(id, "Two; $(touch nothing) --help")));
  for (const id of closed) {
    await answered(id, "One");
    await answered(id, "Two; $(touch nothing) --help");
    assert.equal((await texts(id)).filter((text) => text.startsWith("Answer to:")).length, 2);
  }
  assert(!calls().includes("bypassPermissions"));
  check("answers closed sessions in order and does not skip approvals");

  await reply(claude(FIXTURE.claudeClosed), "FAIL");
  await waitFor(async () => {
    const { error } = await service.read({ id: claude(FIXTURE.claudeClosed), limit: 10 });
    return error === "The model is not available now.";
  }, 10_000);
  await reply(claude(FIXTURE.claudeClosed), "Again");
  await answered(claude(FIXTURE.claudeClosed), "Again");
  assert.equal((await service.read({ id: claude(FIXTURE.claudeClosed), limit: 10 })).error, null);
  check("shows a failed reply and clears it with the next one");

  await reply(antigravity(FIXTURE.antigravityClosed), "SLOW");
  await waitFor(async () => (await texts(antigravity(FIXTURE.antigravityClosed))).includes("SLOW"), 10_000);
  service.stop(antigravity(FIXTURE.antigravityClosed));
  await waitFor(async () => (await find(antigravity(FIXTURE.antigravityClosed)))?.replying === false, 5_000);
  check("stops a reply");

  assert.equal((await reply(codex(FIXTURE.codexOpen), "For the open app")).state, "queued");
  assert(!(await texts(codex(FIXTURE.codexOpen))).includes("Answer to: For the open app"));
  await assert.rejects(reply(antigravity(FIXTURE.antigravityOpen), "No"), /open in its app/u);
  await assert.rejects(reply(claude(FIXTURE.claudeOpen), "No"), /open in its app/u);
  await assert.rejects(reply(codex(FIXTURE.codexOpen), "No", true), /Only a Claude session/u);
  check("never starts a second program on an open session");

  const copy = await reply(claude(FIXTURE.claudeOpen), "In a copy", true);
  assert.equal(copy.state, "copied");
  await answered(copy.id, "In a copy");
  assert(!(await texts(claude(FIXTURE.claudeOpen))).includes("In a copy"));
  check("continues an open Claude session in a copy");

  await service.setClaudeReplies(true);
  const plugin = join(paths.claude, "skills", "marion-agent-replies");
  assert(existsSync(join(plugin, ".claude-plugin", "plugin.json")));
  assert.equal((await find(claude(FIXTURE.claudeOpen)))?.reply, "restart");
  const inbox = join(paths.claude, "marion-agent-replies", FIXTURE.claudeOpen);
  mkdirSync(inbox, { recursive: true });
  writeFileSync(join(inbox, "ready"), "");
  assert.equal((await find(claude(FIXTURE.claudeOpen)))?.reply, "queue");
  assert.equal((await reply(claude(FIXTURE.claudeOpen), "To the open session")).state, "queued");
  const [waiting] = readdirSync(inbox).filter((name) => name.endsWith(".reply"));
  assert.equal(readFileSync(join(inbox, waiting ?? ""), "utf8"), "To the open session");
  await service.setClaudeReplies(false);
  assert(!existsSync(plugin) && !existsSync(join(paths.claude, "marion-agent-replies")));
  check("adds and fully removes the Claude plugin");

  await service.open(codex(FIXTURE.codexClosed));
  await service.open(antigravity(FIXTURE.antigravityClosed));
  await service.open(claude(FIXTURE.claudeClosed));
  assert.deepEqual(links, [`codex://threads/${FIXTURE.codexClosed}`, "antigravity://"]);
  assert(calls().includes('"--desktop"'));
  check("opens a session in its own app");

  failOpenFiles = true;
  await assert.rejects(reply(codex(FIXTURE.codexClosed), "No"), /could not check/u);
  failOpenFiles = false;
  writeFileSync(paths.live, "broken");
  await waitFor(async () => {
    try {
      await reply(claude(FIXTURE.claudeClosed), "No");
      return false;
    } catch (error) {
      return error instanceof Error && error.message.includes("could not check");
    }
  }, 5_000);
  assert((await service.list()).sessions.some(({ app }) => app === "claude"));
  await assert.rejects(service.read({ id: claude(FIXTURE.codexOpen), limit: 10 }), /not on this computer/u);
  check("refuses a reply when it cannot check that the session is closed");
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  service.stopAll();
  held.kill();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 2));
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  await rm(home, { recursive: true, force: true });
}
