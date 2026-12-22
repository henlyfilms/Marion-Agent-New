import { execFileSync } from "node:child_process";
import type { CDPSession, Page } from "playwright-core";

const INSPECTOR = "http://127.0.0.1:9229/json";
const INSPECTOR_TRIES = 80;
const NOTCH_PX = 40;
const NOTCHES = 4;
const FEWEST_GLIDE_FRAMES = 8;
const SWIPE_EVENTS = 45;
const STILL_FRAMES = 30;

export interface ScrollArea {
  id: string;
  name: string;
  x: number;
  y: number;
}

export interface ScrollVerdict {
  area: string;
  input: "notch" | "trackpad";
  asked: number;
  moved: number;
  frames: number;
  biggestStep: number;
  wrongWay: number;
  slowFrames: number;
  longestFrame: number;
  problems: string[];
}

export interface WheelSource {
  notch: (area: ScrollArea, direction: 1 | -1) => Promise<void>;
  close: () => Promise<void>;
}

interface InspectorReply {
  id?: number;
  result?: { exceptionDetails?: { text: string } };
}

interface ScrollRecord {
  run: number;
  steps: [number, number][];
  still: number;
}

declare global {
  interface Window {
    __shellScroll?: ScrollRecord;
  }
}

function childProcesses(pid: number): { pid: number; command: string }[] {
  return execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .flatMap((line) => {
      const [, id, parent, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
      return Number(parent) === pid && command ? [{ pid: Number(id), command }] : [];
    });
}

async function inspectorSocket(): Promise<string | undefined> {
  const targets: { webSocketDebuggerUrl: string }[] = await fetch(INSPECTOR)
    .then((response) => response.json())
    .catch(() => []);
  return targets[0]?.webSocketDebuggerUrl;
}

export async function openWheelSource(ownerPid: number, rendererUrl: string): Promise<WheelSource> {
  if (await inspectorSocket()) throw new Error("Port 9229 is in use. Close the other inspector first.");
  const app = childProcesses(ownerPid).find(({ command }) => /electron/i.test(command) && !command.includes("--type="));
  if (!app) throw new Error("The Electron process of this dev app was not found.");
  process.kill(app.pid, "SIGUSR1");
  let address: string | undefined;
  for (let index = 0; index < INSPECTOR_TRIES && !address; index += 1) {
    address = await inspectorSocket();
    if (!address) await new Promise((done) => setTimeout(done, 50));
  }
  if (!address) throw new Error("The main process inspector did not open.");
  const socket = new WebSocket(address);
  await new Promise<void>((done, fail) => {
    socket.addEventListener("open", () => done(), { once: true });
    socket.addEventListener("error", () => fail(new Error("The main process inspector refused.")), { once: true });
  });
  let last = 0;
  const waiting = new Map<number, (reply: InspectorReply) => void>();
  socket.addEventListener("message", (message) => {
    const reply: InspectorReply = JSON.parse(String(message.data));
    if (reply.id !== undefined) waiting.get(reply.id)?.(reply);
  });
  const run = async (expression: string) => {
    last += 1;
    const id = last;
    const answer = new Promise<InspectorReply>((done) => waiting.set(id, done));
    socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression } }));
    const reply = await answer;
    waiting.delete(id);
    if (reply.result?.exceptionDetails) throw new Error(reply.result.exceptionDetails.text);
  };
  return {
    notch: ({ x, y }, direction) => {
      const event = {
        type: "mouseWheel",
        x,
        y,
        deltaX: 0,
        deltaY: -direction * NOTCH_PX,
        wheelTicksX: 0,
        wheelTicksY: -direction,
        hasPreciseScrollingDeltas: false,
        canScroll: true,
      };
      return run(
        `process.mainModule.require("electron").webContents.getAllWebContents().find((page) => page.getURL().startsWith(${JSON.stringify(rendererUrl)})).sendInputEvent(${JSON.stringify(event)})`,
      );
    },
    close: async () => {
      await run("setImmediate(() => process._debugEnd())");
      socket.close();
    },
  };
}

export async function scrollAreas(page: Page): Promise<ScrollArea[]> {
  return page.evaluate(() => {
    for (const old of document.querySelectorAll("[data-scroll-check]")) old.removeAttribute("data-scroll-check");
    return [...document.querySelectorAll<HTMLElement>("*")].flatMap((element, index) => {
      if (element.scrollHeight <= element.clientHeight + 100 || element.clientHeight < 150) return [];
      if (!/auto|scroll/.test(getComputedStyle(element).overflowY) || !element.checkVisibility()) return [];
      const box = element.getBoundingClientRect();
      const x = Math.round(box.left + box.width / 2);
      const y = Math.round(box.top + box.height / 2);
      if (!element.contains(document.elementFromPoint(x, y))) return [];
      const id = String(index);
      element.setAttribute("data-scroll-check", id);
      return [{ id, name: element.classList[0] ?? element.tagName.toLowerCase(), x, y }];
    });
  });
}

