import assert from "node:assert/strict";
import {
  readTaskTeachMacro,
  TASK_TEACH_MACRO_FIELD,
  type TaskTeachDraft,
  type TaskTeachRepair,
  type TaskTeachRunProgress,
  type TaskTeachState,
  type TaskTeachStepRun,
  taskTeachRunReportFrom,
  type WorkflowRunDetail,
} from "@marion/contracts/ipc";
import { isDynamicRecord, isNumber } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import type { WebContents } from "electron";
import type { SkillLearner } from "../src/backend/agent/skill-learning";
import type { BrowserHost } from "../src/backend/browser-host";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { FakeComputerRuntime } from "../src/backend/linux-computer/fake-computer-runtime";
import { teachLinuxProbe } from "../src/backend/task-teach/teach-linux-probe";
import { TaskTeachRecorder } from "../src/backend/task-teach/teach-recorder";
import type { WorkflowsHandle } from "../src/backend/workflows/workflows";
import type { LocalSkillLibrary } from "../src/main/local-skill-library";
import type { TaskTeachService } from "../src/main/task-teach-service";

export const TEACH_CANARY = "CANARY-5f3e9b1d";
export const TEACH_URL_CANARY = "CANARY-URL-71c40a2e";
export const TEACH_AGENT = "fixture-agent";

export interface TeachTaskFixture {
  origin: string;
  host: BrowserHost;
  teach: TaskTeachService;
  workflows: WorkflowsHandle;
  skills: LocalSkillLibrary;
  learner: SkillLearner;
  computer: FakeComputerRuntime;
  mac: {
    line(line: string): void;
    actions: Array<{ name: string; args: { readonly [name: string]: unknown } }>;
    rename(name: string): void;
    computerUse(on: boolean): void;
  };
  counts: { handoffs: number; models: number };
  agent: { act: ((text: string) => Promise<boolean>) | null };
  setPage(mode: "normal" | "drift" | "moved" | "swapped" | "submit"): void;
  hits(path: string): number;
  contentsOf(tabId: string): WebContents;
  ipc: unknown[];
  progress: TaskTeachRunProgress[];
  searchCanary(): Promise<string[]>;
}

type Record = (...names: string[]) => void;

const PRESS_HOLD_MS = 90;
const FIELD_PRESS_ATTEMPTS = 3;
const FIELD_FOCUS_WAIT_MS = 1_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<A>(read: () => A | null | undefined | false, what: string, timeoutMs = 10_000): Promise<A> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}.`);
    await sleep(25);
  }
}

async function evaluateTrue(contents: WebContents, script: string): Promise<boolean> {
  return (await contents.executeJavaScript(script)) === true;
}

async function center(contents: WebContents, selector: string): Promise<{ x: number; y: number }> {
  const point = await contents.executeJavaScript(
    `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
  );
  assert(isDynamicRecord(point) && isNumber(point.x) && isNumber(point.y));
  return { x: point.x, y: point.y };
}

async function press(contents: WebContents, selector: string): Promise<void> {
  const { x, y } = await center(contents, selector);
  contents.sendInputEvent({ type: "mouseMove", x, y });
  contents.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
  await sleep(PRESS_HOLD_MS);
  contents.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
}

async function pressField(contents: WebContents, selector: string): Promise<void> {
  for (let attempt = 0; attempt < FIELD_PRESS_ATTEMPTS; attempt += 1) {
    await press(contents, selector);
    const deadline = Date.now() + FIELD_FOCUS_WAIT_MS;
    while (Date.now() < deadline) {
      const script = `document.activeElement === document.querySelector(${JSON.stringify(selector)})`;
      if (await evaluateTrue(contents, script)) return;
      await sleep(25);
    }
  }
  throw new Error(`The field ${selector} did not take the focus.`);
}

function key(contents: WebContents, keyCode: string): void {
  contents.sendInputEvent({ type: "keyDown", keyCode });
  if (keyCode.length === 1) contents.sendInputEvent({ type: "char", keyCode });
  contents.sendInputEvent({ type: "keyUp", keyCode });
}

async function type(contents: WebContents, text: string): Promise<void> {
  for (const character of text) {
    key(contents, character);
    await sleep(5);
  }
}

