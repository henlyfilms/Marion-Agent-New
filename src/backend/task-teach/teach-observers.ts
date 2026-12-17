import type { LinuxComputerControl, TaskTeachTarget } from "@marion/contracts/ipc";
import type { Effect } from "effect";
import { teachKeyName } from "./teach-keys";
import type { TeachLinuxProbe } from "./teach-linux-probe";
import type { TaskTeachObserved } from "./teach-recorder";

export interface TaskTeachObserverSource {
  start(agentId: string, emit: (observed: TaskTeachObserved) => void): Effect.Effect<() => void, Error>;
}

const LINUX_TYPING_KEYS = new Set(["BackSpace", "Delete", "ctrl+v", "ctrl+shift+v"]);
const LINUX_MODIFIERS: Readonly<Record<string, "control" | "alt" | "meta" | "shift">> = {
  ctrl: "control",
  control: "control",
  alt: "alt",
  super: "meta",
  meta: "meta",
  shift: "shift",
};
const LINUX_KEYS: Readonly<Record<string, string>> = {
  Return: "Enter",
  KP_Enter: "Enter",
  BackSpace: "Backspace",
  Up: "ArrowUp",
  Down: "ArrowDown",
  Left: "ArrowLeft",
  Right: "ArrowRight",
  Prior: "PageUp",
  Page_Up: "PageUp",
  Next: "PageDown",
  Page_Down: "PageDown",
  space: "Space",
};

export function linuxTeachKey(keys: string): string {
  const parts = keys.split("+").filter(Boolean);
  const base = parts.pop() ?? "";
  const modifiers: { control?: boolean; alt?: boolean; meta?: boolean; shift?: boolean } = {};
  for (const part of parts) {
    const modifier = LINUX_MODIFIERS[part.toLowerCase()];
    if (modifier) modifiers[modifier] = true;
  }
  const named = LINUX_KEYS[base] ?? base;
  return teachKeyName(named === "Space" ? " " : named, modifiers);
}

const XDOTOOL_KEYS: Readonly<Record<string, string>> = {
  Enter: "Return",
  Backspace: "BackSpace",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  PageUp: "Prior",
  PageDown: "Next",
  Space: "space",
  Control: "ctrl",
  Alt: "alt",
  Meta: "super",
  Shift: "shift",
};

export function xdotoolKey(key: string): string {
  return key
    .split("+")
    .map((part) => XDOTOOL_KEYS[part] ?? part)
    .join("+");
}

export class LinuxTeachObserver {
  #lastPoint: TaskTeachTarget = { x: 0, y: 0 };

  observe(control: LinuxComputerControl, probe: TeachLinuxProbe | null = null): TaskTeachObserved | null {
    switch (control.kind) {
      case "click":
        this.#lastPoint = {
          x: control.x,
          y: control.y,
          ...(probe?.window ? { window: probe.window } : {}),
          ...(probe?.fingerprint ? { fingerprint: probe.fingerprint } : {}),
        };
        return { kind: "click", surface: "linux", target: this.#lastPoint };
      case "scroll":
        return {
          kind: "scroll",
          surface: "linux",
          deltaX: 0,
          deltaY: control.direction === "down" ? control.amount : -control.amount,
          target: { x: control.x, y: control.y },
        };
      case "type":
        return { kind: "type", surface: "linux", target: this.#lastPoint, field: {} };
      case "key":
        if (LINUX_TYPING_KEYS.has(control.keys))
          return { kind: "type", surface: "linux", target: this.#lastPoint, field: {} };
        return { kind: "key", surface: "linux", key: linuxTeachKey(control.keys) };
    }
  }
}