async function record(page: Page, area: ScrollArea): Promise<void> {
  await page.mouse.move(area.x, area.y);
  await page.evaluate((id) => {
    const element = document.querySelector<HTMLElement>(`[data-scroll-check="${id}"]`);
    if (!element) return;
    const state: ScrollRecord = { run: (window.__shellScroll?.run ?? 0) + 1, steps: [], still: 0 };
    window.__shellScroll = state;
    const sample = (at: number) => {
      if (window.__shellScroll?.run !== state.run) return;
      const top = element.scrollTop;
      state.still = state.steps.at(-1)?.[1] === top ? state.still + 1 : 0;
      state.steps.push([at, top]);
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }, area.id);
  await page.waitForFunction(() => (window.__shellScroll?.steps.length ?? 0) > 1);
}

async function judge(
  page: Page,
  area: ScrollArea,
  input: ScrollVerdict["input"],
  asked: number,
): Promise<ScrollVerdict> {
  await page.waitForFunction((count) => (window.__shellScroll?.still ?? 0) >= count, STILL_FRAMES, { polling: "raf" });
  const steps = await page.evaluate(() => {
    const found = window.__shellScroll?.steps ?? [];
    if (window.__shellScroll) window.__shellScroll.run += 1;
    return found;
  });
  const moves = steps.slice(1).flatMap(([, top], index) => {
    const move = top - (steps[index]?.[1] ?? top);
    return Math.abs(move) > 0.01 ? [move] : [];
  });
  const gaps = steps.slice(1).map(([at], index) => at - (steps[index]?.[0] ?? at));
  const moved = Math.round((steps.at(-1)?.[1] ?? 0) - (steps[0]?.[1] ?? 0));
  const biggestStep = Math.round(Math.max(0, ...moves.map(Math.abs)) * 10) / 10;
  const wrongWay = moves.filter((move) => Math.sign(move) !== Math.sign(asked)).length;
  const problems: string[] = [];
  if (Math.abs(moved - asked) > 2) problems.push(`moved ${moved}px for ${asked}px of input.`);
  if (wrongWay > 0) problems.push(`moved the wrong way in ${wrongWay} frames.`);
  if (input === "notch" && moves.length < FEWEST_GLIDE_FRAMES)
    problems.push(`took only ${moves.length} frames for ${NOTCHES} notches.`);
  if (input === "notch" && biggestStep >= NOTCH_PX) problems.push(`jumped ${biggestStep}px in one frame.`);
  return {
    area: area.name,
    input,
    asked,
    moved,
    frames: moves.length,
    biggestStep,
    wrongWay,
    slowFrames: gaps.filter((gap) => gap > 20).length,
    longestFrame: Math.round(Math.max(0, ...gaps)),
    problems: problems.map((problem) => `${area.name} (${input}) ${problem}`),
  };
}

async function room(page: Page, area: ScrollArea): Promise<{ above: number; below: number }> {
  return page.evaluate((id) => {
    const element = document.querySelector<HTMLElement>(`[data-scroll-check="${id}"]`);
    if (!element) return { above: 0, below: 0 };
    return { above: element.scrollTop, below: element.scrollHeight - element.clientHeight - element.scrollTop };
  }, area.id);
}

export async function rollNotches(page: Page, area: ScrollArea, wheel: WheelSource): Promise<ScrollVerdict> {
  const { above, below } = await room(page, area);
  const direction = below > above ? 1 : -1;
  const asked = direction * Math.min(NOTCHES * NOTCH_PX, Math.max(above, below));
  await record(page, area);
  for (let index = 0; index < NOTCHES; index += 1) await wheel.notch(area, direction);
  await page.waitForFunction(() => {
    const steps = window.__shellScroll?.steps ?? [];
    return steps.at(-1)?.[1] !== steps[0]?.[1];
  });
  return judge(page, area, "notch", asked);
}

export async function swipeTrackpad(page: Page, area: ScrollArea, input: CDPSession): Promise<ScrollVerdict> {
  const { above, below } = await room(page, area);
  const direction = below > above ? 1 : -1;
  await record(page, area);
  let sent = 0;
  for (let index = 0; index < SWIPE_EVENTS; index += 1) {
    const deltaY = Math.max(1, Math.round(index < 6 ? (index + 1) * 14 : 84 * 0.93 ** (index - 6)));
    sent += deltaY;
    await input.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: area.x,
      y: area.y,
      deltaX: 0,
      deltaY: direction * deltaY,
    });
  }
  return judge(page, area, "trackpad", direction * Math.min(sent, Math.max(above, below)));
}