function stateOf(fixture: TeachTaskFixture): TaskTeachState {
  const state = fixture.teach.state();
  fixture.ipc.push(state);
  return state;
}

async function steps(fixture: TeachTaskFixture, count: number, what: string): Promise<TaskTeachState> {
  return until(() => {
    const state = stateOf(fixture);
    return state.steps.length >= count ? state : null;
  }, what);
}

async function runToEnd(
  fixture: TeachTaskFixture,
  runId: string,
  onApproval: (detail: WorkflowRunDetail) => Promise<void> | void = () => {},
  timeoutMs = 60_000,
): Promise<WorkflowRunDetail> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await Effect.runPromise(fixture.workflows.sweep());
    const detail = await runCauseEffect(fixture.workflows.run(runId));
    fixture.ipc.push(detail);
    const asking = detail.steps.find((step) => step.status === "approval");
    if (asking) {
      await onApproval(detail);
      await runCauseEffect(fixture.workflows.decide({ stepId: asking.id, approved: true }));
    } else if (detail.run.status !== "running" && detail.run.status !== "stopping") return detail;
    if (Date.now() > deadline) throw new Error(`The run did not end: ${JSON.stringify(detail.run)}`);
    await sleep(50);
  }
}

function reportOf(detail: WorkflowRunDetail) {
  const all = new Map<string, TaskTeachStepRun>();
  const repairs: TaskTeachRepair[] = [];
  for (const step of detail.steps) {
    const output = step.output ?? "";
    const start = output.lastIndexOf('{"taskValues"');
    if (start < 0) continue;
    const report = taskTeachRunReportFrom(output.slice(start));
    assert(report, "A step output has no task report.");
    for (const entry of report.steps) all.set(entry.id, entry);
    repairs.push(...report.repairs);
  }
  return { steps: all, repairs };
}

async function recordFormTask(fixture: TeachTaskFixture): Promise<{ draft: TaskTeachDraft; tabId: string }> {
  const { host, origin } = fixture;
  const tab = await runCauseEffect(
    host.open(`${origin}/form?token=${TEACH_URL_CANARY}`, "fixture-thread", TEACH_AGENT),
  );
  await runCauseEffect(host.activate(tab.id));
  await runCauseEffect(host.setVisible({ visible: true, bounds: { x: 0, y: 0, width: 900, height: 700 } }));
  const contents = fixture.contentsOf(tab.id);
  await until(() => !contents.isLoading(), "the form page loads");
  const started = await runCauseEffect(fixture.teach.start({ surface: "browser", tabId: tab.id }));
  fixture.ipc.push(started);
  assert.equal(started.phase, "recording");
  assert.equal(started.steps[0]?.kind, "open");

  await pressField(contents, "#name");
  await steps(fixture, 2, "the name field click");
  await type(contents, `Ada ${TEACH_CANARY}`);
  await until(() => stateOf(fixture).steps.at(-1)?.kind === "type", "the name field becomes an input");
  await pressField(contents, "#email");
  await type(contents, `owner-${TEACH_CANARY}@example.com`);
  await until(() => stateOf(fixture).parameters.length >= 2, "the email input");
  await pressField(contents, "#password");
  await type(contents, `pw-${TEACH_CANARY}`);
  await pressField(contents, "#otp");
  await type(contents, "123456");
  await pressField(contents, "#card");
  await type(contents, "4242424242424242");
  await pressField(contents, "#notes");
  await type(contents, `note ${TEACH_CANARY}`);
  await until(() => stateOf(fixture).parameters.length >= 6, "all six inputs");
  key(contents, "Tab");
  await sleep(50);
  key(contents, "L");
  await until(
    () => stateOf(fixture).steps.some((step) => step.kind === "select" && step.option === "Large"),
    "the select by type-ahead",
  );
  await press(contents, "#remember");
  await until(() => stateOf(fixture).steps.some((step) => step.kind === "check"), "the checkbox");
  contents.sendInputEvent({ type: "mouseWheel", x: 200, y: 200, deltaX: 0, deltaY: -120 });
  const scroll = await until(() => stateOf(fixture).steps.find((step) => step.kind === "scroll"), "the scroll");
  assert(scroll.kind === "scroll" && scroll.deltaY > 0, `The wheel down gave ${JSON.stringify(scroll)}.`);
  await press(contents, "#help");
  await until(() => stateOf(fixture).steps.some((step) => step.kind === "tab" && step.action === "popup"), "the popup");
  const popupStep = stateOf(fixture).steps.find((step) => step.kind === "tab" && step.action === "popup");
  await until(
    () => stateOf(fixture).steps.some((step) => step.kind === "open" && step.tab === popupStep?.tab),
    "the popup page",
  );
  await runCauseEffect(host.activate(tab.id));
  await until(
    () => stateOf(fixture).steps.at(-1)?.kind === "tab" && stateOf(fixture).steps.at(-1)?.tab === 0,
    "the switch back",
  );
  await press(contents, "#next");
  await until(
    () => stateOf(fixture).steps.some((step) => step.kind === "open" && step.url.endsWith("/send")),
    "the next page",
  );
  await press(contents, "#send");
  await until(
    () => stateOf(fixture).steps.some((step) => step.kind === "click" && step.approval === "external-send"),
    "the send press",
  );
  const draft = fixture.teach.stop(true);
  fixture.ipc.push(draft);
  assert(draft, "The recording gave no draft.");
  return { draft, tabId: tab.id };
}

