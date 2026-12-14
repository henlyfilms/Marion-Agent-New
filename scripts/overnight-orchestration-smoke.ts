import assert from "node:assert/strict";
import type { ConversationMessage, QueueDelivery } from "@marion/contracts/ipc";
import { argument, connectChannelE2e, writeReport } from "./channel-e2e-support";

const TURN_MS = Number(argument("turn-ms") ?? 900_000);
const GEMINI_MODEL = argument("gemini-model") ?? "gemini-4-neon";
const GEMINI_EFFORT = argument("gemini-effort") ?? "high";
const CLAUDE_MODEL = argument("claude-model") ?? "claude-opus-5-5";
const ORCHESTRATOR_MODEL = argument("orchestrator-model") ?? CLAUDE_MODEL;
const ROUNDS = Number(argument("rounds") ?? 5);
const run = crypto.randomUUID().slice(0, 6);

interface Observation {
  at: string;
  agent: string;
  status: string;
}

interface Report {
  run: string;
  models: { orchestrator: string; claude: string; gemini: string };
  rounds: number;
  agents: Record<string, { id: string; provider: string; model: string }>;
  observations: Observation[];
  workerReplies: Record<string, string>;
  orchestratorFinal: string | null;
  overlapMs: number | null;
  errors: string[];
  codexUsed: boolean;
  passed: boolean;
}

const report: Report = {
  run,
  models: { orchestrator: ORCHESTRATOR_MODEL, claude: CLAUDE_MODEL, gemini: GEMINI_MODEL },
  rounds: ROUNDS,
  agents: {},
  observations: [],
  workerReplies: {},
  orchestratorFinal: null,
  overlapMs: null,
  errors: [],
  codexUsed: false,
  passed: false,
};

const session = await connectChannelE2e("overnight-orchestration-smoke");
const { page } = session;
page.on("pageerror", (error) => report.errors.push(`page: ${error.message}`));
const created: string[] = [];

const createAgent = (
  name: string,
  provider: "claude" | "antigravity",
  model: string,
  description: string,
  reasoningEffort: "medium" | "high" = "medium",
) =>
  page.evaluate(
    (input) =>
      window.marion.agent.createAgent({
        ...input,
        avatarHue: null,
        initialMessage: "Reply with the single word ready. Do not use tools.",
      }),
    { name, description, avatarSeed: `smoke-${name.toLowerCase()}`, provider, model, reasoningEffort },
  );

const queue = (agentId: string) => page.evaluate((id) => window.marion.agent.listQueue(id), agentId);

const messages = async (agentId: string): Promise<ConversationMessage[]> =>
  (await page.evaluate((id) => window.marion.agent.readConversation(id), agentId)).messages;

const busy = (deliveries: QueueDelivery[]) =>
  deliveries.some((delivery) => ["queued", "starting", "running"].includes(delivery.status));

function assistantText(list: ConversationMessage[], marker: string): string | null {
  const hit = [...list]
    .reverse()
    .find((message) => message.author !== "user" && message.status === "completed" && message.text.includes(marker));
  return hit?.text ?? null;
}

