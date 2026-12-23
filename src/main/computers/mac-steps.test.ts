import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodeAnswerMacStepInput,
  decodeMacStepAnswer,
  IPC_ENDPOINTS,
  isDesktopOnlyRequest,
  type MacStepAnswer,
  type MacStepRequest,
  type MacStepResult,
} from "@marion/contracts/ipc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MacStepAsks } from "./mac-step-asks";
import { decodeMacStepRequests } from "./mac-step-channel";
import { startMacStep } from "./mac-step-process";
import { MacSteps } from "./mac-steps";

const ID = "7f1c0c52-2c1a-4a53-9f0e-6d5b7a3f1c11";
const request: MacStepRequest = {
  id: ID,
  agentId: "agent-1",
  agentName: "Night Owl",
  command: "sw_vers",
  folder: null,
  reason: "Read the version of macOS.",
};
const finished: MacStepResult = { outcome: "finished", exitCode: 0, output: "ok", outputCut: false };
const allow = { computerId: "computer-1", id: ID, command: "sw_vers", folder: null, allow: true };

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "marion-mac-steps-"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

function other(open: MacStepRequest[] = [request]) {
  const answers: MacStepAnswer[] = [];
  return {
    open,
    answers,
    asks: {
      useSetting: async () => undefined,
      list: async () => other.list(open),
      confirm: async (id: string) => open.find((entry) => entry.id === id) ?? null,
      answer: async (id: string, answer: MacStepAnswer) => {
        answers.push(answer);
        open.splice(0, open.length, ...open.filter((entry) => entry.id !== id));
      },
    },
  };
}
other.list = (open: MacStepRequest[]) => open.map((entry) => ({ ...entry }));

async function mac(computer: ReturnType<typeof other>, ended: Promise<MacStepResult> = Promise.resolve(finished)) {
  const start = vi.fn(() => ({ ended, stop: () => undefined }));
  const steps = new MacSteps({
    folder: join(folder, "mac-steps"),
    changed: () => undefined,
    place: (id) => ({ id, name: "Laptop", setting: "ask", asks: computer.asks, online: () => true }),
    start,
  });
  await steps.load();
  steps.refresh("computer-1");
  await vi.waitFor(() => expect(steps.steps({ id: "computer-1", name: "Laptop" })).toHaveLength(computer.open.length));
  return { steps, start };
}

