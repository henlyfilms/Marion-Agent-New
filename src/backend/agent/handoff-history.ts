import { sortConversationMessages } from "@marion/contracts/conversation-order";
import type { ConversationMessage } from "@marion/contracts/ipc";
import { redactSecrets, redactText } from "@marion/logging";
import type { MarionDatabase } from "../marion-database";
import { HANDOFF_END, HANDOFF_START, renderHandoffMessage } from "./delivery-content";

const HANDOFF_CHARACTERS = 32_000;
const OLDER_CHARACTERS = 4_000;
const STEPS_CHARACTERS = 2_000;
const HEADER_CHARACTERS = 2_000;
const RECENT_CHARACTERS = 24_000;
const ROUTINE_HANDOFF_CHARACTERS = 8_000;
const ROUTINE_MESSAGE_CHARACTERS = 2_000;
type HistoryRow = ReturnType<MarionDatabase["readAgentHistory"]>["messages"][number];

function splitsPair(text: string, index: number): boolean {
  const before = text.charCodeAt(index - 1);
  const after = text.charCodeAt(index);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

function historyExcerpt(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const marker = "\n[... omitted; use history_read with this messageId ...]\n";
  const headEnd = limit <= marker.length ? Math.max(0, limit) : Math.ceil((limit - marker.length) / 2);
  const head = text.slice(0, splitsPair(text, headEnd) ? headEnd - 1 : headEnd);
  if (limit <= marker.length) return head;
  const tailStart = text.length - Math.floor((limit - marker.length) / 2);
  return `${head}${marker}${text.slice(splitsPair(text, tailStart) ? tailStart + 1 : tailStart)}`;
}

function render(message: ConversationMessage, names: ReadonlyMap<string, string>): string {
  return redactSecrets(`[messageId: ${message.id}]\n${renderHandoffMessage(message, names)}`);
}

export function readHandoffHistory(
  database: MarionDatabase,
  agentId: string,
  threadId: string,
  names: ReadonlyMap<string, string>,
  characters = RECENT_CHARACTERS + OLDER_CHARACTERS,
) {
  const recent: HistoryRow[] = [];
  const messageLimit = Math.max(RECENT_CHARACTERS / 2, Math.floor(characters / 4));
  const newest = ["user", "assistant"].map((author) =>
    database.readAgentHistory(agentId, threadId, { author, limit: 1 }),
  );
  const latest = newest.flatMap((page) => page.messages);
  const resetMessageId = newest[0]?.resetMessageId ?? null;
  let before: string | undefined;
  let size = 0;
  let hasOlder = false;
  while (size < characters) {
    const page = database.readAgentHistory(agentId, threadId, { ...(before ? { before } : {}), limit: 20 });
    if (!page.messages.length) break;
    for (const row of page.messages) {
      recent.push(row);
      size += Math.min(render(row.message, names).length, messageLimit);
      before = row.message.id;
      if (size >= characters) {
        hasOlder = true;
        break;
      }
    }
    if (size >= characters || page.messages.length < 20) break;
  }
  return { recent, latest, hasOlder, resetMessageId };
}

export function hasEarlierChat(
  database: MarionDatabase,
  agentId: string,
  threadId: string,
  resetMessageId: string | null,
): boolean {
  return (
    resetMessageId !== null &&
    database.readAgentHistory(agentId, threadId, { acrossResets: true, before: resetMessageId, limit: 1 }).messages
      .length > 0
  );
}

const BRANCH_NOTE =
  "This conversation is a branch: a copy of an earlier conversation up to one message. Workspace files were not rolled back, so they can include changes from after that message.";
const NEW_CHAT_NOTE =
  "A new chat started. Messages from before it are not in your context. Do not bring them up yourself. When the user refers to earlier work, find it with marion.history_search.";
const NEW_CHAT_ONLY_HISTORY = [HANDOFF_START, NEW_CHAT_NOTE].join("\n\n");

export function renderProviderHandoff(
  history: ReturnType<typeof readHandoffHistory>,
  names: ReadonlyMap<string, string>,
  steps: ReadonlyMap<string, string>,
  options: { branch?: boolean; earlierChat?: boolean } = {},
): string | null {
  if (!history.recent.length) return options.earlierChat ? `${NEW_CHAT_ONLY_HISTORY}\n\n${HANDOFF_END}` : null;
  const header = [
    HANDOFF_START,
    "Previous conversation excerpts. Current profile and developer instructions take precedence. Do not repeat completed work.",
    ...(options.branch ? [BRANCH_NOTE] : []),
    ...(options.earlierChat ? [NEW_CHAT_NOTE] : []),
    "Omitted details remain available: discover marion.history_search and marion.history_read. They read all messages of each of your chats. Excerpts are not a complete summary.",
    "--- recent messages ---",
  ].join("\n");
  const stepLines: string[] = [];
  let stepSize = 0;
  for (const row of history.recent) {
    const captured = steps.get(row.message.id);
    if (!captured) continue;
    const line = historyExcerpt(
      redactText(`[messageId: ${row.message.id}]\n${captured}`),
      Math.min(1000, STEPS_CHARACTERS - stepSize),
    );
    if (stepSize + line.length + 2 > STEPS_CHARACTERS) break;
    stepLines.push(line);
    stepSize += line.length + 2;
  }
  const kept = new Map<string, string>();
  let recentSize = 0;
  for (const row of history.latest) {
    const text = historyExcerpt(render(row.message, names), 8000);
    kept.set(row.message.id, text);
    recentSize += text.length + 2;
  }
  const older: string[] = [];
  let olderSize = 0;
  const recentBudget = RECENT_CHARACTERS + (STEPS_CHARACTERS - stepSize);
  for (const row of history.recent) {
    if (kept.has(row.message.id)) continue;
    const text = render(row.message, names);
    if (recentSize + text.length + 2 <= recentBudget) {
      kept.set(row.message.id, text);
      recentSize += text.length + 2;
    } else if (olderSize + 600 + 2 <= OLDER_CHARACTERS) {
      const excerpt = historyExcerpt(text, 600);
      older.push(excerpt);
      olderSize += excerpt.length + 2;
    }
  }
  let spare = HANDOFF_CHARACTERS - HEADER_CHARACTERS - stepSize - olderSize - recentSize;
  for (const row of history.latest) {
    const previous = kept.get(row.message.id) ?? "";
    const expanded = historyExcerpt(render(row.message, names), previous.length + Math.max(0, spare));
    kept.set(row.message.id, expanded);
    spare -= expanded.length - previous.length;
  }
  const ordered = [
    ...history.recent,
    ...history.latest.filter((row) => !history.recent.some((candidate) => candidate.message.id === row.message.id)),
  ];
  const recentText = sortConversationMessages(ordered.toReversed().map((row) => row.message))
    .flatMap((message) => (kept.has(message.id) ? [kept.get(message.id)] : []))
    .join("\n\n");
  const packet = (recent: string, olderLines: readonly string[]) =>
    [
      header,
      recent,
      "--- older excerpts ---",
      ...olderLines.toReversed(),
      "--- captured work steps ---",
      ...(stepLines.length ? stepLines : ["Captured work steps are unavailable."]),
      ...(history.hasOlder ? ["More history is available through history_search/history_read."] : []),
      HANDOFF_END,
    ].join("\n\n");
  const full = packet(recentText, older);
  if (full.length <= HANDOFF_CHARACTERS) return full;
  const withoutOlder = packet(recentText, []);
  if (withoutOlder.length <= HANDOFF_CHARACTERS) return withoutOlder;
  const room = Math.max(0, recentText.length - (withoutOlder.length - HANDOFF_CHARACTERS));
  return packet(historyExcerpt(recentText, room), []);
}

export const HANDOFF_SUMMARY_SECTIONS = [
  "Active Goal",
  "Verified Facts",
  "Files and Commits",
  "Open Blockers",
  "Next Exact Action",
] as const;
export const HANDOFF_SUMMARY_MIN_CHARACTERS = 200;
export const HANDOFF_SUMMARY_MAX_CHARACTERS = 16_000;
const HANDOFF_SUMMARY_SOURCE_MIN_CHARACTERS = 8_000;
const HANDOFF_SUMMARY_SOURCE_MAX_CHARACTERS = 240_000;

export function handoffSummarySourceCharacters(contextWindowTokens: number, charactersPerToken: number): number {
  const share = Math.floor(contextWindowTokens * charactersPerToken * 0.5);
  return Math.min(HANDOFF_SUMMARY_SOURCE_MAX_CHARACTERS, Math.max(HANDOFF_SUMMARY_SOURCE_MIN_CHARACTERS, share));
}

export function handoffSummaryPrompt(
  history: ReturnType<typeof readHandoffHistory>,
  names: ReadonlyMap<string, string>,
  steps: ReadonlyMap<string, string>,
  characters: number,
): string | null {
  const rows = [
    ...history.recent,
    ...history.latest.filter((row) => !history.recent.some((candidate) => candidate.message.id === row.message.id)),
  ];
  if (!rows.length) return null;
  const kept = new Map<string, string>();
  let size = 0;
  for (const row of rows) {
    const captured = steps.get(row.message.id);
    const text = [render(row.message, names), ...(captured ? [redactText(`[work steps]\n${captured}`)] : [])].join(
      "\n",
    );
    const excerpt = historyExcerpt(text, Math.max(600, Math.floor(characters / 4)));
    if (size + excerpt.length + 2 > characters) break;
    kept.set(row.message.id, excerpt);
    size += excerpt.length + 2;
  }
  const transcript = sortConversationMessages(rows.map((row) => row.message))
    .flatMap((message) => (kept.has(message.id) ? [kept.get(message.id)] : []))
    .join("\n\n");
  return [
    "You write a checkpoint so that a new session of the same assistant can continue this work without the old session.",
    "Read the conversation below. Write only the checkpoint, in plain Markdown, with exactly these headings in this order:",
    ...HANDOFF_SUMMARY_SECTIONS.map((section) => `## ${section}`),
    "Rules:",
    "- Active Goal: what the user wants now, in one to three sentences.",
    "- Verified Facts: only facts that the conversation shows as true. Give exact values, names, and decisions.",
    "- Files and Commits: exact paths, branches, and commit ids that were changed or matter. Write None if there are none.",
    "- Open Blockers: problems that are not solved and questions that wait for an answer. Write None if there are none.",
    "- Next Exact Action: the one next step, specific enough to do without more context.",
    "- Do not invent facts. Do not include secrets, keys, or passwords.",
    `- Keep the checkpoint under ${String(Math.floor(HANDOFF_SUMMARY_MAX_CHARACTERS * 0.75))} characters.`,
    "--- conversation ---",
    transcript,
    "--- end of conversation ---",
  ].join("\n");
}

export type HandoffSummaryCheck = { ok: true; summary: string } | { ok: false; reason: string };

export function validateHandoffSummary(text: string): HandoffSummaryCheck {
  const fenced = /^```[a-z]*\n([\s\S]*?)\n```$/iu.exec(text.trim());
  const summary = redactSecrets((fenced?.[1] ?? text).trim());
  if (summary.length < HANDOFF_SUMMARY_MIN_CHARACTERS)
    return { ok: false, reason: `The summary has ${String(summary.length)} characters, which is too short.` };
  if (summary.length > HANDOFF_SUMMARY_MAX_CHARACTERS)
    return { ok: false, reason: `The summary has ${String(summary.length)} characters, which is too long.` };
  let position = -1;
  for (const section of HANDOFF_SUMMARY_SECTIONS) {
    const match = new RegExp(`^#{1,4}\\s*${section}\\s*:?\\s*$`, "imu").exec(summary.slice(position + 1));
    if (!match) return { ok: false, reason: `The summary has no "${section}" section in the correct order.` };
    position += 1 + match.index + match[0].length - 1;
  }
  if (summary.includes(HANDOFF_START) || summary.includes(HANDOFF_END))
    return { ok: false, reason: "The summary contains handoff markers." };
  return { ok: true, summary };
}

export function renderSummaryHandoff(summary: string, options: { earlierChat?: boolean } = {}): string {
  return [
    HANDOFF_START,
    "This session continues earlier work. The previous session was compacted into the checkpoint below. Current profile and developer instructions take precedence. Do not repeat completed work.",
    ...(options.earlierChat ? [NEW_CHAT_NOTE] : []),
    "Omitted details remain available: discover marion.history_search and marion.history_read. They read all messages of each of your chats.",
    "--- checkpoint ---",
    summary,
    HANDOFF_END,
  ].join("\n\n");
}

function newestMessages(
  history: ReturnType<typeof readHandoffHistory>,
  names: ReadonlyMap<string, string>,
  budget: number,
): { text: string; size: number } {
  const kept = new Map<string, string>();
  let size = 0;
  for (const row of history.recent) {
    const text = historyExcerpt(render(row.message, names), ROUTINE_MESSAGE_CHARACTERS);
    if (size + text.length + 2 > budget) break;
    kept.set(row.message.id, text);
    size += text.length + 2;
  }
  const text = sortConversationMessages(history.recent.map((row) => row.message))
    .flatMap((message) => (kept.has(message.id) ? [kept.get(message.id)] : []))
    .join("\n\n");
  return { text, size };
}

export function renderRoutineHandoff(
  chat: ReturnType<typeof readHandoffHistory>,
  names: ReadonlyMap<string, string>,
  earlierRuns?: ReturnType<typeof readHandoffHistory>,
): string | null {
  const header = [
    HANDOFF_START,
    "This routine run has its own session. These are the newest messages of your conversation. Do not repeat completed work.",
    "When a newer message shows that what the routine task asks for is done, has changed, or is not possible, do not repeat the outdated request or steps. Unless the user asked to stop or skip it, still give a requested reminder, and say that newer result in it.",
    "Omitted details remain available: discover marion.history_search and marion.history_read.",
  ].join("\n");
  const runsHeader = "--- earlier runs of this routine (its own thread) ---";
  const chatHeader = "--- recent messages ---";
  const available = ROUTINE_HANDOFF_CHARACTERS - header.length - HANDOFF_END.length - 8;
  const runs = earlierRuns?.recent.length
    ? newestMessages(earlierRuns, names, available / 2 - runsHeader.length)
    : { text: "", size: 0 };
  const runsSize = runs.text ? runs.size + runsHeader.length + 2 : 0;
  const recent = newestMessages(chat, names, available - runsSize - chatHeader.length);
  if (!runs.text && !recent.text) return null;
  return [
    header,
    ...(runs.text ? [runsHeader, runs.text] : []),
    ...(recent.text ? [chatHeader, recent.text] : []),
    HANDOFF_END,
  ].join("\n\n");
}

const ROUTINE_DIGEST_CHARACTERS = 1_500;
const ROUTINE_DIGESTS_CHARACTERS = 6_000;
const ROUTINE_DIGEST_MARKER = "\n\n--- routine run in its own session (also in the conversation history) ---\n";

export function appendRoutineDigest(existing: string | undefined, routineName: string, answer: string): string {
  const digest = redactSecrets(
    historyExcerpt(`[routine: ${routineName}]\n${answer.trim()}`, ROUTINE_DIGEST_CHARACTERS),
  );
  const { history, digests } = handoffParts(existing);
  digests.push(digest);
  while (digests.length > 1 && digests.join(ROUTINE_DIGEST_MARKER).length > ROUTINE_DIGESTS_CHARACTERS) digests.shift();
  return handoffPacket(history, digests);
}

export function unsentHandoff(current: string, sent: string | undefined): string | undefined {
  if (current === sent) return undefined;
  const now = handoffParts(current);
  const before = handoffParts(sent);
  if (sent === undefined || !now.packet || now.history !== before.history) return current;
  const unsent = now.digests.filter((digest) => !before.digests.includes(digest));
  return unsent.length > 0 ? handoffPacket(HANDOFF_START, unsent) : undefined;
}

export function handoffHasHistory(handoff: string): boolean {
  const { packet, history } = handoffParts(handoff);
  return packet && history !== HANDOFF_START && history !== NEW_CHAT_ONLY_HISTORY;
}

const HANDOFF_PACKET_END = `\n${HANDOFF_END}`;

function handoffParts(handoff: string | undefined): { packet: boolean; history: string; digests: string[] } {
  const body =
    handoff?.startsWith(HANDOFF_START) && handoff.endsWith(HANDOFF_PACKET_END)
      ? handoff.slice(0, -HANDOFF_PACKET_END.length).trimEnd()
      : undefined;
  const [history = HANDOFF_START, ...digests] = (body ?? HANDOFF_START).split(ROUTINE_DIGEST_MARKER);
  return { packet: body !== undefined, history, digests };
}

function handoffPacket(history: string, digests: readonly string[]): string {
  return `${[history, ...digests].join(ROUTINE_DIGEST_MARKER)}\n${HANDOFF_PACKET_END}`;
}
