import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sourceText } from "@marion/i18n/source";
import { Deferred, Effect } from "effect";
import type { AgentClient } from "../src/backend/agent-client";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { PiAgentClient } from "../src/backend/pi-client";
import { getRecord, getString } from "../src/backend/protocol";
import type { SilenceClock } from "../src/backend/turn-silence";
import { installFakeAgent, startThread, stopClients } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.marion-build/pi-turn-silence-e2e");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const root = await mkdtemp(join(tmpdir(), "marion-pi-turn-silence-"));
const STALLED = sourceText("error.agent.turnStalled", { provider: "Pi" });
const clients: AgentClient[] = [];

class TestClock implements SilenceClock {
  #now = 1_000_000_000_000;
  #wake: Deferred.Deferred<void> | null = null;

  now = () => this.#now;

  sleep = () =>
    Effect.suspend(() => {
      const wake = Deferred.makeUnsafe<void>();
      this.#wake = wake;
      return Deferred.await(wake);
    });

  async pass(ms: number, ended: () => boolean, asleepMs = 0): Promise<void> {
    for (let left = ms; left > 0 && !ended(); left -= MINUTE) {
      await waitFor("the silence check to wait", () => this.#wake !== null || ended());
      const wake = this.#wake;
      this.#wake = null;
      this.#now += MINUTE + (left === ms ? asleepMs : 0);
      if (wake) await runCauseEffect(Deferred.succeed(wake, undefined));
    }
    await new Promise((done) => setTimeout(done, 20));
  }
}

async function waitFor(label: string, read: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!read()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setImmediate(done));
  }
}

interface RunningTurn {
  clock: TestClock;
  ended: () => boolean;
  outcome: () => string;
  signal(name: string): Promise<void>;
  pass(ms: number, asleepMs?: number): Promise<void>;
  questions: () => number;
}

async function begin(name: string): Promise<RunningTurn> {
  const executable = join(root, name, "pi");
  await installFakeAgent(executable, "pi-silence", { FAKE_LOG: join(root, `${name}.jsonl`), FAKE_DIR: root });
  const clock = new TestClock();
  const client = new PiAgentClient({ executable, version: "1.4.0", source: "managed" }, { silenceClock: clock });
  clients.push(client);
  client.start();
  let status: string | null = null;
  let error: string | null = null;
  let questions = 0;
  let records = 0;
  client.on("request", () => {
    questions += 1;
  });
  client.on("notification", ({ method, params }) => {
    records += 1;
    if (method === "error") error = getString(getRecord(params, "error"), "message");
    if (method === "turn/completed") status = getString(getRecord(params, "turn"), "status");
  });
  const thread = await startThread(client, { cwd: root });
  const response = await runCauseEffect(
    client.request(
      "turn/start",
      { threadId: thread, input: [{ type: "text", text: "work", text_elements: [] }] },
      (value) => value,
    ),
  );
  const turnId = getString(getRecord(response, "turn"), "id");
  const ended = () => status !== null;
  return {
    clock,
    ended,
    outcome: () => (status === null ? "running" : error === STALLED ? "stalled" : status),
    questions: () => questions,
    pass: (ms, asleepMs) => clock.pass(ms, ended, asleepMs),
    signal: async (text) => {
      const before = records + questions;
      await runCauseEffect(
        client.request(
          "turn/steer",
          {
            threadId: thread,
            expectedTurnId: turnId,
            clientUserMessageId: text,
            input: [{ type: "text", text, text_elements: [] }],
          },
          (value) => value,
        ),
      );
      if (text === "tool-start" || text === "ask") await waitFor(text, () => records + questions > before);
      await new Promise((done) => setTimeout(done, 20));
    },
  };
}

const checks: { name: string; passed: boolean; seen: string }[] = [];
const check = (name: string, seen: string, expected: string) => checks.push({ name, passed: seen === expected, seen });
let failure: string | undefined;

try {
  const quiet = await begin("quiet");
  await quiet.pass(9 * MINUTE);
  check("a silent turn runs for 9 minutes", quiet.outcome(), "running");
  await quiet.pass(2 * MINUTE);
  check("a silent turn with no open tool ends after 10 minutes", quiet.outcome(), "stalled");

  const slept = await begin("slept");
  await slept.pass(5 * MINUTE);
  await slept.pass(MINUTE, 8 * HOUR);
  check("8 hours of computer sleep do not end a turn", slept.outcome(), "running");
  await slept.pass(3 * MINUTE);
  check("the time before and after the sleep still counts", slept.outcome(), "running");
  await slept.pass(2 * MINUTE);
  check("a turn that stays silent after the sleep ends", slept.outcome(), "stalled");

  const tool = await begin("tool");
  await tool.signal("tool-start");
  await tool.pass(2 * HOUR + 50 * MINUTE);
  check("a silent open tool runs for 2 hours 50 minutes", tool.outcome(), "running");
  await tool.pass(MINUTE, 8 * HOUR);
  check("computer sleep does not count for an open tool", tool.outcome(), "running");
  await tool.pass(12 * MINUTE);
  check("an open tool with no activity for 3 hours ends", tool.outcome(), "stalled");

  const long = await begin("long");
  await long.signal("tool-start");
  for (let hours = 0; hours < 24; hours += 2) {
    await long.pass(2 * HOUR);
    await long.signal("tool-output");
  }
  check("a tool that works for 24 hours with some output is never stopped", long.outcome(), "running");
  await long.signal("tool-end");
  await long.signal("done");
  await waitFor("the long turn", long.ended);
  check("the long turn completes", long.outcome(), "completed");

  const asks = await begin("asks");
  await asks.signal("ask");
  await asks.pass(10 * HOUR);
  check("a turn that waits for the owner is never stopped", `${asks.outcome()} ${asks.questions()}`, "running 1");

  const compacts = await begin("compacts");
  await compacts.signal("compact-start");
  await compacts.pass(2 * HOUR);
  check("a compaction has the tool limit", compacts.outcome(), "running");
  await compacts.pass(HOUR + 2 * MINUTE);
  check("a compaction that hangs for 3 hours ends", compacts.outcome(), "stalled");
} catch (error) {
  failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  await stopClients(clients);
  await rm(root, { recursive: true, force: true });
}
const report = { passed: failure === undefined && checks.every((entry) => entry.passed), checks, failure };
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exit(report.passed ? 0 : 1);
