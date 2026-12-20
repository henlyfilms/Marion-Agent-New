import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { TaskTeachStep, TaskTeachTarget } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isNumber, isString } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { Effect } from "effect";
import type { TaskTeachObserverSource } from "./teach-observers";
import type { TaskTeachObserved } from "./teach-recorder";
import type { TaskTeachDriver } from "./teach-replay";
import type { TaskTeachLive } from "./teach-safety";

const READY_TIMEOUT_MS = 5_000;
const STOP_GRACE_MS = 1_000;
const MAX_LINE_LENGTH = 64 * 1024;
const TEXT_CHARACTERS = 160;

export class MacTeachAccessMissing extends Error {}

function text(value: unknown): string | undefined {
  if (!isString(value)) return undefined;
  const flat = value.replace(/\s+/gu, " ").trim().slice(0, TEXT_CHARACTERS);
  return flat || undefined;
}

function macTarget(value: DynamicRecord, name: unknown): TaskTeachTarget {
  const target: TaskTeachTarget = {};
  const role = text(value.role);
  const label = text(name);
  const app = text(value.app);
  const window = text(value.window);
  if (role) target.role = role;
  if (label) target.name = label;
  if (app) target.app = app;
  if (window) target.window = window;
  return target;
}

export function macTeachObservedFrom(line: string): TaskTeachObserved | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isDynamicRecord(parsed)) return null;
  switch (parsed.type) {
    case "click":
      return { kind: "click", surface: "mac", target: macTarget(parsed, parsed.name), field: parsed.field === true };
    case "typed": {
      if (parsed.secure === true) {
        const app = text(parsed.app);
        return {
          kind: "type",
          surface: "mac",
          target: app ? { app } : {},
          field: { inputType: "password" },
        };
      }
      const target = macTarget(parsed, parsed.label);
      return { kind: "type", surface: "mac", target, field: { label: target.name, role: target.role } };
    }
    case "key": {
      const key = text(parsed.key);
      return key ? { kind: "key", surface: "mac", key, inField: false, submits: null } : null;
    }
    case "scroll": {
      const deltaX = isNumber(parsed.dx) ? parsed.dx : 0;
      const deltaY = isNumber(parsed.dy) ? -parsed.dy : 0;
      const app = text(parsed.app);
      return { kind: "scroll", surface: "mac", deltaX, deltaY, ...(app ? { target: { app } } : {}) };
    }
    case "app": {
      const app = text(parsed.app);
      return app ? { kind: "app", surface: "mac", app } : null;
    }
    case "gap":
      return parsed.reason === "key" || parsed.reason === "typing" || parsed.reason === "hidden"
        ? { kind: "gap", surface: "mac", reason: parsed.reason }
        : null;
    case "hidden":
      return { kind: "gap", surface: "mac", reason: "hidden" };
    default:
      return null;
  }
}

export interface MacTeachProcess {
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stdin: NodeJS.WritableStream | null;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: "exit", listener: () => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
}

export interface MacTeachMonitorOptions {
  helperPath(): string | null;
  trusted(): boolean;
  missingAccess(): void;
  spawn?: (path: string) => MacTeachProcess;
}

function spawnHelper(path: string): MacTeachProcess {
  return spawn(path, [], { stdio: ["pipe", "pipe", "ignore"] });
}

export function macTeachMonitor(options: MacTeachMonitorOptions): TaskTeachObserverSource {
  return {
    start: (_agentId, emit) =>
      Effect.callback<() => void, Error>((resume) => {
        const path = options.helperPath();
        if (!path) {
          resume(Effect.fail(new Error(sourceText("error.backend.macTeachHelperMissing"))));
          return;
        }
        if (!options.trusted()) {
          options.missingAccess();
          resume(Effect.fail(new MacTeachAccessMissing(sourceText("error.backend.macTeachAccessMissing"))));
          return;
        }
        let child: MacTeachProcess;
        try {
          child = (options.spawn ?? spawnHelper)(path);
        } catch (error) {
          resume(
            Effect.fail(error instanceof Error ? error : new Error(sourceText("error.backend.macTeachStartFailed"))),
          );
          return;
        }
        let ready = false;
        let stopped = false;
        let exited = false;
        let force: NodeJS.Timeout | undefined;
        const decoder = new StringDecoder("utf8");
        let buffer = "";
        let skipping = false;
        const stop = () => {
          if (stopped || exited) return;
          stopped = true;
          buffer = "";
          clearTimeout(timer);
          child.stdin?.end();
          child.kill("SIGTERM");
          if (!exited) {
            force = setTimeout(() => {
              if (!exited) child.kill("SIGKILL");
            }, STOP_GRACE_MS);
            force.unref();
          }
        };
        const timer = setTimeout(() => {
          if (ready || stopped || exited) return;
          stop();
          resume(Effect.fail(new Error(sourceText("error.backend.macTeachStartFailed"))));
        }, READY_TIMEOUT_MS);
        child.once("error", (error) => {
          if (stopped || exited) return;
          stop();
          if (!ready) resume(Effect.fail(error));
        });
        child.once("exit", () => {
          exited = true;
          clearTimeout(timer);
          clearTimeout(force);
          if (!ready && !stopped) resume(Effect.fail(new Error(sourceText("error.backend.macTeachStopped"))));
        });
        child.stdout?.on("data", (chunk: Buffer | string) => {
          if (stopped || exited) return;
          const text = isString(chunk) ? chunk : decoder.write(chunk);
          for (let start = 0; start < text.length; ) {
            const end = text.indexOf("\n", start);
            const length = (end < 0 ? text.length : end) - start;
            if (skipping || buffer.length + length > MAX_LINE_LENGTH) {
              if (!skipping && ready) emit({ kind: "gap", surface: "mac", reason: "hidden" });
              buffer = "";
              skipping = end < 0;
              if (skipping) return;
              start = end + 1;
              continue;
            }
            if (end < 0) {
              buffer += text.slice(start);
              return;
            }
            const line = buffer + text.slice(start, end);
            buffer = "";
            start = end + 1;
            if (!ready) {
              if (line.includes('"accessibility"')) {
                clearTimeout(timer);
                stop();
                options.missingAccess();
                resume(Effect.fail(new MacTeachAccessMissing(sourceText("error.backend.macTeachAccessMissing"))));
                return;
              }
              if (line.includes('"ready"')) {
                ready = true;
                clearTimeout(timer);
                resume(Effect.succeed(stop));
              }
              continue;
            }
            const observed = macTeachObservedFrom(line);
            if (observed) emit(observed);
          }
        });
        return Effect.sync(stop);
      }),
  };
}

