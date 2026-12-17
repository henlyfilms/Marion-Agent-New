import type { OllamaMessage } from "./ollamaChat.ts";

const RECENT_TOOL_RESULTS = 4;
const SHORT_RESULT_CHARACTERS = 400;
const REMOVED_RESULT = "[This old result was removed. Use the tool again if you need it.]";

export const SUMMARY_INSTRUCTIONS =
  "You write a short record of a coding session so that the work can continue without the full history. Write plain text. Include: the goal of the user and all rules that the user gave, the decisions, the files that were read or changed and what changed, the commands with their important results, the problems, and the next steps. Keep exact file paths, names and commands. Do not continue the work. Do not invent facts.";

export function removeOldToolResults(
  messages: ReadonlyArray<OllamaMessage>,
): ReadonlyArray<OllamaMessage> {
  const results = messages.flatMap((message, index) => (message.role === "tool" ? [index] : []));
  const old = new Set(results.slice(0, -RECENT_TOOL_RESULTS));
  return messages.map((message, index) =>
    old.has(index) && message.content.length > SHORT_RESULT_CHARACTERS
      ? { ...message, content: REMOVED_RESULT }
      : message,
  );
}

const ROLE_NAMES = {
  system: "System",
  user: "User",
  assistant: "Assistant",
  tool: "Tool result",
} as const;

const shorten = (text: string, limit: number): string =>
  text.length <= limit
    ? text
    : `${text.slice(0, Math.ceil(limit * 0.7))}\n[...]\n${text.slice(-Math.floor(limit * 0.3))}`;

export function sessionRecord(messages: ReadonlyArray<OllamaMessage>, limit: number): string {
  const render = (perMessage: number) =>
    messages
      .map((message) => {
        const calls = (message.tool_calls ?? []).map(
          (call) =>
            `Tool call ${call.function.name}: ${shorten(JSON.stringify(call.function.arguments), perMessage)}`,
        );
        return [
          `${ROLE_NAMES[message.role]}: ${shorten(message.content, perMessage)}`,
          ...calls,
        ].join("\n");
      })
      .join("\n\n");
  let perMessage = limit;
  let record = render(perMessage);
  while (record.length > limit && perMessage > 100) {
    perMessage = Math.floor(perMessage / 2);
    record = render(perMessage);
  }
  return record.length <= limit ? record : shorten(record, limit);
}

export function compactedMessages(
  messages: ReadonlyArray<OllamaMessage>,
  summary: string,
  duringTurn: boolean,
  requestLimit: number,
): ReadonlyArray<OllamaMessage> {
  const request = messages.findLast((message) => message.role === "user");
  const parts = [`This is a record of the session until now:\n\n${summary.trim()}`];
  if (duringTurn && request !== undefined) {
    parts.push(
      `The last message of the user was:\n\n${shorten(request.content, requestLimit)}`,
      "Continue the work from this state.",
    );
  }
  const images = duringTurn ? request?.images : undefined;
  return [
    { role: "user", content: parts.join("\n\n"), ...(images === undefined ? {} : { images }) },
    ...(duringTurn ? [] : [{ role: "assistant" as const, content: "I have the record." }]),
  ];
}
