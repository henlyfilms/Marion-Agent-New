import { scopeThreadRef } from "@marion-code/client-runtime/environment";
import { type ChatMoveProgress, EnvironmentId, ProjectId, ThreadId } from "@marion-code/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  start: vi.fn(),
  status: vi.fn(),
  cancel: vi.fn(),
  openHere: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("../connection/sshBridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../connection/sshBridge")>()),
  getSshBridge: () => ({
    chatMoves: {
      check: mocks.check,
      start: mocks.start,
      status: mocks.status,
      cancel: mocks.cancel,
      openHere: mocks.openHere,
    },
  }),
}));
vi.mock("../components/ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: { add: mocks.toast },
}));

import { useComposerDraftStore } from "../composerDraftStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  chatMoveQuestionAtom,
  chatMovesAtom,
  openChatHere,
  requestChatMove,
  watchChatMove,
} from "./chatMove";

const threadId = ThreadId.make("chat");
const progress = (change: Partial<ChatMoveProgress>): ChatMoveProgress => ({
  moveId: "move",
  threadId,
  title: "Chat",
  toLabel: "Laptop",
  phase: "sending",
  waiting: false,
  sentBytes: 1,
  totalBytes: 2,
  left: [],
  error: null,
  arrival: null,
  ...change,
});
const preview = { title: "Chat", toLabel: "Laptop", blocked: null, projectTitle: null, left: [] };
const input = { threadId, from: null, to: null, toLabel: "Laptop", projectId: null };

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  appAtomRegistry.set(chatMovesAtom, new Map());
  appAtomRegistry.set(chatMoveQuestionAtom, null);
});

it("moves at once when all of the chat goes along, and follows it to the end", async () => {
  mocks.check.mockResolvedValue(preview);
  mocks.start.mockResolvedValue(progress({ phase: "preparing" }));
  mocks.status.mockResolvedValueOnce(progress({})).mockResolvedValue(progress({ phase: "done" }));
  await requestChatMove(input);
  expect(mocks.start).toHaveBeenCalledOnce();
  await vi.waitFor(() =>
    expect(appAtomRegistry.get(chatMovesAtom).get(threadId)?.phase).toBe("sending"),
  );
  await vi.waitFor(() => expect(appAtomRegistry.get(chatMovesAtom).size).toBe(0));
  expect(mocks.toast).not.toHaveBeenCalled();
});

it("asks first when something stays behind", async () => {
  const left = [{ what: ".env", why: "It can hold keys or passwords." }];
  mocks.check.mockResolvedValue({ ...preview, left });
  await requestChatMove(input);
  expect(mocks.start).not.toHaveBeenCalled();
  expect(appAtomRegistry.get(chatMoveQuestionAtom)?.preview.left).toEqual(left);
  expect(appAtomRegistry.get(chatMovesAtom).size).toBe(0);
});

it("says why a chat cannot move, before and after the start", async () => {
  mocks.check.mockResolvedValue({ ...preview, blocked: { reason: "busy", message: "Working." } });
  await requestChatMove(input);
  expect(mocks.toast).toHaveBeenLastCalledWith(
    expect.objectContaining({ description: "Working." }),
  );
  mocks.status.mockResolvedValue(
    progress({
      moveId: "no-room",
      phase: "failed",
      error: { reason: "failed", message: "No room." },
    }),
  );
  await watchChatMove(threadId);
  expect(mocks.toast).toHaveBeenLastCalledWith(
    expect.objectContaining({ description: "No room." }),
  );
  expect(appAtomRegistry.get(chatMovesAtom).size).toBe(0);
});

it("keeps following a move while its status cannot be read, and reports its end once", async () => {
  vi.useFakeTimers();
  try {
    const failed = progress({
      moveId: "lost-line",
      phase: "failed",
      error: { reason: "failed", message: "No room." },
    });
    mocks.status
      .mockResolvedValueOnce(progress({ moveId: "lost-line" }))
      .mockRejectedValueOnce(new Error("no answer"))
      .mockRejectedValueOnce(new Error("no answer"))
      .mockRejectedValueOnce(new Error("no answer"))
      .mockResolvedValue(failed);
    const watching = watchChatMove(threadId);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(appAtomRegistry.get(chatMovesAtom).has(threadId)).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    await watching;
    expect(mocks.toast).toHaveBeenCalledOnce();
    expect(appAtomRegistry.get(chatMovesAtom).size).toBe(0);
    await watchChatMove(threadId);
    expect(mocks.toast).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("says at the end what it only found out on the way", async () => {
  const late = [{ what: "Some older versions of files", why: "They are too large." }];
  mocks.status.mockResolvedValue(progress({ moveId: "late", phase: "done", left: late, late }));
  await watchChatMove(threadId);
  expect(mocks.toast).toHaveBeenCalledOnce();
  expect(mocks.toast).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "info",
      description: "Some older versions of files: They are too large.",
    }),
  );
});

it("opens the chat here on request, and says why when that is not possible", async () => {
  mocks.openHere.mockResolvedValueOnce(progress({ phase: "undoing" }));
  await openChatHere("move");
  expect(mocks.openHere).toHaveBeenCalledWith("move");
  expect(mocks.toast).not.toHaveBeenCalled();
  mocks.openHere.mockRejectedValueOnce(new Error("It has the answer now."));
  await openChatHere("move");
  expect(mocks.toast).toHaveBeenCalledWith(
    expect.objectContaining({ description: "It has the answer now." }),
  );
});

it("takes a typed message along to where the chat went", async () => {
  const [mac, laptop] = [EnvironmentId.make("mac"), EnvironmentId.make("laptop")];
  const store = useComposerDraftStore.getState();
  const other = ThreadId.make("other");
  store.setPrompt(scopeThreadRef(mac, threadId), "not sent yet");
  store.setPrompt(scopeThreadRef(mac, other), "stays");
  const arrival = {
    environmentId: laptop,
    threadId,
    projectId: ProjectId.make("project"),
    root: "/work",
    replaced: [],
    replacedIn: null,
  };
  mocks.status.mockResolvedValue(progress({ moveId: "typed", phase: "done", arrival }));
  await watchChatMove(threadId);
  const prompt = (environmentId: EnvironmentId, id: ThreadId) =>
    useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(environmentId, id))?.prompt ??
    "";
  expect(prompt(laptop, threadId)).toBe("not sent yet");
  expect(prompt(mac, threadId)).toBe("");
  expect(prompt(mac, other)).toBe("stays");
});