interface MacTeachElement {
  live: TaskTeachLive;
  handle: string;
  pid: number;
  empty: boolean;
}

interface MacTeachPlace {
  app: string;
  window?: string;
}

type MacTeachWindow = { pid: number; windowId: number; title: string } | "none" | "many";

export interface MacTeachPort {
  find(target: TaskTeachTarget): Effect.Effect<MacTeachElement | null>;
  window(place: MacTeachPlace): Effect.Effect<MacTeachWindow>;
  press(element: MacTeachElement): Effect.Effect<boolean>;
  type(element: MacTeachElement, value: string): Effect.Effect<boolean>;
  key(place: MacTeachPlace, key: string): Effect.Effect<boolean>;
  scroll(place: MacTeachPlace, deltaY: number): Effect.Effect<boolean>;
  activate(app: string): Effect.Effect<boolean>;
}

function macTeachPlace(steps: readonly TaskTeachStep[], stepId: string): MacTeachPlace | null {
  for (let index = steps.findIndex((step) => step.id === stepId); index >= 0; index -= 1) {
    const step = steps[index];
    if (step?.surface !== "mac") continue;
    if (step.kind === "app") return { app: step.app, ...(step.window ? { window: step.window } : {}) };
    const target = "target" in step ? step.target : undefined;
    if (target?.app) return { app: target.app, ...(target.window ? { window: target.window } : {}) };
  }
  return null;
}

export function teachMacDriver(port: MacTeachPort, steps: readonly TaskTeachStep[]): TaskTeachDriver {
  const elements = new Map<string, MacTeachElement>();
  const placed = (stepId: string, act: (place: MacTeachPlace) => Effect.Effect<boolean>) => {
    const place = macTeachPlace(steps, stepId);
    return place ? act(place) : Effect.succeed(false);
  };
  return {
    surface: "mac",
    place: () => null,
    open: () => Effect.succeed(false),
    tab: () => Effect.succeed(true),
    find: (step, selector) =>
      selector.kind === "role" || selector.kind === "text"
        ? Effect.map(port.find(step.target), (found) => {
            elements.delete(step.id);
            if (!found || (step.kind === "type" && !found.empty)) return null;
            elements.set(step.id, found);
            return found.live;
          })
        : Effect.succeed(null),
    act: (step, _selector, value) => {
      const element = elements.get(step.id);
      elements.delete(step.id);
      if (!element) return Effect.succeed(false);
      if (step.kind === "type") return port.type(element, value ?? "");
      if (step.kind === "click") return port.press(element);
      return Effect.succeed(false);
    },
    locate: (step) => {
      const place = macTeachPlace(steps, step.id);
      if (!place) return Effect.succeed("stop");
      return Effect.map(port.window(place), (window) => (isString(window) ? "agent" : "ok"));
    },
    submits: () => Effect.succeed(null),
    key: (step) => placed(step.id, (place) => port.key(place, step.key)),
    scroll: (step) => placed(step.id, (place) => port.scroll(place, step.deltaY)),
    app: (step) => port.activate(step.app),
    reached: () => Effect.succeed(true),
    recapture: () => Effect.succeed(null),
  };
}

export type CuaCall = (name: string, args: DynamicRecord) => Effect.Effect<unknown, unknown>;

interface CuaWindow {
  pid: number;
  windowId: number;
  app: string;
  title: string;
}

function normalized(value: unknown): string {
  return isString(value) ? value.replace(/\s+/gu, " ").trim().toLowerCase() : "";
}

