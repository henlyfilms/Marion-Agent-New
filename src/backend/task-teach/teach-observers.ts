import type { LinuxComputerControl, TaskTeachTarget } from "@marion/contracts/ipc";
import type { Effect } from "effect";
import type { TaskTeachObserved } from "./teach-recorder";

export interface TaskTeachObserverSource {
  start(agentId: string, emit: (observed: TaskTeachObserved) => void): Effect.Effect<() => void, Error>;
}

const LINUX_TYPING_KEYS = new Set(["BackSpace", "Delete", "ctrl+v", "ctrl+shift+v"]);
const LINUX_NAMED_KEYS: Readonly<Record<string, string>> = { Return: "Enter", Tab: "Tab", Escape: "Escape" };

export class LinuxTeachObserver {
  #lastPoint: TaskTeachTarget = { x: 0, y: 0 };

  observe(control: LinuxComputerControl): TaskTeachObserved | null {
    switch (control.kind) {
      case "click":
        this.#lastPoint = { x: control.x, y: control.y };
        return { kind: "click", surface: "linux", target: { x: control.x, y: control.y } };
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
      case "key": {
        const named = LINUX_NAMED_KEYS[control.keys];
        if (named) return { kind: "key", surface: "linux", key: named };
        if (LINUX_TYPING_KEYS.has(control.keys))
          return { kind: "type", surface: "linux", target: this.#lastPoint, field: {} };
        return null;
      }
    }
  }
}
