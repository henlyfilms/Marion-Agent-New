import { type AgentAvatarShape, isAgentAvatarShape } from "./agent-berry-avatar";
import { type AvatarColor, type AvatarHue, isAvatarColor, isAvatarHue } from "./ipc-agent-identity";
import { decodeMacStep, isMacStepsSetting, type MacStep, type MacStepsSetting } from "./ipc-mac-steps";
import type { PhoneValue } from "./phone-wire";
import { isDynamicRecord } from "./runtime-values";

export const COMPUTER_LINK_STATES = ["connecting", "online", "offline", "installing", "failed"] as const;
export type ComputerLinkState = (typeof COMPUTER_LINK_STATES)[number];

export interface ComputerBot {
  id: string;
  name: string;
  avatarUrl: string | null;
  avatarSeed: string;
  avatarHue: AvatarHue | null;
  avatarColor: AvatarColor | null;
  avatarShape: AgentAvatarShape | null;
  avatarStemColor: AvatarColor | null;
}

export const COMPUTER_UPDATES = ["current", "waiting", "newer", "failed"] as const;
export type ComputerUpdate = (typeof COMPUTER_UPDATES)[number];

export interface ComputerSummary {
  id: string;
  name: string;
  host: string;
  state: ComputerLinkState;
  problem: string | null;
  bots: ComputerBot[];
  waiting: WaitingMessage[];
  macSteps: MacStepsSetting;
  reloads: number;
  update: ComputerUpdate;
  staysOn: boolean;
}

export interface WaitingMessage {
  id: string;
  agentId: string;
  text: string;
  problem: string | null;
}

export const BOT_MOVE_STEPS = ["waiting", "packing", "sending", "checking", "arriving", "failed", "held"] as const;
export type BotMoveStep = (typeof BOT_MOVE_STEPS)[number];

export interface BotMove {
  agentId: string;
  name: string;
  to: string;
  step: BotMoveStep;
  problem: string | null;
}

export interface AwayCopy {
  agentId: string;
  name: string;
  syncedAt: string;
  computerId: string;
  only: boolean;
}

export interface BotMovePlan {
  agentId: string;
  name: string;
  to: string;
  provider: string;
  providerReady: boolean;
  channels: string[];
  workflows: string[];
  routines: string[];
  folders: string[];
}

export interface BotMoveInput {
  agentId: string;
  to: string;
}

export interface ComputersOverview {
  thisComputer: string;
  computers: ComputerSummary[];
  available: string[];
  moves: BotMove[];
  copies: AwayCopy[];
  macSteps: MacStep[];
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

export function decodeComputerBot(value: unknown): ComputerBot | null {
  if (!isDynamicRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") return null;
  const { id, name, avatarUrl, avatarSeed, avatarHue, avatarColor, avatarShape, avatarStemColor } = value;
  return {
    id,
    name,
    avatarUrl: typeof avatarUrl === "string" && avatarUrl.startsWith("marion-avatar://") ? avatarUrl : null,
    avatarSeed: typeof avatarSeed === "string" ? avatarSeed : id,
    avatarHue: isAvatarHue(avatarHue) ? avatarHue : null,
    avatarColor: isAvatarColor(avatarColor) ? avatarColor : null,
    avatarShape: isAgentAvatarShape(avatarShape) ? avatarShape : null,
    avatarStemColor: isAvatarColor(avatarStemColor) ? avatarStemColor : null,
  };
}

function isBot(value: unknown): value is ComputerBot {
  return decodeComputerBot(value) !== null;
}

function isTexts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isMove(value: unknown): value is BotMove {
  return (
    isDynamicRecord(value) &&
    typeof value.agentId === "string" &&
    typeof value.name === "string" &&
    typeof value.to === "string" &&
    BOT_MOVE_STEPS.some((step) => step === value.step) &&
    (value.problem === null || typeof value.problem === "string")
  );
}

function isCopy(value: unknown): value is AwayCopy {
  return (
    isDynamicRecord(value) &&
    typeof value.agentId === "string" &&
    typeof value.name === "string" &&
    typeof value.syncedAt === "string" &&
    typeof value.computerId === "string" &&
    typeof value.only === "boolean"
  );
}

function isWaiting(value: unknown): value is WaitingMessage {
  return (
    isDynamicRecord(value) &&
    typeof value.id === "string" &&
    typeof value.agentId === "string" &&
    typeof value.text === "string" &&
    (value.problem === null || typeof value.problem === "string")
  );
}

function isMacStep(value: unknown): value is MacStep {
  return decodeMacStep(value) !== null;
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
    value.bots.every(isBot) &&
    Array.isArray(value.waiting) &&
    value.waiting.every(isWaiting) &&
    isMacStepsSetting(value.macSteps) &&
    Number.isSafeInteger(value.reloads) &&
    COMPUTER_UPDATES.some((update) => update === value.update) &&
    typeof value.staysOn === "boolean"
  );
}

export function decodeComputersOverview(value: unknown): ComputersOverview {
  if (
    !isDynamicRecord(value) ||
    typeof value.thisComputer !== "string" ||
    !Array.isArray(value.computers) ||
    !value.computers.every(isComputer) ||
    !Array.isArray(value.available) ||
    !value.available.every((host) => typeof host === "string") ||
    !Array.isArray(value.moves) ||
    !value.moves.every(isMove) ||
    !Array.isArray(value.copies) ||
    !value.copies.every(isCopy) ||
    !Array.isArray(value.macSteps) ||
    !value.macSteps.every(isMacStep)
  )
    throw new Error("The list of computers is not valid.");
  const { thisComputer, computers, available, moves, copies, macSteps } = value;
  return { thisComputer, computers, available, moves, copies, macSteps };
}

export function decodeBotMovePlan(value: unknown): BotMovePlan {
  if (
    !isDynamicRecord(value) ||
    typeof value.agentId !== "string" ||
    typeof value.name !== "string" ||
    typeof value.to !== "string" ||
    typeof value.provider !== "string" ||
    typeof value.providerReady !== "boolean" ||
    !isTexts(value.channels) ||
    !isTexts(value.workflows) ||
    !isTexts(value.routines) ||
    !isTexts(value.folders)
  )
    throw new Error("The plan of this move is not valid.");
  const { agentId, name, to, provider, providerReady, channels, workflows, routines, folders } = value;
  return { agentId, name, to, provider, providerReady, channels, workflows, routines, folders };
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
