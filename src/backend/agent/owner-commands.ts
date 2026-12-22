import { type OwnerCommandName, ownerCommandOf } from "@marion/contracts/owner-commands";

const COUNCIL_CALL =
  'Call marion.tool_call one time with name "marion.ask_council" and arguments {"question", "context"}. The members see only what you pass: put the whole question in question, and the facts, limits and options from this chat and its files that they need in context. Read a needed file first. Pass no secrets. Add members only when the user names providers. The call can take some minutes. Wait for it, then follow yourTask in its result.';

const INSTRUCTIONS = {
  council: (request) =>
    request
      ? `The user calls a council of Claude, ChatGPT and Gemini to decide the question below. ${COUNCIL_CALL}`
      : `The user calls a council of Claude, ChatGPT and Gemini. The question is the open decision in this chat. When this chat has no open decision, ask the user for the question and stop. ${COUNCIL_CALL}`,
  second: (request) =>
    `The user wants a second opinion on ${request ? "the question below" : "your last answer or plan in this chat"}. ${COUNCIL_CALL} Pass members with only one provider that is not yours: claude, codex or antigravity.`,
  plan: (request) =>
    `The user wants a plan for ${request ? "the task below" : "the open work in this chat"} before any work starts. Read what you need, but change nothing, send nothing and start no Builder or task in this turn. Give the goal, the steps in order with who does each one, the risks, and how each step is checked. End with the one question whether to start.`,
  recap: (request) =>
    `The user wants a recap of this chat${request ? " about the topic below" : ""}. Check the live state of tasks, Builders and teammates first; do not trust old messages. Give four short parts: Done, Decided, Still open, Next step. Put the proof, such as a file, a test or a link, on each done item. Leave out a part that is empty. Start no new work.`,
  check: (request) =>
    `The user wants you to check ${request ? "the work below" : "your last work in this chat"} as a strict reviewer who did not do it. Look at the real files, runs and results again, and run the narrowest check that proves each claim. List what is wrong first, with the evidence. Correct the mistakes that are yours and in the scope of the first request, then check again. Say plainly what you could not verify.`,
} as const satisfies Record<OwnerCommandName, (request: string) => string>;

export function expandOwnerCommand(text: string): string {
  const command = ownerCommandOf(text);
  if (!command) return text;
  return [
    `The user sent the Marion Agent command /${command.name}.`,
    INSTRUCTIONS[command.name](command.request),
    ...(command.request ? ["--- request of the user ---", command.request] : []),
  ].join("\n");
}
