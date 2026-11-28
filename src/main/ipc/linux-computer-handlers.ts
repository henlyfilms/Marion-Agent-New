import { runCauseEffect } from "../../backend/effect-boundary";
import type { LinuxComputerService } from "../linux-computer-service";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import {
  parseLinuxComputerAgent,
  parseLinuxComputerControl,
  parseSetLinuxComputerSettings,
} from "./linux-computer-inputs";

export function linuxComputerIpcHandlers(computers: LinuxComputerService): Pick<IpcGroupHandlers, "linuxComputer"> {
  return {
    linuxComputer: {
      overview: handler(() => runCauseEffect(computers.overview())),
      buildImage: handler(() => runCauseEffect(computers.buildImage())),
      removeLeftover: payloadHandler(parseLinuxComputerAgent, ({ agentId }) =>
        runCauseEffect(computers.removeLeftover(agentId)),
      ),
      agent: payloadHandler(parseLinuxComputerAgent, ({ agentId }) => runCauseEffect(computers.agentView(agentId))),
      setSettings: payloadHandler(parseSetLinuxComputerSettings, (input) =>
        runCauseEffect(computers.setSettings(input)),
      ),
      wake: payloadHandler(parseLinuxComputerAgent, ({ agentId }) => runCauseEffect(computers.wake(agentId))),
      hibernate: payloadHandler(parseLinuxComputerAgent, ({ agentId }) => runCauseEffect(computers.hibernate(agentId))),
      frame: payloadHandler(parseLinuxComputerAgent, ({ agentId }) => runCauseEffect(computers.frame(agentId))),
      control: payloadHandler(parseLinuxComputerControl, ({ agentId, control }) =>
        runCauseEffect(computers.control(agentId, control)),
      ),
    },
  };
}
