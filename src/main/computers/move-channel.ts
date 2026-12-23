import type { PhoneValue } from "@marion/contracts/phone-wire";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import type { PhoneLocalChannel } from "../phone-access/phone-server";
import {
  type BotBelongings,
  type BotSurvey,
  decodeBelongings,
  decodeStationReport,
  type MoveRequest,
  type MoveStation,
  type StationReport,
} from "./move-station";

export const MOVE_CHANNEL = "computer-link:move";

export interface StationApi {
  report(): Promise<StationReport>;
  survey(agentId: string): Promise<BotSurvey>;
  pack(request: MoveRequest, purpose: "move" | "copy"): Promise<void>;
  receive(request: MoveRequest): Promise<void>;
  release(request: MoveRequest): Promise<BotBelongings>;
  adopt(request: MoveRequest, belongings: BotBelongings): Promise<void>;
  finish(request: MoveRequest): Promise<void>;
  settle(request: MoveRequest): Promise<void>;
  cancel(request: MoveRequest): Promise<void>;
  dropOutgoing(agentId: string): Promise<void>;
  setAside(agentId: string): Promise<void>;
  belongings(agentId: string): Promise<BotBelongings>;
  contentMark(agentId: string): Promise<string>;
}

export function localStation(station: MoveStation): StationApi {
  return {
    report: () => station.report(),
    survey: async (agentId) => station.survey(agentId),
    pack: async (request, purpose) => {
      await station.pack(request, purpose);
    },
    receive: (request) => station.receive(request),
    release: (request) => station.release(request),
    adopt: (request, belongings) => station.adopt(request, belongings),
    finish: (request) => station.finish(request),
    settle: (request) => station.settle(request),
    cancel: (request) => station.cancel(request),
    dropOutgoing: (agentId) => station.dropOutgoing(agentId),
    setAside: (agentId) => station.setAside(agentId),
    belongings: (agentId) => station.belongings(agentId),
    contentMark: (agentId) => station.contentMark(agentId),
  };
}

function decodeSurvey(value: unknown): BotSurvey {
  const texts = (list: unknown) =>
    Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === "string") : [];
  if (
    !isDynamicRecord(value) ||
    typeof value.agentId !== "string" ||
    typeof value.name !== "string" ||
    typeof value.provider !== "string"
  )
    throw new Error("The other computer sent details of a bot that are not valid.");
  return {
    agentId: value.agentId,
    name: value.name,
    provider: value.provider,
    channels: texts(value.channels),
    workflows: texts(value.workflows),
    routines: texts(value.routines),
    folders: texts(value.folders),
  };
}

export function remoteStation(call: (channel: string, payload: PhoneValue) => Promise<PhoneValue>): StationApi {
  const send = (operation: string, payload: Record<string, PhoneValue> = {}) =>
    call(MOVE_CHANNEL, { operation, ...payload });
  const wire = ({ agentId, moveId, computerId }: MoveRequest) => ({ agentId, moveId, computerId });
  return {
    report: async () => decodeStationReport(await send("report")),
    survey: async (agentId) => decodeSurvey(await send("survey", { agentId })),
    pack: async (request, purpose) => {
      await send("pack", { ...wire(request), purpose });
    },
    receive: async (request) => {
      await send("receive", wire(request));
    },
    release: async (request) => decodeBelongings(await send("release", wire(request))),
    adopt: async (request, { keys, complete, autoApprove }) => {
      await send("adopt", {
        ...wire(request),
        belongings: { autoApprove, complete, keys: keys.map(({ name, value }) => ({ name, value })) },
      });
    },
    finish: async (request) => {
      await send("finish", wire(request));
    },
    settle: async (request) => {
      await send("settle", wire(request));
    },
    cancel: async (request) => {
      await send("cancel", wire(request));
    },
    dropOutgoing: async (agentId) => {
      await send("dropOutgoing", { agentId });
    },
    setAside: async (agentId) => {
      await send("setAside", { agentId });
    },
    belongings: async (agentId) => decodeBelongings(await send("belongings", { agentId })),
    contentMark: async (agentId) => {
      const mark = await send("contentMark", { agentId });
      if (typeof mark !== "string") throw new Error("The other computer sent a mark that is not valid.");
      return mark;
    },
  };
}

export function moveChannel(station: StationApi): PhoneLocalChannel {
  return async (payload) => {
    if (!isDynamicRecord(payload)) throw new Error("A move needs an operation.");
    const { operation, agentId, moveId, computerId } = payload;
    if (operation === "report") return station.report();
    if (typeof agentId !== "string") throw new Error("A move needs a bot.");
    if (operation === "survey") return station.survey(agentId);
    if (operation === "dropOutgoing") return station.dropOutgoing(agentId);
    if (operation === "setAside") return station.setAside(agentId);
    if (operation === "belongings") return station.belongings(agentId);
    if (operation === "contentMark") return station.contentMark(agentId);
    if (typeof moveId !== "string" || typeof computerId !== "string") throw new Error("A move needs an id.");
    const request = { agentId, moveId, computerId };
    switch (operation) {
      case "pack":
        return station.pack(request, payload.purpose === "copy" ? "copy" : "move");
      case "receive":
        return station.receive(request);
      case "release":
        return station.release(request);
      case "adopt":
        return station.adopt(request, decodeBelongings(payload.belongings));
      case "finish":
        return station.finish(request);
      case "settle":
        return station.settle(request);
      case "cancel":
        return station.cancel(request);
      default:
        throw new Error("This move operation is not known.");
    }
  };
}
