import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentCompaction } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import type { AgentClient } from "../src/backend/agent-client";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { requireProviderDriver } from "../src/backend/provider-drivers";
import { installFakeAgent, readJsonl, startThread, stopClients } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.marion-build/pi-compaction-failure-threshold-e2e");
const NO_OP = "already compacted";
const TOO_SMALL = "cannot be reduced further without losing the latest exchange";
const CONTEXT_TOO_SMALL = sourceText("error.provider.opencodeContextTooSmall");

interface Case {
  name: string;
  contextWindow: number;
  tokens: number;
  error: string;
  compaction?: AgentCompaction;
  expect: { outcome: "compact" } | { outcome: "fail"; message: string };
}

const CASES: Case[] = [
  {
    name: "1M window, no-op at 190K (over the 180K default) fails",
    contextWindow: 1_000_000,
    tokens: 190_000,
    error: NO_OP,
    expect: { outcome: "fail", message: NO_OP },
  },
  {
    name: "1M window, no-op at 130K (under the 180K default) is already compact",
    contextWindow: 1_000_000,
    tokens: 130_000,
    error: NO_OP,
    expect: { outcome: "compact" },
  },
  {
    name: "32K window, no-op at 21K (over 65% = 20,800) fails",
    contextWindow: 32_000,
    tokens: 21_000,
    error: NO_OP,
    expect: { outcome: "fail", message: NO_OP },
  },
  {
    name: "64K window, no-op at 42K (over 65% = 41,600) fails",
    contextWindow: 64_000,
    tokens: 42_000,
    error: NO_OP,
    expect: { outcome: "fail", message: NO_OP },
  },
  {
    name: "64K window, no-op at 40K (under 65%) is already compact",
    contextWindow: 64_000,
    tokens: 40_000,
    error: NO_OP,
    expect: { outcome: "compact" },
  },
  {
    name: "1M window, too-small at 190K (over the 180K default) reports the context-too-small error",
    contextWindow: 1_000_000,
    tokens: 190_000,
    error: TOO_SMALL,
    expect: { outcome: "fail", message: CONTEXT_TOO_SMALL },
  },
  {
    name: "a 400K bot setting, no-op at 190K is already compact",
    contextWindow: 1_000_000,
    tokens: 190_000,
    error: NO_OP,
    compaction: { mode: "custom", tokens: 400_000 },
    expect: { outcome: "compact" },
  },
  {
    name: "a 100K bot setting, no-op at 130K fails",
    contextWindow: 1_000_000,
    tokens: 130_000,
    error: NO_OP,
    compaction: { mode: "custom", tokens: 100_000 },
    expect: { outcome: "fail", message: NO_OP },
  },
];

interface CaseReport {
  name: string;
  compactSent: boolean;
  outcome: "compact" | "fail";
  message: string | null;
}

const report: { passed: boolean; cases: CaseReport[]; failures: string[]; error?: string } = {
  passed: false,
  cases: [],
  failures: [],
};
const root = await mkdtemp(join(tmpdir(), "marion-pi-compaction-failure-"));
const clients: AgentClient[] = [];

async function runCase(index: number, item: Case): Promise<void> {
  const dir = join(root, String(index));
  const log = join(dir, "agent.jsonl");
  const executable = join(dir, "bin", "pi");
  await installFakeAgent(executable, "pi-cache", {
    FAKE_LOG: log,
    FAKE_DIR: dir,
    FAKE_CONTEXT_WINDOW: String(item.contextWindow),
    FAKE_CONTEXT_TOKENS: String(item.tokens),
    FAKE_COMPACT_ERROR: item.error,
  });
  const client = requireProviderDriver("deepseek").createClient(
    { executable, version: "1.6.0", source: "managed" },
    10_000,
    { apiKey: () => null, customProviders: () => [], mcpServers: () => [], promptCacheTtl: () => "5m" },
  );
  clients.push(client);
  client.start();
  const thread = await startThread(client, { cwd: dir, ...(item.compaction ? { compaction: item.compaction } : {}) });
  const result: CaseReport = await runCauseEffect(
    client.request("thread/compact/start", { threadId: thread }, (value) => value),
  ).then(
    (): CaseReport => ({ name: item.name, compactSent: false, outcome: "compact", message: null }),
    (error: unknown): CaseReport => ({
      name: item.name,
      compactSent: false,
      outcome: "fail",
      message: error instanceof Error ? error.message : String(error),
    }),
  );
  result.compactSent = (await readJsonl<{ event: string }>(log)).some((entry) => entry.event === "compact");
  report.cases.push(result);
  if (!result.compactSent) report.failures.push(`${item.name}: Pi got no compact command.`);
  if (result.outcome !== item.expect.outcome)
    report.failures.push(`${item.name}: the compaction ended as ${result.outcome}, not ${item.expect.outcome}.`);
  else if (item.expect.outcome === "fail" && result.message !== item.expect.message)
    report.failures.push(`${item.name}: the failure reads "${result.message}", not "${item.expect.message}".`);
}

try {
  for (const [index, item] of CASES.entries()) await runCase(index, item);
  report.passed = report.failures.length === 0;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  await stopClients(clients);
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}
