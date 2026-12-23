import { followsSelectedComputer } from "@marion/contracts/computer-routing";
import type { AddComputerInput, ComputerCallInput } from "@marion/contracts/ipc";
import { isPhoneValue } from "@marion/contracts/phone-wire";
import type { ComputersService } from "../computers/computers-service";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { isObject, requireString } from "./validation";

const NAME_LIMIT = 80;
const HOST_LIMIT = 253;

function parseAdd(value: unknown): AddComputerInput {
  if (!isObject(value) || typeof value.name !== "string") throw new Error("A computer needs a name and a host.");
  return { host: requireString(value.host, "host", HOST_LIMIT), name: value.name.slice(0, NAME_LIMIT) };
}

function parseId(value: unknown): string {
  return requireString(value, "computer", NAME_LIMIT);
}

function parseCall(value: unknown): ComputerCallInput {
  if (!isObject(value)) throw new Error("A call to another computer needs a channel.");
  const channel = requireString(value.channel, "channel", NAME_LIMIT);
  if (!followsSelectedComputer(channel)) throw new Error("This call stays on this computer.");
  const { payload } = value;
  if (!isPhoneValue(payload)) throw new Error("This call holds a value that cannot be sent.");
  return { computerId: parseId(value.computerId), channel, payload };
}

export function computersIpcHandlers(
  computers: Pick<ComputersService, "overview" | "add" | "remove" | "reconnect" | "call">,
): Pick<IpcGroupHandlers, "computers"> {
  return {
    computers: {
      list: handler(() => computers.overview()),
      add: payloadHandler(parseAdd, (input) => computers.add(input)),
      remove: payloadHandler(parseId, (id) => computers.remove(id)),
      reconnect: payloadHandler(parseId, (id) => computers.reconnect(id)),
      call: payloadHandler(parseCall, ({ computerId, channel, payload }) =>
        computers.call(computerId, channel, payload),
      ),
    },
  };
}
