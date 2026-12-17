import { spawn } from "node:child_process";
import type { TaskTeachStep, TaskTeachTarget } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isNumber, isString } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import type { TaskTeachObserverSource } from "./teach-observers";
import type { TaskTeachObserved } from "./teach-recorder";
import type { TaskTeachDriver } from "./teach-replay";
import type { TaskTeachLive } from "./teach-safety";

const READY_TIMEOUT_MS = 5_000;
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
  kill(): boolean;
  once(event: "exit", listener: () => void): unknown;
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
          resume(Effect.fail(new Error("The Mac recording helper is missing.")));
          return;
        }
        if (!options.trusted()) {
          options.missingAccess();
          resume(Effect.fail(new MacTeachAccessMissing("Accessibility access is missing.")));
          return;
        }
        const child = (options.spawn ?? spawnHelper)(path);
        let ready = false;
        let ended = false;
        let buffer = "";
        const stop = () => {
          if (ended) return;
          ended = true;
          child.stdin?.end();
          child.kill();
        };
        const timer = setTimeout(() => {
          if (ready) return;
          stop();
          resume(Effect.fail(new Error("The Mac recording helper did not start.")));
        }, READY_TIMEOUT_MS);
        child.once("exit", () => {
          ended = true;
          clearTimeout(timer);
          if (!ready) resume(Effect.fail(new Error("The Mac recording helper stopped.")));
        });
        child.stdout?.on("data", (chunk: Buffer | string) => {
          buffer += chunk.toString();
          for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
            const line = buffer.slice(0, end);
            buffer = buffer.slice(end + 1);
            if (!ready) {
              if (line.includes('"accessibility"')) {
                clearTimeout(timer);
                stop();
                options.missingAccess();
                resume(Effect.fail(new MacTeachAccessMissing("Accessibility access is missing.")));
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

export interface MacTeachElement {
  live: TaskTeachLive;
  handle: string;
}

export interface MacTeachPort {
  find(target: TaskTeachTarget): Effect.Effect<MacTeachElement | null>;
  press(handle: string): Effect.Effect<boolean>;
  type(handle: string, value: string): Effect.Effect<boolean>;
  key(app: string | undefined, key: string): Effect.Effect<boolean>;
  scroll(app: string | undefined, deltaY: number): Effect.Effect<boolean>;
  activate(app: string): Effect.Effect<boolean>;
}

function appOf(step: TaskTeachStep): string | undefined {
  return "target" in step ? step.target?.app : undefined;
}

export function teachMacDriver(port: MacTeachPort): TaskTeachDriver {
  const handles = new Map<string, string>();
  let lastApp: string | undefined;
  return {
    surface: "mac",
    place: () => null,
    open: () => Effect.succeed(false),
    tab: () => Effect.succeed(true),
    find: (step, selector) =>
      selector.kind === "role" || selector.kind === "text"
        ? Effect.map(port.find(step.target), (found) => {
            if (!found) return null;
            handles.set(step.id, found.handle);
            lastApp = step.target.app ?? lastApp;
            return found.live;
          })
        : Effect.succeed(null),
    act: (step, _selector, value) => {
      const handle = handles.get(step.id);
      if (!handle) return Effect.succeed(false);
      if (step.kind === "type") return port.type(handle, value ?? "");
      if (step.kind === "click") return port.press(handle);
      return Effect.succeed(false);
    },
    submits: () => Effect.succeed(null),
    key: (step) => port.key(lastApp, step.key),
    scroll: (step) => port.scroll(appOf(step) ?? lastApp, step.deltaY),
    app: (step) => {
      lastApp = step.app;
      return port.activate(step.app);
    },
    reached: () => Effect.succeed(true),
    recapture: () => Effect.succeed(null),
  };
}

type CuaCall = (name: string, args: DynamicRecord) => Effect.Effect<unknown>;

interface CuaWindow {
  pid: number;
  windowId: number;
  title: string;
}

function normalized(value: unknown): string {
  return isString(value) ? value.replace(/\s+/gu, " ").trim().toLowerCase() : "";
}

function cuaWindows(value: unknown): CuaWindow[] {
  const list =
    isDynamicRecord(value) && Array.isArray(value.windows) ? value.windows : Array.isArray(value) ? value : [];
  const windows: CuaWindow[] = [];
  for (const entry of list) {
    if (!isDynamicRecord(entry) || !isNumber(entry.pid) || !isNumber(entry.window_id)) continue;
    windows.push({ pid: entry.pid, windowId: entry.window_id, title: isString(entry.title) ? entry.title : "" });
  }
  return windows;
}

function cuaKeys(key: string): { modifiers: string[]; base: string } {
  const names: Readonly<Record<string, string>> = {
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
  const parts = key.split("+").map((part) => names[part] ?? part.toLowerCase());
  const base = parts.pop() ?? "";
  return { modifiers: parts, base };
}

export function cuaMacTeachPort(call: CuaCall): MacTeachPort {
  const windowOf = (app: string | undefined, title: string | undefined) =>
    Effect.map(call("list_windows", app ? { app } : {}), (value) => {
      const windows = cuaWindows(value);
      if (title) return windows.find((window) => normalized(window.title) === normalized(title)) ?? null;
      return windows[0] ?? null;
    });
  const succeeded = (effect: Effect.Effect<unknown>) =>
    effect.pipe(
      Effect.map((value) => !(isDynamicRecord(value) && value.isError === true)),
      Effect.orElseSucceed(() => false),
    );
  return {
    find: (target) =>
      Effect.gen(function* () {
        if (!target.name) return null;
        const window = yield* windowOf(target.app, target.window);
        if (!window) return null;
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
          live: {
            ...(role ? { role } : {}),
            ...(isString(match.label) ? { name: match.label } : {}),
            ...(target.app ? { app: target.app } : {}),
            window: window.title,
            kind,
            secure: isString(match.subrole) && /secure/iu.test(match.subrole),
          },
        };
        return found;
      }).pipe(Effect.orElseSucceed(() => null)),
    press: (handle) => succeeded(call("click", { element_token: handle })),
    type: (handle, value) => succeeded(call("type_text", { element_token: handle, text: value })),
    key: (app, key) =>
      Effect.gen(function* () {
        const window = yield* windowOf(app, undefined);
        if (!window) return false;
        const { modifiers, base } = cuaKeys(key);
        return yield* succeeded(
          modifiers.length > 0
            ? call("hotkey", { pid: window.pid, keys: [...modifiers, base] })
            : call("press_key", { pid: window.pid, key: base }),
        );
      }).pipe(Effect.orElseSucceed(() => false)),
    scroll: (app, deltaY) =>
      Effect.gen(function* () {
        const window = yield* windowOf(app, undefined);
        if (!window) return false;
        return yield* succeeded(
          call("scroll", {
            pid: window.pid,
            direction: deltaY >= 0 ? "down" : "up",
            amount: Math.max(1, Math.min(10, Math.round(Math.abs(deltaY)))),
          }),
        );
      }).pipe(Effect.orElseSucceed(() => false)),
    activate: (app) =>
      Effect.map(windowOf(app, undefined), (window) => window !== null).pipe(Effect.orElseSucceed(() => false)),
  };
}
