import {
  type DecidedMacStep,
  EnvironmentId,
  NodeId,
  type OrchestrationV2TurnItem,
  RunId,
  ThreadId,
  TurnItemId,
} from "@marion-code/contracts";
import * as DateTime from "effect/DateTime";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  allow: vi.fn(),
  refuse: vi.fn(),
  stop: vi.fn(),
  onMac: true,
}));
vi.mock(import("~/state/macSteps"), async (original) => ({
  ...(await original()),
  canAnswerMacSteps: () => mocks.onMac,
  allowMacStep: mocks.allow,
  refuseMacStep: mocks.refuse,
  stopMacStep: mocks.stop,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: (() => ({ label: "Laptop" })) as never,
}));

import { act, render } from "../../../test/render";
import { appAtomRegistry, AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { decidedMacStepsAtom } from "~/state/macSteps";
import { MacStepCard } from "./MacStepCard";

type MacStepItem = Extract<OrchestrationV2TurnItem, { readonly type: "mac_step" }>;
const laptop = EnvironmentId.make("laptop");
const now = DateTime.makeUnsafe("2026-12-22T00:00:00.000Z");
const command = "echo one\nrm -rf ~/Build \u202egnp.\u202c";

let count = 0;
const makeItem = (fields: Partial<MacStepItem> = {}): MacStepItem => ({
  id: TurnItemId.make(`step-${(count += 1)}`),
  threadId: ThreadId.make("chat"),
  runId: RunId.make("run"),
  nodeId: NodeId.make("node"),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "waiting",
  title: null,
  startedAt: now,
  completedAt: null,
  updatedAt: now,
  type: "mac_step",
  environmentId: laptop,
  command,
  folder: "~/App",
  reason: "It needs Xcode.",
  stepStatus: "waiting",
  ...fields,
});
const card = (item: MacStepItem, visibility: "local" | "inherited" = "local") => (
  <AppAtomRegistryProvider>
    <MacStepCard environmentId={laptop} item={item} visibility={visibility} />
  </AppAtomRegistryProvider>
);
const shownOf = (item: MacStepItem) => ({
  environmentId: laptop,
  threadId: item.threadId,
  turnItemId: item.id,
  command: item.command,
  folder: item.folder,
});
const setDecided = (item: MacStepItem, answer: DecidedMacStep["answer"]) =>
  act(() => appAtomRegistry.set(decidedMacStepsAtom, [{ ...shownOf(item), answer }]));

beforeEach(() => {
  for (const mock of [mocks.allow, mocks.refuse, mocks.stop]) {
    mock.mockReset().mockResolvedValue(undefined);
  }
  mocks.onMac = true;
  appAtomRegistry.set(decidedMacStepsAtom, []);
});

it("shows the full text and runs exactly that text, once for a double click", async () => {
  const item = makeItem();
  mocks.allow.mockReturnValue(new Promise(() => {}));
  await using screen = await render(card(item));
  const code = screen.container.querySelector("code")!;
  expect(code.textContent).toBe("echo one↵\nrm -rf ~/Build ⟨U+202E⟩gnp.⟨U+202C⟩");
  expect(code.scrollHeight).toBeLessThanOrEqual(code.clientHeight);
  await expect.element(screen.getByText("~/App")).toBeVisible();
  await expect.element(screen.getByText("It needs Xcode.")).toBeVisible();

  const allow = screen.getByRole("button", { name: "Allow once" });
  await expect.element(allow).toBeDisabled();
  expect(document.activeElement).toBe(document.body);
  await expect.element(allow).toBeEnabled();
  const button = allow.element() as HTMLButtonElement;
  button.click();
  button.click();
  expect(mocks.allow.mock.calls).toEqual([[shownOf(item)]]);
  await expect.element(allow).toBeDisabled();
});

it("shows a very long command in full", async () => {
  const long = `echo ${"x".repeat(3_980)} ; rm`;
  await using screen = await render(
    <div style={{ width: 400 }}>{card(makeItem({ command: long }))}</div>,
  );
  const code = screen.container.querySelector("code")!;
  expect(code.textContent).toBe(long);
  expect(code.scrollHeight).toBeLessThanOrEqual(code.clientHeight);
  expect(code.scrollWidth).toBeLessThanOrEqual(code.clientWidth);
});

it("does not run a text that changed after it was shown", async () => {
  const item = makeItem({ command: "ls" });
  await using screen = await render(card(item));
  const allow = screen.getByRole("button", { name: "Allow once" });
  await expect.element(allow).toBeEnabled();
  await screen.rerender(card({ ...item, command: "rm -rf ~" }));
  await expect.element(allow).toBeDisabled();
  await expect.element(screen.getByText("changed this request", { exact: false })).toBeVisible();
  expect(screen.container.querySelector("code")!.textContent).toBe("ls");
  await screen.getByRole("button", { name: "Don’t allow" }).click();
  expect(mocks.refuse).toHaveBeenCalledOnce();
  expect(mocks.allow).not.toHaveBeenCalled();
});

it("has no buttons outside Marion Agent on the Mac, or for another computer's request", async () => {
  mocks.onMac = false;
  await using phone = await render(card(makeItem()));
  await expect.element(phone.getByText("Open Marion Agent on your Mac to answer.")).toBeVisible();
  expect(phone.container.querySelector("button")).toBeNull();
  mocks.onMac = true;
  await using other = await render(card(makeItem({ environmentId: EnvironmentId.make("else") })));
  expect(other.container.querySelector("button")).toBeNull();
  await using copy = await render(card(makeItem(), "inherited"));
  expect(copy.container.querySelector("button")).toBeNull();
});

it("shows a running step with Stop, and why an answer failed", async () => {
  const item = makeItem();
  mocks.refuse.mockRejectedValue(new Error("Marion could not save your answer."));
  await using screen = await render(card(item));
  await screen.getByRole("button", { name: "Don’t allow" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Marion could not save your answer.");
  await setDecided(item, null);
  await expect.element(screen.getByText("Running on your Mac")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Allow once" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Stop" }).click();
  expect(mocks.stop).toHaveBeenCalledOnce();
  await setDecided(item, { type: "declined" });
  await expect.element(screen.getByText("Sending the answer to Laptop")).toBeVisible();
  expect(screen.container.querySelector("button")).toBeNull();
});

it("says how a step ended", async () => {
  const result = { outcome: "unknown", exitCode: null, output: "", outputCut: false } as const;
  await using screen = await render(card(makeItem({ stepStatus: "ran", stepResult: result })));
  await expect.element(screen.getByText("Its result is not known", { exact: false })).toBeVisible();
  await screen.rerender(card(makeItem({ stepStatus: "declined" })));
  await expect.element(screen.getByText("Not allowed on the Mac")).toBeVisible();
});
