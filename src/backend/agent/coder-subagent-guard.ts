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

const SUBAGENT_TOOLS = new Set(["Task", "Agent"]);
const LABEL_LIMIT = 120;

export type UnfinishedSubagentState = "running" | "background";

export interface UnfinishedSubagent {
  id: string;
  label: string;
  state: UnfinishedSubagentState;
}

interface SubagentLaunch {
  label: string;
  background: boolean;
}

function messageContent(line: DynamicRecord): unknown[] {
  const message = line.message;
  if (!isDynamicRecord(message) || !Array.isArray(message.content)) return [];
  return message.content;
}

function subagentLabel(input: unknown): string {
  if (!isDynamicRecord(input)) return "Subagent";
  const label = [input.description, input.subagent_type, input.prompt].find(
    (value): value is string => isString(value) && value.trim().length > 0,
  );
  return (label ?? "Subagent").trim().slice(0, LABEL_LIMIT);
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

export function unfinishedSubagents(provider: CoderProvider, lines: readonly unknown[]): UnfinishedSubagent[] {
  return provider === "claude" ? claudeUnfinishedSubagents(lines) : [];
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
  ];
}
