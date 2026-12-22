import {
  EXTERNAL_SESSION_APPS,
  type ExternalSession,
  type ExternalSessionMessage,
  externalSessionId,
  type MarionDesktopApi,
} from "@marion/contracts/ipc";

const MINUTE = 60_000;

function session(
  index: number,
  now: number,
  fields: Pick<ExternalSession, "app" | "title" | "status" | "open" | "reply"> & Partial<ExternalSession>,
): ExternalSession {
  return {
    id: externalSessionId(fields.app, `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`),
    origin: "desktop",
    folder: "/Users/you/Projects/website",
    model: null,
    replying: false,
    createdAt: now - index * 90 * MINUTE,
    updatedAt: now - index * 7 * MINUTE,
    ...fields,
  };
}

export function createMockExternalSessions(): MarionDesktopApi["externalSessions"] {
  const now = Date.now();
  let claudeReplies = false;
  const sessions = [
    session(1, now, { app: "claude", title: "Fix the checkout form", status: "working", open: true, reply: "connect" }),
    session(2, now, { app: "codex", title: "Write the launch notes", status: "idle", open: true, reply: "queue" }),
    session(3, now, { app: "antigravity", title: "Design the home page", status: "idle", open: true, reply: "app" }),
    session(4, now, { app: "claude", title: "Plan the data move", status: "idle", open: false, reply: "send" }),
    session(5, now, {
      app: "claude",
      origin: "terminal",
      title: "Check the build",
      status: "idle",
      open: false,
      reply: "send",
    }),
  ];
  const messages = new Map<string, ExternalSessionMessage[]>(
    sessions.map(({ id, title }) => [
      id,
      [
        { id: `${id}-1`, role: "user", text: title ?? "", at: now - 5 * MINUTE },
        { id: `${id}-2`, role: "tool", text: "Read package.json\nRun the tests", at: now - 4 * MINUTE },
        { id: `${id}-3`, role: "assistant", text: "The first part is done. **Two** steps are left.", at: now - MINUTE },
      ],
    ]),
  );
  const find = (id: string): ExternalSession => {
    const found = sessions.find((candidate) => candidate.id === id);
    if (!found) throw new Error("This session is not on this computer any more.");
    return found;
  };
  const add = (id: string, role: ExternalSessionMessage["role"], text: string) => {
    const list = messages.get(id) ?? [];
    messages.set(id, [...list, { id: `${id}-${list.length + 1}`, role, text, at: Date.now() }]);
  };
  return {
    list: async () => ({
      sessions: sessions.map((item) => ({
        ...item,
        reply: item.reply === "connect" && claudeReplies ? "restart" : item.reply,
      })),
      apps: [...EXTERNAL_SESSION_APPS],
      claudeReplies,
      truncated: false,
    }),
    read: async ({ id }) => ({ session: find(id), messages: messages.get(id) ?? [], earlier: false, error: null }),
    reply: async ({ id, text, copy }) => {
      const original = find(id);
      if (!copy) {
        add(id, "user", text);
        add(id, "assistant", "Done.");
        return { state: original.reply === "queue" ? "queued" : "sent", id };
      }
      const copied = session(sessions.length + 1, Date.now(), {
        ...original,
        id: externalSessionId(original.app, crypto.randomUUID()),
        origin: "terminal",
        status: "idle",
        open: false,
        reply: "send",
      });
      sessions.unshift(copied);
      messages.set(copied.id, [...(messages.get(id) ?? [])]);
      add(copied.id, "user", text);
      return { state: "copied", id: copied.id };
    },
    stop: async () => undefined,
    open: async () => undefined,
    setClaudeReplies: async (on) => {
      claudeReplies = on;
    },
  };
}
