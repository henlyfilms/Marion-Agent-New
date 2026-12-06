import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import type { CoderProvider } from "./coder-relay-rules";

export const HEADLESS_SUBAGENT_RULE = [
  "This run is headless: the process ends when you give your final answer, and every subagent or background task that still runs then is stopped.",
  "Run subagents in the foreground and wait for each one to finish before you continue.",
  "Do not start background subagents or background shell tasks.",
  "Before your final answer, make sure that no subagent or task you started still runs.",
  "If a subagent could not finish, name it and say what it did not do.",
].join(" ");

export const HEADLESS_CLAUDE_ENVIRONMENT: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
};

export type HeadlessChildReporting = "stream-events" | "synchronous-result";

export const HEADLESS_CHILD_REPORTING: Readonly<Record<CoderProvider, HeadlessChildReporting>> = {
  claude: "stream-events",
  codex: "stream-events",
  gemini: "synchronous-result",
};

export function headlessCodexArgs(instructions: string = HEADLESS_SUBAGENT_RULE): string[] {
  return ["-c", `developer_instructions=${JSON.stringify(instructions)}`];
}

export function headlessGeminiPrompt(prompt: string, instructions: string = HEADLESS_SUBAGENT_RULE): string {
  return `${instructions}\n\n${prompt}`;
}

const SUBAGENT_TOOLS = new Set(["Task", "Agent"]);
const CODEX_SPAWN_TOOLS = new Set(["spawn_agent", "spawnAgent"]);
const CODEX_FINISHED_AGENT_STATES = new Set([
  "completed",
  "errored",
  "failed",
  "shutdown",
  "not_found",
  "notFound",
  "interrupted",
]);
const LABEL_LIMIT = 120;

type UnfinishedSubagentState = "running" | "background";

export interface UnfinishedSubagent {
  id: string;
  label: string;
  state: UnfinishedSubagentState;
}

interface SubagentLaunch {
  label: string;
  background: boolean;
}

interface CodexChild {
  label: string;
  finished: boolean;
}

function messageContent(line: DynamicRecord): unknown[] {
  const message = line.message;
  if (!isDynamicRecord(message) || !Array.isArray(message.content)) return [];
  return message.content;
}

function firstLabel(values: readonly unknown[], fallback: string): string {
  const label = values.find((value): value is string => isString(value) && value.trim().length > 0);
  return (label?.trim().split("\n", 1)[0] ?? fallback).slice(0, LABEL_LIMIT);
}

function subagentLabel(input: unknown): string {
  if (!isDynamicRecord(input)) return "Subagent";
  return firstLabel([input.description, input.subagent_type, input.prompt], "Subagent");
}

function claudeUnfinishedSubagents(lines: readonly unknown[]): UnfinishedSubagent[] {
  const launches = new Map<string, SubagentLaunch>();
  const answered = new Set<string>();
  for (const line of lines) {
    if (!isDynamicRecord(line)) continue;
    for (const block of messageContent(line)) {
      if (!isDynamicRecord(block)) continue;
      if (
        line.type === "assistant" &&
        block.type === "tool_use" &&
        isString(block.id) &&
        isString(block.name) &&
        SUBAGENT_TOOLS.has(block.name)
      ) {
        const background = isDynamicRecord(block.input) && block.input.run_in_background === true;
        launches.set(block.id, { label: subagentLabel(block.input), background });
      }
      if (line.type === "user" && block.type === "tool_result" && isString(block.tool_use_id))
        answered.add(block.tool_use_id);
    }
  }
  return [...launches].flatMap(([id, launch]): UnfinishedSubagent[] => {
    if (launch.background) return [{ id, label: launch.label, state: "background" }];
    return answered.has(id) ? [] : [{ id, label: launch.label, state: "running" }];
  });
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isString) : [];
}

function codexAgentStates(item: DynamicRecord): DynamicRecord {
  const states = item.agents_states ?? item.agentsStates;
  return isDynamicRecord(states) ? states : {};
}

function foldCodexCollabItem(agents: Map<string, CodexChild>, item: DynamicRecord): void {
  if (isString(item.tool) && CODEX_SPAWN_TOOLS.has(item.tool)) {
    const failed = item.status === "failed";
    for (const receiver of stringList(item.receiver_thread_ids ?? item.receiverThreadIds))
      if (!agents.has(receiver) || failed)
        agents.set(receiver, { label: firstLabel([item.prompt], "Subagent"), finished: failed });
  }
  for (const [id, state] of Object.entries(codexAgentStates(item))) {
    const agent = agents.get(id);
    if (!agent || !isDynamicRecord(state) || !isString(state.status)) continue;
    agent.finished = CODEX_FINISHED_AGENT_STATES.has(state.status);
  }
}

function codexUnfinishedSubagents(lines: readonly unknown[]): UnfinishedSubagent[] {
  const agents = new Map<string, CodexChild>();
  const commands = new Map<string, CodexChild>();
  for (const line of lines) {
    if (!isDynamicRecord(line) || (line.type !== "item.started" && line.type !== "item.completed")) continue;
    const item = line.item;
    if (!isDynamicRecord(item) || !isString(item.id)) continue;
    if (item.type === "collab_tool_call") foldCodexCollabItem(agents, item);
    if (item.type === "command_execution")
      commands.set(item.id, {
        label: commands.get(item.id)?.label ?? firstLabel([item.command], "Shell command"),
        finished: line.type === "item.completed",
      });
  }
  return [...agents, ...commands].flatMap(([id, child]): UnfinishedSubagent[] =>
    child.finished ? [] : [{ id, label: child.label, state: "running" }],
  );
}

export function unfinishedSubagents(provider: CoderProvider, lines: readonly unknown[]): UnfinishedSubagent[] {
  switch (provider) {
    case "claude":
      return claudeUnfinishedSubagents(lines);
    case "codex":
      return codexUnfinishedSubagents(lines);
    case "gemini":
      return [];
  }
}

export function unfinishedSubagentLines(subagents: readonly UnfinishedSubagent[] | undefined): string[] {
  if (!subagents || subagents.length === 0) return [];
  return [
    `Subagents: ${subagents.length} did not finish before the headless coder exited. Their work may be missing or partial. Check the folder before you report the result as done:`,
    ...subagents.map(({ label, state }) =>
      state === "background"
        ? `- ${label} (started in the background; Marion Agent cannot confirm that it finished)`
        : `- ${label} (still running when the coder exited)`,
    ),
    "Marion Agent stopped the processes that the coder left behind. The next run in this folder starts a new session, so it does not replay these subagents.",
  ];
}
