import { runCauseEffect } from "../../backend/effect-boundary";
import type { HostEventsApi } from "../host-events-api";
import {
  parseEventRoutineRef,
  parseListEventActivity,
  parseListEventRoutineRuns,
  parseListEventRoutines,
  parseSaveEventRoutine,
  parseSetWebhookSecret,
} from "../host-events-inputs";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";

interface EventsIpcDependencies {
  events: HostEventsApi;
}

export function eventsIpcHandlers({ events }: EventsIpcDependencies): Pick<IpcGroupHandlers, "events"> {
  return {
    events: {
      getStatus: scopedQueryHandler(() => runCauseEffect(events.getStatus())),
      listRoutines: scopedHandler(parseListEventRoutines, (input) => runCauseEffect(events.listRoutines(input))),
      saveRoutine: scopedHandler(parseSaveEventRoutine, (input) => runCauseEffect(events.saveRoutine(input))),
      deleteRoutine: scopedHandler(parseEventRoutineRef, (input) => runCauseEffect(events.deleteRoutine(input))),
      testRoutine: scopedHandler(parseEventRoutineRef, (input) => runCauseEffect(events.testRoutine(input))),
      rotateSecret: scopedHandler(parseEventRoutineRef, (input) => runCauseEffect(events.rotateSecret(input))),
      setSecret: scopedHandler(parseSetWebhookSecret, (input) => runCauseEffect(events.setSecret(input))),
      giveSecretToAgent: scopedHandler(parseEventRoutineRef, (input) =>
        runCauseEffect(events.giveSecretToAgent(input)),
      ),
      sendTestEvent: scopedHandler(parseEventRoutineRef, (input) => runCauseEffect(events.sendTestEvent(input))),
      listActivity: scopedHandler(parseListEventActivity, (input) => runCauseEffect(events.listActivity(input))),
      listRoutineRuns: scopedHandler(parseListEventRoutineRuns, (input) =>
        runCauseEffect(events.listRoutineRuns(input)),
      ),
    },
  };
}