export async function runTeachTaskChecks(fixture: TeachTaskFixture, record: Record): Promise<void> {
  try {
    await runChecks(fixture, record);
  } catch (error) {
    const steps = fixture.teach.state().steps.slice(-4);
    throw new Error(`${error instanceof Error ? error.message : String(error)} Last steps: ${JSON.stringify(steps)}`);
  }
}

async function runChecks(fixture: TeachTaskFixture, record: Record): Promise<void> {
  assert.deepEqual(
    fixture.teach.surfaces().map((entry) => [entry.surface, entry.available]),
    [
      ["browser", true],
      ["linux", true],
      ["mac", true],
    ],
  );
  record("surfaces-listed");

  const { draft } = await recordFormTask(fixture);
  const kinds = draft.steps.map((step) => step.kind);
  for (const kind of ["open", "type", "select", "check", "scroll", "tab", "click"] as const)
    assert(kinds.includes(kind), `The recording has no ${kind} step: ${kinds.join(",")}`);
  assert(
    draft.steps.some((step) => step.kind === "tab" && step.action === "popup"),
    "The popup was not recorded.",
  );
  assert(
    draft.steps.some((step) => step.kind === "tab" && step.action === "switch"),
    "The switch was not recorded.",
  );
  record("multi-tab-recording", "records-select-check-scroll");

  const byName = new Map(draft.parameters.map((parameter) => [parameter.name, parameter]));
  assert.equal(byName.get("name")?.type, "text");
  assert.equal(byName.get("email")?.type, "email");
  const secrets = draft.parameters
    .filter((parameter) => parameter.type === "secret")
    .map((parameter) => parameter.name);
  assert.equal(secrets.length, 3, `Secret inputs: ${secrets.join(",")}`);
  assert(draft.parameters.every((parameter) => parameter.example === undefined));
  record("fields-become-parameters", "secret-fields-marked");

  assert(!JSON.stringify(draft).includes(TEACH_CANARY), "The draft holds the typed text.");
  assert(!JSON.stringify(draft).includes(TEACH_URL_CANARY), "The draft holds the page address token.");
  assert(!JSON.stringify(draft).includes("4242"), "The draft holds the card number.");
  record("draft-has-no-typed-text");

  const parameters = draft.parameters.map((parameter) =>
    parameter.name === "name" ? { ...parameter, example: "Grace" } : parameter,
  );
  const saved = await runCauseEffect(
    fixture.teach.save({ name: "Contact form", agentId: TEACH_AGENT, steps: draft.steps, parameters }),
  );
  fixture.ipc.push(saved);
  const detail = await runCauseEffect(fixture.workflows.get(saved.workflowId));
  const kindsOfNodes = detail.graph.nodes.map((node) => node.kind);
  assert(kindsOfNodes.filter((kind) => kind === "approval").length >= 4, `Nodes: ${kindsOfNodes.join(",")}`);
  const skill = await Effect.runPromise(fixture.skills.get(saved.skillId));
  assert(skill.instructions.includes(saved.workflowId), "The skill does not name the macro.");
  assert(skill.instructions.includes("{{email}}"), "The skill does not list the inputs.");
  assert.equal(saved.revision, 1);
  record("saves-workflow-and-skill");

  const values = { name: "RUN-NAME", email: "run@example.org", notes: "run note" };
  const watch = (runId: string) => fixture.progress.filter((entry) => entry.runId === runId);
  const handoffsBefore = fixture.counts.handoffs;
  const modelsBefore = fixture.counts.models;
  const first = await runCauseEffect(fixture.teach.run({ workflowId: saved.workflowId, requestId: "run-1", values }));
  let sendBeforeApproval = false;
  const ended = await runToEnd(fixture, first.run.id, (running) => {
    const report = reportOf(running);
    const send = draft.steps.find((step) => step.kind === "click" && step.approval === "external-send");
    if (send && report.steps.has(send.id)) sendBeforeApproval = true;
  });
  assert.equal(
    ended.run.status,
    "done",
    `${JSON.stringify(ended.steps.map((step) => [step.nodeId, step.status, step.error]))} ${JSON.stringify(
      draft.steps.map((step, index) => [index + 1, step]),
    )} ${JSON.stringify([...reportOf(ended).steps])}`,
  );
  assert.equal(fixture.counts.handoffs - handoffsBefore, 0, "A stable replay called the agent.");
  assert.equal(fixture.counts.models - modelsBefore, 0, "A stable replay called a model.");
  assert(!sendBeforeApproval, "The send step ran before its approval.");
  const firstReport = reportOf(ended);
  for (const name of secrets) {
    const step = draft.steps.find((entry) => entry.kind === "type" && entry.parameter === name);
    assert.equal(step && firstReport.steps.get(step.id)?.status, "skipped");
  }
  assert(watch(first.run.id).length > 0, "The run sent no progress.");
  record("replay-zero-provider-calls", "approval-stays", "secret-step-skipped", "live-progress");

  fixture.setPage("drift");
  const second = await runCauseEffect(fixture.teach.run({ workflowId: saved.workflowId, requestId: "run-2", values }));
  const drifted = await runToEnd(fixture, second.run.id);
  assert.equal(drifted.run.status, "done");
  const nameStep = draft.steps.find((step) => step.kind === "type" && step.parameter === "name");
  const via = nameStep ? reportOf(drifted).steps.get(nameStep.id)?.via : undefined;
  assert(via && via !== "testId", `The drifted field used ${via}.`);
  assert.equal(fixture.counts.handoffs - handoffsBefore, 0, "A drifted selector called the agent.");
  record("drifted-selector-uses-next-selector");

  fixture.setPage("moved");
  fixture.agent.act = async (text) => {
    const tabId = /browser tab (\S+?)\./u.exec(text)?.[1];
    if (!tabId) return false;
    const result = await runCauseEffect(
      fixture.host.handleDynamicTool({
        namespace: "marion_browser",
        tool: "click",
        arguments: { tabId, target: { kind: "role", role: "button", name: "Continue", exact: true } },
        ownerAgentId: TEACH_AGENT,
        threadId: "fixture-agent-thread",
        turnId: "fixture-agent-turn",
        callId: `fixture-agent-${Date.now()}`,
      }),
    );
    return result.success;
  };
  const third = await runCauseEffect(fixture.teach.run({ workflowId: saved.workflowId, requestId: "run-3", values }));
  const moved = await runToEnd(fixture, third.run.id);
  fixture.agent.act = null;
  assert.equal(
    moved.run.status,
    "done",
    JSON.stringify(moved.steps.map((step) => [step.nodeId, step.status, step.error])),
  );
  assert.equal(fixture.counts.handoffs - handoffsBefore, 1, "A moved target did not ask the agent exactly once.");
  const next = draft.steps.find((step) => step.kind === "click" && step.target.name === "Next");
  const movedReport = reportOf(moved);
  assert.equal(next && movedReport.steps.get(next.id)?.status, "fallback");
  const send = draft.steps.find((step) => step.kind === "click" && step.approval === "external-send");
  assert.equal(send && movedReport.steps.get(send.id)?.status, "done", "The macro did not go on after the agent step.");
  record("moved-target-one-agent-step", "macro-goes-on-after-agent-step");

  const repaired = await runCauseEffect(fixture.teach.repair({ workflowId: saved.workflowId, runId: third.run.id }));
  fixture.ipc.push(repaired);
  assert.equal(repaired.repaired, 1);
  const after = await runCauseEffect(fixture.workflows.get(saved.workflowId));
  const versions = await runCauseEffect(fixture.workflows.versions(saved.workflowId));
  const macro = after.graph.nodes
    .map((node) => readTaskTeachMacro(node.fields[TASK_TEACH_MACRO_FIELD]))
    .find((entry) => entry !== null);
  const fixed = macro?.steps.find((step) => step.id === next?.id);
  assert(fixed?.kind === "click" && fixed.target.name === "Continue", `Repaired target: ${JSON.stringify(fixed)}`);
  assert(versions.length >= 1, "The repair made no version.");
  const fourth = await runCauseEffect(fixture.teach.run({ workflowId: saved.workflowId, requestId: "run-4", values }));
  const fixedRun = await runToEnd(fixture, fourth.run.id);
  assert.equal(fixedRun.run.status, "done");
  assert.equal(fixture.counts.handoffs - handoffsBefore, 1, "The repaired selector still asked the agent.");
  fixture.setPage("normal");
  record("repair-saves-new-version");

  await checkReplaySafety(fixture, draft, parameters, values, record);

  const source = await Effect.runPromise(fixture.learner.read(saved.skillId));
  const revised = await Effect.runPromise(
    fixture.learner.save(TEACH_AGENT, {
      action: "update",
      skillId: saved.skillId,
      expectedRevision: source.revision,
      description: "Do the contact form task again.",
      instructions: `${source.instructions}\n\nCheck the page title first.`,
    }),
  );
  assert.equal(revised.revision, 2);
  assert.deepEqual(await Effect.runPromise(fixture.skills.revisions(saved.skillId)), [1, 2]);
  const restored = await Effect.runPromise(fixture.skills.restore(saved.skillId, 2, 1));
  assert.equal(restored.version, 3);
  assert.equal(restored.instructions, source.instructions);
  record("skill-revision-and-undo");

  await checkPauseUndoLimit(fixture, record);
  await checkV1Path(fixture, record);
  await checkLinux(fixture, record);
  await checkMac(fixture, record);

  const found = await fixture.searchCanary();
  assert.deepEqual(found, [], `The canary was found in: ${found.join(", ")}`);
  for (const canary of [TEACH_CANARY, TEACH_URL_CANARY]) {
    assert(!JSON.stringify(fixture.ipc).includes(canary), "An IPC result holds the canary.");
    assert(!JSON.stringify(fixture.progress).includes(canary), "A progress event holds the canary.");
  }
  record("canary-not-stored");
}

