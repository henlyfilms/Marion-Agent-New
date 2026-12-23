import {
  EXTERNAL_SESSION_APPS,
  type ExternalSession,
  type ExternalSessionMessage,
  type ExternalSessionStep,
  externalSessionId,
  type MarionDesktopApi,
} from "@marion/contracts/ipc";

const MINUTE = 60_000;

function session(
  index: number,
  now: number,
  fields: Pick<ExternalSession, "app" | "title" | "status" | "open"> & Partial<ExternalSession>,
): ExternalSession {
  return {
    id: externalSessionId(fields.app, `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`),
    origin: "desktop",
    folder: "/Users/you/Projects/website",
    model: null,
    archived: false,
    parentId: null,
    continued: null,
    createdAt: now - index * 90 * MINUTE,
    updatedAt: now - index * 7 * MINUTE,
    ...fields,
  };
}

function step(
  id: string,
  fields: Pick<ExternalSessionStep, "kind" | "title"> & Partial<ExternalSessionStep>,
): ExternalSessionStep {
  return { id, detail: null, output: null, state: "done", added: null, removed: null, ...fields };
}

function conversation(id: string, title: string, now: number, working: boolean): ExternalSessionMessage[] {
  return [
    { id: `${id}-1`, type: "user", text: title, images: 1, at: now - 9 * MINUTE },
    {
      id: `${id}-2`,
      type: "steps",
      at: now - 8 * MINUTE,
      steps: [
        step("a", { kind: "read", title: "/Users/you/Projects/website/package.json", output: '{ "name": "website" }' }),
        step("b", { kind: "command", title: "Run the tests", detail: "bun test", output: "88 tests passed" }),
        step("c", {
          kind: "edit",
          title: "/Users/you/Projects/website/src/form.ts",
          output: "-const total = 0;\n+const total = sum(items);",
          added: 1,
          removed: 1,
        }),
      ],
    },
    {
      id: `${id}-3`,
      type: "assistant",
      text: "The first part is done. **Two** steps are left:\n\n1. Check the form on a phone.\n2. Write the notes.\n\n- The total is right now.\n- The button keeps its place.",
      at: now - 6 * MINUTE,
    },
    {
      id: `${id}-4`,
      type: "report",
      title: "Check the form",
      text: "The form works at **390** px.",
      at: now - 4 * MINUTE,
    },
    {
      id: `${id}-5`,
      type: "plan",
      intro: null,
      items: [
        { text: "Fix the total", state: "done" },
        { text: "Check the form on a phone", state: working ? "active" : "done" },
        { text: "Write the notes", state: working ? "pending" : "done" },
      ],
      at: now - 2 * MINUTE,
    },
  ];
}

export function createMockExternalSessions(): MarionDesktopApi["externalSessions"] {
  const now = Date.now();
  const checkout = externalSessionId("claude", "00000000-0000-4000-8000-000000000001");
  let sessions = [
    session(1, now, { app: "claude", title: "Fix the checkout form", status: "working", open: true }),
    session(2, now, { app: "codex", title: "Write the launch notes", status: "idle", open: true }),
    session(3, now, { app: "antigravity", title: "Design the home page", status: "idle", open: true }),
    session(4, now, { app: "claude", title: "Plan the data move", status: "idle", open: false }),
    session(5, now, { app: "claude", origin: "terminal", title: "Check the build", status: "idle", open: false }),
    session(6, now, { app: "codex", title: "Compare two databases", status: "idle", open: false, archived: true }),
    session(7, now, {
      app: "claude",
      id: externalSessionId("claude", "agent-a000000000000001"),
      title: "Check the form on a phone",
      status: "working",
      open: true,
      parentId: checkout,
    }),
    session(8, now, {
      app: "claude",
      id: externalSessionId("claude", "agent-a000000000000002"),
      title: "Read the old form",
      status: "idle",
      open: false,
      parentId: checkout,
    }),
  ];
  let changes = 0;
  const find = (id: string): ExternalSession => {
    const found = sessions.find((candidate) => candidate.id === id);
    if (!found) throw new Error("This session is not on this computer any more.");
    return found;
  };
  return {
    list: async ({ version }) => {
      const content = { sessions: sessions.map((item) => ({ ...item })), apps: [...EXTERNAL_SESSION_APPS] };
      const current = String(changes);
      return { version: current, content: current === version ? null : content };
    },
    read: async ({ id, version }) => {
      const found = find(id);
      const working = found.status === "working";
      return {
        session: { ...found },
        version: "1",
        workingSince: working ? now - 4 * MINUTE : null,
        content:
          version === "1" ? null : { messages: conversation(id, found.title ?? "", now, working), earlier: false },
      };
    },
    continue: async ({ id }) => {
      const found = find(id);
      found.continued = { workspaceRoot: found.folder ?? "/Users/you", threadId: `desktop-app:${id}` };
      changes += 1;
      return found.continued;
    },
    open: async () => undefined,
    update: async ({ id, title, archived, hidden }) => {
      const found = find(id);
      if (title) found.title = title;
      found.archived = archived ?? found.archived;
      if (hidden) sessions = sessions.filter((item) => item !== found && item.parentId !== id);
      changes += 1;
    },
    copy: async (id) => ({
      workspaceRoot: find(id).folder ?? "/Users/you",
      threadId: `desktop-app:${id}`,
    }),
    thread: async ({ id }) => ({
      thread: { workspaceRoot: find(id).folder ?? "/Users/you", threadId: `desktop-session:${id}` },
      hold: find(id).status === "working" ? "working" : "free",
    }),
    takeOver: async (id) => {
      const found = find(id);
      found.status = "idle";
      return {
        thread: { workspaceRoot: found.folder ?? "/Users/you", threadId: `desktop-session:${id}` },
        hold: "free",
      };
    },
  };
}
