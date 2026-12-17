import type { MarionDesktopApi } from "@marion/contracts/ipc";

export type TaskTeachPort = MarionDesktopApi["taskTeach"];

export function taskTeachPort(): TaskTeachPort {
  return window.marion.taskTeach;
}
