import {
  EventId,
  MessageId,
  PlanId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@marion-code/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

export const DESKTOP_ENTRY_LIMIT = 400;
export const DESKTOP_OWN_ORIGIN = "marion";
const DESKTOP_HISTORY_PREFIX = "desktop-session:v1";
const TEXT_LIMIT = 40_000;
const STEP_TEXT_LIMIT = 8_000;
const CLOCK_SLACK_MS = 2_000;

const EntryId = Schema.String.check(Schema.isPattern(/^[^\s]{1,300}$/u));
const Text = Schema.String.check(Schema.isMaxLength(TEXT_LIMIT));
const StepText = Schema.String.check(Schema.isMaxLength(STEP_TEXT_LIMIT));
const Lines = Schema.NullOr(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(10_000_000)),
);
const entryFields = {
  id: EntryId,
  createdAt: Schema.String.check(Schema.isMaxLength(40)),
  origin: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
};

const DesktopStep = Schema.Struct({
  id: EntryId,
  kind: Schema.Literals([
    "command",
    "read",
    "edit",
    "write",
    "search",
    "web",
    "agent",
    "message",
    "skill",
    "image",
    "thought",
    "tool",
  ]),
  title: StepText,
  detail: Schema.NullOr(StepText),
  output: Schema.NullOr(StepText),
  state: Schema.Literals(["running", "done", "failed"]),
  added: Lines,
  removed: Lines,
});
type DesktopStep = typeof DesktopStep.Type;

