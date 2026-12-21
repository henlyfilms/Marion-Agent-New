import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import type {
  ExternalSession,
  ExternalSessionApp,
  ExternalSessionMessage,
  ExternalSessionTranscript,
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

export type DesktopReplyMode = "reply" | "copy" | "app";

export function desktopReplyMode(session: Pick<ExternalSession, "reply">): DesktopReplyMode {
  if (session.reply === "app") return "app";
  return session.reply === "connect" || session.reply === "restart" ? "copy" : "reply";
}

export function desktopReplyHint(
  session: Pick<ExternalSession, "app" | "reply" | "replying">,
  resolve: MessageResolver = m,
): string {
  const app = DESKTOP_APP_LABEL[session.app];
  switch (desktopReplyMode(session)) {
    case "app":
      return resolve(msg`This session is open in ${{ app }}. Reply to it there.`);
    case "copy":
      return resolve(msg`${{ app }} answers in a copy of this session.`);
    case "reply":
      if (session.reply === "queue") {
        return resolve(msg`${{ app }} takes your message when it is ready.`);
      }
      return session.replying
        ? resolve(msg`${{ app }} gets your message after this reply.`)
        : resolve(msg`${{ app }} answers in this session. The app can stay closed.`);
  }
}

export type DesktopTranscriptRow =
  | { readonly kind: "message"; readonly message: ExternalSessionMessage }
  | {
      readonly kind: "steps";
      readonly id: string;
      readonly steps: readonly string[];
    };

export function desktopTranscriptRows(
  messages: readonly ExternalSessionMessage[],
): readonly DesktopTranscriptRow[] {
  const rows: DesktopTranscriptRow[] = [];
  let steps: string[] = [];
  for (const message of messages) {
    if (message.role !== "tool") {
      steps = [];
      rows.push({ kind: "message", message });
      continue;
    }
    if (steps.length === 0) rows.push({ kind: "steps", id: message.id, steps });
    steps.push(...message.text.split("\n"));
  }
  return rows;
}

export interface PendingReply {
  readonly key: string;
  readonly text: string;
  readonly state: "sent" | "queued";
  readonly sentAt: number;
  readonly acceptedAt: number;
  readonly knownIds: ReadonlySet<string>;
}

export interface SettledReplies {
  readonly pending: readonly PendingReply[];
  readonly failedText: string | null;
}

const CLOCK_SLACK_MS = 5_000;

function plainText(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function answersPending(message: ExternalSessionMessage, reply: PendingReply): boolean {
  return (
    message.role === "user" &&
    !reply.knownIds.has(message.id) &&
    (message.at === null || message.at >= reply.sentAt - CLOCK_SLACK_MS) &&
    plainText(message.text).includes(plainText(reply.text))
  );
}

export function settlePendingReplies(
  pending: readonly PendingReply[],
  transcript: ExternalSessionTranscript,
  readStartedAt: number,
): SettledReplies {
  const { session, messages, error } = transcript;
  const taken = new Set<string>();
  const waiting = pending.filter((reply) => {
    const message = messages.find((item) => !taken.has(item.id) && answersPending(item, reply));
    if (message) taken.add(message.id);
    return message === undefined;
  });
  const ended = (reply: PendingReply) =>
    readStartedAt >= reply.acceptedAt &&
    !session.replying &&
    (reply.state === "sent" || session.reply === "send");
  const failed = error === null ? [] : waiting.filter(ended);
  return {
    pending: waiting.filter((reply) => !ended(reply)),
    failedText: failed.length === 0 ? null : failed.map((reply) => reply.text).join("\n\n"),
  };
}
