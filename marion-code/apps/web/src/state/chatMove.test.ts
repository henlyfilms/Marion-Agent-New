import { scopeThreadRef } from "@marion-code/client-runtime/environment";
import { type ChatMoveProgress, EnvironmentId, ProjectId, ThreadId } from "@marion-code/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  start: vi.fn(),
  status: vi.fn(),
  cancel: vi.fn(),
  openHere: vi.fn(),
  ended: vi.fn(),
  told: vi.fn(),
  toast: vi.fn(),
  download: vi.fn(),
  upload: vi.fn(),
  connection: vi.fn(),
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
      ended: mocks.ended,
      told: mocks.told,
    },
  }),
}));
vi.mock("../components/ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: { add: mocks.toast },
}));
vi.mock("../lib/downloadAttachment", () => ({ downloadUploadedAttachment: mocks.download }));
vi.mock("../lib/attachmentUploadQueue", () => ({ startAttachmentUpload: mocks.upload }));
vi.mock(import("./session"), async (original) => ({
  ...(await original()),
  readPreparedConnection: mocks.connection,
}));

import { type ComposerFileAttachment, useComposerDraftStore } from "../composerDraftStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  carryTypedMessage,
  chatMoveQuestionAtom,
  chatMovesAtom,
  openChatHere,
  reportEndedChatMoves,
  requestChatMove,
  setChatMoveNavigation,
  watchChatMove,
} from "./chatMove";

const threadId = ThreadId.make("chat");
const [mac, laptop] = [EnvironmentId.make("mac"), EnvironmentId.make("laptop")];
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
  mocks.told.mockResolvedValue(undefined);
  mocks.connection.mockReturnValue({});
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

const draftOf = (environmentId: EnvironmentId, id: ThreadId) =>
  useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(environmentId, id));
const uploaded = (id: string, uploadEnvironmentId: EnvironmentId): ComposerFileAttachment => ({
  type: "file",
  id,
  name: `${id}.txt`,
  mimeType: "text/plain",
  sizeBytes: 5,
  file: null,
  uploadedAttachmentId: `upload-${id}`,
  uploadEnvironmentId,
});

it("puts a moved text after the one that is there, and keeps the files of both", async () => {
  const id = ThreadId.make("both");
  const store = useComposerDraftStore.getState();
  store.setPrompt(scopeThreadRef(laptop, id), "there");
  store.addFiles(scopeThreadRef(laptop, id), [uploaded("there", laptop)]);
  store.setPrompt(scopeThreadRef(mac, id), "here");
  store.addFiles(scopeThreadRef(mac, id), [uploaded("here", mac)]);
  mocks.download.mockResolvedValue(new Blob(["bytes"]));
  expect(await carryTypedMessage(laptop, id)).toBe(true);
  const moved = draftOf(laptop, id);
  expect(moved?.prompt).toBe("there\n\nhere");
  expect(moved?.files.map((file) => file.id)).toEqual(["there", "here"]);
  expect(moved?.files[0]?.uploadedAttachmentId).toBe("upload-there");
  expect(await moved?.files[1]?.file?.text()).toBe("bytes");
  expect(moved?.files[1]?.uploadedAttachmentId).toBeUndefined();
  expect(mocks.download).toHaveBeenCalledExactlyOnceWith(mac, "upload-here");
  expect(mocks.upload).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      environmentId: laptop,
      image: expect.objectContaining({ id: "here" }),
    }),
  );
  expect(draftOf(mac, id)).toBeNull();
});

it("keeps the message whole where it is when a file cannot be read, and says so once", async () => {
  const id = ThreadId.make("unreadable");
  const from = scopeThreadRef(mac, id);
  const store = useComposerDraftStore.getState();
  store.setPrompt(from, "with files");
  store.addFiles(from, [uploaded("one", mac), uploaded("two", mac)]);
  const before = draftOf(mac, id);
  const open = vi.fn();
  setChatMoveNavigation(open);
  mocks.download.mockResolvedValueOnce(new Blob(["bytes"])).mockResolvedValue(null);
  expect(await carryTypedMessage(laptop, id)).toBe(false);
  expect(await carryTypedMessage(laptop, id)).toBe(false);
  expect(draftOf(mac, id)).toBe(before);
  expect(draftOf(laptop, id)).toBeNull();
  expect(mocks.toast).toHaveBeenCalledOnce();
  mocks.toast.mock.calls[0]![0].actionProps.onClick();
  expect(open).toHaveBeenCalledWith(from);
});

it("tells once how moves ended while no window was open", async () => {
  const late = [{ what: "A folder", why: "It is too large." }];
  const closed = progress({
    moveId: "closed",
    phase: "failed",
    error: { reason: "cancelled", message: "Marion closed before the chat had left." },
    untold: true,
  });
  mocks.ended.mockResolvedValue([
    closed,
    progress({ moveId: "ended-late", phase: "done", late, untold: true }),
  ]);
  await reportEndedChatMoves();
  await reportEndedChatMoves();
  mocks.status.mockResolvedValue(closed);
  await watchChatMove(threadId);
  expect(mocks.toast.mock.calls.map(([toast]) => toast.description)).toEqual([
    "Marion closed before the chat had left.",
    "A folder: It is too large.",
  ]);
  expect(mocks.told.mock.calls).toEqual([["closed"], ["ended-late"]]);
});

it("tells the computer that a watched move was shown, and stays quiet when that fails", async () => {
  mocks.told.mockRejectedValue(new Error("no answer"));
  mocks.status.mockResolvedValue(progress({ moveId: "watched", phase: "done" }));
  await watchChatMove(threadId);
  expect(mocks.told).toHaveBeenCalledExactlyOnceWith("watched");
  mocks.ended.mockRejectedValue(new Error("no answer"));
  await reportEndedChatMoves();
  expect(mocks.toast).not.toHaveBeenCalled();
});