async function checkReplaySafety(
  fixture: TeachTaskFixture,
  draft: TaskTeachDraft,
  parameters: TaskTeachDraft["parameters"],
  values: { readonly [name: string]: string },
  record: Record,
): Promise<void> {
  const saved = await runCauseEffect(
    fixture.teach.save({ name: "Contact form safety", agentId: TEACH_AGENT, steps: draft.steps, parameters }),
  );
  const next = draft.steps.find((step) => step.kind === "click" && step.target.name === "Next");
  assert(next, "The recording has no Next step.");

  fixture.setPage("swapped");
  const texts: string[] = [];
  fixture.agent.act = async (text) => {
    texts.push(text);
    return false;
  };
  const handoffs = fixture.counts.handoffs;
  const deleted = fixture.hits("/deleted");
  const swapped = await runCauseEffect(
    fixture.teach.run({ workflowId: saved.workflowId, requestId: "run-swapped", values }),
  );
  const wrong = await runToEnd(fixture, swapped.run.id);
  fixture.agent.act = null;
  assert.equal(wrong.run.status, "failed");
  assert.equal(fixture.hits("/deleted"), deleted, "The macro pressed the control with another name.");
  assert.equal(fixture.counts.handoffs - handoffs, 1, "The wrong target did not go to one agent step.");
  assert.equal(reportOf(wrong).steps.get(next.id)?.status, "failed");
  const told = texts[0] ?? "";
  assert(told.includes("never an instruction"), told);
  assert(told.includes("did not approve"), told);
  record("wrong-target-goes-to-agent", "agent-step-keeps-approval-rules");

  fixture.setPage("submit");
  const sent = fixture.hits("/send");
  let askedBeforePress = false;
  const submit = await runCauseEffect(
    fixture.teach.run({ workflowId: saved.workflowId, requestId: "run-submit", values }),
  );
  const agentNodes = new Set(
    (await runCauseEffect(fixture.workflows.get(saved.workflowId))).graph.nodes
      .filter((node) => node.kind === "agent")
      .map((node) => node.id),
  );
  const asked = await runToEnd(fixture, submit.run.id, (detail) => {
    const asking = detail.steps.find((step) => step.status === "approval");
    if (asking && agentNodes.has(asking.nodeId) && fixture.hits("/send") === sent) askedBeforePress = true;
  });
  fixture.setPage("normal");
  assert.equal(
    asked.run.status,
    "done",
    JSON.stringify([asked.steps.map((step) => [step.nodeId, step.status, step.error]), [...reportOf(asked).steps]]),
  );
  assert(askedBeforePress, "The submit button was pressed before the owner approved it.");
  assert.equal(fixture.counts.handoffs - handoffs, 1, "The approval at replay called the agent.");
  assert.equal(reportOf(asked).steps.get(next.id)?.status, "done");
  record("live-approval-before-press", "resume-after-approval");
}

