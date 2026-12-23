import {
  type ChatMoveEnd,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type ScopedThreadRef,
  ThreadId,
} from "@marion-code/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  setup: null as unknown,
  move: vi.fn(),
  toast: vi.fn(),
  approve: vi.fn(),
  isThere: vi.fn(),
}));
vi.mock(import("@marion-code/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: ((_registry: unknown, command: string, value: unknown) =>
    mocks.run(command, value)) as never,
}));
vi.mock("./vcs", () => ({
  vcsEnvironment: {
    worktreeSetup: () => mocks.setup,
    cancelWorktreeSetup: "cancelWorktreeSetup",
    discardWorktree: "discardWorktree",
    refreshLocalStatusForPicker: "refreshLocalStatus",
  },
}));
vi.mock(import("./orchestration"), async (original) => ({
  ...(await original()),
  threadLaunch: "launch" as never,
}));
vi.mock(import("./threads"), async (original) => ({
  ...(await original()),
  threadEnvironment: { create: "create", delete: "delete", setGroup: "setGroup" } as never,
}));
vi.mock(import("./chatMove"), async (original) => ({
  ...(await original()),
  readChatMoveEnd: (() => ({ end: null })) as never,
  requestChatMove: mocks.move,
}));
vi.mock(import("./entities"), async (original) => ({
  ...(await original()),
  waitForThreadShell: mocks.isThere,
}));
vi.mock("../lib/draftThreadGroup", () => ({ draftSendGroup: (group: unknown) => group }));
vi.mock("../worktreeLayoutApproval", () => ({ ensureWorktreeLayoutApproved: mocks.approve }));
vi.mock("../components/ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: { add: mocks.toast },
}));

import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { cancelChatMove, chatMovesAtom } from "./chatMove";
import {
  type NewChatWorktree,
  recoverStartsElsewhere,
  startChatElsewhere,
} from "./startChatElsewhere";

const group = { id: "plans", name: "Plans" };
const environmentId = EnvironmentId.make("mac");
const project = { id: ProjectId.make("project"), title: "Project", workspaceRoot: "/work" };
const worktree: NewChatWorktree = {
  baseBranch: "develop",
  isGitRepo: true,
  plainBaseBranch: "",
  startFromOrigin: true,
  repositories: [{ path: "api" }],
};
const setup = (change: object) => {
  mocks.setup = Atom.make(
    AsyncResult.success({ worktreePath: null, error: null, stages: [], ...change }),
  );
};
let count = 0;
function openDraft(settings: object = {}) {
  count += 1;
  const draftId = DraftId.make(`draft-${count}`);
  const threadId = ThreadId.make(`thread-${count}`);
  const store = useComposerDraftStore.getState();
  store.setLogicalProjectDraftThreadId(
    "project",
    { environmentId, projectId: project.id },
    draftId,
    { threadId, ...settings },
  );
  store.setPrompt(draftId, "typed already");
  return { draftId, threadId, chat: { environmentId, threadId } };
}
const link = vi.fn<(chat: ScopedThreadRef, url: string) => Promise<void>>();
const start = (draftId: DraftId, choice: NewChatWorktree | null) =>
  startChatElsewhere({
    draftId,
    project,
    title: "New chat",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "luna" },
    worktree: choice,
    linkPullRequest: link,
    to: null as ChatMoveEnd,
    toLabel: "Laptop",
  });
const ran = () => mocks.run.mock.calls.map(([command]) => command);
const inputOf = (name: string) =>
  mocks.run.mock.calls.find(([command]) => command === name)?.[1].input;
const session = (draftId: DraftId) => useComposerDraftStore.getState().getDraftSession(draftId);
const promptOf = (target: DraftId | ScopedThreadRef) =>
  useComposerDraftStore.getState().getComposerDraft(target)?.prompt;

beforeEach(() => {
  mocks.run
    .mockReset()
    .mockImplementation(async (command: string) =>
      AsyncResult.success(command === "cancelWorktreeSetup" ? { cancelled: false } : {}),
    );
  mocks.move.mockReset();
  mocks.toast.mockReset();
  mocks.approve.mockReset().mockResolvedValue({ status: "proceed" });
  link.mockReset().mockResolvedValue(undefined);
  setup({ phase: "done", worktreePath: "/worktrees/new" });
  appAtomRegistry.set(chatMovesAtom, new Map());
});

it("makes the chosen worktree first, and then moves the chat with all its settings", async () => {
  const { draftId, threadId, chat } = openDraft({ envMode: "worktree", group });
  await start(draftId, worktree);
  expect(ran()).toEqual(["launch"]);
  expect(inputOf("launch")).toMatchObject({
    threadId,
    group,
    workspaceStrategy: {
      type: "worktree",
      baseRef: "develop",
      startFromOrigin: true,
      repositories: [{ path: "api" }],
    },
  });
  expect(inputOf("launch")).not.toHaveProperty("initialMessage");
  expect(promptOf(chat)).toBe("typed already");
  expect(mocks.move).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ threadId, toLabel: "Laptop", projectId: null }),
  );
  expect(mocks.toast).not.toHaveBeenCalled();
});