describe("steps on the Mac", () => {
  it("decodes only what another computer may send", () => {
    const refused = [
      { ...request, id: "../../etc/passwd" },
      { ...request, command: "a\0b" },
      { ...request, command: "a".repeat(4_001) },
      { ...request, command: "\ud800" },
      { ...request, folder: "relative" },
      { ...request, reason: " " },
      null,
    ];
    expect(decodeMacStepRequests([...refused, request, request])).toEqual([request]);
    expect(() => decodeMacStepRequests({})).toThrow();
    expect(decodeMacStepAnswer({ type: "ran", result: { ...finished, output: "a".repeat(8_001) } })).toBeNull();
    expect(() => decodeAnswerMacStepInput({ ...allow, allow: "yes" })).toThrow();
  });

  it("keeps the decision away from phones", () => {
    expect(isDesktopOnlyRequest(IPC_ENDPOINTS.computers.answerMacStep.channel)).toBe(true);
    expect(isDesktopOnlyRequest(IPC_ENDPOINTS.computers.stopMacStep.channel)).toBe(true);
  });

  it("starts an allowed step once and sends its result", async () => {
    const computer = other();
    const { steps, start } = await mac(computer);
    const answers = await Promise.allSettled([steps.answer(allow), steps.answer(allow)]);
    expect(answers.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    await vi.waitFor(() => expect(computer.answers).toEqual([{ type: "ran", result: finished }]));
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("does not start a step again after the app closed while it ran", async () => {
    const computer = other();
    const first = await mac(computer, new Promise(() => undefined));
    await first.steps.answer(allow);
    expect(await readdir(join(folder, "mac-steps"))).toEqual([`${ID}.json`]);

    computer.open.splice(0, computer.open.length, request);
    const start = vi.fn(startMacStep);
    const later = new MacSteps({
      folder: join(folder, "mac-steps"),
      changed: () => undefined,
      place: (id) => ({ id, name: "Laptop", setting: "ask", asks: computer.asks, online: () => true }),
      start,
    });
    await later.load();
    later.refresh("computer-1");
    await vi.waitFor(() => expect(computer.answers).toMatchObject([{ type: "ran", result: { outcome: "unknown" } }]));
    await expect(later.answer(allow)).rejects.toThrow("no longer open");
    expect(start).not.toHaveBeenCalled();
  });

  it("refuses a decision file that cannot be read", async () => {
    const computer = other();
    await mac(computer).then(({ steps }) => steps.answer({ ...allow, allow: false }));
    await writeFile(join(folder, "mac-steps", `${ID}.json`), "{");
    const again = other();
    const steps = new MacSteps({
      folder: join(folder, "mac-steps"),
      changed: () => undefined,
      place: (id) => ({ id, name: "Laptop", setting: "ask", asks: again.asks, online: () => true }),
    });
    await steps.load();
    steps.refresh("computer-1");
    await vi.waitFor(() => expect(again.answers).toMatchObject([{ type: "ran", result: { outcome: "unknown" } }]));
    expect(steps.steps({ id: "computer-1", name: "Laptop" })).toEqual([]);
  });

  it("does not start a text that was not shown or that changed", async () => {
    const computer = other();
    const { steps, start } = await mac(computer);
    await expect(steps.answer({ ...allow, command: "sw_vers " })).rejects.toThrow("changed this request");
    computer.open.splice(0, 1, { ...request, command: "rm -rf ~" });
    await expect(steps.answer(allow)).rejects.toThrow("changed this request");
    expect(steps.steps({ id: "computer-1", name: "Laptop" })).toMatchObject([{ command: "sw_vers", state: "changed" }]);
    expect(start).not.toHaveBeenCalled();
  });

  it("does not start a request that the other computer closed", async () => {
    const computer = other();
    const { steps, start } = await mac(computer);
    computer.open.length = 0;
    await expect(steps.answer(allow)).rejects.toThrow("no longer open");
    expect(start).not.toHaveBeenCalled();
  });

  it("ends the command and its children on stop and at the time limit", async () => {
    const pidFile = join(folder, "pid");
    const step = { command: `sleep 60 & echo $! > '${pidFile}'; echo begun; wait`, folder };
    const running = startMacStep(step);
    await vi.waitFor(async () => expect(await readFile(pidFile, "utf8")).toMatch(/\d/u), { timeout: 10_000 });
    running.stop();
    expect(await running.ended).toMatchObject({ outcome: "stopped", exitCode: null });
    const child = Number(await readFile(pidFile, "utf8"));
    await vi.waitFor(() => expect(() => process.kill(child, 0)).toThrow());
    expect(await startMacStep({ command: "sleep 60", folder: null }, 50).ended).toMatchObject({ outcome: "timed_out" });
    expect(await startMacStep({ command: "true", folder: join(folder, "none") }).ended).toMatchObject({
      outcome: "not_started",
    });
  }, 30_000);
});

describe("requests on the other computer", () => {
  it("keeps a request over a restart, answers it once and closes it with its chat", async () => {
    const path = join(folder, "asks.json");
    const deliver = vi.fn(async () => undefined);
    const make = (chatOpen: () => boolean) => new MacStepAsks({ path, chatOpen, deliver, changed: () => undefined });
    const { id: _id, ...asked } = request;
    const first = make(() => true);
    await first.load();
    expect(await first.ask({ ...asked, threadId: "thread-1" })).toBe("asked");
    expect(await first.ask({ ...asked, threadId: "thread-1" })).toBe("already-asked");

    const restarted = make(() => true);
    await restarted.load();
    const [open] = await restarted.list();
    if (!open) throw new Error("The request did not survive the restart.");
    await restarted.answer(open.id, { type: "declined" });
    await restarted.answer(open.id, { type: "ran", result: finished });
    expect(deliver).toHaveBeenCalledTimes(1);

    await restarted.ask({ ...asked, threadId: "thread-1" });
    const closed = make(() => false);
    await closed.load();
    expect(await closed.list()).toEqual([]);
  });
});
