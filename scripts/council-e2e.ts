import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type AgentModelOption,
  COUNCIL_PROVIDERS,
  type ConversationWorkRun,
  type CouncilProvider,
  isConversationWorkRun,
} from "@marion/contracts/ipc";
import { OWNER_COMMANDS, ownerCommandOf } from "@marion/contracts/owner-commands";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { Effect, Fiber } from "effect";
import {
  type CouncilOptions,
  councilReport,
  labelledAnswers,
  readReview,
  runCouncil,
  tallyVotes,
} from "../src/backend/agent/council";
import { expandOwnerCommand } from "../src/backend/agent/owner-commands";
import { browser, fakeCodexSource, OFF_PROVIDERS, prepareFolders, waitFor } from "./teammate-reply-fakes";

const OUT = resolve(import.meta.dirname, "../.marion-build/council-e2e");
const report: { checks: string[]; passed: boolean; error?: string } = { checks: [], passed: false };
const check = (name: string) => report.checks.push(name);

const model = (provider: CouncilProvider): AgentModelOption => ({
  provider,
  id: `${provider}-model`,
  name: provider,
  description: "",
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: ["medium"],
});

function letterOf(prompt: string, provider: CouncilProvider): string {
  const answers = JSON.parse(prompt.split("<answers>\n")[1]?.split("\n</answers>")[0] ?? "[]");
  assert.ok(Array.isArray(answers));
  const found = answers.filter(isDynamicRecord).find((item) => item.answer === `Answer of ${provider}`);
  assert.ok(found, `The review prompt has the answer of ${provider}.`);
  return String(found.label);
}

function council(votes: Partial<Record<CouncilProvider, CouncilProvider | "bad" | "off" | "silent">>) {
  const shown: ConversationWorkRun[] = [];
  const prompts: { provider: CouncilProvider; prompt: string }[] = [];
  const options: CouncilOptions = {
    runId: "council-1",
    input: { question: "Tabs or spaces?" },
    seat: (provider) =>
      votes[provider] === "off"
        ? Effect.fail(new Error(`${provider} is off.`))
        : Effect.succeed({ provider, model: model(provider) }),
    ask: ({ provider }, prompt) => {
      prompts.push({ provider, prompt });
      if (!prompt.includes("<answers>")) return Effect.succeed(`Answer of ${provider}`);
      const vote = votes[provider];
      if (vote === "silent") return Effect.fail(new Error("No review."));
      if (!vote || vote === "off" || vote === "bad") return Effect.succeed("I like all of them.");
      return Effect.succeed(
        `Here is my vote: {"best": "${letterOf(prompt, vote)}", "objection": "Risk by ${provider}"}`,
      );
    },
    show: (run) => {
      assert.ok(isConversationWorkRun(run), "Each council card passes the contract check.");
      shown.push(structuredClone(run));
    },
  };
  return { options, shown, prompts };
}