try {
  const orchestrator = await createAgent(`Lead${run}`, "claude", ORCHESTRATOR_MODEL, "Overnight smoke orchestrator.");
  created.push(orchestrator.id);
  const scout = await createAgent(`Scout${run}`, "claude", CLAUDE_MODEL, "Overnight smoke Claude worker.");
  created.push(scout.id);
  const gem = await createAgent(
    `Gem${run}`,
    "antigravity",
    GEMINI_MODEL,
    "Overnight smoke Gemini worker.",
    GEMINI_EFFORT === "high" ? "high" : "medium",
  );
  created.push(gem.id);
  for (const [role, agent] of [
    ["orchestrator", orchestrator],
    ["claude", scout],
    ["gemini", gem],
  ] as const)
    report.agents[role] = {
      id: agent.id,
      provider: agent.provider,
      model: `${agent.model}/${agent.reasoningEffort}`,
    };
  assert.equal(gem.provider, "antigravity");
  assert.equal(gem.model, GEMINI_MODEL);

  const scoutTask = `Read-only task. Do not edit files. Count the entries in your current working directory with a shell or file tool, then reply with exactly one line: SCOUT-OK ${run} round=K entries=<count> sum=<sum of the integers 1 to 20>.`;
  const gemTask = `Read-only task. Do not edit files. List your current working directory with a tool, then reply with exactly one line: GEM-OK ${run} round=K entries=<count> product=<12 times 12>.`;
  const prompt = [
    `This is an automated orchestration smoke test, run ${run}. Do ${ROUNDS} rounds, numbered 1 to ${ROUNDS}.`,
    "Round K: in ONE turn, call the marion send_message tool twice, back to back, with expectsReply true. Replace K in each text with the round number:",
    `- to agent id ${scout.id} with this text: ${scoutTask}`,
    `- to agent id ${gem.id} with this text: ${gemTask}`,
    "Then end your turn with a one-line status. Do not do the tasks yourself. Do not wait in a loop: Marion Agent delivers each reply to you as a new message.",
    "When you have BOTH replies of round K, start round K+1 in that turn.",
    `After both replies of round ${ROUNDS}, answer with exactly one line: ORCH-DONE ${run} rounds=${ROUNDS} scout=<the last SCOUT-OK line> gem=<the last GEM-OK line>.`,
    "If a send_message call is refused, answer with one line that starts with REFUSED and quotes the refusal.",
  ].join("\n");

  const settleBy = Date.now() + TURN_MS;
  for (const agent of [orchestrator, scout, gem]) {
    while (busy((await queue(agent.id)).deliveries)) {
      if (Date.now() > settleBy) throw new Error(`Timed out waiting for the first turn of ${agent.name}.`);
      await page.waitForTimeout(1_000);
    }
    const first = await queue(agent.id);
    for (const delivery of first.deliveries)
      if (delivery.error) report.errors.push(`${agent.name} first turn: ${delivery.error}`);
  }

  await page.evaluate((input) => window.marion.agent.sendMessage({ ...input, clientMessageId: crypto.randomUUID() }), {
    agentId: orchestrator.id,
    text: prompt,
  });

  const running = new Map<string, { start: number | null; end: number | null }>([
    [scout.id, { start: null, end: null }],
    [gem.id, { start: null, end: null }],
  ]);
  const deadline = Date.now() + TURN_MS;
  for (;;) {
    for (const [role, agent] of [
      ["orchestrator", orchestrator],
      ["claude", scout],
      ["gemini", gem],
    ] as const) {
      const snapshot = await queue(agent.id);
      const status = snapshot.deliveries.map((delivery) => delivery.status).join(",") || "idle";
      const last = report.observations.findLast((item) => item.agent === role);
      if (last?.status !== status) report.observations.push({ at: new Date().toISOString(), agent: role, status });
      for (const delivery of snapshot.deliveries) if (delivery.error) report.errors.push(`${role}: ${delivery.error}`);
      const window = running.get(agent.id);
      if (window) {
        const active = snapshot.deliveries.some((delivery) => ["starting", "running"].includes(delivery.status));
        if (active && window.start === null) window.start = Date.now();
        if (!active && window.start !== null && window.end === null) window.end = Date.now();
      }
    }
    const leadMessages = await messages(orchestrator.id);
    const refused = assistantText(leadMessages, "REFUSED");
    if (refused) throw new Error(`The lead reports a refusal: ${refused}`);
    const final = assistantText(leadMessages, `ORCH-DONE ${run}`);
    if (final && !busy((await queue(orchestrator.id)).deliveries)) {
      report.orchestratorFinal = final;
      break;
    }
    if (Date.now() > deadline) throw new Error("Timed out waiting for ORCH-DONE.");
    await page.waitForTimeout(1_000);
  }

  report.workerReplies.claude = assistantText(await messages(scout.id), `SCOUT-OK ${run} round=${ROUNDS}`) ?? "";
  report.workerReplies.gemini = assistantText(await messages(gem.id), `GEM-OK ${run} round=${ROUNDS}`) ?? "";
  const scoutWindow = running.get(scout.id);
  const gemWindow = running.get(gem.id);
  if (scoutWindow?.start && gemWindow?.start) {
    const overlap =
      Math.min(scoutWindow.end ?? Date.now(), gemWindow.end ?? Date.now()) -
      Math.max(scoutWindow.start, gemWindow.start);
    report.overlapMs = overlap;
  }
  const agentsNow = await page.evaluate(() => window.marion.agent.listAgents());
  report.codexUsed = agentsNow.some((agent) => created.includes(agent.id) && agent.provider === "codex");

  const orchestratorText = (await messages(orchestrator.id))
    .filter((message) => message.author !== "user")
    .map((message) => message.text)
    .join("\n");
  assert.ok(!/REFUSED|went between agents/u.test(orchestratorText), "No send_message call is refused.");
  assert.match(report.orchestratorFinal ?? "", new RegExp(`rounds=${ROUNDS}`, "u"), "The lead finishes every round.");
  assert.match(
    report.workerReplies.claude,
    new RegExp(`SCOUT-OK \\S+ round=${ROUNDS} entries=\\d+ sum=210`, "u"),
    "The Claude worker answers the last round.",
  );
  assert.match(
    report.workerReplies.gemini,
    new RegExp(`GEM-OK \\S+ round=${ROUNDS} entries=\\d+ product=144`, "u"),
    "The Gemini worker answers the last round.",
  );
  assert.match(report.orchestratorFinal ?? "", /sum=210/u, "The orchestrator has the Claude result.");
  assert.match(report.orchestratorFinal ?? "", /product=144/u, "The orchestrator has the Gemini result.");
  assert.equal(report.codexUsed, false, "No agent moved to Codex.");
  assert.equal(report.errors.length, 0, `No errors: ${report.errors.join(" | ")}`);
  report.passed = true;
} catch (error) {
  report.errors.push(error instanceof Error ? error.message : String(error));
} finally {
  if (!process.argv.includes("--keep"))
    for (const agentId of created)
      await page.evaluate((id) => window.marion.agent.deleteAgent(id), agentId).catch(() => undefined);
  const path = writeReport("overnight-orchestration-smoke", report);
  await session.close();
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${path}\n`);
  if (!report.passed) process.exitCode = 1;
}