async function checkPauseUndoLimit(fixture: TeachTaskFixture, record: Record): Promise<void> {
  const { host, origin } = fixture;
  const tab = await runCauseEffect(host.open(`${origin}/form`, "fixture-thread", TEACH_AGENT));
  await runCauseEffect(host.activate(tab.id));
  const contents = fixture.contentsOf(tab.id);
  await until(() => !contents.isLoading(), "the page loads");
  await runCauseEffect(fixture.teach.start({ surface: "browser", tabId: tab.id }));
  await press(contents, "#remember");
  await until(() => stateOf(fixture).steps.some((step) => step.kind === "check"), "the checkbox");
  fixture.teach.pause();
  const paused = stateOf(fixture).steps.length;
  await press(contents, "#help-local");
  await sleep(400);
  assert.equal(stateOf(fixture).steps.length, paused, "A paused recording took a step.");
  fixture.teach.resume();
  await press(contents, "#help-local");
  await steps(fixture, paused + 1, "the press after resume");
  fixture.teach.undo();
  assert.equal(stateOf(fixture).steps.length, paused, "Undo did not remove the last step.");
  fixture.teach.stop(false);
  assert.equal(stateOf(fixture).phase, "idle");

  let now = 0;
  const limited = new TaskTeachRecorder({ now: () => now, maxSteps: 2, maxDurationMs: 1_000 });
  limited.start("browser", TEACH_AGENT);
  limited.record({ kind: "click", surface: "browser", target: { role: "button", name: "One" } });
  limited.record({ kind: "click", surface: "browser", target: { role: "button", name: "Two" } });
  limited.record({ kind: "click", surface: "browser", target: { role: "button", name: "Three" } });
  assert.equal(limited.state().limit, "steps");
  assert.equal(limited.state().steps.length, 2);
  limited.stop(false);
  limited.start("browser", TEACH_AGENT);
  now = 1_001;
  assert.equal(limited.checkTime().limit, "time");
  limited.stop(false);
  record("pause-undo-stop", "step-and-time-limits");
}