async function engine(): Promise<void> {
  const all = council({ claude: "codex", codex: "codex", antigravity: "codex" });
  const result = await Effect.runPromise(runCouncil(all.options));
  assert.equal(result.agreement, "unanimous");
  assert.equal(result.choice, "codex");
  assert.equal(all.prompts.length, 6, "Each member answers one time and votes one time.");
  assert.ok(result.members.every((member) => member.objection === `Risk by ${member.provider}`));
  assert.equal(all.shown[0]?.status, "running");
  assert.equal(all.shown.at(-1)?.status, "completed");
  for (const { prompt } of all.prompts.filter(({ prompt }) => prompt.includes("<answers>")))
    assert.doesNotMatch(prompt.split("<answers>")[0] ?? "", /claude|codex|gemini|chatgpt/iu);
  check("three members answer, vote with hidden names and agree");

  const most = await Effect.runPromise(
    runCouncil(council({ claude: "claude", codex: "claude", antigravity: "codex" }).options),
  );
  assert.deepEqual([most.agreement, most.choice], ["majority", "claude"]);
  const split = await Effect.runPromise(
    runCouncil(council({ claude: "claude", codex: "codex", antigravity: "antigravity" }).options),
  );
  assert.deepEqual([split.agreement, split.choice], ["split", null]);
  check("a majority and a split give the right result");

  const oneBad = await Effect.runPromise(
    runCouncil(council({ claude: "codex", codex: "codex", antigravity: "bad" }).options),
  );
  assert.deepEqual([oneBad.agreement, oneBad.choice], ["unanimous", "codex"]);
  const oneVote = await Effect.runPromise(
    runCouncil(council({ claude: "codex", codex: "silent", antigravity: "bad" }).options),
  );
  assert.deepEqual([oneVote.agreement, oneVote.choice], ["split", null]);
  check("a review without a valid vote never counts as a vote");

  const offOne = await Effect.runPromise(
    runCouncil(council({ claude: "codex", codex: "codex", antigravity: "off" }).options),
  );
  assert.equal(offOne.members.find((member) => member.provider === "antigravity")?.error, "antigravity is off.");
  assert.equal(offOne.agreement, "unanimous");
  assert.match(councilReport({ question: "Q" }, offOne), /"didNotAnswer":"antigravity is off\."/u);
  const single = await Effect.runPromise(
    runCouncil(council({ claude: "claude", codex: "off", antigravity: "off" }).options),
  );
  assert.deepEqual([single.agreement, single.choice], ["single", "claude"]);
  check("a member that is off is named and does not stop the others");

  const nobody = council({ claude: "off", codex: "off", antigravity: "off" });
  await assert.rejects(Effect.runPromise(runCouncil(nobody.options)), /No council member could answer/u);
  assert.equal(nobody.shown.at(-1)?.status, "failed");
  check("a council with no member fails with the reason");

  const slow = council({});
  const fiber = Effect.runFork(runCouncil({ ...slow.options, ask: () => Effect.never }));
  await waitFor("the running council", () => slow.shown.some((run) => run.council?.members.every((one) => one.model)));
  await Effect.runPromise(Fiber.interrupt(fiber));
  assert.equal(slow.shown.at(-1)?.status, "stopped");
  check("a stop ends the card");

  const answers = COUNCIL_PROVIDERS.map((provider) => ({ provider, answer: provider }));
  const orders = answers.map((_, turn) =>
    labelledAnswers(answers, turn)
      .map(({ provider }) => provider)
      .join(),
  );
  assert.equal(new Set(orders).size, COUNCIL_PROVIDERS.length, "Each member sees another order.");
  assert.equal(readReview('{"best":"D"}', labelledAnswers(answers, 0)), null);
  assert.deepEqual(tallyVotes([]), { agreement: "split", choice: null });
  assert.deepEqual(
    tallyVotes([
      { vote: "claude", supports: ["claude", "codex"] },
      { vote: "codex", supports: ["codex", "claude"] },
    ]),
    { agreement: "unanimous", choice: null },
    "Two members that recommend the same option agree, also when each one prefers its own text.",
  );
  assert.deepEqual(
    readReview(
      '{"best":"Answer B","same":["C","Z"],"objection":"Answer A is better on cost."}',
      labelledAnswers(answers, 0),
    ),
    {
      vote: "codex",
      supports: ["codex", "antigravity"],
      objection: "the answer of Claude is better on cost.",
    },
  );
  check("each voter sees another order of the answers");
}

function commands(): void {
  for (const name of OWNER_COMMANDS) {
    assert.deepEqual(ownerCommandOf(`/${name}`), { name, request: "" });
    const text = expandOwnerCommand(`/${name} First line\nSecond line`);
    assert.ok(!text.startsWith("/"), "A provider never sees the raw command.");
    assert.ok(text.endsWith("First line\nSecond line"));
  }
  assert.equal(ownerCommandOf("/debate x")?.name, "council");
  for (const text of ["/councils x", "/plan/file.md", "use /council", "/compact", "/help"])
    assert.equal(expandOwnerCommand(text), text);
  check("each command expands, and other text stays as it is");
}

