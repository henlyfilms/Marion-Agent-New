import {
  decodeAnswerMissionInput,
  decodeCreateMissionInput,
  decodeMissionActionInput,
  decodeMissionId,
  decodeUpdateMissionInput,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { MissionRunner } from "../../backend/missions/mission-runner";
import { type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";

function decoded<T>(decode: (value: unknown) => T | null): (value: unknown) => T {
  return (value) => {
    const input = decode(value);
    if (input === null) throw new Error(sourceText("error.mission.invalid"));
    return input;
  };
}

export function missionIpcHandlers(missions: () => MissionRunner): Pick<IpcGroupHandlers, "missions"> {
  return {
    missions: {
      list: payloadHandler(decoded(decodeMissionId), (agentId) => missions().list(agentId)),
      create: payloadHandler(decoded(decodeCreateMissionInput), (input) => runCauseEffect(missions().create(input))),
      update: payloadHandler(decoded(decodeUpdateMissionInput), (input) => runCauseEffect(missions().update(input))),
      act: payloadHandler(decoded(decodeMissionActionInput), (input) => runCauseEffect(missions().act(input))),
      answer: payloadHandler(decoded(decodeAnswerMissionInput), (input) =>
        runCauseEffect(missions().answer(input.missionId, input.answer)),
      ),
      remove: payloadHandler(decoded(decodeMissionId), (id) => runCauseEffect(missions().remove(id))),
    },
  };
}