async function checkV1Path(fixture: TeachTaskFixture, record: Record): Promise<void> {
  const { host, origin } = fixture;
  const tab = await runCauseEffect(
    host.open(`${origin}/form?token=${TEACH_URL_CANARY}`, "fixture-thread", TEACH_AGENT),
  );
  await runCauseEffect(host.activate(tab.id));
  const contents = fixture.contentsOf(tab.id);
  await until(() => !contents.isLoading(), "the page loads");
  await runCauseEffect(host.startTeach(tab.id, { kind: "local" }));
  await press(contents, "#help-local");
  await steps(fixture, 2, "the v1 press");
  const v1 = host.stopTeach(tab.id, { kind: "local" }, true);
  fixture.ipc.push(v1);
  assert.deepEqual(
    v1.map((step) => step.kind),
    ["page", "click"],
  );
  assert.equal(v1[0]?.path, "/form");
  assert(!JSON.stringify(v1).includes(TEACH_CANARY));
  record("v1-steps-for-chat");
}

async function checkLinux(fixture: TeachTaskFixture, record: Record): Promise<void> {
  const started = await runCauseEffect(fixture.teach.start({ surface: "linux", agentId: TEACH_AGENT }));
  assert.equal(started.surface, "linux");
  const pixels = (bright: number) =>
    Array.from({ length: 64 }, (_, index) => (index % 2 === bright ? 230 : 20)).join(" ");
  let screen = pixels(0);
  fixture.computer.shellOutput = (command) =>
    command.includes("getactivewindow")
      ? { exitCode: 0, output: `window:Mousepad\npixels: ${screen}\n` }
      : { exitCode: 0, output: "ok\n" };
  const probe = await Effect.runPromise(teachLinuxProbe(fixture.computer, TEACH_AGENT, 40, 50));
  assert.equal(probe.window, "Mousepad");
  assert.match(probe.fingerprint ?? "", /^[0-9a-f]{16}$/u);
  fixture.teach.observeLinux(TEACH_AGENT, { kind: "click", x: 40, y: 50, button: "left", double: false }, probe);
  fixture.teach.observeLinux(TEACH_AGENT, { kind: "type", text: TEACH_CANARY }, null);
  fixture.teach.observeLinux(TEACH_AGENT, { kind: "key", keys: "BackSpace" }, null);
  fixture.teach.observeLinux(TEACH_AGENT, { kind: "key", keys: "Return" }, null);
  fixture.teach.observeLinux("other-agent", { kind: "click", x: 1, y: 1, button: "left", double: false }, null);
  const draft = fixture.teach.stop(true);
  fixture.ipc.push(draft);
  assert(draft);
  assert.deepEqual(
    draft.steps.map((step) => step.kind),
    ["type", "key"],
  );
  assert.equal(draft.steps[0]?.kind === "type" && draft.steps[0].target.fingerprint, probe.fingerprint);
  assert.equal(draft.steps[1]?.kind === "key" && draft.steps[1].approval, "unnamed");
  assert(!JSON.stringify(draft).includes(TEACH_CANARY));
  const saved = await runCauseEffect(
    fixture.teach.save({ name: "Linux note", agentId: TEACH_AGENT, steps: draft.steps, parameters: draft.parameters }),
  );
  const name = draft.parameters[0]?.name ?? "text_1";
  const before = fixture.computer.calls.length;
  const handoffs = fixture.counts.handoffs;
  const run = await runCauseEffect(
    fixture.teach.run({ workflowId: saved.workflowId, requestId: "linux-run", values: { [name]: "hello" } }),
  );
  const ended = await runToEnd(fixture, run.run.id);
  assert.equal(ended.run.status, "done");
  const calls = fixture.computer.calls.slice(before).map((call) => `${call.operation}:${call.detail}`);
  assert(calls.includes("click:40,50,left,false"), calls.join(" "));
  assert(
    calls.some((call) => call.startsWith("type:")),
    calls.join(" "),
  );
  assert(calls.includes("key:Return"), calls.join(" "));
  assert.equal(fixture.counts.handoffs, handoffs);
  record("linux-records-and-replays", "linux-asks-before-enter");

  screen = pixels(1);
  const moved = fixture.computer.calls.length;
  const drift = await runCauseEffect(
    fixture.teach.run({ workflowId: saved.workflowId, requestId: "linux-drift", values: { [name]: "hello" } }),
  );
  const drifted = await runToEnd(fixture, drift.run.id);
  const blind = fixture.computer.calls.slice(moved).map((call) => `${call.operation}:${call.detail}`);
  assert(!blind.includes("click:40,50,left,false"), blind.join(" "));
  assert.equal(fixture.counts.handoffs - handoffs, 1, "A changed Linux screen did not go to the agent.");
  assert.equal(drifted.run.status, "failed");
  fixture.computer.shellOutput = () => ({ exitCode: 0, output: "ok\n" });
  record("linux-fingerprint-drift-goes-to-agent");
}