function entries(fakes: string): DynamicRecord[] {
  const path = join(fakes, "codex.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line): unknown => JSON.parse(line))
    .filter(isDynamicRecord);
}

async function service(root: string): Promise<void> {
  const { userData, home, fakes } = prepareFolders(root);
  const codex = join(fakes, "codex");
  process.env.HOME = home;
  process.env.CODEX_HOME = join(home, ".codex");
  process.env.MARION_CODEX_PATH = codex;
  const source = fakeCodexSource(fakes).replace(
    "key: turn.key, started: true }",
    "key: turn.key, started: true, text }",
  );
  await writeFile(codex, source, { mode: 0o755 });
  writeFileSync(
    join(fakes, "script.json"),
    JSON.stringify({
      chair: [
        {
          calls: [
            {
              tool: "tool_call",
              arguments: { name: "marion.ask_council", arguments: { question: "Tabs or spaces? SCRIPT:member" } },
            },
          ],
          reply: "The council says: spaces.",
        },
      ],
      member: [{ reply: "Use spaces." }],
    }),
  );
  const { AgentService } = await import("../src/backend/agent-service");
  const { AgentStore } = await import("../src/backend/agent-store");
  const { runCauseEffect } = await import("../src/backend/effect-boundary");
  const { MailboxStore } = await import("../src/backend/mailbox-store");
  const { MarionDatabase } = await import("../src/backend/marion-database");
  const store = new AgentStore(userData, home, new MarionDatabase(userData));
  const agents = new AgentService({
    store,
    mailbox: new MailboxStore(userData, store.sharedRoot, store.database),
    browser,
    preferredProvider: "codex",
    offProviders: OFF_PROVIDERS,
  });
  try {
    await runCauseEffect(agents.initialize());
    const bot = await runCauseEffect(
      agents.createAgent({
        name: "Chair",
        description: "Leads.",
        avatarSeed: "chair",
        avatarHue: null,
        initialMessage: "/council Tabs or spaces? SCRIPT:chair",
      }),
    );
    const messages = () => runCauseEffect(agents.readConversation(bot.id)).then(({ messages }) => messages);
    await waitFor("the consensus", async () =>
      (await messages()).some((message) => message.text === "The council says: spaces."),
    );
    const all = await messages();
    assert.ok(all.some((message) => message.author === "user" && message.text.startsWith("/council Tabs or spaces?")));
    check("the chat keeps the command as the user typed it");
    const chair = entries(fakes).find((entry) => entry.key === "chair" && entry.started === true);
    assert.match(String(chair?.text), /marion\.ask_council/u);
    assert.match(String(chair?.text), /--- request of the user ---\nTabs or spaces\?/u);
    check("the provider gets the instructions of the command");
    const run = all.find((message) => message.workRun?.kind === "council")?.workRun;
    assert.equal(run?.status, "completed");
    assert.equal(run?.council?.agreement, "single");
    const members = new Map(run?.council?.members.map((member) => [member.provider, member]));
    assert.equal(members.get("codex")?.answer, "Use spaces.");
    assert.ok(members.get("claude")?.error);
    assert.ok(members.get("antigravity")?.error);
    check("the council card keeps the answer, and names each provider that is off");
    const result = JSON.stringify(entries(fakes).find((entry) => entry.toolResult !== undefined)?.toolResult);
    assert.match(result, /second opinion and not a consensus/u);
    assert.equal(entries(fakes).filter((entry) => entry.key === "member" && entry.started === true).length, 1);
    check("the bot gets the result one time");
    assert.ok(!agents.listSessions().sessions.some((session) => session.title?.startsWith("Tabs or spaces")));
    check("a council is not in the list of Builder sessions");
  } finally {
    await runCauseEffect(agents.stop());
  }
}

const root = await mkdtemp(join(tmpdir(), "marion-council-"));
try {
  commands();
  await engine();
  await service(root);
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  await rm(root, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exit(report.passed ? 0 : 1);
