import type { PhoneValue } from "./phone-wire";
import { isDynamicRecord } from "./runtime-values";

export const COMPUTER_LINK_STATES = ["connecting", "online", "offline", "installing", "failed"] as const;
export type ComputerLinkState = (typeof COMPUTER_LINK_STATES)[number];

export interface ComputerBot {
  id: string;
  name: string;
  avatarUrl: string | null;
}

export interface ComputerSummary {
  id: string;
  name: string;
  host: string;
  state: ComputerLinkState;
  problem: string | null;
  bots: ComputerBot[];
}

export interface ComputersOverview {
  thisComputer: string;
  computers: ComputerSummary[];
}

export interface AddComputerInput {
  host: string;
  name: string;
}

export interface ComputerCallInput {
  computerId: string;
  channel: string;
  payload: PhoneValue;
}

export interface ComputerEvent {
  computerId: string;
  channel: string;
  args: readonly PhoneValue[];
}

function isBot(value: unknown): value is ComputerBot {
  return (
    isDynamicRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    (value.avatarUrl === null || typeof value.avatarUrl === "string")
  );
}

function isComputer(value: unknown): value is ComputerSummary {
  return (
    isDynamicRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.host === "string" &&
    COMPUTER_LINK_STATES.some((state) => state === value.state) &&
    (value.problem === null || typeof value.problem === "string") &&
    Array.isArray(value.bots) &&
    value.bots.every(isBot)
  );
}

export function decodeComputersOverview(value: unknown): ComputersOverview {
  if (
    !isDynamicRecord(value) ||
    typeof value.thisComputer !== "string" ||
    !Array.isArray(value.computers) ||
    !value.computers.every(isComputer)
  )
    throw new Error("The list of computers is not valid.");
  return { thisComputer: value.thisComputer, computers: value.computers };
}

export function decodeComputerEvent(value: unknown): ComputerEvent | null {
  if (
    !isDynamicRecord(value) ||
    typeof value.computerId !== "string" ||
    typeof value.channel !== "string" ||
    !Array.isArray(value.args)
  )
    return null;
  return { computerId: value.computerId, channel: value.channel, args: value.args };
}
