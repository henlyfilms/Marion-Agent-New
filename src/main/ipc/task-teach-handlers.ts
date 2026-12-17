import { runCauseEffect } from "../../backend/effect-boundary";
import type { TaskTeachService } from "../task-teach-service";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import {
  parseTaskTeachRepair,
  parseTaskTeachRun,
  parseTaskTeachSave,
  parseTaskTeachStart,
  parseTaskTeachStop,
} from "./task-teach-inputs";

export function taskTeachIpcHandlers(teach: TaskTeachService): Pick<IpcGroupHandlers, "taskTeach"> {
  return {
    taskTeach: {
      surfaces: handler(() => teach.surfaces()),
      state: handler(() => teach.state()),
      start: payloadHandler(parseTaskTeachStart, (input) => runCauseEffect(teach.start(input))),
      pause: handler(() => teach.pause()),
      resume: handler(() => teach.resume()),
      undo: handler(() => teach.undo()),
      stop: payloadHandler(parseTaskTeachStop, ({ save }) => teach.stop(save)),
      save: payloadHandler(parseTaskTeachSave, (input) => runCauseEffect(teach.save(input))),
      run: payloadHandler(parseTaskTeachRun, (input) => runCauseEffect(teach.run(input))),
      repair: payloadHandler(parseTaskTeachRepair, (input) => runCauseEffect(teach.repair(input))),
    },
  };
}
