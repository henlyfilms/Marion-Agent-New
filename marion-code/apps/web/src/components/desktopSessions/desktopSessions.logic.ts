import type {
  ExternalSession,
  ExternalSessionApp,
  ExternalSessionMessage,
  ExternalSessionStep,
  ExternalStepKind,
} from "~/lib/externalSessions";

export const DESKTOP_APP_LABEL: Readonly<Record<ExternalSessionApp, string>> = {
  claude: "Claude",
  codex: "ChatGPT",
  antigravity: "Antigravity",
};

export const DESKTOP_APP_FILTERS = ["all", "claude", "codex", "antigravity"] as const;
export type DesktopAppFilter = (typeof DESKTOP_APP_FILTERS)[number];

export interface DesktopSessionFilter {
  readonly app: DesktopAppFilter;
  readonly terminal: boolean;
  readonly text: string;
}

export interface DesktopSessionGroups {
  readonly active: readonly ExternalSession[];
  readonly recent: readonly ExternalSession[];
  readonly hiddenTerminal: number;
}

export type DesktopSessionActivity = "waiting" | "working" | "open" | "idle";

const ACTIVITY_ORDER: Readonly<Record<DesktopSessionActivity, number>> = {
  waiting: 0,
  working: 1,
  open: 2,
  idle: 3,
};

export function desktopSessionActivity(
  session: Pick<ExternalSession, "status" | "open">,
): DesktopSessionActivity {
  if (session.status !== "idle") return session.status;
  return session.open ? "open" : "idle";
}

export function folderName(folder: string | null): string | null {
  if (folder === null) return null;
  return (
    folder
      .split("/")
      .filter((part) => part !== "")
      .at(-1) ?? "/"
  );
}

function matchesText(session: ExternalSession, text: string): boolean {
  const content = `${session.title ?? ""} ${session.folder ?? ""}`.toLowerCase();
  return text
    .toLowerCase()
    .split(/\s+/u)
    .every((word) => content.includes(word));
}

export function groupDesktopSessions(
  sessions: readonly ExternalSession[],
  filter: DesktopSessionFilter,
): DesktopSessionGroups {
  const matching = sessions.filter(
    (session) =>
      (filter.app === "all" || session.app === filter.app) && matchesText(session, filter.text),
  );
  const shown = matching.filter((session) => filter.terminal || session.origin === "desktop");
  return {
    active: shown
      .filter((session) => desktopSessionActivity(session) !== "idle")
      .toSorted(
        (left, right) =>
          ACTIVITY_ORDER[desktopSessionActivity(left)] -
            ACTIVITY_ORDER[desktopSessionActivity(right)] || right.createdAt - left.createdAt,
      ),
    recent: shown
      .filter((session) => desktopSessionActivity(session) === "idle")
      .toSorted((left, right) => right.updatedAt - left.updatedAt),
    hiddenTerminal: matching.length - shown.length,
  };
}

const FILE_STEPS: ReadonlySet<ExternalStepKind> = new Set(["read", "edit", "write", "image"]);

/** What a step worked on: the file name for a file, else its own title. */
export function stepSubject(step: Pick<ExternalSessionStep, "kind" | "title">): string {
  return FILE_STEPS.has(step.kind) ? (folderName(step.title) ?? step.title) : step.title;
}

/** Counts the steps by kind in the order of work. Thoughts count only when there is nothing else. */
export function stepCounts(
  steps: readonly Pick<ExternalSessionStep, "kind">[],
): readonly { readonly kind: ExternalStepKind; readonly count: number }[] {
  const work = steps.filter(({ kind }) => kind !== "thought");
  const counts = new Map<ExternalStepKind, number>();
  for (const { kind } of work.length > 0 ? work : steps) {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts].map(([kind, count]) => ({ kind, count }));
}

export function changedLines(
  steps: readonly Pick<ExternalSessionStep, "added" | "removed">[],
): { readonly added: number; readonly removed: number } | null {
  const added = steps.reduce((total, step) => total + (step.added ?? 0), 0);
  const removed = steps.reduce((total, step) => total + (step.removed ?? 0), 0);
  return added + removed > 0 ? { added, removed } : null;
}

/** The first message that came after the person last read the session. */
export function firstNewMessageId(
  messages: readonly ExternalSessionMessage[],
  seenAt: number | null,
): string | null {
  if (seenAt === null) return null;
  const index = messages.findIndex((message) => message.at !== null && message.at > seenAt);
  return index > 0 ? (messages[index]?.id ?? null) : null;
}

export function latestMessageAt(messages: readonly ExternalSessionMessage[]): number | null {
  const times = messages.flatMap(({ at }) => (at === null ? [] : [at]));
  return times.length === 0 ? null : Math.max(...times);
}

/** The step that runs now, when the work ends with one. */
export function runningStep(
  messages: readonly ExternalSessionMessage[],
): ExternalSessionStep | null {
  const last = messages.findLast(({ type }) => type !== "plan" && type !== "recap");
  const step = last?.type === "steps" ? last.steps.at(-1) : undefined;
  return step?.state === "running" ? step : null;
}