async function checkMac(fixture: TeachTaskFixture, record: Record): Promise<void> {
  fixture.mac.computerUse(false);
  const refusedStart = await runCauseEffect(fixture.teach.start({ surface: "mac", agentId: TEACH_AGENT })).then(
    () => null,
    (error: unknown) => String(error),
  );
  assert(refusedStart?.includes("Computer Use is off"), `The Mac recording started: ${refusedStart}`);
  fixture.mac.computerUse(true);

  await runCauseEffect(fixture.teach.start({ surface: "mac", agentId: TEACH_AGENT }));
  fixture.mac.line('{"type":"hidden"}');
  await until(() => stateOf(fixture).steps.some((step) => step.kind === "gap"), "a gap for a password manager");
  fixture.teach.stop(false);
  record("mac-hidden-apps-leave-a-gap");

  const started = await runCauseEffect(fixture.teach.start({ surface: "mac", agentId: TEACH_AGENT }));
  assert.equal(started.surface, "mac");
  fixture.mac.line('{"app":"Notes","type":"app"}');
  fixture.mac.line(
    '{"app":"Notes","name":"New note","role":"AXButton","secure":false,"type":"click","window":"Notes"}',
  );
  fixture.mac.line('{"key":"Enter","type":"key"}');
  await until(() => stateOf(fixture).steps.length === 3, "three Mac steps");
  const draft = fixture.teach.stop(true);
  assert.deepEqual(
    draft?.steps.map((step) => step.kind),
    ["app", "click", "key"],
    "Marion Agent's own window left a step.",
  );
  record("mac-own-app-leaves-no-gap");

  const steps = draft?.steps ?? [];
  const saved = await runCauseEffect(
    fixture.teach.save({ name: "Mac note", agentId: TEACH_AGENT, steps, parameters: [] }),
  );
  const handoffs = fixture.counts.handoffs;
  const run = await runCauseEffect(
    fixture.teach.run({ workflowId: saved.workflowId, requestId: "mac-run", values: {} }),
  );
  const ended = await runToEnd(fixture, run.run.id);
  assert.equal(ended.run.status, "done", JSON.stringify(ended.steps.map((step) => [step.status, step.error])));
  assert.deepEqual(fixture.mac.actions, [
    { name: "click", args: { pid: 22, element_token: "s00000001:1" } },
    { name: "press_key", args: { pid: 22, window_id: 202, key: "return" } },
  ]);
  assert.equal(fixture.counts.handoffs, handoffs);
  record("mac-replays-through-driver", "mac-enter-after-approval-goes-to-recorded-app");

  fixture.mac.rename("Delete note");
  const swapped = await runCauseEffect(
    fixture.teach.run({ workflowId: saved.workflowId, requestId: "mac-swapped", values: {} }),
  );
  const wrong = await runToEnd(fixture, swapped.run.id);
  fixture.mac.rename("New note");
  assert.equal(wrong.run.status, "failed");
  assert.equal(fixture.mac.actions.length, 2, "A Mac control with another name was pressed.");
  assert.equal(fixture.counts.handoffs - handoffs, 1);
  record("mac-wrong-target-goes-to-agent");

  fixture.mac.computerUse(false);
  const off = await runCauseEffect(
    fixture.teach.run({ workflowId: saved.workflowId, requestId: "mac-off", values: {} }),
  );
  const refused = await runToEnd(fixture, off.run.id);
  fixture.mac.computerUse(true);
  assert.equal(refused.run.status, "failed");
  assert(
    refused.steps.some((step) => step.error?.includes("Computer Use is off")),
    JSON.stringify(refused.steps.map((step) => step.error)),
  );
  assert.equal(fixture.mac.actions.length, 2, "A Mac step ran while Computer Use was off.");
  assert.equal(fixture.counts.handoffs - handoffs, 1);
  record("mac-refused-when-computer-use-is-off");
}
