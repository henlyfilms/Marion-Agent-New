import {
  decodeMacStepAnswer,
  decodeMacStepRequest,
  isMacStepId,
  isMacStepsSetting,
  MAC_STEP_LIMITS,
  type MacStepAnswer,
  type MacStepRequest,
  type MacStepsSetting,
} from "@marion/contracts/ipc";
import type { PhoneValue } from "@marion/contracts/phone-wire";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import type { PhoneLocalChannel } from "../phone-access/phone-server";
import type { MacStepAsks } from "./mac-step-asks";

export const MAC_STEP_CHANNEL = "computer-link:mac-step";

export interface RemoteMacStepAsks {
  useSetting(setting: MacStepsSetting): Promise<void>;
  list(): Promise<MacStepRequest[]>;
  confirm(id: string): Promise<MacStepRequest | null>;
  answer(id: string, answer: MacStepAnswer): Promise<void>;
}

export function decodeMacStepRequests(value: unknown): MacStepRequest[] {
  if (!Array.isArray(value)) throw new Error("The other computer sent a list of steps that is not valid.");
  const requests = new Map<string, MacStepRequest>();
  for (const entry of value.slice(0, MAC_STEP_LIMITS.open)) {
    const request = decodeMacStepRequest(entry);
    if (request && !requests.has(request.id)) requests.set(request.id, request);
  }
  return [...requests.values()];
}

export function remoteMacStepAsks(
  call: (channel: string, payload: PhoneValue) => Promise<PhoneValue>,
): RemoteMacStepAsks {
  const send = (operation: string, payload: Record<string, PhoneValue> = {}) =>
    call(MAC_STEP_CHANNEL, { operation, ...payload });
  return {
    useSetting: async (setting) => {
      await send("setting", { setting });
    },
    list: async () => decodeMacStepRequests(await send("list")),
    confirm: async (id) => decodeMacStepRequest(await send("confirm", { id })),
    answer: async (id, answer) => {
      await send("answer", {
        id,
        answer: answer.type === "declined" ? { type: "declined" } : { type: "ran", result: { ...answer.result } },
      });
    },
  };
}

export function macStepChannel(asks: Pick<MacStepAsks, "useSetting" | "list" | "open" | "answer">): PhoneLocalChannel {
  return async (payload) => {
    if (!isDynamicRecord(payload)) throw new Error("A step on the Mac needs an operation.");
    const { operation, id, setting } = payload;
    if (operation === "list") return asks.list();
    if (operation === "setting") {
      if (!isMacStepsSetting(setting)) throw new Error("The choice about steps on the Mac is not valid.");
      return asks.useSetting(setting);
    }
    if (!isMacStepId(id)) throw new Error("A step on the Mac needs an id.");
    if (operation === "confirm") return asks.open(id);
    if (operation !== "answer") throw new Error("This operation for a step on the Mac is not known.");
    const answer = decodeMacStepAnswer(payload.answer);
    if (!answer) throw new Error("The answer to a step on the Mac is not valid.");
    return asks.answer(id, answer);
  };
}