export const DesktopHistoryEntry = Schema.Union([
  Schema.Struct({
    ...entryFields,
    type: Schema.Literal("user"),
    text: Text,
    images: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({ ...entryFields, type: Schema.Literal("assistant"), text: Text }),
  Schema.Struct({
    ...entryFields,
    type: Schema.Literal("steps"),
    steps: Schema.Array(DesktopStep).check(Schema.isMaxLength(300)),
  }),
  Schema.Struct({
    ...entryFields,
    type: Schema.Literal("plan"),
    intro: Schema.NullOr(StepText),
    items: Schema.Array(
      Schema.Struct({
        text: StepText,
        state: Schema.Literals(["pending", "active", "done"]),
      }),
    ).check(Schema.isMaxLength(60)),
  }),
  Schema.Struct({
    ...entryFields,
    type: Schema.Literal("report"),
    title: Schema.NullOr(StepText),
    text: Text,
  }),
  Schema.Struct({
    ...entryFields,
    type: Schema.Literal("question"),
    questions: Schema.Array(
      Schema.Struct({
        question: StepText,
        options: Schema.Array(StepText).check(Schema.isMaxLength(12)),
        answer: Schema.NullOr(StepText),
      }),
    ).check(Schema.isMaxLength(12)),
  }),
  Schema.Struct({
    ...entryFields,
    type: Schema.Literal("recap"),
    text: Text,
    ask: Schema.NullOr(StepText),
  }),
  Schema.Struct({
    ...entryFields,
    type: Schema.Literal("notice"),
    notice: Schema.Literals(["compacted", "interrupted", "error"]),
    text: Schema.NullOr(StepText),
  }),
]);
export type DesktopHistoryEntry = typeof DesktopHistoryEntry.Type;

type ItemContent = OrchestrationV2TurnItem extends infer Item
  ? Item extends OrchestrationV2TurnItem
    ? Omit<
        Item,
        | "id"
        | "threadId"
        | "runId"
        | "nodeId"
        | "providerThreadId"
        | "providerTurnId"
        | "nativeItemRef"
        | "parentItemId"
        | "ordinal"
        | "startedAt"
        | "completedAt"
        | "updatedAt"
      >
    : never
  : never;

const firstLine = (text: string, fallback: string): string => text.trim() || fallback;

function questionText(entry: Extract<DesktopHistoryEntry, { type: "question" }>): string {
  return entry.questions
    .map(({ question, options, answer }) =>
      [
        `**${question.trim()}**`,
        ...options.map((option) => `- ${option}`),
        ...(answer === null ? [] : [`\n> ${answer.replaceAll("\n", "\n> ")}`]),
      ].join("\n"),
    )
    .join("\n\n");
}

function stepContent(step: DesktopStep): ItemContent {
  const base = {
    status: step.state === "failed" ? ("failed" as const) : ("completed" as const),
    title: null,
  };
  const output = step.output === null ? {} : { output: step.output };
  const tool = (toolName: string, input: Record<string, string>, title: string | null = null) =>
    ({ ...base, title, type: "dynamic_tool", toolName, input, ...output }) as const;
  const title = firstLine(step.title, step.kind);
  const detail: Record<string, string> = step.detail === null ? {} : { detail: step.detail };
  switch (step.kind) {
    case "command":
      return {
        ...base,
        title,
        type: "command_execution",
        input: step.detail ?? title,
        ...output,
        ...(step.state === "failed" ? { outputIndicatesFailure: true } : {}),
      };
    case "thought":
      return {
        ...base,
        status: "completed",
        type: "reasoning",
        text: step.output ?? title,
        streaming: false,
      };
    case "edit":
    case "write":
      return {
        ...base,
        type: "file_change",
        fileName: title,
        ...(step.added === null ? {} : { additions: step.added }),
        ...(step.removed === null ? {} : { deletions: step.removed }),
        ...(step.output === null ? {} : { diffStr: step.output }),
      };
    case "read":
      return tool("Read", { file_path: step.detail ?? title });
    case "search":
      return tool("Grep", {
        pattern: title,
        ...(step.detail === null ? {} : { path: step.detail }),
      });
    case "web":
      return { ...base, type: "web_search", patterns: [title] };
    case "agent":
    case "message":
    case "skill":
    case "image":
    case "tool":
      return tool(title.slice(0, 200), detail, title);
  }
}

function historyItem(
  threadId: ThreadId,
  entryId: string,
  createdAt: string,
  content: ItemContent,
): OrchestrationV2TurnItem {
  const at = DateTime.makeUnsafe(createdAt);
  return {
    ...content,
    id: TurnItemId.make(`${DESKTOP_HISTORY_PREFIX}:${threadId}:${entryId}`),
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  } as OrchestrationV2TurnItem;
}

const messageIdOf = (threadId: ThreadId, entryId: string) =>
  MessageId.make(`${threadId}:${entryId}`);

export function desktopHistoryItems(
  threadId: ThreadId,
  entry: DesktopHistoryEntry,
): ReadonlyArray<OrchestrationV2TurnItem> {
  const item = (content: ItemContent) => [
    historyItem(threadId, entry.id, entry.createdAt, content),
  ];
  const settled = { status: "completed", title: null } as const;
  const assistant = (text: string) =>
    item({
      ...settled,
      type: "assistant_message",
      messageId: messageIdOf(threadId, entry.id),
      text,
      streaming: false,
    });
  switch (entry.type) {
    case "user": {
      const images =
        entry.images === 0 ? "" : `[${entry.images} image${entry.images > 1 ? "s" : ""}]`;
      return item({
        ...settled,
        createdBy: "user",
        creationSource: "server",
        type: "user_message",
        messageId: messageIdOf(threadId, entry.id),
        inputIntent: "turn_start",
        text: [entry.text, images].filter((part) => part.length > 0).join("\n\n"),
        attachments: [],
      });
    }
    case "assistant":
      return assistant(entry.text);
    case "steps":
      return entry.steps.map((step) =>
        historyItem(threadId, step.id, entry.createdAt, stepContent(step)),
      );
    case "plan": {
      const steps = entry.items.flatMap(({ text, state }, index) =>
        text.trim().length === 0
          ? []
          : [
              {
                id: String(index + 1),
                text: text.trim(),
                status:
                  state === "done"
                    ? ("completed" as const)
                    : state === "active"
                      ? ("running" as const)
                      : ("pending" as const),
              },
            ],
      );
      return steps.length === 0
        ? []
        : item({
            ...settled,
            type: "todo_list",
            planId: PlanId.make(`${DESKTOP_HISTORY_PREFIX}:${threadId}:${entry.id}`),
            steps,
            ...(entry.intro === null ? {} : { explanation: entry.intro }),
          });
    }
    case "report": {
      const title = firstLine(entry.title ?? "", "Helper report");
      return item({
        ...settled,
        title,
        type: "dynamic_tool",
        toolName: title.slice(0, 200),
        input: {},
        output: entry.text,
      });
    }
    case "question":
      return entry.questions.length === 0 ? [] : assistant(questionText(entry));
    case "recap":
      return assistant([entry.text, entry.ask ?? ""].filter((part) => part.trim()).join("\n\n"));
    case "notice":
      return entry.notice === "compacted"
        ? item({ ...settled, type: "compaction", driver: null })
        : item({
            ...settled,
            type: "system_notice",
            level: entry.notice === "error" ? "error" : "info",
            message:
              entry.notice === "error"
                ? firstLine(entry.text ?? "", "The app reported an error.")
                : "The turn was stopped in the other app.",
          });
  }
}

export function desktopHistoryEvents(
  item: OrchestrationV2TurnItem,
): ReadonlyArray<OrchestrationV2DomainEvent> {
  const at = item.updatedAt;
  const turnItem: OrchestrationV2DomainEvent = {
    id: EventId.make(item.id),
    type: "turn-item.updated",
    threadId: item.threadId,
    occurredAt: at,
    payload: item,
  };
  if (item.type !== "user_message" && item.type !== "assistant_message") return [turnItem];
  const role = item.type === "user_message" ? "user" : "assistant";
  const message: OrchestrationV2ConversationMessage = {
    createdBy: role === "user" ? "user" : "agent",
    creationSource: "server",
    id: item.messageId,
    threadId: item.threadId,
    runId: null,
    nodeId: null,
    role,
    text: item.text,
    attachments: [],
    streaming: false,
    createdAt: at,
    updatedAt: at,
  };
  return [
    {
      id: EventId.make(`${item.id}:message`),
      type: "message.updated",
      threadId: item.threadId,
      occurredAt: at,
      payload: message,
    },
    turnItem,
  ];
}

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, field]) => field !== undefined)
      .toSorted(([left], [right]) => (left < right ? -1 : 1))
      .map(([name, field]) => [name, sorted(field)]),
  );
};

