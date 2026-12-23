import { EnvironmentRpcUnavailableError } from "@marion-code/client-runtime/rpc";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProviderInstanceId,
  ThreadId,
  type WaitingMessage,
} from "@marion-code/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  start: vi.fn(),
  live: new Set<string>(),
}));
vi.mock("../connection/sshBridge", () => ({
  getSshBridge: () => ({
    waitingMessages: { list: mocks.list, save: mocks.save, remove: mocks.remove },
  }),
}));
vi.mock("./primaryEnvironment", async () => {
  const { Atom } = await import("effect/reactivity");
  return { primaryEnvironmentIdAtom: Atom.make("mac") };
});
vi.mock("./shell", async () => {
  const { Atom } = await import("effect/reactivity");
  return { liveShellEnvironmentIdsAtom: Atom.make(() => mocks.live) };
});
vi.mock("./threads", () => ({ threadEnvironment: { startTurn: "start" } }));
vi.mock("@marion-code/client-runtime/state/runtime", () => ({
  isAtomCommandInterrupted: () => false,
  squashAtomCommandFailure: (result: { readonly error: unknown }) => result.error,
  runAtomCommand: (_registry: unknown, _command: unknown, value: unknown) => mocks.start(value),
}));

import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  canKeepMessagesFor,
  deliverWaitingMessages,
  hasWaitingMessages,
  keepWaitingMessage,
  retryWaitingMessage,
  takeWaitingMessage,
  waitingMessagesAtom,
} from "./waitingMessages";

const laptop = EnvironmentId.make("laptop");
const message = (id: string, threadId = "chat"): WaitingMessage => ({
  messageId: MessageId.make(id),
  commandId: CommandId.make(`command-${id}`),
  environmentId: laptop,
  threadId: ThreadId.make(threadId),
  createdAt: "2026-12-22T00:00:00.000Z",
  text: id,
  draftText: id,
  attachments: [],
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
  titleSeed: id,
  runtimeMode: "full-access",
  interactionMode: "default",
  freshContext: false,
  tried: false,
  refusal: null,
});
const sent = () =>
  mocks.start.mock.calls.map(([value]) => [value.input.message.messageId, value.input.commandId]);
const waiting = () => appAtomRegistry.get(waitingMessagesAtom).map(({ messageId }) => messageId);
const offline = {
  _tag: "Failure",
  error: new EnvironmentRpcUnavailableError({ environmentId: laptop, message: "Gone." }),
};

beforeEach(() => {
  vi.useFakeTimers();
  for (const mock of [mocks.list, mocks.save, mocks.remove, mocks.start]) mock.mockReset();
  mocks.list.mockResolvedValue([]);
  mocks.save.mockResolvedValue(undefined);
  mocks.remove.mockResolvedValue(undefined);
  mocks.start.mockResolvedValue({ _tag: "Success", value: {} });
  mocks.live.clear();
  appAtomRegistry.set(waitingMessagesAtom, []);
});

it("keeps messages only for another computer", () => {
  expect(canKeepMessagesFor(laptop)).toBe(true);
  expect(canKeepMessagesFor(EnvironmentId.make("mac"))).toBe(false);
});

it("sends in order once the computer answers, and forgets a message only after that", async () => {
  for (const id of ["one", "two", "three"]) await keepWaitingMessage(message(id));
  await deliverWaitingMessages(laptop);
  expect(mocks.start).not.toHaveBeenCalled();
  expect(waiting()).toEqual(["one", "two", "three"]);
  mocks.live.add("laptop");
  mocks.start.mockImplementationOnce(async () => {
    expect(mocks.remove).not.toHaveBeenCalled();
    return { _tag: "Success", value: {} };
  });
  await deliverWaitingMessages(laptop);
  expect(sent()).toEqual([
    ["one", "command-one"],
    ["two", "command-two"],
    ["three", "command-three"],
  ]);
  expect(mocks.remove.mock.calls.flat()).toEqual(["one", "two", "three"]);
  expect(waiting()).toEqual([]);
});

it("sends the same command again after a lost answer, and never skips ahead", async () => {
  mocks.live.add("laptop");
  await keepWaitingMessage(message("one"));
  await keepWaitingMessage(message("two"));
  mocks.start.mockResolvedValueOnce(offline);
  await deliverWaitingMessages(laptop);
  expect(sent()).toEqual([["one", "command-one"]]);
  expect(await takeWaitingMessage(MessageId.make("one"))).toBeNull();
  await deliverWaitingMessages(laptop);
  expect(mocks.start).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(sent().slice(1)).toEqual([
    ["one", "command-one"],
    ["two", "command-two"],
  ]);
  expect(waiting()).toEqual([]);
});

it("holds a chat behind a refused message, but not the other chats", async () => {
  mocks.live.add("laptop");
  await keepWaitingMessage(message("one"));
  await keepWaitingMessage(message("two"));
  await keepWaitingMessage(message("other", "second"));
  mocks.start.mockResolvedValueOnce({ _tag: "Failure", error: new Error("The chat is closed.") });
  await deliverWaitingMessages(laptop);
  expect(waiting()).toEqual(["one", "two"]);
  expect(appAtomRegistry.get(waitingMessagesAtom)[0]?.refusal).toBe("The chat is closed.");
  await retryWaitingMessage(MessageId.make("one"), laptop);
  expect(hasWaitingMessages(ThreadId.make("chat"))).toBe(true);
  await deliverWaitingMessages(laptop);
  expect(sent().at(-1)).toEqual(["two", "command-two"]);
  expect(sent().at(-2)?.[1]).not.toBe("command-one");
  expect(waiting()).toEqual([]);
});

it("gives an unsent message back once, and keeps it when the disk fails", async () => {
  await keepWaitingMessage(message("one"));
  mocks.remove.mockRejectedValueOnce(new Error("Disk."));
  await expect(takeWaitingMessage(MessageId.make("one"))).rejects.toThrow("Disk.");
  expect(waiting()).toEqual(["one"]);
  expect((await takeWaitingMessage(MessageId.make("one")))?.text).toBe("one");
  expect(await takeWaitingMessage(MessageId.make("one"))).toBeNull();
  mocks.save.mockRejectedValueOnce(new Error("Full."));
  await expect(keepWaitingMessage(message("two"))).rejects.toThrow("Full.");
  expect(waiting()).toEqual([]);
});