function cuaWindows(value: unknown): CuaWindow[] {
  const list = isDynamicRecord(value) && Array.isArray(value.windows) ? value.windows : [];
  const windows: CuaWindow[] = [];
  for (const entry of list) {
    if (!isDynamicRecord(entry) || !isNumber(entry.pid) || !isNumber(entry.window_id)) continue;
    windows.push({
      pid: entry.pid,
      windowId: entry.window_id,
      app: isString(entry.app_name) ? entry.app_name : "",
      title: isString(entry.title) ? entry.title : "",
    });
  }
  return windows;
}

const CUA_NAMES: Readonly<Record<string, string>> = {
  Control: "ctrl",
  Alt: "option",
  Meta: "cmd",
  Shift: "shift",
  Enter: "return",
  Backspace: "delete",
  Delete: "forwarddelete",
  Escape: "escape",
  Tab: "tab",
  Space: "space",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  PageUp: "pageup",
  PageDown: "pagedown",
  Home: "home",
  End: "end",
};

function cuaKeys(key: string): { modifiers: string[]; base: string } {
  const parts = key.split("+").map((part) => CUA_NAMES[part] ?? part.toLowerCase());
  const base = parts.pop() ?? "";
  return { modifiers: parts, base };
}

const NOT_DONE = new Set(["refused", "suspected_noop"]);

function acted(value: unknown): boolean {
  if (!isDynamicRecord(value) || value.isError === true) return false;
  return !(isString(value.effect) && NOT_DONE.has(value.effect));
}

export function cuaMacTeachPort(call: CuaCall): MacTeachPort {
  const read = <A>(effect: Effect.Effect<A, unknown>, fallback: A) => effect.pipe(Effect.orElseSucceed(() => fallback));
  const act = (name: string, args: DynamicRecord) =>
    call(name, args).pipe(
      Effect.map(acted),
      Effect.orElseSucceed(() => false),
    );
  const windowOf = (place: MacTeachPlace): Effect.Effect<MacTeachWindow> =>
    normalized(place.app) === ""
      ? Effect.succeed("none")
      : read(
          Effect.map(call("list_windows", { app: place.app }), (value) => {
            const own = cuaWindows(value).filter((window) => normalized(window.app) === normalized(place.app));
            const candidates = place.window
              ? own.filter((window) => normalized(window.title) === normalized(place.window))
              : own;
            if (candidates.length === 0) return "none";
            if (candidates.length > 1) return "many";
            return candidates[0] ?? "none";
          }),
          "none",
        );
  const placed = (place: MacTeachPlace, send: (window: { pid: number; windowId: number }) => Effect.Effect<boolean>) =>
    Effect.flatMap(windowOf(place), (window) => (isString(window) ? Effect.succeed(false) : send(window)));
  return {
    window: windowOf,
    find: (target) =>
      read(
        Effect.gen(function* () {
          if (!target.name || !target.app) return null;
          const window = yield* windowOf({ app: target.app, ...(target.window ? { window: target.window } : {}) });
          if (isString(window)) return null;
          const state = yield* call("get_window_state", {
            pid: window.pid,
            window_id: window.windowId,
            query: target.name,
            tree_format: "elements",
            include_screenshot: false,
          });
          const elements = isDynamicRecord(state) && Array.isArray(state.elements) ? state.elements : [];
          const matches = elements.filter(
            (element) =>
              isDynamicRecord(element) &&
              normalized(element.label) === normalized(target.name) &&
              isString(element.element_token),
          );
          const match = matches.length === 1 ? matches[0] : null;
          if (!isDynamicRecord(match) || !isString(match.element_token)) return null;
          const role = isString(match.role) ? match.role : undefined;
          const field = role ? /textfield|textarea|combobox|searchfield/iu.test(role) : false;
          const kind: TaskTeachLive["kind"] = field ? "text" : "other";
          const found: MacTeachElement = {
            handle: match.element_token,
            pid: window.pid,
            empty: match.value === "",
            live: {
              ...(role ? { role } : {}),
              ...(isString(match.label) ? { name: match.label } : {}),
              app: target.app,
              window: window.title,
              kind,
              secure: isString(match.subrole) && /secure/iu.test(match.subrole),
            },
          };
          return found;
        }),
        null,
      ),
    press: (element) => act("click", { pid: element.pid, element_token: element.handle }),
    type: (element, value) => act("type_text", { pid: element.pid, element_token: element.handle, text: value }),
    key: (place, key) =>
      placed(place, (window) => {
        const { modifiers, base } = cuaKeys(key);
        return modifiers.length > 0
          ? act("hotkey", { pid: window.pid, window_id: window.windowId, keys: [...modifiers, base] })
          : act("press_key", { pid: window.pid, window_id: window.windowId, key: base });
      }),
    scroll: (place, deltaY) =>
      placed(place, (window) =>
        act("scroll", {
          pid: window.pid,
          window_id: window.windowId,
          direction: deltaY >= 0 ? "down" : "up",
          amount: Math.max(1, Math.min(10, Math.round(Math.abs(deltaY)))),
        }),
      ),
    activate: (app) => Effect.map(windowOf({ app }), (window) => window !== "none"),
  };
}