const itemContent = (item: OrchestrationV2TurnItem): string => {
  const { ordinal: _ordinal, startedAt, completedAt: _completedAt, updatedAt: _at, ...rest } = item;
  return JSON.stringify([
    startedAt === null ? null : DateTime.toEpochMillis(startedAt),
    sorted(rest),
  ]);
};

const lostItsOutput = (next: OrchestrationV2TurnItem, stored: OrchestrationV2TurnItem): boolean =>
  (next.type === "command_execution" || next.type === "dynamic_tool"
    ? next.output === undefined && stored.type === next.type && stored.output !== undefined
    : false) ||
  (next.type === "file_change" &&
    next.diffStr === undefined &&
    stored.type === "file_change" &&
    stored.diffStr !== undefined);

/** The items that the thread does not have yet, or that changed in the other app. */
export function changedHistoryItems(
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  stored: ReadonlyMap<string, OrchestrationV2TurnItem>,
): ReadonlyArray<OrchestrationV2TurnItem> {
  return items.filter((item) => {
    const current = stored.get(item.id);
    return (
      current === undefined ||
      (!lostItsOutput(item, current) && itemContent(item) !== itemContent(current))
    );
  });
}

type OwnRun = Pick<OrchestrationV2Run, "ordinal" | "startedAt" | "completedAt" | "activeAttemptId">;

/** Tells which entries this thread wrote itself, so they do not show two times. */
export function ownEntryTest(input: {
  readonly runs: ReadonlyArray<OwnRun>;
  readonly providerTurns: ReadonlyArray<
    Pick<OrchestrationV2ProviderTurn, "nativeTurnRef" | "runAttemptId">
  >;
  readonly turnOrigins: boolean;
}): (entry: Pick<DesktopHistoryEntry, "createdAt" | "origin">) => boolean {
  const started = input.runs.flatMap((run) =>
    run.startedAt === null
      ? []
      : [
          {
            from: DateTime.toEpochMillis(run.startedAt) - CLOCK_SLACK_MS,
            to:
              run.completedAt === null
                ? Number.POSITIVE_INFINITY
                : DateTime.toEpochMillis(run.completedAt) + CLOCK_SLACK_MS,
            known: input.providerTurns.some(
              (turn) =>
                turn.runAttemptId === run.activeAttemptId && turn.nativeTurnRef?.nativeId != null,
            ),
          },
        ],
  );
  const first = Math.min(...started.map(({ from }) => from));
  const ownTurns = new Set(input.providerTurns.map((turn) => turn.nativeTurnRef?.nativeId));
  return ({ createdAt, origin }) => {
    if (started.length === 0) return false;
    const at = Date.parse(createdAt);
    if (origin === DESKTOP_OWN_ORIGIN) return at >= first;
    if (origin !== undefined && !input.turnOrigins) return false;
    if (origin !== undefined && ownTurns.has(origin)) return true;
    return started.some(
      ({ from, to, known }) => at >= from && at <= to && !(known && origin !== undefined),
    );
  };
}

/**
 * Says so when the other app got a message while a reply ran here. Claude and Codex keep one line
 * of messages, so the model can forget one of the two.
 */
export function overlapNotices(
  entries: ReadonlyArray<DesktopHistoryEntry>,
  runs: ReadonlyArray<OwnRun>,
  appName: string,
): ReadonlyArray<DesktopHistoryEntry> {
  return entries.flatMap((entry) => {
    if (entry.type !== "user") return [];
    const at = Date.parse(entry.createdAt);
    const overlaps = runs.some(
      ({ startedAt, completedAt }) =>
        startedAt !== null &&
        completedAt !== null &&
        at > DateTime.toEpochMillis(startedAt) &&
        at < DateTime.toEpochMillis(completedAt),
    );
    return overlaps
      ? [
          {
            type: "notice" as const,
            id: `${entry.id}:overlap`,
            createdAt: entry.createdAt,
            notice: "error" as const,
            text: `${appName} got this message while a reply ran in Marion Code. The model can forget one of the two. If it does, send that message again.`,
          },
        ]
      : [];
  });
}

/** The run that an entry of the other app comes after, or null when it is older than all runs. */
export function precedingRunOrdinal(
  createdAt: string,
  runs: ReadonlyArray<Pick<OwnRun, "ordinal" | "startedAt">>,
): number | null {
  const at = Date.parse(createdAt);
  const before = runs.flatMap((run) =>
    run.startedAt !== null && DateTime.toEpochMillis(run.startedAt) <= at ? [run.ordinal] : [],
  );
  return before.length === 0 ? null : Math.max(...before);
}
