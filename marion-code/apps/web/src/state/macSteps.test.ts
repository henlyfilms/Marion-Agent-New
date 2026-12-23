import {
  type DecidedMacStep,
  EnvironmentId,
  MacStepRequestError,
  ThreadId,
  TurnItemId,
} from "@marion-code/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  decide: vi.fn(),
  stop: vi.fn(),
  reported: vi.fn(),
  answer: vi.fn(),
  live: new Set<string>(),
  onMac: true,
}));
vi.mock("../connection/sshBridge", () => ({
  getSshBridge: () => ({
    macSteps: mocks.onMac
      ? { list: mocks.list, decide: mocks.decide, stop: mocks.stop, reported: mocks.reported }
      : undefined,
  }),
}));
vi.mock("./shell", async () => {
  const { Atom } = await import("effect/reactivity");
  return { liveShellEnvironmentIdsAtom: Atom.make(() => mocks.live) };
});
vi.mock("./server", () => ({ serverEnvironment: { answerMacStep: "answer" } }));
vi.mock("@marion-code/client-runtime/state/runtime", () => ({
  squashAtomCommandFailure: (result: { readonly error: unknown }) => result.error,
  runAtomCommand: (_registry: unknown, _command: unknown, value: unknown) => mocks.answer(value),
}));

import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  allowMacStep,
  canAnswerMacSteps,
  carryMacStepAnswers,
  decidedMacStepsAtom,
  refuseMacStep,
  type ShownMacStep,
} from "./macSteps";

const shown: ShownMacStep = {
  environmentId: EnvironmentId.make("laptop"),
  threadId: ThreadId.make("chat"),
  turnItemId: TurnItemId.make("step"),
  command: "xcodebuild  -scheme 'App'\n",
  folder: "~/App",
};
const ran = {
  type: "ran",
  result: { outcome: "finished", exitCode: 0, output: "ok", outputCut: false },
} as const;
const running: DecidedMacStep = { ...shown, answer: null };
const finished: DecidedMacStep = { ...shown, answer: ran };
const success = { _tag: "Success", value: undefined };
const failure = (reason: "closed" | "failed") => ({
  _tag: "Failure",
  error: new MacStepRequestError({ reason }),
});
const sent = () => mocks.answer.mock.calls.map(([value]) => value.input.answer.type);
const known = () => appAtomRegistry.get(decidedMacStepsAtom);

beforeEach(() => {
  for (const mock of [mocks.list, mocks.decide, mocks.stop, mocks.reported, mocks.answer]) {
    mock.mockReset();
  }
  mocks.list.mockResolvedValue([]);
  mocks.reported.mockResolvedValue(undefined);
  mocks.answer.mockResolvedValue(success);
  mocks.live.clear();
  mocks.live.add("laptop");
  mocks.onMac = true;
  appAtomRegistry.set(decidedMacStepsAtom, null);
});

it("asks the chat first and then runs exactly the shown text", async () => {
  mocks.decide.mockImplementation(async () => {
    expect(sent()).toEqual(["confirm"]);
    return running;
  });
  await allowMacStep(shown);
  expect(mocks.decide.mock.calls).toEqual([[{ ...shown, allow: true }]]);
  expect(known()).toEqual([running]);
});

it.each(["closed", "failed"] as const)("runs nothing when the chat answers %s", async (reason) => {
  mocks.answer.mockResolvedValue(failure(reason));
  await expect(allowMacStep(shown)).rejects.toThrow();
  expect(mocks.decide).not.toHaveBeenCalled();
});

it("keeps a refusal on this Mac before it tells the chat, also when that is away", async () => {
  mocks.answer.mockResolvedValue(failure("failed"));
  mocks.decide.mockImplementation(async () => {
    expect(mocks.answer).not.toHaveBeenCalled();
    return { ...shown, answer: { type: "declined" } };
  });
  await refuseMacStep(shown);
  await vi.waitFor(() => expect(sent()).toEqual(["declined"]));
  expect(mocks.reported).not.toHaveBeenCalled();
  expect(known()).toHaveLength(1);
});

it("sends a result until the other computer has it, and never starts a step", async () => {
  mocks.list.mockResolvedValue([finished]);
  mocks.live.clear();
  await carryMacStepAnswers();
  expect(mocks.answer).not.toHaveBeenCalled();

  mocks.live.add("laptop");
  mocks.answer.mockResolvedValueOnce(failure("failed"));
  await carryMacStepAnswers();
  expect(mocks.reported).not.toHaveBeenCalled();
  expect(known()).toEqual([finished]);

  await carryMacStepAnswers();
  expect(sent()).toEqual(["ran", "ran"]);
  expect(mocks.reported).toHaveBeenCalledOnce();
  expect(known()).toEqual([]);
  expect(mocks.decide).not.toHaveBeenCalled();
});

it("stops sending a result that no chat waits for", async () => {
  mocks.list.mockResolvedValue([finished]);
  mocks.answer.mockResolvedValue(failure("closed"));
  await carryMacStepAnswers();
  expect(mocks.reported).toHaveBeenCalledOnce();
});

it("does not lose a step that starts while the list is on its way", async () => {
  let arrive = (_steps: ReadonlyArray<DecidedMacStep>) => {};
  mocks.list.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
  mocks.decide.mockResolvedValue(running);
  const carrying = carryMacStepAnswers();
  await allowMacStep(shown);
  arrive([]);
  await carrying;
  expect(known()).toEqual([running]);
});

it("can do nothing on a phone or in another browser", async () => {
  mocks.onMac = false;
  expect(canAnswerMacSteps()).toBe(false);
  await expect(allowMacStep(shown)).rejects.toThrow("Open Marion Agent on your Mac");
  await expect(refuseMacStep(shown)).rejects.toThrow("Open Marion Agent on your Mac");
  await carryMacStepAnswers();
  expect(mocks.answer).not.toHaveBeenCalled();
});
