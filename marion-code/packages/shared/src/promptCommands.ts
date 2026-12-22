export const PROMPT_COMMANDS = ["council", "second", "check"] as const;
export type PromptCommandName = (typeof PROMPT_COMMANDS)[number];

const PROMPT_COMMAND = /^\s*\/([a-z]+)(?=\s|$)([\s\S]*)$/iu;

const CHILD_RULES =
  "Call `orchestrator_capabilities` first and use only providers that it lists as available, each with its default model. Start the children with `delegate_task`, `role` research and the default `async` mode, all in the same step. A child does not see this thread: give each one the whole question, the facts and limits that it needs, and the file paths to read. Tell each child to read only, to change no file, to start no child of its own, and to answer in 300 words or fewer with one clear recommendation, its reasons and its largest risk. Put no secrets in a task. Then end your turn: each result wakes this thread.";

const INSTRUCTIONS: Record<PromptCommandName, (request: string) => string> = {
  council: (request) =>
    [
      request
        ? "The user calls a council to decide the question below. The members are one Claude, one Codex and one Antigravity (Gemini) child."
        : "The user calls a council of one Claude, one Codex and one Antigravity (Gemini) child. The question is the open decision in this thread. When there is none, ask the user for the question and stop.",
      CHILD_RULES,
      "Round 1: put the provider name in the title of each child, for example `Council: Gemini`. Each member answers alone. Do not tell a member what the others said.",
      "Round 2: when every member answered or failed, send each member that answered one message with `mc_thread_send`. Give it all answers as A, B and C, without provider names, and ask for its vote for the best answer and the most important fault that is still in that answer. A member can vote for each answer, also for its own, and each vote counts the same: add no other rule. End your turn again.",
      "Result: you are the chair. Put the decision in the first sentence. First compare what the answers recommend: when all recommend the same option, say that all members agree, also when their votes for the best answer differ. When two of three recommend the same option, that is a majority. Only when no two recommend the same option, say that they are split. Then give the votes and the best answer in one short sentence. Correct the chosen answer with the valid faults. For a minority, say in one sentence what it wanted and why. When a provider did not answer, name it. Leave out each part that has nothing to report. With only one answer, call it a second opinion and not a consensus. Never state a vote that a member did not give. Do not write code from the result unless the user asked for that.",
    ].join("\n"),
  second: (request) =>
    [
      `The user wants a second opinion on ${request ? "the question below" : "your last answer, plan or change in this thread"}. Ask one child of a provider that is not yours.`,
      CHILD_RULES,
      "When it answers, compare its answer with your own view on the facts. Say where you agree, where you differ and who is right, then give one recommendation. Name the provider that answered. Change no code unless the user asked for that.",
    ].join("\n"),
  check: (request) =>
    `The user wants you to check ${request ? "the work below" : "your last work in this thread"} as a strict reviewer who did not do it. Read the real diff and files again, and run the narrowest check that proves each claim. List what is wrong first, with the file, the line and the evidence. Correct the mistakes that are in the scope of the first request, then check again. Say plainly what you could not verify.`,
};

export function parsePromptCommand(
  text: string,
): { readonly name: PromptCommandName; readonly request: string } | null {
  const match = PROMPT_COMMAND.exec(text);
  const typed = match?.[1]?.toLowerCase();
  const name = PROMPT_COMMANDS.find((command) => command === typed);
  return name === undefined ? null : { name, request: (match?.[2] ?? "").trim() };
}

/** The user keeps the short command in the thread, and the provider gets these instructions. */
export function expandPromptCommand(text: string): string {
  const command = parsePromptCommand(text);
  if (command === null) return text;
  return [
    `The user sent the Marion Code command /${command.name}.`,
    INSTRUCTIONS[command.name](command.request),
    ...(command.request ? ["--- request of the user ---", command.request] : []),
  ].join("\n");
}
