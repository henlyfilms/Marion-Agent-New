import {
  needsOwnWindow,
  opensPage,
  reachesOtherComputers,
  sharesPhoneAccess,
} from "@marion/contracts/computer-routing";
import {
  type AddComputerInput,
  type BotMoveInput,
  type ComputerCallInput,
  decodeAnswerMacStepInput,
  decodeMacStepRef,
  decodeSetMacStepsInput,
  isDesktopOnlyRequest,
} from "@marion/contracts/ipc";
import { isPhoneValue } from "@marion/contracts/phone-wire";
import { sourceText } from "@marion/i18n/source";
import type { IpcMainInvokeEvent } from "electron";
import type { ComputersService } from "../computers/computers-service";
import { PhoneChannelUnavailable } from "../trusted-ipc";
import { authorizedHandler, handler, type IpcGroupHandlers, payloadHandler, senderHandler } from "./define-ipc-group";
import type { RemoteFileCalls } from "./remote-file-calls";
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
  if (!reachesOtherComputers(channel)) throw new Error("This call stays on this computer.");
  const { payload } = value;
  if (!isPhoneValue(payload)) throw new Error("This call holds a value that cannot be sent.");
  if (needsOwnWindow(channel)) throw new Error(sourceText("error.connector.onlyThisComputer"));
  return { computerId: parseId(value.computerId), channel, payload };
}

function parseMove(value: unknown): BotMoveInput {
  if (!isObject(value)) throw new Error("A move needs a bot and a computer.");
  return {
    agentId: requireString(value.agentId, "bot", HOST_LIMIT),
    to: requireString(value.to, "computer", NAME_LIMIT),
  };
}

function parseBot(value: unknown): string {
  return requireString(value, "bot", HOST_LIMIT);
}

export function computersIpcHandlers(
  computers: Pick<
    ComputersService,
    | "list"
    | "add"
    | "remove"
    | "reconnect"
    | "call"
    | "expectPage"
    | "planMove"
    | "moveBot"
    | "restoreBot"
    | "keepBotHere"
    | "deleteCopy"
    | "dismissMove"
    | "dismissMessage"
    | "setMacSteps"
    | "answerMacStep"
    | "stopMacStep"
  >,
  files: RemoteFileCalls,
  ownWindowIds: () => ReadonlySet<number>,
): Pick<IpcGroupHandlers, "computers"> {
  const fromOwnWindow = (event: IpcMainInvokeEvent) => {
    if (!ownWindowIds().has(event.sender.id)) throw new Error("Only a window of Marion Agent can answer a step.");
  };
  return {
    computers: {
      list: handler(() => computers.list()),
      add: payloadHandler(parseAdd, (input) => computers.add(input)),
      remove: payloadHandler(parseId, (id) => computers.remove(id)),
      reconnect: payloadHandler(parseId, (id) => computers.reconnect(id)),
      planMove: payloadHandler(parseMove, ({ agentId, to }) => computers.planMove(agentId, to)),
      moveBot: payloadHandler(parseMove, ({ agentId, to }) => computers.moveBot(agentId, to)),
      restoreBot: payloadHandler(parseBot, (agentId) => computers.restoreBot(agentId)),
      keepBotHere: payloadHandler(parseBot, (agentId) => computers.keepBotHere(agentId)),
      deleteCopy: payloadHandler(parseBot, (agentId) => computers.deleteCopy(agentId)),
      dismissMessage: payloadHandler(parseBot, (id) => computers.dismissMessage(id)),
      dismissMove: payloadHandler(parseBot, (agentId) => computers.dismissMove(agentId)),
      setMacSteps: payloadHandler(decodeSetMacStepsInput, (input) => computers.setMacSteps(input)),
      answerMacStep: authorizedHandler(fromOwnWindow, decodeAnswerMacStepInput, (_event, input) =>
        computers.answerMacStep(input),
      ),
      stopMacStep: authorizedHandler(fromOwnWindow, decodeMacStepRef, (_event, ref) => computers.stopMacStep(ref)),
      call: senderHandler(parseCall, (sender, { computerId, channel, payload }) => {
        const fromOwner = sender !== null && ownWindowIds().has(sender.id);
        if (!fromOwner && (isDesktopOnlyRequest(channel) || sharesPhoneAccess(channel)))
          throw new PhoneChannelUnavailable(channel);
        if (fromOwner && opensPage(channel)) computers.expectPage(computerId);
        const file = files.get(channel);
        return file ? file(computerId, payload) : computers.call(computerId, channel, payload);
      }),
    },
  };
}