it("starts a chat in the project folder with its branch, group and pull request", async () => {
  const url = "https://github.com/owner/repo/pull/1";
  const { draftId, chat } = openDraft({
    branch: "topic",
    worktreePath: "/worktrees/topic",
    envMode: "worktree",
    group,
    checkoutPullRequest: { url, branch: "topic", worktreePath: "/worktrees/topic" },
  });
  await start(draftId, null);
  expect(ran()).toEqual(["create", "setGroup"]);
  expect(inputOf("create")).toMatchObject({ branch: "topic", worktreePath: "/worktrees/topic" });
  expect(inputOf("setGroup")).toMatchObject({ group });
  expect(link).toHaveBeenCalledExactlyOnceWith(chat, url);
  expect(mocks.move).toHaveBeenCalledOnce();
});

it("asks for a base branch and starts nothing without one", async () => {
  const { draftId } = openDraft({ envMode: "worktree" });
  const before = session(draftId);
  await start(draftId, { ...worktree, baseBranch: null });
  expect(mocks.run).not.toHaveBeenCalled();
  expect(session(draftId)).toBe(before);
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ description: "Choose a base branch for the new worktree first." }),
  );
});

it("keeps the draft and removes the empty chat when the worktree fails", async () => {
  const { draftId, threadId } = openDraft({ envMode: "worktree", group });
  setup({ phase: "failed", worktreePath: "/worktrees/half", error: "Disk full." });
  await start(draftId, worktree);
  expect(mocks.move).not.toHaveBeenCalled();
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ description: "Marion could not make the new worktree. Disk full." }),
  );
  expect(session(draftId)).toMatchObject({ envMode: "worktree", group });
  expect(session(draftId)?.promotedTo ?? null).toBeNull();
  expect(session(draftId)?.threadId).not.toBe(threadId);
  expect(promptOf(draftId)).toBe("typed already");
  expect(inputOf("delete")).toEqual({ threadId });
  expect(inputOf("discardWorktree")).toMatchObject({ cwd: "/work", path: "/worktrees/half" });
});

it("never removes a worktree that was there before", async () => {
  const { draftId } = openDraft({
    envMode: "worktree",
    worktreePath: "/worktrees/mine",
    group,
  });
  mocks.run.mockImplementation(async (command: string) =>
    command === "setGroup"
      ? AsyncResult.fail(new Error("No answer."))
      : AsyncResult.success({ cancelled: false }),
  );
  await start(draftId, null);
  expect(ran()).toEqual(["create", "setGroup", "delete"]);
  expect(session(draftId)).toMatchObject({ worktreePath: "/worktrees/mine", group });
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      description: "Marion could not add the chat to its group. No answer.",
    }),
  );
});

it("stops quietly when the owner cancels while the worktree is made", async () => {
  const { draftId, threadId } = openDraft({ envMode: "worktree" });
  const snapshot = { worktreePath: null, error: null, stages: [] };
  const state = Atom.make(AsyncResult.success({ ...snapshot, phase: "running" })).pipe(
    Atom.keepAlive,
  );
  mocks.setup = state;
  mocks.run.mockImplementation(async (command: string) => {
    if (command !== "cancelWorktreeSetup") return AsyncResult.success({});
    appAtomRegistry.set(state, AsyncResult.success({ ...snapshot, phase: "cancelled" }));
    return AsyncResult.success({ cancelled: true });
  });
  const starting = start(draftId, worktree);
  await vi.waitFor(() => expect(ran()).toContain("launch"));
  await cancelChatMove(appAtomRegistry.get(chatMovesAtom).get(threadId)!.moveId);
  await starting;
  expect(mocks.move).not.toHaveBeenCalled();
  expect(mocks.toast).not.toHaveBeenCalled();
  expect(ran()).not.toContain("discardWorktree");
  expect(appAtomRegistry.get(chatMovesAtom).size).toBe(0);
  expect(session(draftId)?.promotedTo ?? null).toBeNull();
  expect(promptOf(draftId)).toBe("typed already");
});

it.each([true, false])(
  "brings the typed text back after the window closed during a start (chat made: %s)",
  async (isThere) => {
    mocks.isThere.mockResolvedValue(isThere);
    const { draftId, chat } = openDraft({ envMode: "worktree" });
    mocks.run.mockReturnValue(new Promise(() => {}));
    void start(draftId, worktree);
    await vi.waitFor(() => expect(ran()).toContain("launch"));
    expect(session(draftId)?.promotedTo).toEqual(chat);

    const held = new Set([`marion-code:start-elsewhere:${chat.threadId}`]);
    vi.stubGlobal("navigator", {
      locks: {
        request: (name: string, _: unknown, work: (lock: object | null) => unknown) =>
          Promise.resolve(work(held.has(name) ? null : {})),
      },
    });
    await recoverStartsElsewhere();
    expect(session(draftId)?.promotedTo).toEqual(chat);

    held.clear();
    await recoverStartsElsewhere();
    expect(promptOf(isThere ? chat : draftId)).toBe("typed already");
    expect(session(draftId)?.promotedTo ?? null).toBeNull();
    expect(session(draftId) === null).toBe(isThere);

    mocks.isThere.mockClear();
    await recoverStartsElsewhere();
    expect(mocks.isThere).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  },
);

it("has nothing to bring back after a start that ended", async () => {
  await start(openDraft({ envMode: "worktree" }).draftId, worktree);
  setup({ phase: "failed", worktreePath: null, error: "Disk full." });
  await start(openDraft({ envMode: "worktree" }).draftId, worktree);
  mocks.isThere.mockClear();
  await recoverStartsElsewhere();
  expect(mocks.isThere).not.toHaveBeenCalled();
});
